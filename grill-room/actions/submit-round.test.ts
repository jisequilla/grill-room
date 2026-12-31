import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it, vi } from "vitest";

import { explorationSummary } from "../server/interviewer/fake-exploration.js";
import {
  rateLimitedTurn,
  resetInterviewer,
  scriptInterviewer,
  type FakeInterviewer,
  type ScriptedTurn,
} from "../server/interviewer/index.js";
import { findLatestTurn } from "../server/turn-records.js";
import { decisionSnapshots } from "../server/turn.js";
import { LEAVE_IT_TO_THE_BUILDER } from "../shared/session-constants.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import {
  expectFailure,
  expectRefusal,
  nothingMore,
  RATE_LIMITED,
  seedExploration,
  setSession,
  STORAGE_TITLE,
  twoCards as twoCardRound,
  WORKING,
} from "../test/exploration.js";
import addDecision from "./add-decision.js";
import answerDecision from "./answer-decision.js";
import createSession from "./create-session.js";
import finishExploration from "./finish-exploration.js";
import getCurrentRound from "./get-current-round.js";
import getSession from "./get-session.js";
import getTree from "./get-tree.js";
import getTurn from "./get-turn.js";
import listRounds from "./list-rounds.js";
import reopenDecision from "./reopen-decision.js";
import requestNextRound from "./request-next-round.js";
import saveDraftAnswer from "./save-draft-answer.js";
import submitRound from "./submit-round.js";

/*
 * Answering a round runs through three actions, and they are tested together
 * here. The harness builds one database per test file, and the suite already
 * runs more files than this machine has cores: past that point the per-file
 * build outruns vitest's hook timeout and unrelated files start failing.
 */

/**
 * The database mock of `actions/reopen-decision.test.ts`, extended to fail a
 * chosen write by count.
 *
 * While `recording` is set, every query and transaction is logged with the
 * handle it went through: `db` for a `getDb()` handle, `tx` for a transaction
 * opened on one, and `commit` when a transaction's callback finishes. The
 * embedded database runs one connection, so a query that skipped the
 * transaction would still roll back with it; only this log shows which handle
 * it used.
 *
 * `failDecisionsUpdateAt` fails the Nth `decisions` update made through a
 * transaction's handle, counted from that transaction's start; 0 fails none.
 */
const harness = vi.hoisted(() => ({
  recording: false,
  log: [] as string[],
  failDecisionsUpdateAt: 0,
  decisionsUpdates: 0,
}));

vi.mock("../server/db/index.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../server/db/index.js")>();
  // `getDb()` may hand back a lazy chain-recording proxy (itself a function)
  // while the database starts: its members are passed through untouched.
  const bind = (target: object, prop: string | symbol) => {
    const value = Reflect.get(target, prop);
    return typeof value === "function" && typeof target !== "function"
      ? value.bind(target)
      : value;
  };
  const name = (table: unknown) =>
    (
      [
        [original.schema.decisions, "decisions"],
        [original.schema.decisionHistory, "decisionHistory"],
        [original.schema.specs, "specs"],
        [original.schema.sessions, "sessions"],
        [original.schema.rounds, "rounds"],
        [original.schema.roundDecisions, "roundDecisions"],
      ] as const
    ).find(([candidate]) => candidate === table)?.[1] ?? "other";
  const record = (handle: "db" | "tx", prop: string, table?: unknown) => {
    if (!harness.recording) return;
    harness.log.push(
      prop === "select" || prop === "transaction"
        ? `${handle} ${prop}`
        : `${handle} ${prop} ${name(table)}`,
    );
  };
  const failing = <Handle extends object>(
    handle: Handle,
    kind: "db" | "tx",
  ): Handle =>
    new Proxy(handle, {
      get(target, prop) {
        if (
          prop === "insert" ||
          prop === "select" ||
          prop === "update" ||
          prop === "delete"
        ) {
          return (...args: unknown[]) => {
            record(kind, prop, args[0]);
            if (
              prop === "update" &&
              kind === "tx" &&
              args[0] === original.schema.decisions
            ) {
              harness.decisionsUpdates += 1;
              if (harness.decisionsUpdates === harness.failDecisionsUpdateAt) {
                throw new Error("decisions update failed");
              }
            }
            return (
              target as Record<typeof prop, (...a: unknown[]) => unknown>
            )[prop](...args);
          };
        }
        if (prop === "transaction") {
          return (
            callback: (tx: object) => Promise<unknown>,
            ...rest: unknown[]
          ) => {
            record(kind, "transaction");
            harness.decisionsUpdates = 0;
            return (
              Reflect.get(target, prop) as (
                ...args: unknown[]
              ) => Promise<unknown>
            ).call(
              target,
              async (tx: object) => {
                const result = await callback(failing(tx, "tx"));
                if (harness.recording) harness.log.push("commit");
                return result;
              },
              ...rest,
            );
          };
        }
        return bind(target, prop);
      },
    });
  return { ...original, getDb: () => failing(original.getDb(), "db") };
});

/** Each transaction's entries in the log, between its `db transaction` and its `commit`. */
function transactionSpans(log: readonly string[]): string[][] {
  const spans: string[][] = [];
  let open: string[] | null = null;
  for (const entry of log) {
    if (entry === "db transaction") {
      open = [];
    } else if (entry === "commit" && open) {
      spans.push(open);
      open = null;
    } else {
      open?.push(entry);
    }
  }
  return spans;
}

/** The span of the first transaction holding `entry`, or null when none does. */
function spanHolding(log: readonly string[], entry: string): string[] | null {
  return transactionSpans(log).find((span) => span.includes(entry)) ?? null;
}

/** Labels as the port takes them: each with its own case, derived from the label. */
function withRationales(labels: readonly string[]) {
  return labels.map((label) => ({ label, rationale: `Why ${label}` }));
}

function proposal(
  ...proposedDecisions: {
    key: string;
    title: string;
    recommendedAnswer?: string;
    /** Labels; each gets a derived rationale. */
    choices?: string[];
    recommendedChoice?: number | null;
    dependsOn?: string[];
    ask?: boolean;
  }[]
): ScriptedTurn {
  return {
    kind: "propose-round",
    result: {
      proposedDecisions: proposedDecisions.map((decision) => ({
        key: decision.key,
        title: decision.title,
        body: "",
        choices: withRationales(decision.choices ?? []),
        recommendedChoice: decision.recommendedChoice ?? null,
        recommendedAnswer:
          decision.recommendedAnswer ?? `The usual answer to ${decision.key}`,
        dependsOn: decision.dependsOn ?? [],
        ask: decision.ask ?? true,
        giveUp: `Gives up: the other answers to ${decision.key}.`,
      })),
      pushBackResponses: [],
      userDecisionPlacements: [],
      done: null,
    },
  };
}

