import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it, vi } from "vitest";

import createSession from "../actions/create-session.js";
import getCurrentRound from "../actions/get-current-round.js";
import getSession from "../actions/get-session.js";
import getTree from "../actions/get-tree.js";
import getTurn from "../actions/get-turn.js";
import reopenDecision from "../actions/reopen-decision.js";
import saveDraftAnswer from "../actions/save-draft-answer.js";
import submitRound from "../actions/submit-round.js";
import {
  DEFAULT_TECHNICAL_LEVEL,
  LOCAL_OWNER_ID,
} from "../shared/session-constants.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import {
  resetInterviewer,
  scriptInterviewer,
  type ReviewStaleResult,
  type ScriptedTurn,
} from "./interviewer/index.js";
import { setTechnicalLevel } from "./owner-profiles.js";
import { runDueStaleReviews } from "./stale-review.js";
import { findLatestTurn } from "./turn-records.js";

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

vi.mock("./db/index.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("./db/index.js")>();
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

const DEFERRAL = "It waits on how long data is kept.";

async function insertDecision(
  sessionId: string,
  overrides: Partial<typeof schema.decisions.$inferInsert> & {
    id: string;
    key: string;
    questionTitle: string;
  },
) {
  const now = new Date().toISOString();
  await getDb()
    .insert(schema.decisions)
    .values({
      sessionId,
      questionBody: "",
      offeredChoicesJson: "[]",
      dependsOnJson: "[]",
      introducedBy: "interviewer",
      createdAt: now,
      updatedAt: now,
      ...overrides,
    });
}

function readDecision(id: string) {
  return getDb()
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, id))
    .limit(1)
    .then((rows) => rows[0]);
}

const nothingMore: ScriptedTurn = {
  kind: "propose-round",
  result: {
    proposedDecisions: [],
    pushBackResponses: [],
    userDecisionPlacements: [],
    done: null,
  },
};

/**
 * shape, storage hanging off it, and backup: a settled own answer carrying
 * both a pending replacement naming storage and a pending deferral of its own.
 * storage carries a pending deferral too.
 */
async function aChainWithPendingProposals() {
  const session = await createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
  });
  await insertDecision(session.id, {
    id: "d-shape",
    key: "shape",
    questionTitle: "What shape should this take?",
    answerKind: "own-answer",
    currentAnswer: "A workspace",
    settledAt: "2026-09-01T00:00:01.000Z",
  });
  await insertDecision(session.id, {
    id: "d-storage",
    key: "storage",
    questionTitle: "Where does the data live?",
    answerKind: "own-answer",
    currentAnswer: "On disk",
    dependsOnJson: JSON.stringify(["d-shape"]),
    settledAt: "2026-09-01T00:00:02.000Z",
    deferralReason: DEFERRAL,
  });
  await insertDecision(session.id, {
    id: "d-backup",
    key: "backup",
    questionTitle: "Is it backed up?",
    answerKind: "own-answer",
    currentAnswer: "Decide once retention is known",
    settledAt: "2026-09-01T00:00:00.000Z",
    supersededById: "d-storage",
    supersessionReason: "Storage changes how backups work.",
    deferralReason: DEFERRAL,
  });
  return session;
}

type StorageReview = ReviewStaleResult["reviews"][number];

/**
 * Reopens shape and answers it again, running the stale review that re-asks
 * storage. Each attempt is one `review-stale` result, each of its reviews a
 * re-ask of storage unless overridden. Returns, beside the interviewer, what
 * the round's submission failed with (a failed review fails it), or null.
 */
async function reopenShapeAndReAskStorage(
  sessionId: string,
  attempts: Partial<StorageReview>[][],
) {
  const interviewer = scriptInterviewer([
    ...attempts.map(
      (reviews): ScriptedTurn => ({
        kind: "review-stale",
        result: {
          reviews: reviews.map((review) => ({
            decisionKey: "storage",
            verdict: "re-ask" as const,
            reason: "A page stores differently.",
            title: "Where does a page keep its data?",
            body: null,
            choices: [],
            recommendedChoice: null,
            recommendedAnswer: null,
            ...review,
          })),
        },
      }),
    ),
    nothingMore,
  ]);
  await reopenDecision.run({ decisionId: "d-shape" });
  const open = await getCurrentRound.run({ sessionId });
  await saveDraftAnswer.run({
    decisionId: "d-shape",
    answerKind: "own-answer",
    answer: "A page, after all",
  });
  const error = await Promise.resolve(
    submitRound.run({ id: open.round!.id }),
  ).then(
    () => null,
    (failure: Error) => failure,
  );
  return { interviewer, error };
}