function aSession() {
  return createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
  });
}

/** A session whose first round is open, with the given turns queued. */
async function aSessionMidRound(...turns: ScriptedTurn[]) {
  const session = await aSession();
  scriptInterviewer(turns);
  const opened = await requestNextRound.run({ sessionId: session.id });
  return { session, round: opened.round! };
}

const twoCards = proposal(
  {
    key: "shape",
    title: "What shape should this take?",
    recommendedAnswer: "A workspace",
    choices: ["A page", "A workspace"],
  },
  { key: "tone", title: "How blunt?", recommendedAnswer: "Blunt" },
);

describe("save-draft-answer", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses a decision that is not a card of an open round", async () => {
    await expect(
      saveDraftAnswer.run({
        decisionId: "missing",
        answerKind: "own-answer",
        answer: "Anything",
      }),
    ).rejects.toThrow(/not a card of an open round/);
  });

  it("defaults an accepted recommendation to the recommended answer", async () => {
    const { round } = await aSessionMidRound(twoCards);

    const saved = await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });

    expect(saved.draft).toEqual({
      answer: "A workspace",
      answerKind: "accepted-recommendation",
    });
  });

  it("refuses an own answer with no text", async () => {
    const { round } = await aSessionMidRound(twoCards);

    await expect(
      saveDraftAnswer.run({
        decisionId: round.decisions[0]!.id,
        answerKind: "own-answer",
        answer: "   ",
      }),
    ).rejects.toThrow(/own answer needs some text/);
  });

  it("refuses a push back with no reason", async () => {
    const { round } = await aSessionMidRound(twoCards);

    await expect(
      saveDraftAnswer.run({
        decisionId: round.decisions[0]!.id,
        answerKind: "pushed-back",
      }),
    ).rejects.toThrow(/push back needs a reason/);
  });

  it("accepts unknown and deferred with no text, and a pushed-back reason", async () => {
    const { round } = await aSessionMidRound(twoCards);

    const unknown = await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "unknown",
    });
    expect(unknown.draft).toEqual({ answer: "", answerKind: "unknown" });

    const pushedBack = await saveDraftAnswer.run({
      decisionId: round.decisions[1]!.id,
      answerKind: "pushed-back",
      answer: "This is the wrong level of detail.",
    });
    expect(pushedBack.draft).toEqual({
      answer: "This is the wrong level of detail.",
      answerKind: "pushed-back",
    });
  });

  it("keeps drafts per card so a half-answered round survives a reload", async () => {
    const { session, round } = await aSessionMidRound(twoCards);

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "own-answer",
      answer: "A workspace beside the tree",
    });

    const reloaded = await getCurrentRound.run({ sessionId: session.id });

    expect(
      reloaded.round?.decisions.map((card) => [card.key, card.draft]),
    ).toEqual([
      [
        "shape",
        { answer: "A workspace beside the tree", answerKind: "own-answer" },
      ],
      ["tone", null],
    ]);
  });

  it("replaces a draft when the same card is answered again", async () => {
    const { session, round } = await aSessionMidRound(twoCards);

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "own-answer",
      answer: "First thought",
    });
    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });

    expect(
      (await getCurrentRound.run({ sessionId: session.id })).round?.decisions[0]
        ?.draft,
    ).toEqual({
      answer: "A workspace",
      answerKind: "accepted-recommendation",
    });
  });
});

describe("submit-round", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("throws for a round id that does not exist", async () => {
    await expect(submitRound.run({ id: "missing" })).rejects.toThrow(
      "Round not found: missing",
    );
  });

  it("refuses a round that still has unanswered cards", async () => {
    const { round } = await aSessionMidRound(twoCards);

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });

    await expect(submitRound.run({ id: round.id })).rejects.toThrow(
      /Answer every card before submitting the round. Still open: How blunt\?/,
    );
  });

  it("turns every draft into a settled answer and asks for the next round", async () => {
    const { session, round } = await aSessionMidRound(
      twoCards,
      proposal({
        key: "storage",
        title: "Where does the data live?",
        dependsOn: ["shape"],
      }),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    await saveDraftAnswer.run({
      decisionId: round.decisions[1]!.id,
      answerKind: "own-answer",
      answer: "Blunt, but not rude",
    });

    const next = await submitRound.run({ id: round.id });
    const tree = await getTree.run({ sessionId: session.id });

    expect(
      tree.decisions.map((decision) => [
        decision.key,
        decision.state,
        decision.answer,
      ]),
    ).toEqual([
      [
        "shape",
        "settled",
        { text: "A workspace", kind: "accepted-recommendation" },
      ],
      ["tone", "settled", { text: "Blunt, but not rude", kind: "own-answer" }],
      ["storage", "frontier", null],
    ]);
    expect(tree.decisions[0]?.settledAt).toEqual(
      expect.stringMatching(/^\d{4}-/),
    );
    expect(next.round?.decisions.map((card) => card.key)).toEqual(["storage"]);
  });

  it("does not settle a steering move, and keeps its dependents blocked", async () => {
    const { session, round } = await aSessionMidRound(
      proposal(
        { key: "shape", title: "What shape?" },
        {
          key: "storage",
          title: "Where does the data live?",
          dependsOn: ["shape"],
          ask: false,
        },
      ),
      // Nothing new to propose: "shape" is not settled, so "storage" is not
      // on the frontier yet and the interviewer has nothing it can ask.
      proposal(),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "unknown",
    });
    const next = await submitRound.run({ id: round.id });

    expect(next.round).toBeNull();
    const tree = await getTree.run({ sessionId: session.id });
    expect(
      tree.decisions.map((decision) => [
        decision.key,
        decision.state,
        decision.answer,
      ]),
    ).toEqual([
      ["shape", "frontier", { text: "", kind: "unknown" }],
      ["storage", "blocked", null],
    ]);
    expect(tree.decisions[0]?.settledAt).toBeNull();
  });

  it("brings a deferred decision back once nothing else is pending", async () => {
    const { session, round } = await aSessionMidRound(
      proposal({ key: "shape", title: "What shape?" }),
      proposal(),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "deferred",
    });
    const next = await submitRound.run({ id: round.id });

    // The deferred card is back, unanswered, as though asked for the first time.
    expect(next.round?.decisions.map((card) => card.key)).toEqual(["shape"]);
    expect(next.round?.decisions[0]?.answer).toBeNull();
    expect(next.round?.decisions[0]?.draft).toBeNull();

    const tree = await getTree.run({ sessionId: session.id });
    expect(
      tree.decisions.map((decision) => [decision.key, decision.state]),
    ).toEqual([["shape", "frontier"]]);
  });

  it("refuses a round that has already been submitted", async () => {
    const { round } = await aSessionMidRound(
      proposal({ key: "shape", title: "What shape?" }),
      proposal({
        key: "storage",
        title: "Where does the data live?",
        dependsOn: ["shape"],
      }),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    await submitRound.run({ id: round.id });

    await expect(submitRound.run({ id: round.id })).rejects.toThrow(
      /already been submitted/,
    );
  });

  it("leaves the session without an open round when the interviewer proposes nothing more", async () => {
    const { session, round } = await aSessionMidRound(
      proposal({ key: "shape", title: "What shape?" }),
      proposal(),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });

    const next = await submitRound.run({ id: round.id });

    expect(next.round).toBeNull();
    expect(next.turnStatus).toBe("idle");
    expect(
      (await getTree.run({ sessionId: session.id })).decisions,
    ).toHaveLength(1);
  });

  it("pulls a decision that was blocked into the round once it unblocks, alongside a newly proposed one", async () => {
    const { session, round } = await aSessionMidRound(
      proposal(
        { key: "shape", title: "What shape?" },
        {
          key: "storage",
          title: "Where does the data live?",
          dependsOn: ["shape"],
          ask: false,
        },
      ),
      proposal({
        key: "tone",
        title: "How blunt?",
        dependsOn: ["shape"],
      }),
    );

    expect(round.decisions.map((card) => card.key)).toEqual(["shape"]);

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    const next = await submitRound.run({ id: round.id });

    // storage predates tone in the tree, so it leads the round even though
    // tone is what the fresh proposal actually contributed.
    expect(next.round?.decisions.map((card) => card.key)).toEqual([
      "storage",
      "tone",
    ]);
    expect(
      (await getTree.run({ sessionId: session.id })).decisions,
    ).toHaveLength(3);
  });

  it("still opens the round on the newly-unblocked decision when the next proposal adds nothing", async () => {
    const { round } = await aSessionMidRound(
      proposal(
        { key: "shape", title: "What shape?" },
        {
          key: "storage",
          title: "Where does the data live?",
          dependsOn: ["shape"],
          ask: false,
        },
      ),
      proposal(),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    const next = await submitRound.run({ id: round.id });

    expect(next.round?.decisions.map((card) => card.key)).toEqual(["storage"]);
  });

  it("keeps a decision blocked on the newly-unblocked one out of the round", async () => {
    const { session, round } = await aSessionMidRound(
      proposal(
        { key: "shape", title: "What shape?" },
        {
          key: "storage",
          title: "Where does the data live?",
          dependsOn: ["shape"],
          ask: false,
        },
      ),
      proposal({
        key: "sync",
        title: "How does it sync?",
        dependsOn: ["storage"],
        ask: false,
      }),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    const next = await submitRound.run({ id: round.id });

    expect(next.round?.decisions.map((card) => card.key)).toEqual(["storage"]);
    const tree = await getTree.run({ sessionId: session.id });
    expect(
      tree.decisions.map((decision) => [decision.key, decision.state]),
    ).toEqual([
      ["shape", "settled"],
      ["storage", "frontier"],
      ["sync", "blocked"],
    ]);
  });
});

/**
 * A submission gives every card's decision its answer through Answer change
 * (`server/answer-change.ts`), all in one transaction. The rounds here are
 * seeded directly, so each starts from exactly the state its row names.
 */
describe("submit-round through Answer change", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  afterEach(() => {
    harness.recording = false;
    harness.log = [];
    harness.failDecisionsUpdateAt = 0;
  });

  const nothingMore = proposal();
  const LOCK_MESSAGE =
    "The interviewer is working on this session. Wait for the turn to finish before submitting a round.";

  async function seedDecision(
    sessionId: string,
    decision: Partial<typeof schema.decisions.$inferInsert> & { id: string },
  ) {
    const now = new Date().toISOString();
    await getDb()
      .insert(schema.decisions)
      .values({
        sessionId,
        key: decision.id,
        questionTitle: `Question ${decision.id}`,
        dependsOnJson: "[]",
        createdAt: now,
        updatedAt: now,
        ...decision,
      });
  }

  /** An open round placing each decision with its draft, in the order given. */
  async function seedOpenRound(
    sessionId: string,
    placements: {
      decisionId: string;
      draftAnswer: string | null;
      draftAnswerKind: (typeof schema.roundDecisions.$inferInsert)["draftAnswerKind"];
    }[],
  ) {
    const roundId = `round-${sessionId}`;
    await getDb().insert(schema.rounds).values({
      id: roundId,
      sessionId,
      submissionState: "open",
      createdAt: new Date().toISOString(),
    });
    for (const [index, placement] of placements.entries()) {
      await getDb()
        .insert(schema.roundDecisions)
        .values({
          id: `${roundId}-${index}`,
          roundId,
          sortOrder: index,
          ...placement,
        });
    }
    return roundId;
  }

  async function seedCurrentSpec(sessionId: string) {
    const now = new Date().toISOString();
    await getDb()
      .insert(schema.specs)
      .values({
        id: `spec-${sessionId}`,
        sessionId,
        markdown: "# Grill Room\n",
        current: true,
        createdAt: now,
        updatedAt: now,
      });
  }

  async function setSession(
    sessionId: string,
    values: Partial<typeof schema.sessions.$inferInsert>,
  ) {
    await getDb()
      .update(schema.sessions)
      .set(values)
      .where(eq(schema.sessions.id, sessionId));
  }

  async function readDecision(id: string) {
    const [row] = await getDb()
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.id, id));
    return row!;
  }

  function historyOf(decisionId: string) {
    return getDb()
      .select()
      .from(schema.decisionHistory)
      .where(eq(schema.decisionHistory.decisionId, decisionId));
  }

  async function readRound(roundId: string) {
    const [row] = await getDb()
      .select()
      .from(schema.rounds)
      .where(eq(schema.rounds.id, roundId));
    return row!;
  }

  async function specCurrent(sessionId: string) {
    const [spec] = await getDb()
      .select()
      .from(schema.specs)
      .where(eq(schema.specs.sessionId, sessionId));
    return spec!.current;
  }

  /** A complete round on a working session, which only the lock can refuse. */
  async function aWorkingSessionWithACompleteRound() {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "d",
      answerKind: "own-answer",
      currentAnswer: "A",
      settledAt: "2026-09-01T00:00:00.000Z",
    });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d", draftAnswer: "B", draftAnswerKind: "own-answer" },
    ]);
    await setSession(session.id, {
      turnStatus: "working",
      turnStartedAt: new Date().toISOString(),
    });
    return { session, roundId };
  }

  it("row 1: settles a decision that had an answer, recording it and withdrawing the claims naming it", async () => {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "d",
      answerKind: "own-answer",
      currentAnswer: "A",
      settledAt: "2026-09-01T00:00:00.000Z",
    });
    await seedDecision(session.id, {
      id: "y",
      answerKind: "own-answer",
      currentAnswer: "Y's answer",
      settledAt: "2026-09-01T00:00:00.000Z",
      supersededById: "d",
      supersessionAnswer: "A",
      supersessionReason: "d answers it",
    });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d", draftAnswer: "B", draftAnswerKind: "own-answer" },
    ]);
    scriptInterviewer([nothingMore]);

    await submitRound.run({ id: roundId });

    expect(await readDecision("d")).toMatchObject({
      currentAnswer: "B",
      answerKind: "own-answer",
    });
    expect(await historyOf("d")).toMatchObject([
      { answer: "A", answerKind: "own-answer" },
    ]);
    expect(await readDecision("y")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
  });

  it("row 1b: settling a dispositioned decision drops its disposition target", async () => {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "q",
      answerKind: "dispositioned",
      currentAnswer: "not now",
      dispositionTarget: "out-of-scope",
      settledAt: "2026-09-01T00:00:00.000Z",
    });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "q", draftAnswer: "C", draftAnswerKind: "own-answer" },
    ]);
    scriptInterviewer([nothingMore]);

    await submitRound.run({ id: roundId });

    expect(await readDecision("q")).toMatchObject({
      currentAnswer: "C",
      answerKind: "own-answer",
      dispositionTarget: null,
    });
    expect(await historyOf("q")).toMatchObject([
      { answer: "not now", answerKind: "dispositioned" },
    ]);
  });

  it("row 2: records no history for a decision answered for the first time", async () => {
    const session = await aSession();
    await seedDecision(session.id, { id: "d" });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d", draftAnswer: "B", draftAnswerKind: "own-answer" },
    ]);
    scriptInterviewer([nothingMore]);

    await submitRound.run({ id: roundId });

    expect(await readDecision("d")).toMatchObject({
      currentAnswer: "B",
      answerKind: "own-answer",
    });
    expect(await historyOf("d")).toEqual([]);
  });

  it("row 3: leaves a steering move unsettled", async () => {
    const session = await aSession();
    await seedDecision(session.id, { id: "d" });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d", draftAnswer: "", draftAnswerKind: "unknown" },
    ]);
    scriptInterviewer([nothingMore]);

    await submitRound.run({ id: roundId });

    expect(await readDecision("d")).toMatchObject({
      answerKind: "unknown",
      settledAt: null,
    });
  });

  it("row 4: marks a done-proposed session's spec not current", async () => {
    const session = await aSession();
    await seedDecision(session.id, { id: "d" });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d", draftAnswer: "B", draftAnswerKind: "own-answer" },
    ]);
    await setSession(session.id, {
      state: "done-proposed",
      doneSummary: "Nothing left, we thought.",
    });
    await seedCurrentSpec(session.id);
    scriptInterviewer([nothingMore]);

    await submitRound.run({ id: roundId });

    expect(await specCurrent(session.id)).toBe(false);
  });

  it("row 5: refuses while a turn is working, changing nothing", async () => {
    const { roundId } = await aWorkingSessionWithACompleteRound();
    const before = await readDecision("d");

    const submitting = submitRound.run({ id: roundId });
    await expect(submitting).rejects.toThrow(LOCK_MESSAGE);
    await expect(submitting).rejects.toMatchObject({
      errorCode: "turn-in-progress",
      statusCode: 409,
    });

    expect(await readDecision("d")).toEqual(before);
    expect(await historyOf("d")).toEqual([]);
    expect(await readRound(roundId)).toMatchObject({
      submissionState: "open",
      submittedAt: null,
    });
  });

  it("row 6a: refuses a submitted round as submitted before checking the turn lock", async () => {
    const { roundId } = await aWorkingSessionWithACompleteRound();
    await getDb()
      .update(schema.rounds)
      .set({
        submissionState: "submitted",
        submittedAt: new Date().toISOString(),
      })
      .where(eq(schema.rounds.id, roundId));

    await expect(submitRound.run({ id: roundId })).rejects.toMatchObject({
      errorCode: "round_already_submitted",
      statusCode: 409,
    });
  });

  it("row 6b: refuses an incomplete round as incomplete before checking the turn lock", async () => {
    const { roundId } = await aWorkingSessionWithACompleteRound();
    await getDb()
      .update(schema.roundDecisions)
      .set({ draftAnswer: null, draftAnswerKind: null })
      .where(eq(schema.roundDecisions.roundId, roundId));

    await expect(submitRound.run({ id: roundId })).rejects.toMatchObject({
      errorCode: "round_incomplete",
      statusCode: 409,
    });
  });

  it("row 7: rolls the whole submission back when one card's answer fails", async () => {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "d1",
      answerKind: "own-answer",
      currentAnswer: "A",
      settledAt: "2026-09-01T00:00:00.000Z",
    });
    await seedDecision(session.id, { id: "d2" });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d1", draftAnswer: "B", draftAnswerKind: "own-answer" },
      { decisionId: "d2", draftAnswer: "C", draftAnswerKind: "own-answer" },
    ]);
    const before = [await readDecision("d1"), await readDecision("d2")];
    scriptInterviewer([nothingMore]);

    // Each settle makes three `decisions` updates: its own and two claim
    // withdrawals. The fourth is the second card's own.
    harness.failDecisionsUpdateAt = 4;
    await expect(submitRound.run({ id: roundId })).rejects.toThrow(
      "decisions update failed",
    );
    harness.failDecisionsUpdateAt = 0;

    expect([await readDecision("d1"), await readDecision("d2")]).toEqual(
      before,
    );
    expect(await historyOf("d1")).toEqual([]);
    expect(await historyOf("d2")).toEqual([]);
    expect(await readRound(roundId)).toMatchObject({
      submissionState: "open",
      submittedAt: null,
    });
  });

  it("runs every query of the submission through one transaction's handle", async () => {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "d1",
      answerKind: "own-answer",
      currentAnswer: "A",
      settledAt: "2026-09-01T00:00:00.000Z",
    });
    await seedDecision(session.id, { id: "d2" });
    const roundId = await seedOpenRound(session.id, [
      { decisionId: "d1", draftAnswer: "B", draftAnswerKind: "own-answer" },
      { decisionId: "d2", draftAnswer: "C", draftAnswerKind: "own-answer" },
    ]);
    await setSession(session.id, {
      state: "done-proposed",
      doneSummary: "Nothing left, we thought.",
    });
    scriptInterviewer([nothingMore]);

    harness.recording = true;
    await submitRound.run({ id: roundId });
    harness.recording = false;

    // The next round's transactions follow; the submission's holds its first write.
    expect(spanHolding(harness.log, "tx insert decisionHistory")).toEqual([
      // the first card, which had an answer
      "tx select",
      "tx insert decisionHistory",
      "tx update decisions",
      "tx update decisions",
      "tx update decisions",
      "tx update specs",
      // the second card, answered for the first time
      "tx select",
      "tx update decisions",
      "tx update decisions",
      "tx update decisions",
      "tx update specs",
      // the round itself
      "tx update rounds",
    ]);
  });
});