describe("a stale review that re-asks a decision", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("clears the re-asked decision's own pending deferral", async () => {
    const session = await aChainWithPendingProposals();

    await reopenShapeAndReAskStorage(session.id, [[{}]]);

    expect(await readDecision("d-storage")).toMatchObject({
      answerKind: null,
      deferralReason: null,
    });
  });

  it("withdraws another decision's supersession that names it, and leaves that decision's own deferral pending", async () => {
    const session = await aChainWithPendingProposals();

    await reopenShapeAndReAskStorage(session.id, [[{}]]);

    expect(await readDecision("d-backup")).toMatchObject({
      answerKind: "own-answer",
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
      deferralReason: DEFERRAL,
    });
  });

  it("A5: words the re-ask to the owner's level, with no depth", async () => {
    const session = await aChainWithPendingProposals();
    await setTechnicalLevel(LOCAL_OWNER_ID, "technical-not-building");

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [{}],
    ]);

    const review = interviewer.requests.find(
      (request) => request.kind === "review-stale",
    );
    expect(review).toBeDefined();
    expect(review!.context.technicalLevel).toBe("technical-not-building");
    expect(review!.context.depth).toBeUndefined();
  });

  it("A5: sends the default level when the owner's level is null", async () => {
    const session = await aChainWithPendingProposals();
    await setTechnicalLevel(LOCAL_OWNER_ID, null);

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [{}],
    ]);

    const review = interviewer.requests.find(
      (request) => request.kind === "review-stale",
    );
    expect(review!.context.technicalLevel).toBe(DEFAULT_TECHNICAL_LEVEL);
    expect(DEFAULT_TECHNICAL_LEVEL).toBe("not-technical");
  });

  it("A5: reads the level of the session's own owner", async () => {
    const session = await aChainWithPendingProposals();
    await getDb()
      .update(schema.sessions)
      .set({ ownerId: "u-ana" })
      .where(eq(schema.sessions.id, session.id));
    await setTechnicalLevel("u-ana", "technical-not-building");
    await setTechnicalLevel(LOCAL_OWNER_ID, "builder");

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [{}],
    ]);

    const review = interviewer.requests.find(
      (request) => request.kind === "review-stale",
    );
    expect(review!.context.technicalLevel).toBe("technical-not-building");
  });

  const ROW_1 = {
    giveUp: "Gives up: one more line per card.",
    ownerCostly: true,
    closeCall: false,
    pureTaste: false,
    levelReason: "High stakes, clear answer.",
  };

  /** The chain, with storage carrying row 1's give-up line and judgments. */
  async function aChainWithJudgedStorage() {
    const session = await aChainWithPendingProposals();
    await getDb()
      .update(schema.decisions)
      .set(ROW_1)
      .where(eq(schema.decisions.id, "d-storage"));
    return session;
  }

  async function storedJudgments(id: string) {
    const row = await readDecision(id);
    return {
      giveUp: row?.giveUp,
      ownerCostly: row?.ownerCostly,
      closeCall: row?.closeCall,
      pureTaste: row?.pureTaste,
      levelReason: row?.levelReason,
    };
  }

  it("row 11: a re-ask stores the review's judgments, trimmed, a blank reason as null", async () => {
    const session = await aChainWithJudgedStorage();

    await reopenShapeAndReAskStorage(session.id, [
      [
        {
          giveUp: " Gives up: nothing new. ",
          ownerCostly: false,
          closeCall: false,
          pureTaste: true,
          levelReason: "   ",
        },
      ],
    ]);

    expect(await storedJudgments("d-storage")).toEqual({
      giveUp: "Gives up: nothing new.",
      ownerCostly: false,
      closeCall: false,
      pureTaste: true,
      levelReason: null,
    });
    const tree = await getTree.run({ sessionId: session.id });
    const storage = tree.decisions.find((d) => d.key === "storage");
    expect({
      attentionLevel: storage?.attentionLevel,
      levelReason: storage?.levelReason,
    }).toEqual({ attentionLevel: "your-taste", levelReason: null });
  });

  it("row 12: a re-ask with no judgments clears the old ones", async () => {
    const session = await aChainWithJudgedStorage();

    await reopenShapeAndReAskStorage(session.id, [
      [
        {
          giveUp: null,
          ownerCostly: null,
          closeCall: null,
          pureTaste: null,
          levelReason: null,
        },
      ],
    ]);

    expect(await storedJudgments("d-storage")).toEqual({
      giveUp: null,
      ownerCostly: null,
      closeCall: null,
      pureTaste: null,
      levelReason: null,
    });
  });

  it("row 13: a reconfirm leaves the judgments untouched", async () => {
    const session = await aChainWithJudgedStorage();

    await reopenShapeAndReAskStorage(session.id, [
      [
        {
          verdict: "reconfirm",
          reason: "Still holds.",
          title: null,
          giveUp: "Gives up: something else.",
          ownerCostly: false,
          closeCall: true,
          pureTaste: true,
          levelReason: "Another reason.",
        },
      ],
    ]);

    expect(await storedJudgments("d-storage")).toEqual(ROW_1);
  });
});