/**
 * Reopening a settled decision puts every decision under it in doubt. The
 * interviewer is not troubled with that until the reopened question has an
 * answer again, which happens on the way out of a round submission — and, when
 * the answer arrives outside a round, on the next request for one.
 */
describe("stale review", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const nothingMore = proposal();

  function review(
    ...verdicts: {
      key: string;
      verdict: "reconfirm" | "re-ask";
      reason?: string;
      title?: string;
      body?: string;
      /** Labels; each gets a derived rationale. */
      choices?: string[];
      recommendedChoice?: number | null;
      recommendedAnswer?: string;
    }[]
  ): ScriptedTurn {
    return {
      kind: "review-stale",
      result: {
        reviews: verdicts.map((verdict) => ({
          decisionKey: verdict.key,
          verdict: verdict.verdict,
          reason: verdict.reason ?? `What ${verdict.key} rests on moved.`,
          title: verdict.title ?? null,
          body: verdict.body ?? null,
          choices: withRationales(verdict.choices ?? []),
          recommendedChoice: verdict.recommendedChoice ?? null,
          recommendedAnswer: verdict.recommendedAnswer ?? null,
          giveUp:
            verdict.verdict === "re-ask"
              ? `Gives up: the other answers to ${verdict.key}.`
              : null,
        })),
      },
    };
  }

  /** Answers every card of the open round the same way, and submits it. */
  async function answerOpenRound(sessionId: string, answer: string) {
    const open = await getCurrentRound.run({ sessionId });
    for (const card of open.round?.decisions ?? []) {
      await saveDraftAnswer.run({
        decisionId: card.id,
        answerKind: "own-answer",
        answer,
      });
    }
    return submitRound.run({ id: open.round!.id });
  }

  /** shape -> storage -> sync, each asked and answered in its own round. */
  async function aSettledChain(...trailing: ScriptedTurn[]): Promise<{
    sessionId: string;
    interviewer: FakeInterviewer;
  }> {
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
    });
    const interviewer = scriptInterviewer([
      proposal({ key: "shape", title: "What shape?" }),
      proposal({
        key: "storage",
        title: "Where does the data live?",
        dependsOn: ["shape"],
      }),
      proposal({
        key: "sync",
        title: "How does it sync?",
        dependsOn: ["storage"],
      }),
      ...trailing,
    ]);

    await requestNextRound.run({ sessionId: session.id });
    await answerOpenRound(session.id, "A workspace");
    await answerOpenRound(session.id, "On disk");
    await answerOpenRound(session.id, "Poll");

    return { sessionId: session.id, interviewer };
  }

  type TreeDecisionView = Awaited<
    ReturnType<typeof getTree.run>
  >["decisions"][number];

  async function treeBy(
    sessionId: string,
  ): Promise<Record<string, TreeDecisionView | undefined>> {
    const tree = await getTree.run({ sessionId });
    return Object.fromEntries(
      tree.decisions.map((decision) => [decision.key, decision]),
    );
  }

  it("reviews what the reopened answer put in doubt before asking for a new round", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      review(
        { key: "storage", verdict: "reconfirm" },
        { key: "sync", verdict: "reconfirm" },
      ),
      nothingMore,
    );

    const reopened = (await treeBy(sessionId)).shape!;
    await reopenDecision.run({ decisionId: reopened.id });
    await answerOpenRound(sessionId, "A page, after all");

    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "propose-round",
      "propose-round",
      "propose-round",
      "propose-round",
      "review-stale",
      "propose-round",
    ]);
    expect(interviewer.requests[4]).toMatchObject({
      kind: "review-stale",
      reopenedDecisionKey: "shape",
      staleDecisionKeys: ["storage", "sync"],
      rejectionReason: null,
    });

    const tree = await treeBy(sessionId);
    expect([tree.shape?.state, tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "settled",
      "settled",
    ]);
    expect(tree.storage?.answer).toEqual({
      text: "On disk",
      kind: "own-answer",
    });
  });

  it("applies a mixed review: one reconfirmed, one re-asked with a new question", async () => {
    const { sessionId } = await aSettledChain(
      nothingMore,
      review(
        { key: "storage", verdict: "reconfirm", reason: "Disk either way." },
        {
          key: "sync",
          verdict: "re-ask",
          reason: "A page syncs differently.",
          title: "How does a page stay current?",
          body: "The old answer assumed a workspace.",
          choices: ["Poll", "Push"],
          recommendedChoice: 1,
          recommendedAnswer: "Push",
        },
      ),
      nothingMore,
    );

    const reopened = (await treeBy(sessionId)).shape!;
    await reopenDecision.run({ decisionId: reopened.id });
    const next = await answerOpenRound(sessionId, "A page, after all");

    const tree = await treeBy(sessionId);
    expect(tree.storage).toMatchObject({
      state: "settled",
      answer: { text: "On disk", kind: "own-answer" },
    });
    expect(tree.sync).toMatchObject({
      state: "frontier",
      answer: null,
      settledAt: null,
      questionTitle: "How does a page stay current?",
      questionBody: "The old answer assumed a workspace.",
      choices: withRationales(["Poll", "Push"]),
      recommendedChoice: 1,
      recommendedChoiceLabel: "Push",
      recommendedAnswer: "Push",
    });
    expect(
      tree.sync?.previousAnswers.map((entry) => [entry.text, entry.kind]),
    ).toEqual([["Poll", "own-answer"]]);
    expect(
      tree.storage?.previousAnswers.map((entry) => [entry.text, entry.kind]),
    ).toEqual([["On disk", "own-answer"]]);
    // The re-asked question rejoins the tree through the ordinary frontier
    // rule, so the next round asks it again.
    expect(next.round?.decisions.map((card) => card.key)).toEqual(["sync"]);

    // Why each verdict was reached is kept with the answer it superseded, and
    // reads back through the tree.
    const recorded = await getDb()
      .select()
      .from(schema.decisionHistory)
      .where(eq(schema.decisionHistory.decisionId, tree.sync!.id));
    expect(recorded[0]?.interviewerReason).toBe("A page syncs differently.");
    expect(tree.sync?.previousAnswers).toMatchObject([
      { text: "Poll", interviewerReason: "A page syncs differently." },
    ]);
    expect(tree.storage?.previousAnswers).toMatchObject([
      { text: "On disk", interviewerReason: "Disk either way." },
    ]);
  });

  it("leaves nothing stale once every dependent has been ruled on", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      review(
        { key: "storage", verdict: "reconfirm" },
        { key: "sync", verdict: "re-ask", title: "How does a page sync?" },
      ),
      nothingMore,
      nothingMore,
    );

    const reopened = (await treeBy(sessionId)).shape!;
    await reopenDecision.run({ decisionId: reopened.id });
    // The reopened answer, then the re-asked question the review handed back.
    await answerOpenRound(sessionId, "A page, after all");
    await answerOpenRound(sessionId, "It polls");

    const tree = await treeBy(sessionId);
    expect([tree.shape?.state, tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "settled",
      "settled",
    ]);
    // Reconfirming and re-asking is the whole of the debt: the reopen stamp
    // outlives the answer, but nothing is owed under it a second time.
    expect(tree.shape?.reopenedAt).toEqual(expect.stringMatching(/^\d{4}-/));
    expect(
      interviewer.requests.filter((request) => request.kind === "review-stale"),
    ).toHaveLength(1);
  });

  it("reviews again when the same decision is reopened a second time", async () => {
    const bothReconfirmed = review(
      { key: "storage", verdict: "reconfirm" },
      { key: "sync", verdict: "reconfirm" },
    );
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      bothReconfirmed,
      nothingMore,
      bothReconfirmed,
      nothingMore,
    );

    const shapeId = (await treeBy(sessionId)).shape!.id;

    await reopenDecision.run({ decisionId: shapeId });
    await answerOpenRound(sessionId, "A page, after all");
    expect([
      (await treeBy(sessionId)).storage?.state,
      (await treeBy(sessionId)).sync?.state,
    ]).toEqual(["settled", "settled"]);

    await reopenDecision.run({ decisionId: shapeId });
    expect([
      (await treeBy(sessionId)).storage?.state,
      (await treeBy(sessionId)).sync?.state,
    ]).toEqual(["stale", "stale"]);

    await answerOpenRound(sessionId, "A workspace again");

    const reviews = interviewer.requests.filter(
      (request) => request.kind === "review-stale",
    );
    expect(reviews).toHaveLength(2);
    expect(reviews[1]).toMatchObject({
      reopenedDecisionKey: "shape",
      staleDecisionKeys: ["storage", "sync"],
    });
    const tree = await treeBy(sessionId);
    expect([tree.shape?.state, tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "settled",
      "settled",
    ]);
  });

  it("never rules on a withdrawn decision, and looks straight through it to what it held up", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      review({ key: "sync", verdict: "reconfirm" }),
      nothingMore,
    );

    const before = await treeBy(sessionId);
    // A push back's response takes a decision out of the tree. sync still
    // hangs off it, and through it off shape.
    await getDb()
      .update(schema.decisions)
      .set({ withdrawnAt: new Date().toISOString() })
      .where(eq(schema.decisions.id, before.storage!.id));

    await reopenDecision.run({ decisionId: before.shape!.id });
    await answerOpenRound(sessionId, "A page, after all");

    const asked = interviewer.requests.find(
      (request) => request.kind === "review-stale",
    );
    expect(asked).toMatchObject({
      reopenedDecisionKey: "shape",
      staleDecisionKeys: ["sync"],
    });
    // A withdrawn decision has left the tree, so the interviewer is not shown
    // it either.
    expect(asked?.context.decisions.map((decision) => decision.key)).toEqual([
      "shape",
      "sync",
    ]);

    const tree = await treeBy(sessionId);
    expect([tree.shape?.state, tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "withdrawn",
      "settled",
    ]);
  });

  it("reviews around a decision the user added that is still awaiting placement", async () => {
    const { sessionId, interviewer } = await aSettledChain(nothingMore);
    const added = await addDecision.run({
      sessionId,
      title: "Should we support offline mode?",
      body: "Came to me in the shower.",
    });

    interviewer.push(
      review(
        { key: "storage", verdict: "reconfirm" },
        { key: "sync", verdict: "reconfirm" },
      ),
      {
        kind: "propose-round",
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [
            {
              key: added.key as string,
              title: added.questionTitle,
              body: added.questionBody,
              choices: [],
              recommendedChoice: null,
              recommendedAnswer: "Not for the first version.",
              dependsOn: [],
              ask: true,
              giveUp: "Gives up: offline use in the first version.",
            },
          ],
          done: null,
        },
      },
    );

    await reopenDecision.run({
      decisionId: (await treeBy(sessionId)).shape!.id,
    });
    const next = await answerOpenRound(sessionId, "A page, after all");

    const asked = interviewer.requests.find(
      (request) => request.kind === "review-stale",
    );
    expect(asked).toMatchObject({ staleDecisionKeys: ["storage", "sync"] });
    // Unplaced, so it has no dependencies to show: the interviewer meets it
    // through `userAddedDecisions` on the proposal instead.
    expect(asked?.context.decisions.map((decision) => decision.key)).toEqual([
      "shape",
      "storage",
      "sync",
    ]);
    expect(interviewer.requests[interviewer.requests.length - 1]).toMatchObject(
      {
        kind: "propose-round",
        userAddedDecisions: [{ key: added.key }],
      },
    );

    const tree = await treeBy(sessionId);
    expect([tree.shape?.state, tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "settled",
      "settled",
    ]);
    expect(next.round?.decisions.map((card) => card.key)).toEqual([added.key]);
  });

  it("holds the review until a reopened decision has a real answer, wherever that answer comes from", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      nothingMore,
    );
    const shapeId = (await treeBy(sessionId)).shape!.id;

    await reopenDecision.run({ decisionId: shapeId });
    const open = await getCurrentRound.run({ sessionId });
    await saveDraftAnswer.run({ decisionId: shapeId, answerKind: "unknown" });
    await submitRound.run({ id: open.round!.id });

    // A steering move leaves the question open, so there is still nothing for
    // the interviewer to judge the dependents against.
    expect(
      interviewer.requests.filter((request) => request.kind === "review-stale"),
    ).toEqual([]);
    expect(
      Object.entries(await treeBy(sessionId)).map(([key, decision]) => [
        key,
        decision?.state,
      ]),
    ).toEqual([
      ["shape", "frontier"],
      ["storage", "stale"],
      ["sync", "stale"],
    ]);

    // The real answer arrives outside a round. `answer-decision` never calls
    // the interviewer, so the review cannot run here.
    const before = interviewer.requests.length;
    await answerDecision.run({
      decisionId: shapeId,
      answer: "A page, after all",
    });
    expect(interviewer.requests).toHaveLength(before);
    expect((await treeBy(sessionId)).storage?.state).toBe("stale");

    // Asking for the next round is what settles the debt.
    interviewer.push(
      review(
        { key: "storage", verdict: "reconfirm" },
        { key: "sync", verdict: "reconfirm" },
      ),
      nothingMore,
    );
    await requestNextRound.run({ sessionId });

    const tree = await treeBy(sessionId);
    expect([tree.shape?.state, tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "settled",
      "settled",
    ]);
    expect(
      interviewer.requests.filter((request) => request.kind === "review-stale"),
    ).toHaveLength(1);
  });

  it("leaves stale decisions alone while the reopened one is still unanswered", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      proposal({ key: "tone", title: "How blunt?" }),
      nothingMore,
    );

    // Reopened but not yet answered: the round being submitted is about
    // something else entirely.
    const shape = (await treeBy(sessionId)).shape!;
    await getDb()
      .update(schema.decisions)
      .set({
        currentAnswer: null,
        answerKind: null,
        settledAt: null,
        reopenedAt: new Date(Date.now() + 1000).toISOString(),
      })
      .where(eq(schema.decisions.id, shape.id));

    await answerOpenRound(sessionId, "Blunt");

    expect(
      interviewer.requests.filter((request) => request.kind === "review-stale"),
    ).toEqual([]);
    const tree = await treeBy(sessionId);
    expect([tree.storage?.state, tree.sync?.state]).toEqual(["stale", "stale"]);
  });

  it("sends an incomplete review back with the reason and applies the corrected one", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      review({ key: "storage", verdict: "reconfirm" }),
      review(
        { key: "storage", verdict: "reconfirm" },
        { key: "sync", verdict: "reconfirm" },
      ),
      nothingMore,
    );

    const reopened = (await treeBy(sessionId)).shape!;
    await reopenDecision.run({ decisionId: reopened.id });
    await answerOpenRound(sessionId, "A page, after all");

    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "propose-round",
      "propose-round",
      "propose-round",
      "propose-round",
      "review-stale",
      "review-stale",
      "propose-round",
    ]);
    expect(interviewer.requests[5]).toMatchObject({
      rejectionReason: expect.stringContaining(
        'Decision "sync" is stale and was not ruled on',
      ),
    });
    const tree = await treeBy(sessionId);
    expect([tree.storage?.state, tree.sync?.state]).toEqual([
      "settled",
      "settled",
    ]);
  });

  it("sends back a re-ask whose recommendedChoice is not one of its own choices", async () => {
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      review(
        { key: "storage", verdict: "reconfirm" },
        {
          key: "sync",
          verdict: "re-ask",
          title: "How does a page stay current?",
          choices: ["Poll", "Push"],
          recommendedChoice: 4,
        },
      ),
      review(
        { key: "storage", verdict: "reconfirm" },
        {
          key: "sync",
          verdict: "re-ask",
          title: "How does a page stay current?",
          choices: ["Poll", "Push"],
          recommendedChoice: 1,
          recommendedAnswer: "Push, so a stale page cannot linger.",
        },
      ),
      nothingMore,
    );

    const reopened = (await treeBy(sessionId)).shape!;
    await reopenDecision.run({ decisionId: reopened.id });
    await answerOpenRound(sessionId, "A page, after all");

    expect(interviewer.requests[5]).toMatchObject({
      rejectionReason: expect.stringContaining(
        "`recommendedChoice` to 4, which is not one of its 2 choices",
      ),
    });
    expect((await treeBy(sessionId)).sync).toMatchObject({
      questionTitle: "How does a page stay current?",
      choices: withRationales(["Poll", "Push"]),
      recommendedChoice: 1,
      recommendedChoiceLabel: "Push",
    });
  });

  it("gives up after two retries, changes nothing, and records the failed turn", async () => {
    const overComplete = review(
      { key: "storage", verdict: "reconfirm" },
      { key: "sync", verdict: "reconfirm" },
      { key: "shape", verdict: "re-ask" },
    );
    const { sessionId, interviewer } = await aSettledChain(
      nothingMore,
      overComplete,
      overComplete,
      overComplete,
    );

    const reopened = (await treeBy(sessionId)).shape!;
    await reopenDecision.run({ decisionId: reopened.id });

    await expect(
      answerOpenRound(sessionId, "A page, after all"),
    ).rejects.toThrow(/reviewed the stale decisions wrongly 3 times/);

    expect(
      interviewer.requests.filter((request) => request.kind === "review-stale"),
    ).toHaveLength(3);
    expect(interviewer.requests[4]).toMatchObject({
      rejectionReason: null,
    });
    expect(interviewer.requests[5]).toMatchObject({
      rejectionReason: expect.stringContaining(
        'Decision "shape" was ruled on but is not one of the stale decisions',
      ),
    });
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "failed",
      turnErrorCode: "invalid-review",
    });

    const tree = await treeBy(sessionId);
    expect(tree.storage).toMatchObject({
      state: "stale",
      answer: { text: "On disk", kind: "own-answer" },
      previousAnswers: [],
    });
    expect(tree.sync).toMatchObject({ state: "stale", previousAnswers: [] });
  });

  describe("turn records", () => {
    it("records a clean review as one successful attempt, on the session's model, linked to the session", async () => {
      const { sessionId } = await aSettledChain(
        nothingMore,
        review(
          { key: "storage", verdict: "reconfirm" },
          { key: "sync", verdict: "reconfirm" },
        ),
        nothingMore,
      );
      const session = await getSession.run({ id: sessionId });

      const reopened = (await treeBy(sessionId)).shape!;
      await reopenDecision.run({ decisionId: reopened.id });
      await answerOpenRound(sessionId, "A page, after all");

      const latest = await findLatestTurn({
        sessionId,
        turnKind: "review-stale",
      });
      expect(latest).not.toBeNull();
      const turn = await getTurn.run({ turnId: latest!.id });
      expect(turn).toMatchObject({
        sessionId,
        turnKind: "review-stale",
        model: session.model,
        outcome: "succeeded",
      });
      expect(turn.runs).toHaveLength(1);
      expect(turn.runs[0]!.attempts).toEqual([
        expect.objectContaining({ attemptNumber: 1, kind: "success" }),
      ]);
      expect((await getSession.run({ id: sessionId })).staleReviewTurnId).toBe(
        turn.id,
      );
    });

    it("stops on a rate limit with its own kind and keeps the record", async () => {
      const { sessionId } = await aSettledChain(
        nothingMore,
        rateLimitedTurn("review-stale", "The subscription pool is spent."),
      );

      const reopened = (await treeBy(sessionId)).shape!;
      await reopenDecision.run({ decisionId: reopened.id });

      await expect(
        answerOpenRound(sessionId, "A page, after all"),
      ).rejects.toThrow("The subscription pool is spent.");

      const latest = await findLatestTurn({
        sessionId,
        turnKind: "review-stale",
      });
      expect(latest).not.toBeNull();
      expect(latest!.outcome).toBe("rate-limited");
      expect(latest!.runs[0]!.attempts).toEqual([
        expect.objectContaining({
          kind: "rate-limit",
          reason: "The subscription pool is spent.",
        }),
      ]);
      expect(
        (await getSession.run({ id: sessionId })).staleReviewTurnId,
      ).toBeNull();
    });
  });
});

describe("list-rounds", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("throws for a session id that does not exist", async () => {
    await expect(listRounds.run({ sessionId: "missing" })).rejects.toThrow(
      "Session not found: missing",
    );
  });

  it("is empty before the interview starts", async () => {
    const session = await aSession();

    expect(await listRounds.run({ sessionId: session.id })).toEqual({
      sessionId: session.id,
      rounds: [],
    });
  });

  it("keeps every round in order with the answer each card was given", async () => {
    const { session, round } = await aSessionMidRound(
      proposal({ key: "shape", title: "What shape?" }),
      proposal({
        key: "storage",
        title: "Where does the data live?",
        dependsOn: ["shape"],
      }),
    );

    await saveDraftAnswer.run({
      decisionId: round.decisions[0]!.id,
      answerKind: "own-answer",
      answer: "A workspace beside the tree",
    });
    await submitRound.run({ id: round.id });

    const history = await listRounds.run({ sessionId: session.id });

    expect(history.rounds).toHaveLength(2);
    expect(history.rounds[0]).toMatchObject({
      submissionState: "submitted",
      decisions: [
        {
          key: "shape",
          questionTitle: "What shape?",
          answeredInRound: {
            answer: "A workspace beside the tree",
            answerKind: "own-answer",
          },
        },
      ],
    });
    expect(history.rounds[0]?.submittedAt).toEqual(
      expect.stringMatching(/^\d{4}-/),
    );
    expect(history.rounds[1]).toMatchObject({
      submissionState: "open",
      submittedAt: null,
      decisions: [{ key: "storage", answeredInRound: null }],
    });
  });
});