describe("a stale re-ask without a give-up line", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const R = (key: string) =>
    `Decision "${key}" has a recommendation but no \`giveUp\`. Say what the recommended choice gives up against the best alternative, or say plainly that it gives up nothing because it beats every alternative on every count.`;
  const NOT_STALE = (key: string) =>
    `Decision "${key}" was ruled on but is not one of the stale decisions in this review. Rule only on the ones listed.`;
  const DISK_OR_CLOUD = [
    { label: "Disk", rationale: "Simple, one machine." },
    { label: "Cloud", rationale: "Shared, and costs an account." },
  ];
  /** Row 15's re-ask: a recommended choice and its reasoning. */
  const onDisk = (giveUp: string | null): Partial<StorageReview> => ({
    choices: DISK_OR_CLOUD,
    recommendedChoice: 0,
    recommendedAnswer: "On disk.",
    giveUp,
  });
  const allNull = {
    title: null,
    body: null,
    choices: [],
    recommendedChoice: null,
    recommendedAnswer: null,
    giveUp: null,
    ownerCostly: null,
    closeCall: null,
    pureTaste: null,
    levelReason: null,
  };

  function reviewRequests(interviewer: { requests: { kind: string }[] }) {
    return interviewer.requests.filter(
      (request) => request.kind === "review-stale",
    );
  }

  function reasonOf(request: unknown) {
    return (request as { rejectionReason: string | null }).rejectionReason;
  }

  async function seedStorage(
    values: Partial<typeof schema.decisions.$inferInsert>,
  ) {
    await getDb()
      .update(schema.decisions)
      .set(values)
      .where(eq(schema.decisions.id, "d-storage"));
  }

  /** Another settled dependent of shape, beside storage. */
  async function aDependent(
    sessionId: string,
    key: string,
    values: Partial<typeof schema.decisions.$inferInsert> = {},
  ) {
    await insertDecision(sessionId, {
      ...values,
      id: `d-${key}`,
      key,
      questionTitle: `What about ${key}?`,
      answerKind: "own-answer",
      currentAnswer: `The ${key} answer`,
      dependsOnJson: JSON.stringify(["d-shape"]),
      settledAt: "2026-09-01T00:00:03.000Z",
    });
  }

  async function storedGiveUp(id: string) {
    const row = await readDecision(id);
    return { giveUp: row?.giveUp, costNotStated: row?.costNotStated };
  }

  async function reviewAttempts(sessionId: string) {
    const latest = await findLatestTurn({
      sessionId,
      turnKind: "review-stale",
    });
    const turn = await getTurn.run({ turnId: latest!.id });
    return turn.runs[0]!.attempts;
  }

  it("row 15: a re-ask with no line is sent back, and the corrected one is stored", async () => {
    const session = await aChainWithPendingProposals();

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [onDisk(null)],
      [onDisk("Gives up: sync across machines.")],
    ]);

    const requests = reviewRequests(interviewer);
    expect(requests).toHaveLength(2);
    expect(reasonOf(requests[1])).toBe(R("storage"));
    expect(await storedGiveUp("d-storage")).toEqual({
      giveUp: "Gives up: sync across machines.",
      costNotStated: false,
    });
  });

  it("row 15, the attempt log: a corrected give-up line leaves no note", async () => {
    const session = await aChainWithPendingProposals();

    await reopenShapeAndReAskStorage(session.id, [
      [onDisk(null)],
      [onDisk("Gives up: sync across machines.")],
    ]);

    const attempts = await reviewAttempts(session.id);
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      "tree-rule-refusal",
      "success",
    ]);
    expect(attempts[0]!.reason).toBe(R("storage"));
    expect(attempts[1]!.reason).toBeNull();
  });

  it("row 15b: a recommended choice with blank text still needs the line", async () => {
    const session = await aChainWithPendingProposals();
    const choiceOnly = (giveUp: string | null) => ({
      ...onDisk(giveUp),
      recommendedAnswer: "",
    });

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [choiceOnly(null)],
      [choiceOnly("Gives up: sync across machines.")],
    ]);

    const requests = reviewRequests(interviewer);
    expect(requests).toHaveLength(2);
    expect(reasonOf(requests[1])).toBe(R("storage"));
    expect(await storedGiveUp("d-storage")).toEqual({
      giveUp: "Gives up: sync across machines.",
      costNotStated: false,
    });
  });

  it("row 16: the last attempt applies the re-ask, marked, and the turn goes on", async () => {
    const session = await aChainWithPendingProposals();

    const { interviewer, error } = await reopenShapeAndReAskStorage(
      session.id,
      [[onDisk(null)], [onDisk(null)], [onDisk(null)]],
    );

    expect(error).toBeNull();
    const requests = reviewRequests(interviewer);
    expect(requests).toHaveLength(3);
    expect([reasonOf(requests[1]), reasonOf(requests[2])]).toEqual([
      R("storage"),
      R("storage"),
    ]);
    expect(await readDecision("d-storage")).toMatchObject({
      answerKind: null,
      questionTitle: "Where does a page keep its data?",
    });
    expect(await storedGiveUp("d-storage")).toEqual({
      giveUp: null,
      costNotStated: true,
    });
    expect((await getSession.run({ id: session.id })).turnErrorCode).toBeNull();
    const kinds = interviewer.requests.map((request) => request.kind);
    expect(kinds.slice(kinds.lastIndexOf("review-stale") + 1)).toContain(
      "propose-round",
    );
    const attempts = await reviewAttempts(session.id);
    expect(attempts[2]!.kind).toBe("success");
    expect(attempts[2]!.reason).toBe(
      'Accepted after the last retry, with no give-up line on "storage".',
    );
  });

  it("row 17: a re-ask with its line clears an earlier mark", async () => {
    const session = await aChainWithPendingProposals();
    await seedStorage({ costNotStated: true });

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [onDisk("Gives up: sync across machines.")],
      [onDisk("Gives up: a fallback attempt.")],
    ]);

    expect(reviewRequests(interviewer)).toHaveLength(1);
    expect(await storedGiveUp("d-storage")).toEqual({
      giveUp: "Gives up: sync across machines.",
      costNotStated: false,
    });
  });

  it("row 18: a re-ask that keeps the stored recommendation still needs the line", async () => {
    const session = await aChainWithPendingProposals();
    await seedStorage({ recommendedAnswer: "In memory." });

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [{ giveUp: null }],
      [{ giveUp: "Gives up: survival across a reload." }],
    ]);

    const requests = reviewRequests(interviewer);
    expect(requests).toHaveLength(2);
    expect(reasonOf(requests[1])).toBe(R("storage"));
    expect(await storedGiveUp("d-storage")).toEqual({
      giveUp: "Gives up: survival across a reload.",
      costNotStated: false,
    });
  });

  it("row 18b: a kept recommendation let through on the last attempt is stored marked", async () => {
    const session = await aChainWithPendingProposals();
    await seedStorage({ recommendedAnswer: "In memory." });

    await reopenShapeAndReAskStorage(session.id, [
      [{ giveUp: null }],
      [{ giveUp: null }],
      [{ giveUp: null }],
    ]);

    const row = await readDecision("d-storage");
    expect({
      recommendedAnswer: row?.recommendedAnswer,
      giveUp: row?.giveUp,
      costNotStated: row?.costNotStated,
    }).toEqual({
      recommendedAnswer: "In memory.",
      giveUp: null,
      costNotStated: true,
    });
  });

  it("row 18c: an empty recommendation replaces the stored one, so no line is needed", async () => {
    const session = await aChainWithPendingProposals();
    await seedStorage({ recommendedAnswer: "In memory." });

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [{ recommendedAnswer: "", giveUp: null }],
      [{ recommendedAnswer: "", giveUp: "Gives up: a fallback attempt." }],
    ]);

    expect(reviewRequests(interviewer)).toHaveLength(1);
    expect(await storedGiveUp("d-storage")).toEqual({
      giveUp: null,
      costNotStated: false,
    });
  });

  it("row 18d: reasons and the note follow the reviews' order", async () => {
    const session = await aChainWithPendingProposals();
    await aDependent(session.id, "sync");
    const both = (): Partial<StorageReview>[] => [
      {
        ...onDisk(null),
        decisionKey: "sync",
        title: "How does a page stay current?",
      },
      onDisk(null),
    ];

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      both(),
      both(),
      both(),
    ]);

    const requests = reviewRequests(interviewer);
    expect(requests).toHaveLength(3);
    expect(reasonOf(requests[1])).toBe(`${R("sync")} ${R("storage")}`);
    const attempts = await reviewAttempts(session.id);
    expect(attempts[2]!.reason).toBe(
      'Accepted after the last retry, with no give-up line on "sync", "storage".',
    );
    expect([
      await storedGiveUp("d-sync"),
      await storedGiveUp("d-storage"),
    ]).toEqual([
      { giveUp: null, costNotStated: true },
      { giveUp: null, costNotStated: true },
    ]);
  });

  it("row 19: a reconfirm is never held to the rule, and writes no mark", async () => {
    const session = await aChainWithPendingProposals();
    await seedStorage({ costNotStated: false });
    const reconfirm: Partial<StorageReview> = {
      ...allNull,
      verdict: "reconfirm",
      reason: "Still holds.",
      recommendedAnswer: "Still on disk.",
    };

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [reconfirm],
      [{ ...reconfirm, reason: "A fallback attempt." }],
    ]);

    expect(reviewRequests(interviewer)).toHaveLength(1);
    const row = await readDecision("d-storage");
    expect({
      answerKind: row?.answerKind,
      settled: row?.settledAt != null,
    }).toEqual({
      answerKind: "own-answer",
      settled: true,
    });
    expect(row?.costNotStated).toBe(false);
  });

  it("row 19b: each stale group gets its own three attempts", async () => {
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
    });
    const SETTLED = "2026-09-01T00:00:00.000Z";
    const REOPENED = "2099-01-01T00:00:00.000Z";
    const root = (id: string, createdAt: string) =>
      insertDecision(session.id, {
        id,
        key: id,
        questionTitle: `What about ${id}?`,
        answerKind: "own-answer",
        currentAnswer: `The ${id} answer`,
        settledAt: SETTLED,
        reopenedAt: REOPENED,
        createdAt,
      });
    const dependent = (id: string, on: string, createdAt: string) =>
      insertDecision(session.id, {
        id,
        key: id,
        questionTitle: `What about ${id}?`,
        answerKind: "own-answer",
        currentAnswer: `The ${id} answer`,
        dependsOnJson: JSON.stringify([on]),
        settledAt: SETTLED,
        createdAt,
      });
    await root("shape", "2026-08-01T00:00:01.000Z");
    await dependent("storage", "shape", "2026-08-01T00:00:02.000Z");
    await root("region", "2026-08-01T00:00:03.000Z");
    await dependent("hosting", "region", "2026-08-01T00:00:04.000Z");
    const reAsk = (key: string, giveUp: string | null): ScriptedTurn => ({
      kind: "review-stale",
      result: {
        reviews: [
          {
            decisionKey: key,
            verdict: "re-ask",
            reason: "What it rests on moved.",
            title: `What about ${key} now?`,
            body: null,
            choices: DISK_OR_CLOUD,
            recommendedChoice: 0,
            recommendedAnswer: "On disk.",
            giveUp,
          },
        ],
      },
    });
    const interviewer = scriptInterviewer([
      reAsk("storage", null),
      reAsk("storage", "Gives up: sync across machines."),
      reAsk("hosting", null),
      reAsk("hosting", null),
      reAsk("hosting", null),
    ]);

    await runDueStaleReviews(session.id);

    const requests = reviewRequests(interviewer) as unknown as {
      reopenedDecisionKey: string;
    }[];
    expect(requests.map((request) => request.reopenedDecisionKey)).toEqual([
      "shape",
      "shape",
      "region",
      "region",
      "region",
    ]);
    expect([
      await storedGiveUp("storage"),
      await storedGiveUp("hosting"),
    ]).toEqual([
      { giveUp: "Gives up: sync across machines.", costNotStated: false },
      { giveUp: null, costNotStated: true },
    ]);
  });

  it("row 19c: the last attempt still fails on another broken rule, naming only it", async () => {
    const session = await aChainWithPendingProposals();
    const broken = (): Partial<StorageReview>[] => [
      onDisk(null),
      {
        ...allNull,
        decisionKey: "no-such-key",
        verdict: "reconfirm",
        reason: "Holds.",
      },
    ];

    const { error } = await reopenShapeAndReAskStorage(session.id, [
      broken(),
      broken(),
      broken(),
    ]);

    expect(error).toBeInstanceOf(Error);
    const stored = await getSession.run({ id: session.id });
    expect(stored.turnErrorCode).toBe("invalid-review");
    expect(stored.turnErrorMessage).toBe(
      `The interviewer reviewed the stale decisions wrongly 3 times. Last reason: ${NOT_STALE("no-such-key")}`,
    );
    expect(await readDecision("d-storage")).toMatchObject({
      answerKind: "own-answer",
      currentAnswer: "On disk",
      questionTitle: "Where does the data live?",
    });
  });

  it("row 19d: a re-ask of a key that is not stale gets no give-up reason", async () => {
    const session = await aChainWithPendingProposals();
    const broken = (): Partial<StorageReview>[] => [
      { ...allNull, verdict: "reconfirm", reason: "Holds." },
      { ...onDisk(null), decisionKey: "no-such-key" },
    ];

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      broken(),
      broken(),
      broken(),
    ]);

    expect(reasonOf(reviewRequests(interviewer)[1])).toBe(
      NOT_STALE("no-such-key"),
    );
    const stored = await getSession.run({ id: session.id });
    expect(stored.turnErrorCode).toBe("invalid-review");
    expect(stored.turnErrorMessage).toBe(
      `The interviewer reviewed the stale decisions wrongly 3 times. Last reason: ${NOT_STALE("no-such-key")}`,
    );
  });

  it("row 19e: a re-ask of an existing decision that is not stale gets no give-up reason", async () => {
    const session = await aChainWithPendingProposals();
    const reconfirm: Partial<StorageReview> = {
      ...allNull,
      verdict: "reconfirm",
      reason: "Holds.",
    };

    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      [reconfirm, { ...onDisk(null), decisionKey: "shape" }],
      [reconfirm],
    ]);

    const requests = reviewRequests(interviewer);
    expect(requests).toHaveLength(2);
    expect(reasonOf(requests[1])).toBe(NOT_STALE("shape"));
  });

  it("every review shape the review-stale prompt describes is accepted", async () => {
    const session = await aChainWithPendingProposals();
    await aDependent(session.id, "sync");
    await aDependent(session.id, "cache", { recommendedAnswer: "In memory." });
    const shapes: Partial<StorageReview>[] = [
      { ...allNull, verdict: "reconfirm", reason: "Disk either way." },
      {
        ...onDisk(
          "Gives up nothing: it beats every alternative on every count.",
        ),
        decisionKey: "sync",
        title: "How does a page stay current?",
      },
      {
        decisionKey: "cache",
        title: "What does a page cache?",
        recommendedChoice: null,
        recommendedAnswer: null,
        giveUp: "Gives up: sync across machines.",
      },
    ];

    // The second attempt is served only if the check sends the review back.
    const { interviewer } = await reopenShapeAndReAskStorage(session.id, [
      shapes,
      [
        { ...allNull, verdict: "reconfirm", reason: "A fallback attempt." },
        {
          ...allNull,
          decisionKey: "sync",
          verdict: "reconfirm",
          reason: "A fallback attempt.",
        },
        {
          ...allNull,
          decisionKey: "cache",
          verdict: "reconfirm",
          reason: "A fallback attempt.",
        },
      ],
    ]);

    expect(reviewRequests(interviewer)).toHaveLength(1);
    expect([
      (await storedGiveUp("d-sync")).giveUp,
      (await storedGiveUp("d-cache")).giveUp,
    ]).toEqual([
      "Gives up nothing: it beats every alternative on every count.",
      "Gives up: sync across machines.",
    ]);
  });
});