describe("submit-round records an accepted Leave-it choice as a builder's call", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("B9: the decision is a builder's call, and synthesis reads it as one", async () => {
    const { session, round } = await aSessionMidRound(
      proposal({
        key: "database",
        title: "Which database?",
        recommendedAnswer: "The builder knows which database engine fits.",
        choices: ["Use Postgres", LEAVE_IT_TO_THE_BUILDER],
        recommendedChoice: 1,
      }),
      proposal({ key: "tone", title: "How blunt?", dependsOn: ["database"] }),
    );
    const card = round.decisions[0]!;

    await saveDraftAnswer.run({
      decisionId: card.id,
      answerKind: "accepted-recommendation",
    });
    await submitRound.run({ id: round.id });

    const rows = await getDb()
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.sessionId, session.id));
    const stored = rows.find((row) => row.id === card.id)!;
    expect(stored).toMatchObject({
      answerKind: "dispositioned",
      dispositionTarget: "builders-call",
      currentAnswer: "The builder knows which database engine fits.",
    });
    expect(stored.settledAt).not.toBeNull();

    const snapshots = await decisionSnapshots(rows);
    expect(
      snapshots.find((snapshot) => snapshot.key === "database")?.answer,
    ).toMatchObject({
      kind: "builders-call",
    });
  });
});