/**
 * A review applies through Answer change (`server/answer-change.ts`) in one
 * transaction. Staleness is seeded directly: the ancestor's `reopenedAt` set,
 * S left settled, and the spec inserted current last. `reopen-decision` is
 * never called, since it would mark the spec itself and blind the spec
 * assertions.
 */
describe("applying a stale review through Answer change", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  afterEach(() => {
    harness.recording = false;
    harness.log = [];
    harness.failDecisionsUpdateAt = 0;
  });

  const SETTLED = "2026-09-01T00:00:00.000Z";
  /** The ancestor's reopen, later than the clock: the review's stamp. */
  const REOPENED = "2099-01-01T00:00:00.000Z";

  /**
   * An interviewing session with a current spec, where the ancestor A was
   * reopened after each stale decision named settled. Z is replaced by the
   * first stale decision, and Y carries a pending supersession by it.
   */
  async function aSessionWithStale(stale: { id: string; answer: string }[]) {
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
    });
    await insertDecision(session.id, {
      id: "a",
      key: "a",
      questionTitle: "What shape should this take?",
      answerKind: "own-answer",
      currentAnswer: "A page",
      settledAt: SETTLED,
      reopenedAt: REOPENED,
    });
    for (const decision of stale) {
      await insertDecision(session.id, {
        id: decision.id,
        key: decision.id,
        questionTitle: `The old question ${decision.id}`,
        answerKind: "own-answer",
        currentAnswer: decision.answer,
        dependsOnJson: JSON.stringify(["a"]),
        settledAt: SETTLED,
      });
    }
    const first = stale[0]!.id;
    await insertDecision(session.id, {
      id: "y",
      key: "y",
      questionTitle: "Is it backed up?",
      answerKind: "own-answer",
      currentAnswer: "Nightly",
      settledAt: SETTLED,
      supersededById: first,
      supersessionAnswer: null,
      supersessionReason: `${first} replaces it.`,
    });
    await insertDecision(session.id, {
      id: "z",
      key: "z",
      questionTitle: "Where are the backups kept?",
      answerKind: "own-answer",
      currentAnswer: "Next to the data",
      settledAt: SETTLED,
      replacedById: first,
      replacedReason: `${first} replaced it.`,
    });
    const now = new Date().toISOString();
    await getDb().insert(schema.specs).values({
      id: "spec-1",
      sessionId: session.id,
      markdown: "# Grill Room\n",
      current: true,
      createdAt: now,
      updatedAt: now,
    });
    return session;
  }

  function review(
    ...verdicts: {
      key: string;
      verdict: "reconfirm" | "re-ask";
      reason: string;
      title?: string;
    }[]
  ): ScriptedTurn {
    return {
      kind: "review-stale",
      result: {
        reviews: verdicts.map((verdict) => ({
          decisionKey: verdict.key,
          verdict: verdict.verdict,
          reason: verdict.reason,
          title: verdict.title ?? null,
          body: null,
          choices: [],
          recommendedChoice: null,
          recommendedAnswer: null,
        })),
      },
    };
  }

  function historyOf(decisionId: string) {
    return getDb()
      .select()
      .from(schema.decisionHistory)
      .where(eq(schema.decisionHistory.decisionId, decisionId));
  }

  async function specCurrent(sessionId: string) {
    const [spec] = await getDb()
      .select()
      .from(schema.specs)
      .where(eq(schema.specs.sessionId, sessionId));
    return spec!.current;
  }

  it("row 11: a re-ask unsettles first, so history keeps the old question, and withdraws the claims naming it", async () => {
    const session = await aSessionWithStale([{ id: "s", answer: "On disk" }]);
    scriptInterviewer([
      review({
        key: "s",
        verdict: "re-ask",
        reason: "r",
        title: "The new question s",
      }),
    ]);

    await runDueStaleReviews(session.id);

    expect(await readDecision("s")).toMatchObject({
      currentAnswer: null,
      answerKind: null,
      settledAt: null,
      reopenedAt: REOPENED,
      questionTitle: "The new question s",
    });
    expect(await historyOf("s")).toMatchObject([
      {
        questionTitle: "The old question s",
        answer: "On disk",
        interviewerReason: "r",
      },
    ]);
    expect(await readDecision("z")).toMatchObject({ replacedById: null });
    expect(await readDecision("y")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
    expect(await specCurrent(session.id)).toBe(false);
  });

  it("row 11b: a re-ask with a blank reason records no reason", async () => {
    const session = await aSessionWithStale([{ id: "s", answer: "On disk" }]);
    scriptInterviewer([
      review({
        key: "s",
        verdict: "re-ask",
        reason: "  ",
        title: "The new question s",
      }),
    ]);

    await runDueStaleReviews(session.id);

    expect(await historyOf("s")).toMatchObject([{ interviewerReason: null }]);
  });

  it("row 12: a reconfirm settles again at the review's stamp, keeping the claims and the spec", async () => {
    const session = await aSessionWithStale([{ id: "s", answer: "A" }]);
    scriptInterviewer([
      review({ key: "s", verdict: "reconfirm", reason: "still holds" }),
    ]);

    await runDueStaleReviews(session.id);

    expect(await readDecision("s")).toMatchObject({
      currentAnswer: "A",
      answerKind: "own-answer",
      settledAt: REOPENED,
      reopenedAt: null,
    });
    expect(await historyOf("s")).toMatchObject([
      {
        answer: "A",
        answerKind: "own-answer",
        interviewerReason: "still holds",
      },
    ]);
    expect(await readDecision("y")).toMatchObject({
      supersededById: "s",
      supersessionReason: "s replaces it.",
    });
    expect(await readDecision("z")).toMatchObject({ replacedById: "s" });
    expect(await specCurrent(session.id)).toBe(true);
  });

  it("row 12b: a reconfirm with a blank reason records no reason", async () => {
    const session = await aSessionWithStale([{ id: "s", answer: "A" }]);
    scriptInterviewer([
      review({ key: "s", verdict: "reconfirm", reason: "  " }),
    ]);

    await runDueStaleReviews(session.id);

    expect(await historyOf("s")).toMatchObject([{ interviewerReason: null }]);
  });

  it("row 13: rolls the whole review back when a later re-ask fails", async () => {
    const session = await aSessionWithStale([
      { id: "s1", answer: "On disk" },
      { id: "s2", answer: "Poll" },
    ]);
    scriptInterviewer([
      review(
        {
          key: "s1",
          verdict: "re-ask",
          reason: "r1",
          title: "The new question s1",
        },
        {
          key: "s2",
          verdict: "re-ask",
          reason: "r2",
          title: "The new question s2",
        },
      ),
    ]);
    const before = [await readDecision("s1"), await readDecision("s2")];

    // Each re-ask makes three `decisions` updates in unsettle, then its
    // question update: the eighth is the second re-ask's question.
    harness.failDecisionsUpdateAt = 8;
    await expect(runDueStaleReviews(session.id)).rejects.toThrow(
      "decisions update failed",
    );
    harness.failDecisionsUpdateAt = 0;

    expect([await readDecision("s1"), await readDecision("s2")]).toEqual(
      before,
    );
    expect(await historyOf("s1")).toEqual([]);
    expect(await historyOf("s2")).toEqual([]);
  });

  it("runs every query of a review through one transaction's handle", async () => {
    const session = await aSessionWithStale([
      { id: "s1", answer: "On disk" },
      { id: "s2", answer: "Poll" },
    ]);
    scriptInterviewer([
      review(
        {
          key: "s1",
          verdict: "re-ask",
          reason: "r1",
          title: "The new question s1",
        },
        { key: "s2", verdict: "reconfirm", reason: "still holds" },
      ),
    ]);

    harness.recording = true;
    await runDueStaleReviews(session.id);
    harness.recording = false;

    expect(spanHolding(harness.log, "tx insert decisionHistory")).toEqual([
      // the re-ask's unsettle
      "tx select",
      "tx insert decisionHistory",
      "tx update decisions",
      "tx update decisions",
      "tx update decisions",
      "tx update specs",
      // the re-ask's question
      "tx update decisions",
      // the reconfirm
      "tx insert decisionHistory",
      "tx update decisions",
    ]);
  });
});