describe("submit-round waits for an open exploration", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** A round of two cards with a draft on each of `answered`, and `storage`'s exploration open. */
  async function aRoundBeingExplored(
    turns: ScriptedTurn[] = [],
    answered: ("storage" | "tone")[] = ["storage", "tone"],
  ) {
    const cards = await twoCardRound(...turns);
    for (const key of answered) {
      await saveDraftAnswer.run({
        decisionId: cards[key],
        answerKind: "own-answer",
        answer: "Mine",
      });
    }
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "open",
      messages: [["interviewer", "Compared."]],
    });
    return cards;
  }

  const refusal = [
    "exploration-open",
    409,
    `Finish exploring "${STORAGE_TITLE}" before submitting the round.`,
  ] as const;

  it("C2: refuses with every card answered, changing nothing", async () => {
    const { roundId, interviewer } = await aRoundBeingExplored();
    await expectRefusal(
      () => submitRound.run({ id: roundId }),
      interviewer,
      ...refusal,
    );
  });

  it("C3: names the unanswered cards first", async () => {
    const { roundId, interviewer } = await aRoundBeingExplored([], ["storage"]);
    await expectRefusal(
      () => submitRound.run({ id: roundId }),
      interviewer,
      "round_incomplete",
      409,
      "Answer every card before submitting the round. Still open: How blunt?.",
    );
  });

  it("C4: names the exploration rather than the reply it is waiting for", async () => {
    const { sessionId, roundId, interviewer } = await aRoundBeingExplored();
    await setSession(sessionId, WORKING);
    await expectRefusal(
      () => submitRound.run({ id: roundId }),
      interviewer,
      ...refusal,
    );
  });

  async function expectSubmitted(sessionId: string, roundId: string) {
    await submitRound.run({ id: roundId });
    const { rounds } = await listRounds.run({ sessionId });
    expect(
      rounds.map(({ id, submissionState }) => ({ id, submissionState })),
    ).toEqual([{ id: roundId, submissionState: "submitted" }]);
  }

  it("C5: submits once the exploration is finished with its summary", async () => {
    const { sessionId, roundId, storage } = await aRoundBeingExplored([
      { kind: "explore-summary", result: explorationSummary() },
      nothingMore,
    ]);
    await finishExploration.run({ decisionId: storage, withoutSummary: false });
    await expectSubmitted(sessionId, roundId);
  });

  it("C5: submits once the exploration is ended without one", async () => {
    const { sessionId, roundId, storage } = await aRoundBeingExplored([
      rateLimitedTurn("explore-summary"),
      nothingMore,
    ]);
    await expectFailure(
      finishExploration.run({ decisionId: storage, withoutSummary: false }),
      ...RATE_LIMITED,
    );
    await finishExploration.run({ decisionId: storage, withoutSummary: true });
    await expectSubmitted(sessionId, roundId);
  });

  it("C7: submits while another session has an exploration open", async () => {
    const other = await twoCardRound();
    await seedExploration({
      ...other,
      decisionId: other.storage,
      state: "open",
    });
    const { sessionId, roundId, storage, tone } =
      await twoCardRound(nothingMore);
    for (const decisionId of [storage, tone]) {
      await saveDraftAnswer.run({ decisionId, answerKind: "deferred" });
    }
    scriptInterviewer([nothingMore, nothingMore]);

    await submitRound.run({ id: roundId });

    const { rounds } = await listRounds.run({ sessionId });
    expect(rounds[0]).toMatchObject({
      id: roundId,
      submissionState: "submitted",
    });
  });
});
