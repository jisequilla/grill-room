import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  recommendedChoiceIndex,
  resolveRecommendedChoice,
} from "@/lib/recommended-choice";

import {
  InterviewerError,
  rateLimitedTurn,
  resetInterviewer,
  schemaInvalidTurn,
  scriptInterviewer,
  setInterviewer,
  treeRuleViolation,
  withResumeFallback,
} from "../server/interviewer/index.js";
import { buildPrompt } from "../server/interviewer/prompt.js";
import {
  aScoutProjectResult,
  anAssessReadinessResult,
  ideaEvidence,
  repoEvidence,
} from "../server/interviewer/test-fixtures.js";
import { setTechnicalLevel } from "../server/owner-profiles.js";
import { storeReadiness } from "../server/readiness.js";
import { findLatestTurn } from "../server/turn-records.js";
import { runTurn, TurnRejected } from "../server/turn.js";
import {
  DEFAULT_TECHNICAL_LEVEL,
  LOCAL_OWNER_ID,
} from "../shared/session-constants.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import { seedExploration } from "../test/exploration.js";
import { useTempGitRepos } from "../test/git-repos.js";
import addDecision from "./add-decision.js";
import assessReadiness from "./assess-readiness.js";
import createSession from "./create-session.js";
import getCurrentRound from "./get-current-round.js";
import getLatestTurn from "./get-latest-turn.js";
import getScoutReport from "./get-scout-report.js";
import getSession from "./get-session.js";
import getTree from "./get-tree.js";
import getTurn from "./get-turn.js";
import listRounds from "./list-rounds.js";
import registerProject from "./register-project.js";
import requestNextRound from "./request-next-round.js";
import saveDraftAnswer from "./save-draft-answer.js";
import scoutProject from "./scout-project.js";
import submitRound from "./submit-round.js";
import updateSessionIdea from "./update-session-idea.js";

/*
 * `get-current-round` is covered here rather than in its own file. The harness
 * builds one database per test file, and the suite already runs more files than
 * this machine has cores: past that point the per-file build outruns vitest's
 * hook timeout and unrelated files fail. Reads that only report what this
 * action wrote therefore travel with it.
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
 * While `failRoundDecisionsInsert` is set, an insert into the round-decisions
 * table throws, through either handle.
 */
const harness = vi.hoisted(() => ({
  recording: false,
  log: [] as string[],
  failDecisionsUpdateAt: 0,
  decisionsUpdates: 0,
  failRoundDecisionsInsert: false,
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
              prop === "insert" &&
              harness.failRoundDecisionsInsert &&
              args[0] === original.schema.roundDecisions
            ) {
              throw new Error("placing failed");
            }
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

/**
 * A choice's rationale, derived from its label so a test that only cares about
 * the labels still produces the shape the port requires.
 */
function rationaleFor(label: string): string {
  return `Why ${label}`;
}

/** Labels as the port takes them: each with its own case. */
export function withRationales(labels: readonly string[]) {
  return labels.map((label) => ({ label, rationale: rationaleFor(label) }));
}

/** One proposed decision, with everything but the point of the test defaulted. */
function proposed(
  overrides: Partial<{
    key: string;
    title: string;
    body: string;
    /** Labels; each gets a derived rationale. */
    choices: string[];
    recommendedChoice: number | null;
    recommendedAnswer: string;
    dependsOn: string[];
    ask: boolean;
    adrWorthy: boolean;
    consequences: string | null;
    giveUp: string | null;
    ownerCostly: boolean | null;
    closeCall: boolean | null;
    pureTaste: boolean | null;
    levelReason: string | null;
  }> = {},
) {
  const { choices, ...rest } = overrides;
  return {
    key: "shape",
    title: "What shape should this take?",
    body: "The first thing to settle.",
    choices: withRationales(choices ?? []),
    recommendedChoice: null,
    recommendedAnswer: "A workspace",
    dependsOn: [],
    ask: true,
    giveUp: "Gives up: a second screen to build.",
    ...rest,
  };
}

function round(...proposedDecisions: ReturnType<typeof proposed>[]) {
  return {
    kind: "propose-round" as const,
    result: {
      proposedDecisions,
      pushBackResponses: [],
      userDecisionPlacements: [],
      done: null,
    },
  };
}

function aSession(overrides: { answeringMode?: "one-at-a-time" } = {}) {
  return createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
    model: "sonnet",
    ...overrides,
  });
}

const readinessRepos = useTempGitRepos();

function readinessFixtureLines(count: number): string {
  return (
    Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n") + "\n"
  );
}

/** A repo holding every file `aScoutProjectResult()` cites, at the lengths it cites. */
function aReadinessFixtureRepo(): string {
  return readinessRepos.create({
    files: {
      "src/ingest/metrics.ts": readinessFixtureLines(30),
      "docs/adr/0003-queue.md": readinessFixtureLines(9),
    },
  });
}

async function aSessionWithProject(root = aReadinessFixtureRepo()) {
  const project = await registerProject.run({
    root,
    verifyCommand: "pnpm test",
    workingExportFolder: ".scratch",
  });
  const session = await createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
    model: "sonnet",
    projectId: project.id,
  });
  return { root, project, session };
}

describe("request-next-round", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("throws for a session id that does not exist", async () => {
    await expect(
      requestNextRound.run({ sessionId: "missing" }),
    ).rejects.toThrow("Session not found: missing");
  });

  it("opens the first round from the interviewer's proposal", async () => {
    const session = await aSession();
    const interviewer = scriptInterviewer([
      round(
        proposed({ key: "shape", choices: ["A page", "A workspace"] }),
        proposed({ key: "tone", title: "How blunt should it be?" }),
      ),
    ]);

    const result = await requestNextRound.run({ sessionId: session.id });

    expect(result.turnStatus).toBe("idle");
    expect(result.turnError).toBeNull();
    expect(result.round?.decisions.map((card) => card.key)).toEqual([
      "shape",
      "tone",
    ]);
    expect(result.round?.decisions[0]).toMatchObject({
      questionTitle: "What shape should this take?",
      choices: withRationales(["A page", "A workspace"]),
      recommendedAnswer: "A workspace",
      state: "frontier",
      draft: null,
    });
    expect(interviewer.requests).toHaveLength(1);
    expect(interviewer.requests[0]).toMatchObject({
      kind: "propose-round",
      rejectionReason: null,
      latestAnswers: [],
    });
  });

  it("stores the conversation id the turn returned", async () => {
    const session = await aSession();
    scriptInterviewer([
      { ...round(proposed()), conversationId: "conversation-7" },
    ]);

    await requestNextRound.run({ sessionId: session.id });

    expect(await getSession.run({ id: session.id })).toMatchObject({
      conversationId: "conversation-7",
      turnStatus: "idle",
    });
  });

  it("returns the open round instead of asking the interviewer again", async () => {
    const session = await aSession();
    const interviewer = scriptInterviewer([round(proposed())]);

    const first = await requestNextRound.run({ sessionId: session.id });
    const second = await requestNextRound.run({ sessionId: session.id });

    expect(second.round?.id).toBe(first.round?.id);
    expect(interviewer.requests).toHaveLength(1);
  });

  it("refuses a second request while a turn is working", async () => {
    const session = await aSession();
    await getDb()
      .update(schema.sessions)
      .set({ turnStatus: "working", turnStartedAt: new Date().toISOString() })
      .where(eq(schema.sessions.id, session.id));

    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow(/already working/);
  });

  it("puts decisions the interviewer did not ask into the tree but not the round", async () => {
    const session = await aSession();
    scriptInterviewer([
      round(
        proposed({ key: "shape" }),
        proposed({
          key: "storage",
          title: "Where does the data live?",
          dependsOn: ["shape"],
          ask: false,
        }),
      ),
    ]);

    const result = await requestNextRound.run({ sessionId: session.id });
    const tree = await getTree.run({ sessionId: session.id });

    expect(result.round?.decisions.map((card) => card.key)).toEqual(["shape"]);
    expect(
      tree.decisions.map((decision) => [decision.key, decision.state]),
    ).toEqual([
      ["shape", "frontier"],
      ["storage", "blocked"],
    ]);
    expect(tree.decisions[1]?.dependsOn).toEqual([tree.decisions[0]?.id]);
  });

  describe("choices and their rationales", () => {
    it("stores each choice's rationale beside its label, and the recommended index, and reads all three back", async () => {
      const session = await aSession();
      scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [
              {
                key: "shape",
                title: "What shape should this take?",
                body: "The first thing to settle.",
                choices: [
                  {
                    label: "A page",
                    rationale: "One scroll, and the tree hides.",
                  },
                  {
                    label: "A workspace",
                    rationale: "Three columns, more layout.",
                  },
                ],
                recommendedChoice: 1,
                recommendedAnswer:
                  "The workspace, because the tree beside the question is the point.",
                dependsOn: [],
                ask: true,
                giveUp: "Gives up: the page's single scroll.",
              },
            ],
            pushBackResponses: [],
            userDecisionPlacements: [],
            done: null,
          },
        },
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(result.round?.decisions[0]).toMatchObject({
        choices: [
          { label: "A page", rationale: "One scroll, and the tree hides." },
          { label: "A workspace", rationale: "Three columns, more layout." },
        ],
        recommendedChoice: 1,
        recommendedChoiceLabel: "A workspace",
      });

      const [stored] = await getDb()
        .select()
        .from(schema.decisions)
        .where(eq(schema.decisions.sessionId, session.id));

      expect(stored).toMatchObject({
        offeredChoicesJson: JSON.stringify(["A page", "A workspace"]),
        choiceRationalesJson: JSON.stringify([
          "One scroll, and the tree hides.",
          "Three columns, more layout.",
        ]),
        recommendedChoice: 1,
      });
    });

    it("marks the recommended chip from the index when the prose names no label at all", async () => {
      // The whole reason the index exists: across a real 72-decision session
      // the prose matcher hit on one round in five, and every miss recorded a
      // click on the recommended chip as the user's own answer.
      const session = await aSession();
      scriptInterviewer([
        round(
          proposed({
            choices: ["Hooks only", "OTel exporter only", "Hooks + OTel"],
            recommendedChoice: 2,
            recommendedAnswer:
              "Both, since each covers what the other misses on cost attribution.",
          }),
        ),
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });
      const card = result.round!.decisions[0]!;

      expect(
        recommendedChoiceIndex(
          card.recommendedAnswer,
          card.choices.map((c) => c.label),
        ),
      ).toBeNull();
      expect(resolveRecommendedChoice(card)).toBe(2);
      expect(card.recommendedChoiceLabel).toBe("Hooks + OTel");
    });

    it("reads a row stored before rationales existed as choices with none, and no recommended index", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb()
        .insert(schema.decisions)
        .values({
          id: "decision-legacy",
          sessionId: session.id,
          key: "legacy",
          questionTitle: "Where does the data live?",
          offeredChoicesJson: JSON.stringify(["In memory", "On disk"]),
          recommendedAnswer: "On disk, in the app's own database",
          createdAt: now,
          updatedAt: now,
        });

      const [view] = (await getTree.run({ sessionId: session.id })).decisions;

      expect(view).toMatchObject({
        choices: [
          { label: "In memory", rationale: "" },
          { label: "On disk", rationale: "" },
        ],
        recommendedChoice: null,
        recommendedChoiceLabel: null,
      });
    });
  });

  describe("proposal validation", () => {
    it("rejects a question that is not on the frontier and re-asks with the reason", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "shape", ask: false }),
          proposed({
            key: "storage",
            title: "Where does the data live?",
            dependsOn: ["shape"],
            ask: true,
          }),
        ),
        round(proposed({ key: "shape" })),
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(2);
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("not on the frontier"),
      });
      expect(result.round?.decisions.map((card) => card.key)).toEqual([
        "shape",
      ]);
      const tree = await getTree.run({ sessionId: session.id });
      expect(tree.decisions.map((decision) => decision.key)).toEqual(["shape"]);
    });

    it("rejects a dependency link that points at nothing", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(proposed({ key: "storage", dependsOn: ["never-proposed"] })),
        round(proposed({ key: "shape" })),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          'depends on "never-proposed", which is neither an existing decision nor part of this proposal',
        ),
      });
    });

    it("rejects links that form a cycle", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "shape", dependsOn: ["storage"], ask: false }),
          proposed({
            key: "storage",
            title: "Where does the data live?",
            dependsOn: ["shape"],
            ask: false,
          }),
        ),
        round(proposed({ key: "shape" })),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("dependency cycle"),
      });
    });

    it("rejects a key that an existing decision already uses", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-shape",
        sessionId: session.id,
        key: "shape",
        questionTitle: "What shape should this take?",
        currentAnswer: "A workspace",
        answerKind: "own-answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
      const interviewer = scriptInterviewer([
        round(proposed({ key: "shape" })),
        round(proposed({ key: "tone", title: "How blunt should it be?" })),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          'Decision "shape" is already in the tree',
        ),
      });
    });

    it("rejects a new key that asks the same question as an existing live decision, naming the existing key", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-shape",
        sessionId: session.id,
        key: "shape",
        questionTitle: "What shape should this take?",
        currentAnswer: "A workspace",
        answerKind: "own-answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
      const interviewer = scriptInterviewer([
        round(
          proposed({
            key: "shape-again",
            // Same question, different case and surrounding whitespace: the
            // comparison is normalised, not literal.
            title: "  WHAT SHAPE SHOULD THIS TAKE?  ",
          }),
        ),
        round(proposed({ key: "tone", title: "How blunt should it be?" })),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          'Decision "shape-again" asks the same question as "shape"',
        ),
      });
      expect(interviewer.requests[1]?.rejectionReason).not.toContain("new key");
    });

    it("rejects a key collision and a title collision without ever recommending a new key", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-shape",
        sessionId: session.id,
        key: "shape",
        questionTitle: "What shape should this take?",
        currentAnswer: "A workspace",
        answerKind: "own-answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "shape" }),
          proposed({
            key: "shape-again",
            title: "What shape should this take?",
          }),
        ),
        round(proposed({ key: "tone", title: "How blunt should it be?" })),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const rejectionReason = interviewer.requests[1]?.rejectionReason ?? "";
      expect(rejectionReason).toContain(
        'Decision "shape" is already in the tree',
      );
      expect(rejectionReason).toContain(
        'Decision "shape-again" asks the same question as "shape"',
      );
      expect(rejectionReason).not.toContain("new key");
    });

    it("rejects two proposed decisions in the same round asking the same question", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "shape", title: "What shape should this take?" }),
          proposed({ key: "shape-too", title: "What shape should this take?" }),
        ),
        round(proposed({ key: "tone", title: "How blunt should it be?" })),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          'Decision "shape-too" asks the same question as "shape", proposed in the same round',
        ),
      });
    });

    it("accepts a push-back replacement that reuses the pushed-back decision's own title", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-shape",
        sessionId: session.id,
        key: "shape",
        questionTitle: "What shape?",
        questionBody: "The first thing to settle.",
        currentAnswer: "Too vague.",
        answerKind: "pushed-back",
        dependsOnJson: "[]",
        createdAt: now,
        updatedAt: now,
      });
      scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [
              proposed({
                key: "shape-2",
                title: "What shape?",
                body: "A narrower version of the same question.",
              }),
            ],
            pushBackResponses: [
              {
                decisionKey: "shape",
                response: "replace",
                explanation: "Replacing it with a narrower version.",
                replacementKey: "shape-2",
              },
            ],
            userDecisionPlacements: [],
            done: null,
          },
        },
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(result.round?.decisions.map((card) => card.key)).toEqual([
        "shape-2",
      ]);
      const tree = await getTree.run({ sessionId: session.id });
      expect(
        tree.decisions.map((decision) => [decision.key, decision.state]),
      ).toEqual([
        ["shape", "withdrawn"],
        ["shape-2", "frontier"],
      ]);
    });

    it("accepts a proposal that reuses the title of an already-withdrawn decision", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-shape",
        sessionId: session.id,
        key: "shape",
        questionTitle: "What shape should this take?",
        currentAnswer: "Dropped.",
        answerKind: "pushed-back",
        dependsOnJson: "[]",
        withdrawnAt: now,
        createdAt: now,
        updatedAt: now,
      });
      scriptInterviewer([
        round(
          proposed({ key: "shape-2", title: "What shape should this take?" }),
        ),
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(result.round?.decisions.map((card) => card.key)).toEqual([
        "shape-2",
      ]);
    });

    it("rejects a recommendedChoice that is not one of the decision's own choices", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          proposed({
            choices: ["A page", "A workspace"],
            recommendedChoice: 2,
          }),
        ),
        round(
          proposed({
            choices: ["A page", "A workspace"],
            recommendedChoice: 1,
          }),
        ),
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          "`recommendedChoice` to 2, which is not one of its 2 choices",
        ),
      });
      expect(result.round?.decisions[0]).toMatchObject({
        recommendedChoice: 1,
        recommendedChoiceLabel: "A workspace",
      });
    });

    it("rejects a recommendedChoice on a decision that offers no choices", async () => {
      const session = await aSession();
      const bad = round(proposed({ choices: [], recommendedChoice: 0 }));
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(/offers no choices/);
      expect(interviewer.requests).toHaveLength(3);
      expect(
        await getDb()
          .select()
          .from(schema.decisions)
          .where(eq(schema.decisions.sessionId, session.id)),
      ).toEqual([]);
    });

    it("gives up after two retries, stores nothing, and records the failed turn", async () => {
      const session = await aSession();
      const bad = round(
        proposed({ key: "shape", ask: false }),
        proposed({ key: "storage", dependsOn: ["shape"], ask: true }),
      );
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(/does not fit the design tree 3 times/);

      expect(interviewer.requests).toHaveLength(3);
      expect((await getTree.run({ sessionId: session.id })).decisions).toEqual(
        [],
      );
      expect(
        await getDb()
          .select()
          .from(schema.rounds)
          .where(eq(schema.rounds.sessionId, session.id)),
      ).toEqual([]);
      expect(await getSession.run({ id: session.id })).toMatchObject({
        turnStatus: "failed",
        turnErrorCode: "invalid-proposal",
      });
    });
  });

  describe("push backs", () => {
    /** A decision the user has already pushed back on, with its reason. */
    async function arrangePushedBackDecision(
      sessionId: string,
      decision: {
        id: string;
        key: string;
        title: string;
        body?: string;
        reason: string;
      },
    ) {
      const now = new Date().toISOString();
      await getDb()
        .insert(schema.decisions)
        .values({
          id: decision.id,
          sessionId,
          key: decision.key,
          questionTitle: decision.title,
          questionBody: decision.body ?? "",
          currentAnswer: decision.reason,
          answerKind: "pushed-back",
          dependsOnJson: "[]",
          createdAt: now,
          updatedAt: now,
        });
    }

    it("rejects a proposal that leaves a pending push back unanswered, and accepts once it responds", async () => {
      const session = await aSession();
      await arrangePushedBackDecision(session.id, {
        id: "decision-shape",
        key: "shape",
        title: "What shape?",
        reason: "Too vague.",
      });
      const interviewer = scriptInterviewer([
        round(),
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [],
            pushBackResponses: [
              {
                decisionKey: "shape",
                response: "withdraw",
                explanation: "Dropping it; scope moved on.",
                replacementKey: null,
              },
            ],
            userDecisionPlacements: [],
            done: null,
          },
        },
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(2);
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          'Decision "shape" was pushed back and needs a response',
        ),
      });

      const tree = await getTree.run({ sessionId: session.id });
      expect(tree.decisions).toMatchObject([
        { key: "shape", state: "withdrawn" },
      ]);
    });

    it("rejects a push back response that re-asks the same decision unchanged", async () => {
      const session = await aSession();
      await arrangePushedBackDecision(session.id, {
        id: "decision-shape",
        key: "shape",
        title: "What shape?",
        body: "The first thing to settle.",
        reason: "Too vague.",
      });
      const unchanged = {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: [
            proposed({
              key: "shape-2",
              title: "What shape?",
              body: "The first thing to settle.",
            }),
          ],
          pushBackResponses: [
            {
              decisionKey: "shape",
              response: "replace" as const,
              explanation: "Replacing it.",
              replacementKey: "shape-2",
            },
          ],
          userDecisionPlacements: [],
          done: null,
        },
      };
      const interviewer = scriptInterviewer([unchanged, unchanged, unchanged]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(/re-asks it unchanged/);
      expect(interviewer.requests).toHaveLength(3);
    });

    it("accepts a replacement that genuinely differs from the pushed-back question", async () => {
      const session = await aSession();
      await arrangePushedBackDecision(session.id, {
        id: "decision-shape",
        key: "shape",
        title: "What shape?",
        body: "The first thing to settle.",
        reason: "Too vague.",
      });
      scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [
              proposed({
                key: "shape-2",
                title: "What shape, specifically?",
                body: "A narrower question.",
              }),
            ],
            pushBackResponses: [
              {
                decisionKey: "shape",
                response: "replace",
                explanation: "Narrowed it down.",
                replacementKey: "shape-2",
              },
            ],
            userDecisionPlacements: [],
            done: null,
          },
        },
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      const tree = await getTree.run({ sessionId: session.id });
      expect(
        tree.decisions.map((decision) => [decision.key, decision.state]),
      ).toEqual([
        ["shape", "withdrawn"],
        ["shape-2", "frontier"],
      ]);
      expect(result.round?.decisions.map((card) => card.key)).toEqual([
        "shape-2",
      ]);
    });
  });

  describe("the ADR-worthy flag on a proposal", () => {
    const refusal = (key: string) =>
      `Decision "${key}" is marked \`adrWorthy\` but has no \`consequences\`. Write one to three sentences on what it commits the system to and what it rules out, or set \`adrWorthy\` to false.`;

    async function storedAfter(first: ReturnType<typeof proposed>) {
      const session = await aSession();
      scriptInterviewer([round(first)]);
      await requestNextRound.run({ sessionId: session.id });
      const tree = await getTree.run({ sessionId: session.id });
      return tree.decisions[0];
    }

    async function refusedThenAccepted(bad: ReturnType<typeof proposed>) {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(bad),
        round(proposed({ key: "good", title: "A good one?" })),
      ]);
      await requestNextRound.run({ sessionId: session.id });
      const tree = await getTree.run({ sessionId: session.id });
      return { interviewer, tree };
    }

    it("accepts a flagged decision with Consequences", async () => {
      const stored = await storedAfter(
        proposed({
          adrWorthy: true,
          consequences: "Commits us to X; rules out Y.",
        }),
      );
      expect(stored).toMatchObject({
        adrWorthy: true,
        consequences: "Commits us to X; rules out Y.",
      });
    });

    it("trims the Consequences", async () => {
      const stored = await storedAfter(
        proposed({ adrWorthy: true, consequences: "  Costs X.  " }),
      );
      expect(stored).toMatchObject({
        adrWorthy: true,
        consequences: "Costs X.",
      });
    });

    it("refuses a flagged decision with null Consequences", async () => {
      const { interviewer, tree } = await refusedThenAccepted(
        proposed({ key: "bad", adrWorthy: true, consequences: null }),
      );
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(refusal("bad")),
      });
      expect(tree.decisions.map((decision) => decision.key)).toEqual(["good"]);
    });

    it("refuses a flagged decision with blank Consequences", async () => {
      const { interviewer, tree } = await refusedThenAccepted(
        proposed({ key: "bad", adrWorthy: true, consequences: "   " }),
      );
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(refusal("bad")),
      });
      expect(tree.decisions.map((decision) => decision.key)).toEqual(["good"]);
    });

    it("accepts an unflagged decision with null Consequences", async () => {
      const stored = await storedAfter(
        proposed({ adrWorthy: false, consequences: null }),
      );
      expect(stored).toMatchObject({ adrWorthy: false, consequences: null });
    });

    it("drops Consequences sent with an unflagged decision", async () => {
      const stored = await storedAfter(
        proposed({ adrWorthy: false, consequences: "Costs X." }),
      );
      expect(stored).toMatchObject({ adrWorthy: false, consequences: null });
    });

    it("stores a reply with neither field as unflagged", async () => {
      const { adrWorthy: _a, consequences: _c, ...bare } = proposed();
      const stored = await storedAfter(bare as ReturnType<typeof proposed>);
      expect(stored).toMatchObject({ adrWorthy: false, consequences: null });
    });

    it("gives one reason per bad entry", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "one", title: "One?", adrWorthy: true }),
          proposed({ key: "two", title: "Two?", adrWorthy: true }),
        ),
        round(proposed({ key: "good", title: "Good?" })),
      ]);
      await requestNextRound.run({ sessionId: session.id });
      const reason = (interviewer.requests[1] as { rejectionReason: string })
        .rejectionReason;
      expect(reason).toContain(refusal("one"));
      expect(reason).toContain(refusal("two"));
    });
  });

  describe("ADR-worthy placements", () => {
    function placementRound(placement: ReturnType<typeof proposed>) {
      return {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [placement],
          done: null,
        },
      };
    }

    it("a placement stores the proposed ADR-worthy flag on the user-added decision", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Should we support offline mode?",
        body: "",
      });
      scriptInterviewer([
        round(),
        placementRound(
          proposed({
            key: added.key as string,
            adrWorthy: true,
            consequences: "Costs X.",
          }),
        ),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const tree = await getTree.run({ sessionId: session.id });
      expect(tree.decisions[0]).toMatchObject({
        adrWorthy: true,
        consequences: "Costs X.",
      });
    });

    it("refuses a flagged placement without Consequences", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Should we support offline mode?",
        body: "",
      });
      const key = added.key as string;
      const interviewer = scriptInterviewer([
        round(),
        placementRound(proposed({ key, adrWorthy: true, consequences: null })),
        placementRound(
          proposed({ key, adrWorthy: true, consequences: "Costs X." }),
        ),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests[2]).toMatchObject({
        rejectionReason: expect.stringContaining(
          `Decision "${key}" is marked \`adrWorthy\` but has no \`consequences\`.`,
        ),
      });
      const tree = await getTree.run({ sessionId: session.id });
      expect(tree.decisions[0]).toMatchObject({
        adrWorthy: true,
        consequences: "Costs X.",
      });
    });
  });

  describe("the give-up line and attention judgments", () => {
    async function storedJudgments(sessionId: string, key: string) {
      const rows = await getDb()
        .select()
        .from(schema.decisions)
        .where(eq(schema.decisions.sessionId, sessionId));
      const stored = rows.find((candidate) => candidate.key === key);
      return {
        giveUp: stored?.giveUp,
        ownerCostly: stored?.ownerCostly,
        closeCall: stored?.closeCall,
        pureTaste: stored?.pureTaste,
        levelReason: stored?.levelReason,
      };
    }

    async function storedAfterProposal(first: ReturnType<typeof proposed>) {
      const session = await aSession();
      scriptInterviewer([round(first)]);
      await requestNextRound.run({ sessionId: session.id });
      return storedJudgments(session.id, first.key);
    }

    it("row 7: trims the give-up line and the level reason of a proposal", async () => {
      expect(
        await storedAfterProposal(
          proposed({
            giveUp: "  Gives up: speed.  ",
            ownerCostly: true,
            closeCall: false,
            pureTaste: false,
            levelReason: " High stakes, clear answer. ",
          }),
        ),
      ).toEqual({
        giveUp: "Gives up: speed.",
        ownerCostly: true,
        closeCall: false,
        pureTaste: false,
        levelReason: "High stakes, clear answer.",
      });
    });

    it("row 8: stores blank text as null and the judgments as given", async () => {
      expect(
        await storedAfterProposal(
          proposed({
            recommendedAnswer: "",
            giveUp: "   ",
            ownerCostly: false,
            closeCall: false,
            pureTaste: true,
            levelReason: "",
          }),
        ),
      ).toEqual({
        giveUp: null,
        ownerCostly: false,
        closeCall: false,
        pureTaste: true,
        levelReason: null,
      });
    });

    it("row 9: stores a proposal without the five fields as all null", async () => {
      expect(
        await storedAfterProposal(
          proposed({ recommendedAnswer: "", giveUp: undefined }),
        ),
      ).toEqual({
        giveUp: null,
        ownerCostly: null,
        closeCall: null,
        pureTaste: null,
        levelReason: null,
      });
    });

    it("row 10: a placement stores the five fields, trimmed, and the tree levels it", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Should we support offline mode?",
        body: "",
      });
      const key = added.key as string;
      scriptInterviewer([
        round(),
        {
          kind: "propose-round" as const,
          result: {
            proposedDecisions: [],
            pushBackResponses: [],
            userDecisionPlacements: [
              proposed({
                key,
                giveUp: "  Gives up: a second login.  ",
                ownerCostly: false,
                closeCall: true,
                pureTaste: false,
                levelReason: "Close, but cheap to change later.",
              }),
            ],
            done: null,
          },
        },
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(await storedJudgments(session.id, key)).toEqual({
        giveUp: "Gives up: a second login.",
        ownerCostly: false,
        closeCall: true,
        pureTaste: false,
        levelReason: "Close, but cheap to change later.",
      });
      const tree = await getTree.run({ sessionId: session.id });
      expect(tree.decisions.find((d) => d.key === key)?.attentionLevel).toEqual(
        "quick-look",
      );
    });
  });

  describe("the give-up line is required", () => {
    const R = (key: string) =>
      `Decision "${key}" has a recommendation but no \`giveUp\`. Say what the recommended choice gives up against the best alternative, or say plainly that it gives up nothing because it beats every alternative on every count.`;

    /** A decision with its own title, a recommendation and a give-up line unless overridden. */
    function card(key: string, overrides: Parameters<typeof proposed>[0] = {}) {
      return proposed({
        key,
        title: `What about ${key}?`,
        giveUp: `Gives up: the other ${key}.`,
        ...overrides,
      });
    }

    /** A round that places user-added decisions, after any proposed ones. */
    function placing(
      placements: ReturnType<typeof proposed>[],
      proposals: ReturnType<typeof proposed>[] = [],
    ) {
      return {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: proposals,
          pushBackResponses: [],
          userDecisionPlacements: placements,
          done: null,
        },
      };
    }

    function proposeRequests(
      interviewer: ReturnType<typeof scriptInterviewer>,
    ) {
      return interviewer.requests.filter(
        (request) => request.kind === "propose-round",
      );
    }

    function reasonOf(request: unknown) {
      return (request as { rejectionReason: string | null }).rejectionReason;
    }

    async function storedGiveUp(sessionId: string, key: string) {
      const rows = await getDb()
        .select()
        .from(schema.decisions)
        .where(eq(schema.decisions.sessionId, sessionId));
      const stored = rows.find((candidate) => candidate.key === key);
      return { giveUp: stored?.giveUp, costNotStated: stored?.costNotStated };
    }

    async function proposalAttempts(sessionId: string) {
      const latest = await findLatestTurn({
        sessionId,
        turnKind: "propose-round",
      });
      const turn = await getTurn.run({ turnId: latest!.id });
      return turn.runs[0]!.attempts;
    }

    async function anAddedDecision(sessionId: string) {
      const added = await addDecision.run({
        sessionId,
        title: "Should we support offline mode?",
        body: "",
      });
      return added.key as string;
    }

    it("row 1: a round where every recommendation carries its line is accepted at once", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          card("storage", { giveUp: "Gives up: speed." }),
          card("budget", { giveUp: "Gives up: a monthly fee." }),
          card("naming", { giveUp: "Gives up: the shorter name." }),
        ),
        round(card("fallback")),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(proposeRequests(interviewer)).toHaveLength(1);
      expect([
        await storedGiveUp(session.id, "storage"),
        await storedGiveUp(session.id, "budget"),
        await storedGiveUp(session.id, "naming"),
      ]).toEqual([
        { giveUp: "Gives up: speed.", costNotStated: false },
        { giveUp: "Gives up: a monthly fee.", costNotStated: false },
        { giveUp: "Gives up: the shorter name.", costNotStated: false },
      ]);
      const opened = await getCurrentRound.run({ sessionId: session.id });
      expect(opened.round?.decisions.map((d) => d.key)).toEqual([
        "storage",
        "budget",
        "naming",
      ]);
    });

    it("row 2: a missing line is sent back, and the corrected one is stored", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          card("storage"),
          card("budget", { giveUp: null }),
          card("naming"),
        ),
        round(
          card("storage"),
          card("budget", { giveUp: "Gives up: a monthly fee." }),
          card("naming"),
        ),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R("budget"));
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: "Gives up: a monthly fee.",
        costNotStated: false,
      });
    });

    it("row 3: the last attempt is accepted, marking only the card with no line", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          card("storage"),
          card("budget", { giveUp: null }),
          card("naming"),
        ),
        round(
          card("storage"),
          card("budget", { giveUp: null }),
          card("naming"),
        ),
        round(
          card("storage", { giveUp: "Gives up: speed, third try." }),
          card("budget", { giveUp: null }),
          card("naming", { giveUp: "Gives up: the shorter name." }),
        ),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(3);
      expect([reasonOf(requests[1]), reasonOf(requests[2])]).toEqual([
        R("budget"),
        R("budget"),
      ]);
      const opened = await getCurrentRound.run({ sessionId: session.id });
      expect(opened.round?.decisions.map((d) => d.key)).toEqual([
        "storage",
        "budget",
        "naming",
      ]);
      expect([
        await storedGiveUp(session.id, "storage"),
        await storedGiveUp(session.id, "budget"),
        await storedGiveUp(session.id, "naming"),
      ]).toEqual([
        { giveUp: "Gives up: speed, third try.", costNotStated: false },
        { giveUp: null, costNotStated: true },
        { giveUp: "Gives up: the shorter name.", costNotStated: false },
      ]);
      expect(await getSession.run({ id: session.id })).toMatchObject({
        turnStatus: "idle",
        turnErrorCode: null,
      });
    });

    it("row 4: a whitespace-only line counts as missing", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(card("budget", { giveUp: "   " })),
        round(card("budget")),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R("budget"));
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: "Gives up: the other budget.",
        costNotStated: false,
      });
    });

    it("row 5: an empty line counts as missing", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(card("budget", { giveUp: "" })),
        round(card("budget")),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R("budget"));
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: "Gives up: the other budget.",
        costNotStated: false,
      });
    });

    it("row 6: a decision with no recommendation needs no line", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          card("budget", {
            recommendedChoice: null,
            recommendedAnswer: "",
            giveUp: null,
          }),
        ),
        round(card("fallback")),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(proposeRequests(interviewer)).toHaveLength(1);
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: null,
        costNotStated: false,
      });
    });

    it("row 7: a whitespace-only recommendation still counts as one", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(
          card("budget", {
            recommendedChoice: null,
            recommendedAnswer: "   ",
            giveUp: null,
          }),
        ),
        round(
          card("budget", { recommendedChoice: null, recommendedAnswer: "   " }),
        ),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R("budget"));
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: "Gives up: the other budget.",
        costNotStated: false,
      });
    });

    it("row 8: a recommended choice alone needs the line", async () => {
      const session = await aSession();
      const choice = {
        choices: ["Free", "Paid"],
        recommendedChoice: 1,
        recommendedAnswer: "",
      };
      const interviewer = scriptInterviewer([
        round(card("budget", { ...choice, giveUp: null })),
        round(card("budget", choice)),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R("budget"));
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: "Gives up: the other budget.",
        costNotStated: false,
      });
    });

    it("row 9: a recommended answer alone needs the line", async () => {
      const session = await aSession();
      const answer = {
        recommendedChoice: null,
        recommendedAnswer: "Charge monthly.",
      };
      const interviewer = scriptInterviewer([
        round(card("budget", { ...answer, giveUp: null })),
        round(card("budget", answer)),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R("budget"));
      expect(await storedGiveUp(session.id, "budget")).toEqual({
        giveUp: "Gives up: the other budget.",
        costNotStated: false,
      });
    });

    it("row 10: reasons and the note follow proposal order", async () => {
      const session = await aSession();
      const gaps = () =>
        round(
          card("tone", { giveUp: null }),
          card("storage"),
          card("budget", { giveUp: null }),
        );
      const interviewer = scriptInterviewer([gaps(), gaps(), gaps()]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(3);
      expect([reasonOf(requests[1]), reasonOf(requests[2])]).toEqual([
        `${R("tone")} ${R("budget")}`,
        `${R("tone")} ${R("budget")}`,
      ]);
      expect([
        await storedGiveUp(session.id, "tone"),
        await storedGiveUp(session.id, "storage"),
        await storedGiveUp(session.id, "budget"),
      ]).toEqual([
        { giveUp: null, costNotStated: true },
        { giveUp: "Gives up: the other storage.", costNotStated: false },
        { giveUp: null, costNotStated: true },
      ]);
      const attempts = await proposalAttempts(session.id);
      expect(attempts[2]!.kind).toBe("success");
      expect(attempts[2]!.reason).toBe(
        'Accepted after the last retry, with no give-up line on "tone", "budget".',
      );
    });

    it("row 11: the gap is read from the stored result, not from earlier attempts", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        round(card("storage"), card("budget", { giveUp: null })),
        round(card("storage"), card("budget", { giveUp: null })),
        round(
          card("storage"),
          card("budget"),
          card("naming", { giveUp: null }),
        ),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(proposeRequests(interviewer)).toHaveLength(3);
      expect([
        await storedGiveUp(session.id, "naming"),
        await storedGiveUp(session.id, "budget"),
      ]).toEqual([
        { giveUp: null, costNotStated: true },
        { giveUp: "Gives up: the other budget.", costNotStated: false },
      ]);
    });

    it("row 12: the last attempt still fails on any other broken rule, naming only it", async () => {
      const session = await aSession();
      const cycle = () => {
        const result = treeRuleViolation.cycle();
        return {
          kind: "propose-round" as const,
          result: {
            ...result,
            proposedDecisions: [
              ...result.proposedDecisions,
              card("budget", { giveUp: null, dependsOn: [], ask: true }),
            ],
          },
        };
      };
      scriptInterviewer([cycle(), cycle(), cycle()]);

      const failure = await Promise.resolve(
        requestNextRound.run({ sessionId: session.id }),
      ).then(
        () => null,
        (error: Error) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      const stored = await getSession.run({ id: session.id });
      expect(stored.turnErrorCode).toBe("invalid-proposal");
      expect(stored.turnErrorMessage).toBe(
        "The interviewer proposed a round that does not fit the design tree 3 times. Last reason: These decisions form a dependency cycle: fake-cycle-a, fake-cycle-b. Dependencies must point backwards only.",
      );
      const rows = await getDb()
        .select()
        .from(schema.decisions)
        .where(eq(schema.decisions.sessionId, session.id));
      expect(rows).toEqual([]);
    });

    it("row 13: a placement with no line is sent back, and the corrected one is stored", async () => {
      const session = await aSession();
      const key = await anAddedDecision(session.id);
      const interviewer = scriptInterviewer([
        placing([card(key, { giveUp: null })]),
        placing([card(key, { giveUp: "Gives up: a second login." })]),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(R(key));
      expect(await storedGiveUp(session.id, key)).toEqual({
        giveUp: "Gives up: a second login.",
        costNotStated: false,
      });
    });

    it("row 14: a placement with no line on the last attempt is placed and marked", async () => {
      const session = await aSession();
      const key = await anAddedDecision(session.id);
      const gap = () => placing([card(key, { giveUp: null })]);
      const interviewer = scriptInterviewer([gap(), gap(), gap()]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(3);
      expect([reasonOf(requests[1]), reasonOf(requests[2])]).toEqual([
        R(key),
        R(key),
      ]);
      expect(await storedGiveUp(session.id, key)).toEqual({
        giveUp: null,
        costNotStated: true,
      });
      const tree = await getTree.run({ sessionId: session.id });
      expect(
        tree.decisions.find((d) => d.key === key)?.awaitingPlacementSince,
      ).toBeNull();
      const attempts = await proposalAttempts(session.id);
      expect(attempts[2]!.reason).toBe(
        `Accepted after the last retry, with no give-up line on "${key}".`,
      );
    });

    it("row 14b: proposals' reasons come before placements', whatever the keys", async () => {
      const session = await aSession();
      const key = await anAddedDecision(session.id);
      expect(key < "zone").toBe(true);
      const interviewer = scriptInterviewer([
        placing(
          [card(key, { giveUp: null })],
          [card("zone", { giveUp: null })],
        ),
        placing([card(key)], [card("zone")]),
      ]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(`${R("zone")} ${R(key)}`);
      expect([
        await storedGiveUp(session.id, "zone"),
        await storedGiveUp(session.id, key),
      ]).toEqual([
        { giveUp: "Gives up: the other zone.", costNotStated: false },
        { giveUp: `Gives up: the other ${key}.`, costNotStated: false },
      ]);
    });

    it("row 14b-last: the note lists proposals before placements", async () => {
      const session = await aSession();
      const key = await anAddedDecision(session.id);
      const gaps = () =>
        placing(
          [card(key, { giveUp: null })],
          [card("zone", { giveUp: null })],
        );
      const interviewer = scriptInterviewer([gaps(), gaps(), gaps()]);

      await requestNextRound.run({ sessionId: session.id });

      expect(proposeRequests(interviewer)).toHaveLength(3);
      expect([
        await storedGiveUp(session.id, "zone"),
        await storedGiveUp(session.id, key),
      ]).toEqual([
        { giveUp: null, costNotStated: true },
        { giveUp: null, costNotStated: true },
      ]);
      const attempts = await proposalAttempts(session.id);
      expect(attempts[2]!.reason).toBe(
        `Accepted after the last retry, with no give-up line on "zone", "${key}".`,
      );
    });

    it("row 14d: a key placed twice gets a reason per entry and is noted once", async () => {
      const session = await aSession();
      const key = await anAddedDecision(session.id);
      const twice = () =>
        placing([card(key, { giveUp: null }), card(key, { giveUp: null })]);
      const interviewer = scriptInterviewer([twice(), twice(), twice()]);

      await requestNextRound.run({ sessionId: session.id });

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(3);
      expect([reasonOf(requests[1]), reasonOf(requests[2])]).toEqual([
        `${R(key)} ${R(key)}`,
        `${R(key)} ${R(key)}`,
      ]);
      const attempts = await proposalAttempts(session.id);
      expect(attempts[2]!.reason).toBe(
        `Accepted after the last retry, with no give-up line on "${key}".`,
      );
      expect(await storedGiveUp(session.id, key)).toEqual({
        giveUp: null,
        costNotStated: true,
      });
    });

    it("row 14c: a placement that is not awaiting placement is still checked for its line", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        placing([card("ghost", { giveUp: null, dependsOn: [] })]),
        round(),
      ]);

      await Promise.resolve(
        requestNextRound.run({ sessionId: session.id }),
      ).catch(() => null);

      const requests = proposeRequests(interviewer);
      expect(requests).toHaveLength(2);
      expect(reasonOf(requests[1])).toBe(
        `"ghost" in \`userDecisionPlacements\` is not a decision awaiting placement. ${R("ghost")}`,
      );
    });
  });

  describe("the round prompt and the check agree", () => {
    const flat = (s: string) => s.replace(/\s+/g, " ");

    it("the round prompt asks for the judgments and no level", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([round(proposed())]);
      await requestNextRound.run({ sessionId: session.id });
      const request = interviewer.requests[0]!;

      const bullet =
        "- Every entry of `proposedDecisions` and `userDecisionPlacements` also carries `giveUp`, `ownerCostly`, `closeCall`, `pureTaste` and `levelReason`. `ownerCostly` is true when a wrong pick would cost the owner money, users or trust, judged separately from `adrWorthy`: a price or a promise to users can be costly for the owner and cheap to rebuild. `closeCall` is true when reasonable people could pick differently among the choices. `pureTaste` is true when the question is a matter of preference you cannot judge: naming, wording, look. Do not report a level; the app derives it. `levelReason` is one line saying whether stakes or closeness drove the level. On a low-stakes close call it says the call was close but cheap to change later; on a taste question that is costly to change it says so. An entry with a recommendation (a `recommendedChoice` or `recommendedAnswer` text) and no `giveUp` is refused and asked again.";
      for (const primed of [false, true]) {
        expect(flat(buildPrompt(request, { primed }))).toContain(flat(bullet));
      }

      const reAsk =
        "It also carries `giveUp`, `ownerCostly`, `closeCall`, `pureTaste` and `levelReason`, judged for the updated question as in a round. A re-ask that leaves `recommendedAnswer` null keeps the stored recommendation, so it still needs `giveUp`.";
      const review = {
        ...request,
        kind: "review-stale" as const,
        reopenedDecisionKey: "shape",
        staleDecisionKeys: ["storage"],
      } as unknown as Parameters<typeof buildPrompt>[0];
      expect(flat(buildPrompt(review))).toContain(flat(reAsk));

      const reconfirm =
        "- `reconfirm` when the old answer still holds. Leave the question fields null, the choices empty, `recommendedChoice` null, and `giveUp`, `ownerCostly`, `closeCall`, `pureTaste` and `levelReason` null; give the reason it still holds.";
      expect(flat(buildPrompt(review))).toContain(flat(reconfirm));
    });

    it("every give-up and judgment shape the round prompt describes is accepted", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Should we support offline mode?",
        body: "",
      });
      const addedKey = added.key as string;
      const interviewer = scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [
              proposed({
                key: "stated",
                title: "Stated?",
                giveUp: "Gives up: one more line per card.",
                ownerCostly: true,
                closeCall: false,
                pureTaste: false,
                levelReason: "High stakes, clear answer.",
              }),
              proposed({
                key: "nothing",
                title: "Nothing?",
                adrWorthy: true,
                consequences: "Commits us to X.",
                giveUp:
                  "Gives up nothing: it beats every alternative on every count.",
                ownerCostly: false,
                closeCall: true,
                pureTaste: false,
                levelReason: "Costly to reverse and a close call.",
              }),
              proposed({
                key: "close",
                title: "Close?",
                giveUp: "Gives up: a slower first load.",
                ownerCostly: false,
                closeCall: true,
                pureTaste: false,
                levelReason: "Close, but cheap to change later.",
              }),
              proposed({
                key: "taste",
                title: "Taste?",
                giveUp: "Gives up: the other name.",
                ownerCostly: true,
                closeCall: true,
                pureTaste: true,
                levelReason: "A taste question, and costly to change.",
              }),
            ],
            pushBackResponses: [],
            userDecisionPlacements: [
              proposed({
                key: addedKey,
                giveUp: "Gives up: offline use.",
                ownerCostly: false,
                closeCall: false,
                pureTaste: false,
                levelReason: "Low stakes.",
              }),
            ],
            done: null,
          },
        },
        // Served only if the check sends the round back, so the count below fails on its own.
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [
              proposed({ key: "fallback", title: "Fallback?" }),
            ],
            pushBackResponses: [],
            userDecisionPlacements: [proposed({ key: addedKey })],
            done: null,
          },
        },
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(1);
      const tree = await getTree.run({ sessionId: session.id });
      const byKey = new Map(tree.decisions.map((d) => [d.key, d]));
      expect(
        ["stated", "nothing", "close", "taste", addedKey].map((key) => [
          key,
          byKey.get(key)?.attentionLevel,
          byKey.get(key)?.giveUp,
        ]),
      ).toEqual([
        ["stated", "confirm", "Gives up: one more line per card."],
        [
          "nothing",
          "think-it-through",
          "Gives up nothing: it beats every alternative on every count.",
        ],
        ["close", "quick-look", "Gives up: a slower first load."],
        ["taste", "your-taste", "Gives up: the other name."],
        [addedKey, "quick-look", "Gives up: offline use."],
      ]);
    });

    it("every ADR-worthy shape the round prompt describes is accepted", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Should we support offline mode?",
        body: "",
      });
      const addedKey = added.key as string;
      const interviewer = scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [
              proposed({
                key: "flagged",
                title: "Flagged?",
                adrWorthy: true,
                consequences: "Commits us to X.",
              }),
              proposed({
                key: "plain",
                title: "Plain?",
                adrWorthy: false,
                consequences: null,
              }),
            ],
            pushBackResponses: [],
            userDecisionPlacements: [
              proposed({
                key: addedKey,
                adrWorthy: true,
                consequences: "Rules out Y.",
              }),
            ],
            done: null,
          },
        },
      ]);

      await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(1);
      for (const primed of [false, true]) {
        const prompt = buildPrompt(interviewer.requests[0]!, { primed });
        expect(prompt).toContain("adrWorthy");
        expect(prompt).toContain("consequences");
      }
      const tree = await getTree.run({ sessionId: session.id });
      expect(
        tree.decisions.map((d) => [d.key, d.adrWorthy, d.consequences]),
      ).toEqual(
        expect.arrayContaining([
          ["flagged", true, "Commits us to X."],
          ["plain", false, null],
          [addedKey, true, "Rules out Y."],
        ]),
      );
    });
  });

  describe("user-added decisions", () => {
    it("sends a user-added decision to the interviewer and rejects a proposal that leaves it unplaced", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Should we support offline mode?",
        body: "Came to me in the shower.",
      });

      const interviewer = scriptInterviewer([
        round(),
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [],
            pushBackResponses: [],
            userDecisionPlacements: [
              proposed({
                key: added.key as string,
                dependsOn: [],
                ask: true,
                choices: ["Not yet", "From the start"],
                recommendedChoice: 0,
                recommendedAnswer: "Not for the first version.",
              }),
            ],
            done: null,
          },
        },
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(2);
      expect(interviewer.requests[0]).toMatchObject({
        userAddedDecisions: [
          {
            key: added.key,
            title: "Should we support offline mode?",
            body: "Came to me in the shower.",
          },
        ],
      });
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("needs a placement"),
      });

      const tree = await getTree.run({ sessionId: session.id });
      // A placement carries the choices, their rationales and the recommended
      // index the same way a proposal does: the user wrote the question, the
      // interviewer supplies everything needed to answer it.
      expect(tree.decisions).toMatchObject([
        {
          key: added.key,
          state: "frontier",
          choices: withRationales(["Not yet", "From the start"]),
          recommendedChoice: 0,
          recommendedChoiceLabel: "Not yet",
        },
      ]);
      expect(result.round?.decisions.map((card) => card.key)).toEqual([
        added.key,
      ]);
    });

    it("rejects a placement whose dependsOn dangles", async () => {
      const session = await aSession();
      const added = await addDecision.run({
        sessionId: session.id,
        title: "Add analytics?",
        body: "",
      });
      const bad = {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [
            proposed({
              key: added.key as string,
              dependsOn: ["never-proposed"],
              ask: false,
            }),
          ],
          done: null,
        },
      };
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(
        /neither an existing decision nor part of this proposal/,
      );
      expect(interviewer.requests).toHaveLength(3);
    });

    it("rejects a placement that does not match any decision awaiting placement", async () => {
      const session = await aSession();
      const bad = {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [
            proposed({ key: "not-awaiting", dependsOn: [], ask: false }),
          ],
          done: null,
        },
      };
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(/is not a decision awaiting placement/);
      expect(interviewer.requests).toHaveLength(3);
    });
  });

  describe("interviewer failures", () => {
    it("records malformed output as a failed turn and stores no decisions", async () => {
      const session = await aSession();
      scriptInterviewer([
        { kind: "propose-round", invalidResult: { proposedDecisions: "nope" } },
      ]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(/does not match the expected shape/);

      expect((await getTree.run({ sessionId: session.id })).decisions).toEqual(
        [],
      );
      expect(await getSession.run({ id: session.id })).toMatchObject({
        turnStatus: "failed",
        turnErrorCode: "malformed-output",
      });
    });

    it("records a rate limit under its own code so it is not read as a defect", async () => {
      const session = await aSession();
      scriptInterviewer([
        {
          kind: "propose-round",
          error: new InterviewerError(
            "rate-limited",
            "The Claude subscription's limit is reached.",
          ),
        },
      ]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow("The Claude subscription's limit is reached.");

      expect(await getSession.run({ id: session.id })).toMatchObject({
        turnStatus: "failed",
        turnErrorCode: "rate-limited",
        turnErrorMessage: "The Claude subscription's limit is reached.",
      });
    });

    it("lets a failed turn be retried", async () => {
      const session = await aSession();
      scriptInterviewer([
        {
          kind: "propose-round",
          error: new InterviewerError("failed", "The turn died."),
        },
        round(proposed()),
      ]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow("The turn died.");

      const retried = await requestNextRound.run({ sessionId: session.id });

      expect(retried.turnStatus).toBe("idle");
      expect(retried.turnError).toBeNull();
      expect(retried.round?.decisions).toHaveLength(1);
    });
  });

  describe("one at a time", () => {
    it("opens one card per round and drains the proposal without asking again", async () => {
      const session = await aSession({ answeringMode: "one-at-a-time" });
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "shape" }),
          proposed({ key: "tone", title: "How blunt should it be?" }),
        ),
      ]);

      const first = await requestNextRound.run({ sessionId: session.id });
      expect(first.round?.decisions.map((card) => card.key)).toEqual(["shape"]);
      expect(
        (await getTree.run({ sessionId: session.id })).decisions,
      ).toHaveLength(2);

      await saveDraftAnswer.run({
        decisionId: first.round!.decisions[0]!.id,
        answerKind: "accepted-recommendation",
      });
      const second = await submitRound.run({ id: first.round!.id });

      expect(second.round?.decisions.map((card) => card.key)).toEqual(["tone"]);
      expect(interviewer.requests).toHaveLength(1);
    });

    it("serves a decision unblocked by settling the round as its own round, without asking again", async () => {
      const session = await aSession({ answeringMode: "one-at-a-time" });
      const interviewer = scriptInterviewer([
        round(
          proposed({ key: "shape" }),
          proposed({
            key: "storage",
            title: "Where does the data live?",
            dependsOn: ["shape"],
            ask: false,
          }),
        ),
      ]);

      const first = await requestNextRound.run({ sessionId: session.id });
      expect(first.round?.decisions.map((card) => card.key)).toEqual(["shape"]);

      await saveDraftAnswer.run({
        decisionId: first.round!.decisions[0]!.id,
        answerKind: "accepted-recommendation",
      });
      const second = await submitRound.run({ id: first.round!.id });

      expect(second.round?.decisions.map((card) => card.key)).toEqual([
        "storage",
      ]);
      expect(interviewer.requests).toHaveLength(1);
    });
  });

  it("ends with no open round when the interviewer has nothing to propose", async () => {
    const session = await aSession();
    scriptInterviewer([round()]);

    const result = await requestNextRound.run({ sessionId: session.id });

    expect(result.round).toBeNull();
    expect(result.turnStatus).toBe("idle");
    expect((await getTree.run({ sessionId: session.id })).decisions).toEqual(
      [],
    );
  });

  it("shows an explored decision to the next round without its exploration record", async () => {
    const session = await aSession();
    await getDb().insert(schema.decisions).values({
      id: "d-storage",
      sessionId: session.id,
      key: "storage",
      questionTitle: "Where does the data live?",
      answerKind: "own-answer",
      currentAnswer: "A file",
      settledAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await seedExploration({
      sessionId: session.id,
      decisionId: "d-storage",
      state: "done",
      summary: {
        choices: [{ label: "Files", pros: "No server", cons: "No queries" }],
        recommendationChange: null,
      },
    });
    const interviewer = scriptInterviewer([round()]);

    await requestNextRound.run({ sessionId: session.id });

    const [storage] = interviewer.requests[0]!.context.decisions;
    expect(storage).toMatchObject({ key: "storage" });
    expect(storage).not.toHaveProperty("exploration");
  });

  it("shows the interviewer the settled tree on the next turn", async () => {
    const session = await aSession();
    const interviewer = scriptInterviewer([
      round(proposed({ key: "shape" })),
      round(
        proposed({
          key: "storage",
          title: "Where does the data live?",
          dependsOn: ["shape"],
        }),
      ),
    ]);

    const first = await requestNextRound.run({ sessionId: session.id });
    await saveDraftAnswer.run({
      decisionId: first.round!.decisions[0]!.id,
      answerKind: "own-answer",
      answer: "A workspace beside the tree",
    });
    await submitRound.run({ id: first.round!.id });

    expect(interviewer.requests[1]).toMatchObject({
      latestAnswers: [
        {
          decisionKey: "shape",
          kind: "own-answer",
          text: "A workspace beside the tree",
        },
      ],
      context: {
        decisions: [
          {
            key: "shape",
            state: "settled",
            answer: { kind: "own-answer", text: "A workspace beside the tree" },
          },
        ],
      },
    });
    expect(
      (await getCurrentRound.run({ sessionId: session.id })).round
        ?.decisions[0],
    ).toMatchObject({ key: "storage", state: "frontier" });
  });

  describe("done proposals", () => {
    it("accepts a done proposal that leaves nothing to ask, stores the summary, and opens no round", async () => {
      const session = await aSession();
      scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [],
            pushBackResponses: [],
            userDecisionPlacements: [],
            done: { summary: "Everything about grill-room is settled." },
          },
        },
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(result.round).toBeNull();
      expect(result.state).toBe("done-proposed");
      expect(result.doneSummary).toBe(
        "Everything about grill-room is settled.",
      );
      expect(await getSession.run({ id: session.id })).toMatchObject({
        state: "done-proposed",
        doneSummary: "Everything about grill-room is settled.",
      });
    });

    it("rejects a done proposal that still asks something, and retries with the reason", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        {
          kind: "propose-round",
          result: {
            proposedDecisions: [proposed({ key: "shape", ask: true })],
            pushBackResponses: [],
            userDecisionPlacements: [],
            done: { summary: "Nothing left." },
          },
        },
        round(proposed({ key: "shape" })),
      ]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(2);
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("cannot be done"),
      });
      expect(result.state).toBe("interviewing");
      expect(result.round?.decisions.map((card) => card.key)).toEqual([
        "shape",
      ]);
    });

    it("rejects a done proposal that leaves an existing decision still to ask, and gives up after two retries storing nothing", async () => {
      const session = await aSession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-tone",
        sessionId: session.id,
        key: "tone",
        questionTitle: "How blunt should it be?",
        dependsOnJson: "[]",
        createdAt: now,
        updatedAt: now,
      });
      const bad = {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [],
          done: { summary: "Nothing left." },
        },
      };
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow(/does not fit the design tree 3 times/);

      expect(interviewer.requests).toHaveLength(3);
      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("not actually done"),
      });
      expect(await getSession.run({ id: session.id })).toMatchObject({
        state: "interviewing",
        doneSummary: null,
        turnStatus: "failed",
        turnErrorCode: "invalid-proposal",
      });
      expect(
        (await getTree.run({ sessionId: session.id })).decisions,
      ).toMatchObject([{ key: "tone" }]);
    });

    it("opens a round and returns a done-proposed session to interviewing without asking the interviewer again, once one-at-a-time can serve an existing frontier decision", async () => {
      const session = await aSession({ answeringMode: "one-at-a-time" });
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-tone",
        sessionId: session.id,
        key: "tone",
        questionTitle: "How blunt should it be?",
        dependsOnJson: "[]",
        createdAt: now,
        updatedAt: now,
      });
      await getDb()
        .update(schema.sessions)
        .set({
          state: "done-proposed",
          doneSummary: "Nothing left, we thought.",
        })
        .where(eq(schema.sessions.id, session.id));
      const interviewer = scriptInterviewer([]);

      const result = await requestNextRound.run({ sessionId: session.id });

      expect(interviewer.requests).toHaveLength(0);
      expect(result.round?.decisions.map((card) => card.key)).toEqual(["tone"]);
      expect(result.state).toBe("interviewing");
      expect(result.doneSummary).toBeNull();
    });

    it("marks an existing spec not current when a round opens on a confirmed session", async () => {
      const session = await aSession({ answeringMode: "one-at-a-time" });
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: "decision-tone",
        sessionId: session.id,
        key: "tone",
        questionTitle: "How blunt should it be?",
        dependsOnJson: "[]",
        createdAt: now,
        updatedAt: now,
      });
      await getDb().insert(schema.specs).values({
        id: "spec-1",
        sessionId: session.id,
        markdown: "# Grill Room\n",
        current: true,
        createdAt: now,
        updatedAt: now,
      });
      await getDb()
        .update(schema.sessions)
        .set({ state: "confirmed" })
        .where(eq(schema.sessions.id, session.id));
      scriptInterviewer([]);

      await requestNextRound.run({ sessionId: session.id });

      const [spec] = await getDb()
        .select()
        .from(schema.specs)
        .where(eq(schema.specs.sessionId, session.id));
      expect(spec).toMatchObject({ current: false });
    });
  });
});

/**
 * A returning deferral and a push back change a decision's answer through
 * Answer change (`server/answer-change.ts`), and each block of writes lands in
 * one transaction. The tree is seeded directly, so each test starts from
 * exactly the state its row names.
 */
describe("request-next-round through Answer change", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  afterEach(() => {
    harness.recording = false;
    harness.log = [];
    harness.failDecisionsUpdateAt = 0;
    harness.failRoundDecisionsInsert = false;
  });

  const T0 = "2026-09-01T00:00:00.000Z";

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

  function seedSettled(
    sessionId: string,
    id: string,
    extra: Partial<typeof schema.decisions.$inferInsert> = {},
  ) {
    return seedDecision(sessionId, {
      id,
      answerKind: "own-answer",
      currentAnswer: `The answer to ${id}`,
      settledAt: T0,
      ...extra,
    });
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

  async function readSession(sessionId: string) {
    const [row] = await getDb()
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId));
    return row!;
  }

  async function specCurrent(sessionId: string) {
    const [spec] = await getDb()
      .select()
      .from(schema.specs)
      .where(eq(schema.specs.sessionId, sessionId));
    return spec!.current;
  }

  function roundsOf(sessionId: string) {
    return getDb()
      .select()
      .from(schema.rounds)
      .where(eq(schema.rounds.sessionId, sessionId));
  }

  /**
   * Row 8's start state: a one-at-a-time session that proposed done, with a
   * current spec and no open round. The deferred D is the only candidate; Y
   * carries a pending replacement by D, and D replaced Z.
   */
  async function aDoneProposedSessionWithAReturningDeferral() {
    const session = await aSession({ answeringMode: "one-at-a-time" });
    await seedDecision(session.id, {
      id: "d",
      answerKind: "deferred",
      currentAnswer: "later",
      reopenedAt: T0,
    });
    await seedSettled(session.id, "y", {
      supersededById: "d",
      supersessionAnswer: null,
      supersessionReason: "D replaces it.",
    });
    await seedSettled(session.id, "z", {
      replacedById: "d",
      replacedReason: "D replaced it.",
    });
    await getDb()
      .update(schema.sessions)
      .set({ state: "done-proposed", doneSummary: "Nothing left, we thought." })
      .where(eq(schema.sessions.id, session.id));
    await seedCurrentSpec(session.id);
    return session;
  }

  /**
   * Row 10's start state: a whole-round, interviewing session with a current
   * spec. The pushed-back P carries its own pending supersession by V, was
   * settled by W and replaced by U; Y carries a pending supersession by P,
   * and P replaced Z.
   */
  async function anInterviewingSessionWithAPushBack() {
    const session = await aSession();
    await seedSettled(session.id, "v");
    await seedSettled(session.id, "w");
    await seedSettled(session.id, "u");
    await seedDecision(session.id, {
      id: "p",
      answerKind: "pushed-back",
      currentAnswer: "too vague",
      supersededById: "v",
      supersessionAnswer: null,
      supersessionReason: "V replaces it.",
      settledById: "w",
      replacedById: "u",
      replacedReason: "U replaced it.",
    });
    await seedSettled(session.id, "y", {
      supersededById: "p",
      supersessionAnswer: null,
      supersessionReason: "P replaces it.",
    });
    await seedSettled(session.id, "z", {
      replacedById: "p",
      replacedReason: "P replaced it.",
    });
    return session;
  }

  /** A proposal of nothing but push-back responses withdrawing each key, with `explanation`. */
  function withdrawing(
    keys: string[],
    explanation: string,
    extra: {
      proposedDecisions?: ReturnType<typeof proposed>[];
      userDecisionPlacements?: ReturnType<typeof proposed>[];
    } = {},
  ) {
    return {
      kind: "propose-round" as const,
      result: {
        proposedDecisions: extra.proposedDecisions ?? [],
        pushBackResponses: keys.map((decisionKey) => ({
          decisionKey,
          response: "withdraw" as const,
          explanation,
          replacementKey: null,
        })),
        userDecisionPlacements: extra.userDecisionPlacements ?? [],
        done: null,
      },
    };
  }

  it("row 8: a returning deferral is unsettled: history, claims withdrawn, spec not current, reopen kept", async () => {
    const session = await aDoneProposedSessionWithAReturningDeferral();
    scriptInterviewer([]);

    const result = await requestNextRound.run({ sessionId: session.id });

    expect(result.round?.decisions.map((card) => card.id)).toEqual(["d"]);
    expect(await readDecision("d")).toMatchObject({
      currentAnswer: null,
      answerKind: null,
      reopenedAt: T0,
    });
    expect(await historyOf("d")).toMatchObject([
      { answer: "later", answerKind: "deferred" },
    ]);
    expect(await readDecision("y")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
    expect(await readDecision("z")).toMatchObject({ replacedById: null });
    expect(await specCurrent(session.id)).toBe(false);
  });

  it("row 8b: a deferral with no text still counts as a prior answer", async () => {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "e",
      answerKind: "deferred",
      currentAnswer: "",
    });
    scriptInterviewer([round()]);

    const result = await requestNextRound.run({ sessionId: session.id });

    expect(result.round?.decisions.map((card) => card.id)).toEqual(["e"]);
    expect(await historyOf("e")).toMatchObject([
      { answer: "", answerKind: "deferred" },
    ]);
  });

  it("clears pendingAsk on the cards a round opens", async () => {
    const session = await aSession();
    await seedDecision(session.id, {
      id: "e",
      answerKind: "deferred",
      currentAnswer: "later",
      pendingAsk: true,
    });
    scriptInterviewer([round()]);

    const result = await requestNextRound.run({ sessionId: session.id });

    expect(result.round?.decisions.map((card) => card.id)).toEqual(["e"]);
    expect((await readDecision("e")).pendingAsk).toBe(false);
  });

  it("row 9: rolls the round's opening back when placing its cards fails", async () => {
    const session = await aDoneProposedSessionWithAReturningDeferral();
    scriptInterviewer([]);
    const snapshot = async () => ({
      decisions: [
        await readDecision("d"),
        await readDecision("y"),
        await readDecision("z"),
      ],
      history: await historyOf("d"),
      rounds: await roundsOf(session.id),
      session: await readSession(session.id),
      spec: await specCurrent(session.id),
    });
    const before = await snapshot();
    expect(before.session).toMatchObject({ state: "done-proposed" });
    expect(before.spec).toBe(true);

    harness.failRoundDecisionsInsert = true;
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow("placing failed");
    harness.failRoundDecisionsInsert = false;

    expect(await snapshot()).toEqual(before);
  });

  it("row 10: a pushed-back decision is withdrawn: history, its own proposals and links cleared, claims withdrawn, spec not current", async () => {
    const session = await anInterviewingSessionWithAPushBack();
    await seedCurrentSpec(session.id);
    scriptInterviewer([withdrawing(["p"], "x")]);

    await requestNextRound.run({ sessionId: session.id });

    const history = await historyOf("p");
    expect(history).toMatchObject([
      {
        answer: "too vague",
        answerKind: "pushed-back",
        interviewerReason: "x",
      },
    ]);
    expect(await readDecision("p")).toMatchObject({
      withdrawnAt: history[0]!.recordedAt,
      currentAnswer: "too vague",
      answerKind: "pushed-back",
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
      settledById: null,
      replacedById: null,
    });
    expect(await readDecision("y")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
    expect(await readDecision("z")).toMatchObject({ replacedById: null });
    expect(await specCurrent(session.id)).toBe(false);
  });

  it("row 10c: a push back on a never-answered decision records no history", async () => {
    const session = await aSession();
    await seedDecision(session.id, { id: "n" });
    scriptInterviewer([withdrawing(["n"], "No longer needed.")]);

    await requestNextRound.run({ sessionId: session.id });

    expect((await readDecision("n")).withdrawnAt).toEqual(
      expect.stringMatching(/^\d{4}-/),
    );
    expect(await historyOf("n")).toEqual([]);
  });

  it("row 10b: rolls the whole proposal back when a placement fails after the push back", async () => {
    const session = await anInterviewingSessionWithAPushBack();
    const added = await addDecision.run({
      sessionId: session.id,
      title: "Should it work offline?",
    });
    await seedCurrentSpec(session.id);
    scriptInterviewer([
      withdrawing(["p"], "x", {
        proposedDecisions: [
          proposed({ key: "fresh", title: "A fresh question", ask: false }),
        ],
        userDecisionPlacements: [
          proposed({ key: added.key as string, ask: false }),
        ],
      }),
    ]);
    const before = await readDecision("p");

    // The push back's withdraw makes three `decisions` updates: its own and
    // two claim withdrawals. The fourth is the placement's.
    harness.failDecisionsUpdateAt = 4;
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow("decisions update failed");
    harness.failDecisionsUpdateAt = 0;

    expect(await readDecision("p")).toEqual(before);
    expect(await historyOf("p")).toEqual([]);
    const fresh = await getDb()
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.key, "fresh"));
    expect(fresh).toEqual([]);
  });

  it("runs every query of a round's opening through one transaction's handle", async () => {
    const session = await aDoneProposedSessionWithAReturningDeferral();
    scriptInterviewer([]);

    harness.recording = true;
    await requestNextRound.run({ sessionId: session.id });
    harness.recording = false;

    expect(spanHolding(harness.log, "tx update sessions")).toEqual([
      // the return to interviewing
      "tx update sessions",
      // the returning deferral's unsettle
      "tx select",
      "tx insert decisionHistory",
      "tx update decisions",
      "tx update decisions",
      "tx update decisions",
      "tx update specs",
      // the round, its card, and the card no longer pending
      "tx insert rounds",
      "tx insert roundDecisions",
      "tx update decisions",
    ]);
  });

  it("runs a round's opening on an interviewing session through one transaction's handle, with no return to interviewing", async () => {
    const session = await aSession();
    // A never-answered card opens beside the returning deferral: only the
    // deferral is unsettled.
    await seedDecision(session.id, { id: "n" });
    await seedDecision(session.id, {
      id: "e",
      answerKind: "deferred",
      currentAnswer: "later",
    });
    scriptInterviewer([round()]);

    harness.recording = true;
    await requestNextRound.run({ sessionId: session.id });
    harness.recording = false;

    expect(spanHolding(harness.log, "tx insert rounds")).toEqual([
      // the returning deferral's unsettle, with no session update before it
      "tx select",
      "tx insert decisionHistory",
      "tx update decisions",
      "tx update decisions",
      "tx update decisions",
      "tx update specs",
      // the round, its card, and the card no longer pending
      "tx insert rounds",
      "tx insert roundDecisions",
      "tx update decisions",
    ]);
  });

  it("accepts a push back on a key that is not in the tree, and withdraws nothing for it", async () => {
    const session = await aSession();
    await seedDecision(session.id, { id: "n" });
    scriptInterviewer([withdrawing(["no-such-key"], "x")]);

    await requestNextRound.run({ sessionId: session.id });

    expect((await readDecision("n")).withdrawnAt).toBeNull();
    expect(await historyOf("n")).toEqual([]);
  });

  it("stores a placement's dependsOn as the ids of the decisions it names", async () => {
    const session = await aSession();
    await seedSettled(session.id, "s");
    const added = await addDecision.run({
      sessionId: session.id,
      title: "Should it work offline?",
    });
    scriptInterviewer([
      {
        kind: "propose-round" as const,
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [
            proposed({ key: added.key as string, dependsOn: ["s"] }),
          ],
          done: null,
        },
      },
    ]);

    await requestNextRound.run({ sessionId: session.id });

    expect(
      JSON.parse((await readDecision(added.id as string)).dependsOnJson),
    ).toEqual(["s"]);
  });

  it("runs every query of a stored proposal through one transaction's handle", async () => {
    const session = await anInterviewingSessionWithAPushBack();
    const added = await addDecision.run({
      sessionId: session.id,
      title: "Should it work offline?",
    });
    scriptInterviewer([
      withdrawing(["p"], "x", {
        proposedDecisions: [
          proposed({ key: "fresh", title: "A fresh question" }),
        ],
        userDecisionPlacements: [proposed({ key: added.key as string })],
      }),
    ]);

    harness.recording = true;
    await requestNextRound.run({ sessionId: session.id });
    harness.recording = false;

    expect(spanHolding(harness.log, "tx insert decisions")).toEqual([
      // the proposed decision
      "tx insert decisions",
      // the push back's withdraw
      "tx select",
      "tx insert decisionHistory",
      "tx update decisions",
      "tx update decisions",
      "tx update decisions",
      "tx update specs",
      // the user-added decision's placement
      "tx update decisions",
    ]);
  });

  it("commits a done proposal's transaction before the done scan's first query", async () => {
    const session = await aSession();
    scriptInterviewer([
      {
        kind: "propose-round",
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [],
          done: { summary: "Everything about grill-room is settled." },
        },
      },
    ]);

    harness.recording = true;
    await requestNextRound.run({ sessionId: session.id });
    harness.recording = false;

    expect(
      harness.log.filter((entry) => entry.endsWith(" transaction")),
    ).toEqual(["db transaction"]);
    const begin = harness.log.indexOf("db transaction");
    // An empty span, then the done scan reading the tree outside it.
    expect(harness.log.slice(begin, begin + 3)).toEqual([
      "db transaction",
      "commit",
      "db select",
    ]);
  });
});

describe("get-current-round", () => {
  useTestDatabase();

  it("throws for a session id that does not exist", async () => {
    await expect(getCurrentRound.run({ sessionId: "missing" })).rejects.toThrow(
      "Session not found: missing",
    );
  });

  it("reports no round and an idle turn before the interview starts", async () => {
    const session = await aSession();

    expect(await getCurrentRound.run({ sessionId: session.id })).toEqual({
      sessionId: session.id,
      state: "interviewing",
      doneSummary: null,
      turnStatus: "idle",
      runningTurnKind: null,
      turnStartedAt: null,
      turnError: null,
      readiness: null,
      canEditIdea: true,
      openExplorationDecision: null,
      round: null,
    });
  });

  it("reports a working turn so a reload mid-turn shows the interviewer is busy", async () => {
    const session = await aSession();
    await getDb()
      .update(schema.sessions)
      .set({ turnStatus: "working", turnStartedAt: "2026-01-01T00:00:00.000Z" })
      .where(eq(schema.sessions.id, session.id));

    expect(await getCurrentRound.run({ sessionId: session.id })).toMatchObject({
      turnStatus: "working",
      turnStartedAt: "2026-01-01T00:00:00.000Z",
      round: null,
    });
  });

  describe("attention on the card", () => {
    afterEach(resetInterviewer);

    type Columns = {
      adrWorthy: boolean;
      giveUp: string | null;
      ownerCostly: boolean | null;
      closeCall: boolean | null;
      pureTaste: boolean | null;
      levelReason: string | null;
      costNotStated: boolean | null;
    };

    const pick = (view: {
      giveUp: string | null;
      costNotStated: boolean;
      attentionLevel: string | null;
      levelReason: string | null;
    }) => ({
      giveUp: view.giveUp,
      costNotStated: view.costNotStated,
      attentionLevel: view.attentionLevel,
      levelReason: view.levelReason,
    });

    /** A session whose open round holds one card, `shape`, with the given columns written directly. */
    async function aCardWith(columns: Columns) {
      const session = await aSession();
      scriptInterviewer([round(proposed())]);
      await requestNextRound.run({ sessionId: session.id });
      await getDb()
        .update(schema.decisions)
        .set(columns)
        .where(eq(schema.decisions.sessionId, session.id));
      return session;
    }

    async function cardFor(columns: Columns) {
      const session = await aCardWith(columns);
      const current = await getCurrentRound.run({ sessionId: session.id });
      const card = current.round?.decisions.find((d) => d.key === "shape");
      return pick(card!);
    }

    it("row 1: exposes the give-up line, a Confirm level and its reason", async () => {
      expect(
        await cardFor({
          adrWorthy: false,
          giveUp: "Gives up: one more line per card.",
          ownerCostly: true,
          closeCall: false,
          pureTaste: false,
          levelReason: "High stakes, clear answer.",
          costNotStated: null,
        }),
      ).toEqual({
        giveUp: "Gives up: one more line per card.",
        costNotStated: false,
        attentionLevel: "confirm",
        levelReason: "High stakes, clear answer.",
      });
    });

    it("row 2: counts adrWorthy as high stakes", async () => {
      expect(
        await cardFor({
          adrWorthy: true,
          giveUp: "Gives up nothing: it beats every alternative.",
          ownerCostly: false,
          closeCall: true,
          pureTaste: false,
          levelReason: "Costly to reverse and a close call.",
          costNotStated: null,
        }),
      ).toEqual({
        giveUp: "Gives up nothing: it beats every alternative.",
        costNotStated: false,
        attentionLevel: "think-it-through",
        levelReason: "Costly to reverse and a close call.",
      });
    });

    it("row 3: a low-stakes close call is a quick look", async () => {
      expect(
        await cardFor({
          adrWorthy: false,
          giveUp: null,
          ownerCostly: false,
          closeCall: true,
          pureTaste: false,
          levelReason: "Close, but cheap to change later.",
          costNotStated: null,
        }),
      ).toEqual({
        giveUp: null,
        costNotStated: false,
        attentionLevel: "quick-look",
        levelReason: "Close, but cheap to change later.",
      });
    });

    it("row 4: hides the reason when there are no judgments", async () => {
      expect(
        await cardFor({
          adrWorthy: false,
          giveUp: null,
          ownerCostly: null,
          closeCall: null,
          pureTaste: null,
          levelReason: "Stale reason.",
          costNotStated: null,
        }),
      ).toEqual({
        giveUp: null,
        costNotStated: false,
        attentionLevel: null,
        levelReason: null,
      });
    });

    it("row 5: exposes costNotStated", async () => {
      expect(
        await cardFor({
          adrWorthy: false,
          giveUp: null,
          ownerCostly: null,
          closeCall: null,
          pureTaste: null,
          levelReason: null,
          costNotStated: true,
        }),
      ).toEqual({
        giveUp: null,
        costNotStated: true,
        attentionLevel: null,
        levelReason: null,
      });
    });

    it("row 6: an ADR-worthy decision from before the judgments is not levelled", async () => {
      expect(
        await cardFor({
          adrWorthy: true,
          giveUp: null,
          ownerCostly: null,
          closeCall: null,
          pureTaste: null,
          levelReason: null,
          costNotStated: null,
        }),
      ).toEqual({
        giveUp: null,
        costNotStated: false,
        attentionLevel: null,
        levelReason: null,
      });
    });

    it("row 6a: a stated give-up line does not raise the level", async () => {
      expect(
        await cardFor({
          adrWorthy: false,
          giveUp: "Gives up: a slower first load.",
          ownerCostly: false,
          closeCall: false,
          pureTaste: false,
          levelReason: "Low stakes.",
          costNotStated: null,
        }),
      ).toEqual({
        giveUp: "Gives up: a slower first load.",
        costNotStated: false,
        attentionLevel: "quick-look",
        levelReason: "Low stakes.",
      });
    });

    it("the tree carries the same four keys as the round card", async () => {
      const session = await aCardWith({
        adrWorthy: false,
        giveUp: "Gives up: one more line per card.",
        ownerCostly: true,
        closeCall: false,
        pureTaste: false,
        levelReason: "High stakes, clear answer.",
        costNotStated: null,
      });
      const tree = await getTree.run({ sessionId: session.id });
      const decision = tree.decisions.find((d) => d.key === "shape");
      expect(pick(decision!)).toEqual({
        giveUp: "Gives up: one more line per card.",
        costNotStated: false,
        attentionLevel: "confirm",
        levelReason: "High stakes, clear answer.",
      });
    });
  });
});

/*
 * Readiness is judged and edited only before the first round, and read back
 * through `get-current-round`, so its actions travel with this file rather than
 * adding another test database to the suite.
 */
describe("idea readiness", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  function judged(
    overrides: Parameters<typeof anAssessReadinessResult>[0] = {},
  ) {
    return {
      kind: "assess-readiness" as const,
      result: anAssessReadinessResult(overrides),
    };
  }

  async function setTurnWorking(sessionId: string) {
    await getDb()
      .update(schema.sessions)
      .set({ turnStatus: "working", turnStartedAt: new Date().toISOString() })
      .where(eq(schema.sessions.id, sessionId));
  }

  describe("assess-readiness", () => {
    it("stores the verdict with the idea it judged and returns it", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        judged({ verdict: "not-ready", missing: ["A buildable objective"] }),
      ]);

      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(readiness).toMatchObject({
        ideaJudged: session.idea,
        result: { verdict: "not-ready", missing: ["A buildable objective"] },
      });
      expect(readiness?.judgedAt).toBeTruthy();
      expect(interviewer.requests[0]).toMatchObject({
        kind: "assess-readiness",
        rejectionReason: null,
        context: {
          idea: session.idea,
          conversationId: null,
          decisions: [],
        },
      });
      expect(
        (await getCurrentRound.run({ sessionId: session.id })).readiness,
      ).toEqual(readiness);
    });

    it("leaves the interview's conversation and model untouched", async () => {
      const session = await aSession();
      scriptInterviewer([
        { ...judged(), conversationId: "judge-conversation" },
      ]);

      await assessReadiness.run({ sessionId: session.id });

      expect(await getSession.run({ id: session.id })).toMatchObject({
        conversationId: null,
        modelLocked: false,
        turnStatus: "idle",
      });
    });

    it("refuses once the session has a round", async () => {
      const session = await aSession();
      scriptInterviewer([round(proposed())]);
      await requestNextRound.run({ sessionId: session.id });

      await expect(
        assessReadiness.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "has-rounds" });
    });

    it("refuses while a turn is working", async () => {
      const session = await aSession();
      await setTurnWorking(session.id);

      await expect(
        assessReadiness.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "turn-working" });
    });

    it("refuses a session that is not interviewing", async () => {
      const session = await aSession();
      await getDb()
        .update(schema.sessions)
        .set({ state: "done-proposed" })
        .where(eq(schema.sessions.id, session.id));

      await expect(
        assessReadiness.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "wrong-session-state" });
    });

    it("sends back a ready verdict that contradicts its own findings", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        judged({ evidence: [], objectiveIsProcess: true }),
        judged({
          evidence: [],
          objectiveIsProcess: true,
          verdict: "not-ready",
        }),
      ]);

      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(readiness?.result.verdict).toBe("not-ready");
      expect(interviewer.requests[1]?.rejectionReason).toMatch(
        /at least one evidence item.*not a process/,
      );
    });

    it("sends back a ready verdict whose only evidence restates the objective", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        judged({
          evidence: [
            ideaEvidence(
              "A local app that grills me about an idea until it is decided",
            ),
          ],
          objective:
            "A local app that grills me about an idea until it is decided.",
        }),
        judged({ verdict: "not-ready" }),
      ]);

      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(readiness?.result.verdict).toBe("not-ready");
      expect(interviewer.requests[1]?.rejectionReason).toMatch(
        /restates the idea's goal/,
      );
    });

    it("sends back a ready verdict whose only evidence is the whole idea, quoted verbatim", async () => {
      const session = await aSession();
      const interviewer = scriptInterviewer([
        judged({
          evidence: [ideaEvidence(session.idea)],
          objective: "A book tracking app.",
        }),
        judged({ verdict: "not-ready" }),
      ]);

      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(readiness?.result.verdict).toBe("not-ready");
      expect(interviewer.requests[1]?.rejectionReason).toMatch(
        /restates the idea's goal/,
      );
    });

    it("fails the turn once every attempt contradicts itself, storing nothing", async () => {
      const session = await aSession();
      const tooManyUnknowns = judged({
        unknowns: ["a", "b", "c", "d", "e", "f"],
      });
      scriptInterviewer([tooManyUnknowns, tooManyUnknowns, tooManyUnknowns]);

      await expect(
        assessReadiness.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "invalid-readiness" });

      expect(
        await getCurrentRound.run({ sessionId: session.id }),
      ).toMatchObject({
        turnStatus: "failed",
        turnError: { code: "invalid-readiness" },
        readiness: null,
      });
    });

    it("fails the turn when every attempt's evidence only restates the idea, storing nothing", async () => {
      const session = await aSession();
      const restatedOnly = judged({
        evidence: [ideaEvidence(session.idea)],
        objective: "A book tracking app.",
      });
      scriptInterviewer([restatedOnly, restatedOnly, restatedOnly]);

      await expect(
        assessReadiness.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "invalid-readiness" });

      expect(
        await getCurrentRound.run({ sessionId: session.id }),
      ).toMatchObject({
        turnStatus: "failed",
        turnError: { code: "invalid-readiness" },
        readiness: null,
      });
    });

    it("records an interviewer failure on the turn", async () => {
      const session = await aSession();
      scriptInterviewer([
        {
          kind: "assess-readiness",
          error: new InterviewerError("rate-limited", "Limit reached."),
        },
      ]);

      await expect(
        assessReadiness.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "rate-limited" });

      expect(await getSession.run({ id: session.id })).toMatchObject({
        turnStatus: "failed",
        turnErrorCode: "rate-limited",
        readinessJson: null,
      });
    });

    describe("turn records", () => {
      it("records a clean judgment as one successful attempt, on the session's model, linked to the session", async () => {
        const session = await aSession();
        scriptInterviewer([judged()]);

        await assessReadiness.run({ sessionId: session.id });

        const latest = await findLatestTurn({
          sessionId: session.id,
          turnKind: "assess-readiness",
        });
        expect(latest).not.toBeNull();
        const turn = await getTurn.run({ turnId: latest!.id });
        expect(turn).toMatchObject({
          sessionId: session.id,
          turnKind: "assess-readiness",
          model: session.model,
          outcome: "succeeded",
        });
        expect(turn.runs).toHaveLength(1);
        expect(turn.runs[0]!.attempts).toEqual([
          expect.objectContaining({ attemptNumber: 1, kind: "success" }),
        ]);
        expect((await getSession.run({ id: session.id })).readinessTurnId).toBe(
          turn.id,
        );
      });

      it("keeps no turn linked once retries are exhausted", async () => {
        const session = await aSession();
        const tooManyUnknowns = judged({
          unknowns: ["a", "b", "c", "d", "e", "f"],
        });
        scriptInterviewer([tooManyUnknowns, tooManyUnknowns, tooManyUnknowns]);

        await expect(
          assessReadiness.run({ sessionId: session.id }),
        ).rejects.toMatchObject({ errorCode: "invalid-readiness" });

        const latest = await findLatestTurn({
          sessionId: session.id,
          turnKind: "assess-readiness",
        });
        expect(latest).not.toBeNull();
        expect(latest!.outcome).toBe("invalid-readiness");
        expect(
          (await getSession.run({ id: session.id })).readinessTurnId,
        ).toBeNull();
      });
    });
  });

  describe("assess-readiness with a project", () => {
    it("runs the scout, then the judge, when there is no current report", async () => {
      const { session } = await aSessionWithProject();
      const interviewer = scriptInterviewer([
        { kind: "scout-project", result: aScoutProjectResult() },
        judged(),
      ]);

      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(interviewer.requests.map((request) => request.kind)).toEqual([
        "scout-project",
        "assess-readiness",
      ]);
      const judgeRequest = interviewer.requests[1]!;
      expect(judgeRequest.kind).toBe("assess-readiness");
      expect(judgeRequest).toMatchObject({
        scoutReport: {
          stale: false,
          proposedDecisions: [
            expect.objectContaining({
              key: "no-message-broker",
              disposition: "undecided",
            }),
          ],
        },
      });

      const { report } = await getScoutReport.run({ sessionId: session.id });
      expect(readiness?.scoutReportId).toBe(report!.id);

      expect(
        await findLatestTurn({
          sessionId: session.id,
          turnKind: "scout-project",
        }),
      ).not.toBeNull();
      expect(
        await findLatestTurn({
          sessionId: session.id,
          turnKind: "assess-readiness",
        }),
      ).not.toBeNull();
    });

    it("runs only the judge when a current report already exists", async () => {
      const { session } = await aSessionWithProject();
      scriptInterviewer([
        { kind: "scout-project", result: aScoutProjectResult() },
      ]);
      await scoutProject.run({ sessionId: session.id });
      const { report: existingReport } = await getScoutReport.run({
        sessionId: session.id,
      });

      const interviewer = scriptInterviewer([judged()]);
      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(interviewer.requests).toHaveLength(1);
      expect(interviewer.requests[0]?.kind).toBe("assess-readiness");
      expect(readiness?.scoutReportId).toBe(existingReport!.id);
    });

    it("refuses repo evidence whose citation does not resolve in the project, and asks again", async () => {
      const { session } = await aSessionWithProject();
      const interviewer = scriptInterviewer([
        { kind: "scout-project", result: aScoutProjectResult() },
        judged({
          evidence: [
            repoEvidence("Ingest runs on a queue.", "docs/missing.md:1"),
          ],
        }),
        judged(),
      ]);

      await assessReadiness.run({ sessionId: session.id });

      const judgeRequests = interviewer.requests.filter(
        (request) => request.kind === "assess-readiness",
      );
      expect(judgeRequests).toHaveLength(2);
      expect(
        (judgeRequests[1] as { rejectionReason: string | null })
          .rejectionReason,
      ).toMatch(/does not exist in the project/);
    });

    it("does not flag a repo evidence item that echoes the objective, only idea items", async () => {
      const { session } = await aSessionWithProject();
      const interviewer = scriptInterviewer([
        { kind: "scout-project", result: aScoutProjectResult() },
        judged({
          evidence: [repoEvidence(session.idea, "docs/adr/0003-queue.md:1-2")],
          objective: session.idea,
          objectiveIsProcess: false,
          unknowns: [],
        }),
      ]);

      const { readiness } = await assessReadiness.run({
        sessionId: session.id,
      });

      expect(readiness?.result.verdict).toBe("ready");
      expect(
        interviewer.requests.filter(
          (request) => request.kind === "assess-readiness",
        ),
      ).toHaveLength(1);
    });
  });

  describe("update-session-idea", () => {
    it("trims and stores the idea, clears readiness, and bumps activity", async () => {
      const session = await aSession();
      scriptInterviewer([judged()]);
      await assessReadiness.run({ sessionId: session.id });
      await getDb()
        .update(schema.sessions)
        .set({ updatedAt: "2024-01-01T00:00:00.000Z" })
        .where(eq(schema.sessions.id, session.id));

      const updated = await updateSessionIdea.run({
        sessionId: session.id,
        idea: "  Build a readiness judge for ideas.  ",
      });

      expect(updated).toMatchObject({
        idea: "Build a readiness judge for ideas.",
        readinessJson: null,
      });
      expect(updated?.updatedAt > "2024-01-01T00:00:00.000Z").toBe(true);
      expect(
        (await getCurrentRound.run({ sessionId: session.id })).readiness,
      ).toBeNull();
    });

    it("refuses an empty idea", async () => {
      const session = await aSession();

      await expect(
        updateSessionIdea.run({ sessionId: session.id, idea: "   " }),
      ).rejects.toMatchObject({ errorCode: "idea-required" });
    });

    it("refuses once the session has a round", async () => {
      const session = await aSession();
      scriptInterviewer([round(proposed())]);
      await requestNextRound.run({ sessionId: session.id });

      await expect(
        updateSessionIdea.run({ sessionId: session.id, idea: "Another idea" }),
      ).rejects.toMatchObject({ errorCode: "has-rounds" });
    });

    it("refuses while a turn is working", async () => {
      const session = await aSession();
      await setTurnWorking(session.id);

      await expect(
        updateSessionIdea.run({ sessionId: session.id, idea: "Another idea" }),
      ).rejects.toMatchObject({ errorCode: "turn-working" });
    });
  });

  describe("reading readiness back", () => {
    it("reads a judgment of an earlier idea as absent", async () => {
      const session = await aSession();
      scriptInterviewer([judged()]);
      await assessReadiness.run({ sessionId: session.id });
      await getDb()
        .update(schema.sessions)
        .set({ idea: "An idea changed behind the judgment's back" })
        .where(eq(schema.sessions.id, session.id));

      expect(
        (await getCurrentRound.run({ sessionId: session.id })).readiness,
      ).toBeNull();
    });

    it("a judgment goes stale when its report does", async () => {
      const { session } = await aSessionWithProject();
      scriptInterviewer([
        { kind: "scout-project", result: aScoutProjectResult() },
        judged(),
      ]);
      await assessReadiness.run({ sessionId: session.id });

      expect(
        (await getCurrentRound.run({ sessionId: session.id })).readiness,
      ).not.toBeNull();

      // A re-run replaces the report the judgment was made from. It must
      // account for the previous report's decision to be accepted.
      scriptInterviewer([
        {
          kind: "scout-project",
          result: aScoutProjectResult({
            previousDecisions: [
              {
                key: "no-message-broker",
                change: "unchanged",
                statement: null,
              },
            ],
          }),
        },
      ]);
      await scoutProject.run({ sessionId: session.id });

      expect(
        (await getCurrentRound.run({ sessionId: session.id })).readiness,
      ).toBeNull();
    });

    it("reads an old stored judgment, from before evidence carried a source", async () => {
      const session = await aSession();
      const legacy = {
        ideaJudged: session.idea,
        judgedAt: "2026-01-01T00:00:00.000Z",
        result: {
          evidence: ["A fact from before evidence had a source"],
          objective:
            "A local app that interviews the user until an idea is decided.",
          objectiveIsProcess: false,
          expectedOutcome: "A settled set of decisions for the idea.",
          unknowns: [],
          verdict: "ready",
          missing: [],
        },
      };
      await getDb()
        .update(schema.sessions)
        .set({ readinessJson: JSON.stringify(legacy) })
        .where(eq(schema.sessions.id, session.id));

      const readiness = (await getCurrentRound.run({ sessionId: session.id }))
        .readiness;
      expect(readiness).toMatchObject({
        scoutReportId: null,
        result: {
          evidence: [
            {
              text: "A fact from before evidence had a source",
              source: "idea",
              citation: null,
            },
          ],
        },
      });
    });

    it("lets the idea be edited only before the first round and while idle", async () => {
      const session = await aSession();
      const canEdit = async () =>
        (await getCurrentRound.run({ sessionId: session.id })).canEditIdea;

      expect(await canEdit()).toBe(true);

      await setTurnWorking(session.id);
      expect(await canEdit()).toBe(false);

      await getDb()
        .update(schema.sessions)
        .set({ turnStatus: "idle" })
        .where(eq(schema.sessions.id, session.id));
      scriptInterviewer([round(proposed())]);
      await requestNextRound.run({ sessionId: session.id });
      expect(await canEdit()).toBe(false);
    });
  });

  describe("starting past a not-ready verdict", () => {
    const M = ["A single buildable thing, not a method for deciding one"];
    const T0 = new Date("2026-10-31T09:00:00.000Z");
    const T1 = new Date("2026-10-31T10:00:00.000Z");
    const T2 = new Date("2026-10-31T11:00:00.000Z");

    afterEach(() => {
      vi.useRealTimers();
    });

    function at(time: Date) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(time);
    }

    async function storedOverride(sessionId: string): Promise<unknown> {
      const [row] = await getDb()
        .select({ json: schema.sessions.readinessOverrideJson })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      return row?.json == null ? null : JSON.parse(row.json);
    }

    /** A session judged not ready, missing `M`, at T0, with no rounds. */
    async function judgedNotReady() {
      const session = await aSession();
      at(T0);
      scriptInterviewer([judged({ verdict: "not-ready", missing: M })]);
      await assessReadiness.run({ sessionId: session.id });
      return session;
    }

    async function startedWithFailingTurn() {
      const session = await judgedNotReady();
      at(T1);
      scriptInterviewer([
        {
          kind: "propose-round",
          error: new InterviewerError("failed", "The turn died."),
        },
      ]);
      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toThrow("The turn died.");
      return session;
    }

    const rowOneOverride = {
      missing: M,
      verdictJudgedAt: T0.toISOString(),
      at: T1.toISOString(),
    };

    it("row 1: records the not-ready verdict and opens the first round", async () => {
      const session = await judgedNotReady();
      at(T1);
      scriptInterviewer([round(proposed())]);

      const opened = await requestNextRound.run({ sessionId: session.id });

      expect(opened.round?.decisions).toHaveLength(1);
      expect(await storedOverride(session.id)).toEqual(rowOneOverride);
    });

    it("row 2: records nothing past a ready verdict", async () => {
      const session = await aSession();
      scriptInterviewer([judged({ verdict: "ready" })]);
      await assessReadiness.run({ sessionId: session.id });
      scriptInterviewer([round(proposed())]);

      const opened = await requestNextRound.run({ sessionId: session.id });

      expect(opened.round?.decisions).toHaveLength(1);
      expect(await storedOverride(session.id)).toBeNull();
    });

    it("row 3: records nothing without a verdict", async () => {
      const session = await aSession();
      scriptInterviewer([round(proposed())]);

      const opened = await requestNextRound.run({ sessionId: session.id });

      expect(opened.round?.decisions).toHaveLength(1);
      expect(await storedOverride(session.id)).toBeNull();
    });

    it("row 4: records nothing past a not-ready verdict of an earlier idea", async () => {
      const session = await aSession();
      await getDb()
        .update(schema.sessions)
        .set({
          readinessJson: JSON.stringify({
            ideaJudged: "An earlier idea, since replaced.",
            result: anAssessReadinessResult({
              verdict: "not-ready",
              missing: M,
            }),
            judgedAt: T0.toISOString(),
            scoutReportId: null,
          }),
        })
        .where(eq(schema.sessions.id, session.id));
      scriptInterviewer([round(proposed())]);

      await requestNextRound.run({ sessionId: session.id });

      expect(await storedOverride(session.id)).toBeNull();
    });

    it("row 5: records nothing past a verdict whose scout report has gone stale", async () => {
      const { session } = await aSessionWithProject();
      scriptInterviewer([
        { kind: "scout-project", result: aScoutProjectResult() },
        judged({ verdict: "not-ready", missing: M }),
      ]);
      await assessReadiness.run({ sessionId: session.id });
      scriptInterviewer([
        {
          kind: "scout-project",
          result: aScoutProjectResult({
            previousDecisions: [
              {
                key: "no-message-broker",
                change: "unchanged",
                statement: null,
              },
            ],
          }),
        },
      ]);
      await scoutProject.run({ sessionId: session.id });
      scriptInterviewer([round(proposed())]);

      await requestNextRound.run({ sessionId: session.id });

      expect(await storedOverride(session.id)).toBeNull();
    });

    it("row 6: leaves the override as it was once a round exists", async () => {
      const session = await judgedNotReady();
      at(T1);
      scriptInterviewer([
        round(proposed()),
        round(proposed({ key: "tone", title: "How blunt should it be?" })),
      ]);
      const first = await requestNextRound.run({ sessionId: session.id });
      await saveDraftAnswer.run({
        decisionId: first.round!.decisions[0]!.id,
        answerKind: "accepted-recommendation",
      });

      at(T2);
      await submitRound.run({ id: first.round!.id });
      await requestNextRound.run({ sessionId: session.id });

      expect(await storedOverride(session.id)).toEqual(rowOneOverride);
    });

    it("row 7: records nothing when a working turn refuses the request", async () => {
      const session = await judgedNotReady();
      await setTurnWorking(session.id);

      await expect(
        requestNextRound.run({ sessionId: session.id }),
      ).rejects.toMatchObject({ errorCode: "turn-in-progress" });

      expect(await storedOverride(session.id)).toBeNull();
    });

    it("row 8: keeps the override when the first round's turn fails", async () => {
      const session = await startedWithFailingTurn();

      expect(await storedOverride(session.id)).toEqual(rowOneOverride);
    });

    it("row 8b: a second start overwrites the override, changing only when", async () => {
      const session = await startedWithFailingTurn();
      at(T2);
      scriptInterviewer([round(proposed())]);

      await requestNextRound.run({ sessionId: session.id });

      expect(await storedOverride(session.id)).toEqual({
        missing: M,
        verdictJudgedAt: T0.toISOString(),
        at: T2.toISOString(),
      });
    });

    it("row 9: editing the idea clears the override", async () => {
      const session = await startedWithFailingTurn();

      const updated = await updateSessionIdea.run({
        sessionId: session.id,
        idea: "Build a readiness judge for ideas.",
      });

      expect(updated?.readinessJson).toBeNull();
      expect(await storedOverride(session.id)).toBeNull();
    });

    it("row 10: judging the idea again clears the override", async () => {
      const session = await startedWithFailingTurn();
      scriptInterviewer([judged({ verdict: "not-ready", missing: M })]);

      await assessReadiness.run({ sessionId: session.id });

      expect(await storedOverride(session.id)).toBeNull();
    });
  });
});

describe("propose-round turn records", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** The session's latest propose-round turn, read back through `get-turn`. */
  async function proposalTurn(sessionId: string) {
    const latest = await findLatestTurn({
      sessionId,
      turnKind: "propose-round",
    });
    expect(latest).not.toBeNull();
    return getTurn.run({ turnId: latest!.id });
  }

  async function onlyRunAttempts(sessionId: string) {
    const turn = await proposalTurn(sessionId);
    expect(turn.runs).toHaveLength(1);
    return turn.runs[0]!.attempts;
  }

  async function roundTurnIds(sessionId: string) {
    const rows = await getDb()
      .select()
      .from(schema.rounds)
      .where(eq(schema.rounds.sessionId, sessionId));
    return rows.map((row) => row.turnId);
  }

  /** The session already has a conversation, so the next turn resumes it. */
  async function withConversation(sessionId: string) {
    await getDb()
      .update(schema.sessions)
      .set({ conversationId: "earlier-conversation" })
      .where(eq(schema.sessions.id, sessionId));
  }

  const offFrontier = () => ({
    kind: "propose-round" as const,
    result: treeRuleViolation.offFrontier(),
  });
  const unknownKey = () => ({
    kind: "propose-round" as const,
    result: treeRuleViolation.unknownKey(),
  });

  it("records a clean turn as exactly one successful attempt, on the session's model, linked to its round", async () => {
    const session = await aSession();
    const clean = round(proposed({ key: "shape" }));
    scriptInterviewer([clean]);

    await requestNextRound.run({ sessionId: session.id });

    const turn = await proposalTurn(session.id);
    expect(turn).toMatchObject({
      sessionId: session.id,
      turnKind: "propose-round",
      model: "sonnet",
      outcome: "succeeded",
    });
    expect(turn.completedAt).not.toBeNull();
    expect(turn.totalElapsedMs).toBeGreaterThanOrEqual(0);
    expect(turn.runs).toHaveLength(1);
    expect(turn.runs[0]).toMatchObject({ runNumber: 1, manualRetry: false });
    expect(turn.runs[0]!.attempts).toEqual([
      expect.objectContaining({
        attemptNumber: 1,
        kind: "success",
        reason: null,
        rawOutput: JSON.stringify(clean.result),
      }),
    ]);
    expect(turn.runs[0]!.attempts[0]!.durationMs).toBeGreaterThanOrEqual(0);
    expect(await roundTurnIds(session.id)).toEqual([turn.id]);
  });

  it("exposes the round's turn id through get-current-round and list-rounds, and the live turn through get-latest-turn", async () => {
    const session = await aSession();
    scriptInterviewer([
      round(proposed({ key: "shape" })),
      round(proposed({ key: "tone", title: "How blunt should it be?" })),
    ]);

    const opened = await requestNextRound.run({ sessionId: session.id });
    const turn = await proposalTurn(session.id);
    expect(opened.round?.turnId).toBe(turn.id);
    expect(
      await getLatestTurn.run({
        sessionId: session.id,
        turnKind: "propose-round",
      }),
    ).toMatchObject({ id: turn.id });

    await saveDraftAnswer.run({
      decisionId: opened.round!.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    await submitRound.run({ id: opened.round!.id });

    const history = await listRounds.run({ sessionId: session.id });
    expect(history.rounds[0]?.turnId).toBe(turn.id);
  });

  it("reads no turn from get-latest-turn for a kind the session has never run", async () => {
    const session = await aSession();

    expect(
      await getLatestTurn.run({
        sessionId: session.id,
        turnKind: "propose-round",
      }),
    ).toBeNull();
  });

  it("records each refusal as its own attempt with the reason sent back, then the success, numbered upward", async () => {
    const session = await aSession();
    const first = offFrontier();
    const second = unknownKey();
    const accepted = round(proposed({ key: "shape" }));
    const interviewer = scriptInterviewer([first, second, accepted]);

    await requestNextRound.run({ sessionId: session.id });

    const attempts = await onlyRunAttempts(session.id);
    expect(
      attempts.map(({ attemptNumber, kind }) => ({ attemptNumber, kind })),
    ).toEqual([
      { attemptNumber: 1, kind: "tree-rule-refusal" },
      { attemptNumber: 2, kind: "tree-rule-refusal" },
      { attemptNumber: 3, kind: "success" },
    ]);
    expect(attempts[0]!.reason).toBe(
      (interviewer.requests[1] as { rejectionReason: string | null })
        .rejectionReason,
    );
    expect(attempts[0]!.reason).toContain("not on the frontier");
    expect(attempts[1]!.reason).toBe(
      (interviewer.requests[2] as { rejectionReason: string | null })
        .rejectionReason,
    );
    expect(attempts[1]!.reason).toContain("fake-no-such-decision");
    expect(attempts[2]!.reason).toBeNull();
    expect(attempts.map((attempt) => attempt.rawOutput)).toEqual([
      JSON.stringify(first.result),
      JSON.stringify(second.result),
      JSON.stringify(accepted.result),
    ]);
    const turn = await proposalTurn(session.id);
    expect(turn.outcome).toBe("succeeded");
    expect(await roundTurnIds(session.id)).toEqual([turn.id]);
  });

  it("a give-up gap let through on the last attempt is noted on that attempt", async () => {
    const session = await aSession();
    const R = (key: string) =>
      `Decision "${key}" has a recommendation but no \`giveUp\`. Say what the recommended choice gives up against the best alternative, or say plainly that it gives up nothing because it beats every alternative on every count.`;
    const card = (key: string, giveUp: string | null) =>
      proposed({ key, title: `What about ${key}?`, giveUp });
    const gap = (storageLine: string) =>
      round(
        card("storage", storageLine),
        card("budget", null),
        card("naming", "Gives up: the shorter name."),
      );
    scriptInterviewer([
      gap("Gives up: speed."),
      gap("Gives up: speed."),
      gap("Gives up: speed, third try."),
    ]);

    await requestNextRound.run({ sessionId: session.id });

    const attempts = await onlyRunAttempts(session.id);
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      "tree-rule-refusal",
      "tree-rule-refusal",
      "success",
    ]);
    expect(attempts[0]!.reason).toBe(R("budget"));
    expect(attempts[1]!.reason).toBe(R("budget"));
    expect(attempts[2]!.reason).toBe(
      'Accepted after the last retry, with no give-up line on "budget".',
    );
  });

  it("a corrected give-up line leaves no note", async () => {
    const session = await aSession();
    const card = (key: string, giveUp: string | null) =>
      proposed({ key, title: `What about ${key}?`, giveUp });
    scriptInterviewer([
      round(
        card("storage", "Gives up: speed."),
        card("budget", null),
        card("naming", "Gives up: the shorter name."),
      ),
      round(
        card("storage", "Gives up: speed."),
        card("budget", "Gives up: a monthly fee."),
        card("naming", "Gives up: the shorter name."),
      ),
    ]);

    await requestNextRound.run({ sessionId: session.id });

    const attempts = await onlyRunAttempts(session.id);
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      "tree-rule-refusal",
      "success",
    ]);
    expect(attempts[1]!.reason).toBeNull();
  });

  it("stops a turn whose budget is spent and keeps every attempt", async () => {
    const session = await aSession();
    const interviewer = scriptInterviewer([
      offFrontier(),
      offFrontier(),
      offFrontier(),
    ]);

    const failure = await Promise.resolve(
      requestNextRound.run({ sessionId: session.id }),
    ).then(
      () => null,
      (error: Error) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect(interviewer.requests).toHaveLength(3);
    const turn = await proposalTurn(session.id);
    expect(turn.outcome).toBe("invalid-proposal");
    expect(turn.completedAt).not.toBeNull();
    const attempts = turn.runs[0]!.attempts;
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      "tree-rule-refusal",
      "tree-rule-refusal",
      "tree-rule-refusal",
    ]);
    expect(attempts.every((attempt) => attempt.rawOutput != null)).toBe(true);
    expect(failure!.message).toContain(`Last reason: ${attempts[2]!.reason}`);
    expect(await getSession.run({ id: session.id })).toMatchObject({
      turnStatus: "failed",
      turnErrorCode: "invalid-proposal",
    });
  });

  it("records a resume fallback as its own attempt with no output", async () => {
    const session = await aSession();
    await withConversation(session.id);
    scriptInterviewer([
      withResumeFallback(
        round(proposed({ key: "shape" })),
        "No conversation found.",
      ),
    ]);

    await requestNextRound.run({ sessionId: session.id });

    expect(await onlyRunAttempts(session.id)).toEqual([
      expect.objectContaining({
        attemptNumber: 1,
        kind: "resume-fallback",
        reason: "No conversation found.",
        rawOutput: null,
      }),
      expect.objectContaining({ attemptNumber: 2, kind: "success" }),
    ]);
  });

  it("does not spend the rejection budget on a resume fallback", async () => {
    const session = await aSession();
    await withConversation(session.id);
    const interviewer = scriptInterviewer([
      withResumeFallback(offFrontier()),
      offFrontier(),
      round(proposed({ key: "shape" })),
    ]);

    await requestNextRound.run({ sessionId: session.id });

    expect(interviewer.requests).toHaveLength(3);
    const turn = await proposalTurn(session.id);
    expect(turn.outcome).toBe("succeeded");
    expect(turn.runs[0]!.attempts.map((attempt) => attempt.kind)).toEqual([
      "resume-fallback",
      "tree-rule-refusal",
      "tree-rule-refusal",
      "success",
    ]);
  });

  it("stops the turn on schema-invalid output with its own kind and the raw output, without retrying", async () => {
    const session = await aSession();
    const invalid = schemaInvalidTurn("propose-round", {
      proposedDecisions: "nope",
    });
    const interviewer = scriptInterviewer([offFrontier(), invalid]);

    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow(/does not match the expected shape/);

    expect(interviewer.requests).toHaveLength(2);
    const turn = await proposalTurn(session.id);
    expect(turn.outcome).toBe("malformed-output");
    const attempts = turn.runs[0]!.attempts;
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      "tree-rule-refusal",
      "schema-invalid",
    ]);
    expect(attempts[1]!.reason).toMatch(/Schema mismatch at proposedDecisions/);
    expect(attempts[1]!.rawOutput).toBe(JSON.stringify(invalid.invalidResult));
    expect(await roundTurnIds(session.id)).toEqual([]);
  });

  it("stops the turn on a rate limit with its own kind, distinct from an interviewer error", async () => {
    const session = await aSession();
    scriptInterviewer([
      rateLimitedTurn("propose-round", "The subscription pool is spent."),
    ]);

    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow("The subscription pool is spent.");

    const rateLimited = await proposalTurn(session.id);
    expect(rateLimited.outcome).toBe("rate-limited");
    expect(rateLimited.runs[0]!.attempts).toEqual([
      expect.objectContaining({
        attemptNumber: 1,
        kind: "rate-limit",
        reason: "The subscription pool is spent.",
        rawOutput: null,
      }),
    ]);

    // A fresh session, not a retry on the rate-limited one above: this is
    // checking that an interviewer error's attempt kind is distinct from a
    // rate limit's, not exercising the manual-retry continuation (covered in
    // "manual retry" below).
    const otherSession = await aSession();
    scriptInterviewer([
      {
        kind: "propose-round",
        error: new InterviewerError("failed", "The turn died."),
      },
    ]);
    await expect(
      requestNextRound.run({ sessionId: otherSession.id }),
    ).rejects.toThrow("The turn died.");

    const errored = await proposalTurn(otherSession.id);
    expect(errored.id).not.toBe(rateLimited.id);
    expect(errored.outcome).toBe("failed");
    expect(errored.runs[0]!.attempts).toEqual([
      expect.objectContaining({
        kind: "error",
        reason: "failed: The turn died.",
        rawOutput: null,
      }),
    ]);
    expect(errored.runs[0]!.attempts[0]!.durationMs).not.toBeNull();
  });

  it("lets the attempts be read back while the turn is still running", async () => {
    const session = await aSession();
    const fake = scriptInterviewer([
      offFrontier(),
      round(proposed({ key: "shape" })),
    ]);
    const seenMidTurn: Awaited<ReturnType<typeof proposalTurn>>[] = [];
    let calls = 0;
    setInterviewer({
      ...fake,
      proposeRound: (request, observer) =>
        fake.proposeRound(request, {
          ...observer,
          async callStarted(call) {
            await observer?.callStarted?.(call);
            calls += 1;
            if (calls === 2) seenMidTurn.push(await proposalTurn(session.id));
          },
        }),
    });

    await requestNextRound.run({ sessionId: session.id });

    expect(seenMidTurn).toHaveLength(1);
    const [midTurn] = seenMidTurn;
    expect(midTurn!.outcome).toBeNull();
    expect(midTurn!.completedAt).toBeNull();
    expect(midTurn!.runs[0]!.attempts).toEqual([
      expect.objectContaining({ attemptNumber: 1, kind: "tree-rule-refusal" }),
      expect.objectContaining({
        attemptNumber: 2,
        kind: null,
        durationMs: null,
        reason: null,
        rawOutput: null,
      }),
    ]);
    // Only a running attempt has no kind: every completed one carries one.
    const running = midTurn!.runs[0]!.attempts[1]!;
    expect([running.kind, running.durationMs]).toEqual([null, null]);
    expect(
      (await proposalTurn(session.id)).runs[0]!.attempts.map(
        (attempt) => attempt.kind,
      ),
    ).toEqual(["tree-rule-refusal", "success"]);
  });

  it("links no turn to a round served from an earlier proposal's queue", async () => {
    const session = await aSession({ answeringMode: "one-at-a-time" });
    scriptInterviewer([
      round(
        proposed({ key: "shape" }),
        proposed({ key: "tone", title: "How blunt should it be?" }),
      ),
    ]);

    const first = await requestNextRound.run({ sessionId: session.id });
    await saveDraftAnswer.run({
      decisionId: first.round!.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    await submitRound.run({ id: first.round!.id });

    const turn = await proposalTurn(session.id);
    const linked = await roundTurnIds(session.id);
    expect(linked).toHaveLength(2);
    expect(linked).toContain(turn.id);
    expect(linked).toContain(null);
  });
});

describe("propose-round manual retry", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** The session's latest propose-round turn, read back through `get-turn`. */
  async function proposalTurn(sessionId: string) {
    const latest = await findLatestTurn({
      sessionId,
      turnKind: "propose-round",
    });
    expect(latest).not.toBeNull();
    return getTurn.run({ turnId: latest!.id });
  }

  async function roundTurnIds(sessionId: string) {
    const rows = await getDb()
      .select()
      .from(schema.rounds)
      .where(eq(schema.rounds.sessionId, sessionId));
    return rows.map((row) => row.turnId);
  }

  const offFrontier = () => ({
    kind: "propose-round" as const,
    result: treeRuleViolation.offFrontier(),
  });

  it("continues the same turn as a new run after schema-invalid output stopped it", async () => {
    const session = await aSession();
    const invalid = schemaInvalidTurn("propose-round", {
      proposedDecisions: "nope",
    });
    scriptInterviewer([invalid]);
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow();

    const stopped = await proposalTurn(session.id);
    expect(stopped.outcome).toBe("malformed-output");
    expect(stopped.runs).toHaveLength(1);

    scriptInterviewer([round(proposed({ key: "shape" }))]);
    await requestNextRound.run({ sessionId: session.id });

    const retried = await proposalTurn(session.id);
    expect(retried.id).toBe(stopped.id);
    expect(retried.outcome).toBe("succeeded");
    expect(retried.runs).toHaveLength(2);
    expect(retried.runs[0]).toMatchObject({ runNumber: 1, manualRetry: false });
    expect(retried.runs[1]).toMatchObject({ runNumber: 2, manualRetry: true });
    expect(retried.runs[1]!.attempts).toEqual([
      expect.objectContaining({ attemptNumber: 1, kind: "success" }),
    ]);
    expect(retried.totalElapsedMs).toBeGreaterThanOrEqual(
      stopped.totalElapsedMs ?? 0,
    );
    expect(await roundTurnIds(session.id)).toEqual([retried.id]);
  });

  it("continues the same turn as a new run after a rate limit stopped it", async () => {
    const session = await aSession();
    scriptInterviewer([
      rateLimitedTurn("propose-round", "The subscription pool is spent."),
    ]);
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow("The subscription pool is spent.");

    const stopped = await proposalTurn(session.id);
    expect(stopped.outcome).toBe("rate-limited");
    expect(stopped.runs).toHaveLength(1);

    scriptInterviewer([round(proposed({ key: "shape" }))]);
    await requestNextRound.run({ sessionId: session.id });

    const retried = await proposalTurn(session.id);
    expect(retried.id).toBe(stopped.id);
    expect(retried.outcome).toBe("succeeded");
    expect(retried.runs).toHaveLength(2);
    expect(retried.runs[1]).toMatchObject({ runNumber: 2, manualRetry: true });
    expect(retried.runs[1]!.attempts).toEqual([
      expect.objectContaining({ attemptNumber: 1, kind: "success" }),
    ]);
  });

  it("continues the same turn as a new run after an exhausted budget stopped it, the budget counter restarting at 1", async () => {
    const session = await aSession();
    scriptInterviewer([offFrontier(), offFrontier(), offFrontier()]);
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow();

    const stopped = await proposalTurn(session.id);
    expect(stopped.outcome).toBe("invalid-proposal");
    expect(stopped.runs[0]!.attempts).toHaveLength(3);

    // One more refusal inside the retried run: were the budget not reset,
    // this alone would exhaust it (it would be the fourth in a row).
    scriptInterviewer([offFrontier(), round(proposed({ key: "shape" }))]);
    await requestNextRound.run({ sessionId: session.id });

    const retried = await proposalTurn(session.id);
    expect(retried.id).toBe(stopped.id);
    expect(retried.outcome).toBe("succeeded");
    expect(retried.runs).toHaveLength(2);
    expect(retried.runs[1]).toMatchObject({ runNumber: 2, manualRetry: true });
    expect(
      retried.runs[1]!.attempts.map(({ attemptNumber, kind }) => ({
        attemptNumber,
        kind,
      })),
    ).toEqual([
      { attemptNumber: 1, kind: "tree-rule-refusal" },
      { attemptNumber: 2, kind: "success" },
    ]);
    expect(await roundTurnIds(session.id)).toEqual([retried.id]);
  });

  it("keeps a single run on a stopped turn that is never retried", async () => {
    const session = await aSession();
    scriptInterviewer([
      rateLimitedTurn("propose-round", "The subscription pool is spent."),
    ]);
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow();

    const stopped = await proposalTurn(session.id);
    expect(stopped.runs).toHaveLength(1);
    expect(stopped.runs[0]).toMatchObject({ runNumber: 1, manualRetry: false });
  });

  it("starts a new turn once a turn of the kind has succeeded, even though an earlier one of the kind once stopped", async () => {
    const session = await aSession();
    scriptInterviewer([offFrontier(), offFrontier(), offFrontier()]);
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow();
    const stopped = await proposalTurn(session.id);

    // A manual retry succeeds: same turn, second run.
    scriptInterviewer([round(proposed({ key: "shape" }))]);
    const afterRetry = await requestNextRound.run({ sessionId: session.id });
    const succeeded = await proposalTurn(session.id);
    expect(succeeded.id).toBe(stopped.id);
    expect(succeeded.outcome).toBe("succeeded");

    // Submitting settles the round and asks for the next proposal itself.
    // The session's turn is idle now, not failed, so this is a genuinely
    // fresh call rather than a retry — a new turn record, not a third run.
    scriptInterviewer([
      round(proposed({ key: "tone", title: "How blunt should it be?" })),
    ]);
    await saveDraftAnswer.run({
      decisionId: afterRetry.round!.decisions[0]!.id,
      answerKind: "accepted-recommendation",
    });
    await submitRound.run({ id: afterRetry.round!.id });

    const fresh = await proposalTurn(session.id);
    expect(fresh.id).not.toBe(succeeded.id);
    expect(fresh.runs).toHaveLength(1);
    expect(fresh.runs[0]).toMatchObject({ runNumber: 1, manualRetry: false });
  });

  it("does not join a stopped turn of a different kind that is not what left the session failed", async () => {
    const session = await aSession();

    // A turn of another kind — a stale review, say — stops and is never
    // retried. `review-stale` is not yet wired to a real action (that is a
    // separate ticket), so it is driven directly through `runTurn`, exactly
    // as the real caller will once it is.
    await expect(
      runTurn({
        sessionId: session.id,
        failedMessage: "The review turn failed.",
        record: { turnKind: "review-stale", model: "sonnet" },
        take: async () => {
          throw new TurnRejected(
            "invalid-review",
            "The review ruled on a decision outside the batch.",
          );
        },
      }),
    ).rejects.toThrow();

    const staleReviewTurn = await findLatestTurn({
      sessionId: session.id,
      turnKind: "review-stale",
    });
    expect(staleReviewTurn?.outcome).toBe("invalid-review");
    expect(staleReviewTurn?.runs).toHaveLength(1);

    // Later, a round proposal fails too. The session's turn is `"failed"`
    // again, but this time propose-round — not review-stale — is what left
    // it that way: propose-round is now the session's latest turn of any
    // kind.
    scriptInterviewer([offFrontier(), offFrontier(), offFrontier()]);
    await expect(
      requestNextRound.run({ sessionId: session.id }),
    ).rejects.toThrow();

    const proposeRoundTurn = await proposalTurn(session.id);
    expect(proposeRoundTurn.outcome).toBe("invalid-proposal");

    // The user reopens a decision, which runs a fresh review-stale turn. It
    // must not join the old, hours-old-in-spirit stopped review-stale turn
    // above — that turn is not what left the session failed.
    await runTurn({
      sessionId: session.id,
      failedMessage: "The review turn failed.",
      record: { turnKind: "review-stale", model: "sonnet" },
      take: async () => null,
    });

    const freshStaleReviewTurn = await findLatestTurn({
      sessionId: session.id,
      turnKind: "review-stale",
    });
    expect(freshStaleReviewTurn?.id).not.toBe(staleReviewTurn?.id);
    expect(freshStaleReviewTurn?.runs).toHaveLength(1);
    expect(freshStaleReviewTurn?.runs[0]).toMatchObject({
      runNumber: 1,
      manualRetry: false,
    });
    expect(freshStaleReviewTurn?.outcome).toBe("succeeded");
  });
});

describe("request-next-round pitches the grill to depth and level", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  async function sessionWith(
    columns: Partial<typeof schema.sessions.$inferInsert>,
  ) {
    const session = await aSession();
    await getDb()
      .update(schema.sessions)
      .set(columns)
      .where(eq(schema.sessions.id, session.id));
    return session;
  }

  function contextOf(request: unknown) {
    return (
      request as { context: { depth?: string; technicalLevel?: string | null } }
    ).context;
  }

  it("A1: sends the session's depth and the owner's level", async () => {
    const session = await sessionWith({ depth: "proof-of-concept" });
    await setTechnicalLevel(LOCAL_OWNER_ID, "builder");
    const interviewer = scriptInterviewer([round(proposed())]);

    await requestNextRound.run({ sessionId: session.id });

    expect(interviewer.requests[0]).toMatchObject({ kind: "propose-round" });
    expect(contextOf(interviewer.requests[0])).toMatchObject({
      depth: "proof-of-concept",
      technicalLevel: "builder",
    });
  });

  it("A2: sends the default level when the owner's level is null", async () => {
    const session = await sessionWith({ depth: "proof-of-concept" });
    await setTechnicalLevel(LOCAL_OWNER_ID, null);
    const interviewer = scriptInterviewer([round(proposed())]);

    await requestNextRound.run({ sessionId: session.id });

    expect(contextOf(interviewer.requests[0]).technicalLevel).toBe(
      DEFAULT_TECHNICAL_LEVEL,
    );
    expect(DEFAULT_TECHNICAL_LEVEL).toBe("not-technical");
  });

  it("A3: sends the depth in effect, never the pending one", async () => {
    const session = await sessionWith({
      depth: "first-working-version",
      pendingDepth: "full-spec",
    });
    const interviewer = scriptInterviewer([round(proposed())]);

    await requestNextRound.run({ sessionId: session.id });

    expect(contextOf(interviewer.requests[0]).depth).toBe(
      "first-working-version",
    );
  });

  it("A4: reads the level of the session's own owner", async () => {
    const session = await sessionWith({ ownerId: "u-ana" });
    await setTechnicalLevel("u-ana", "technical-not-building");
    await setTechnicalLevel(LOCAL_OWNER_ID, "builder");
    const interviewer = scriptInterviewer([round(proposed())]);

    await requestNextRound.run({ sessionId: session.id });

    expect(contextOf(interviewer.requests[0]).technicalLevel).toBe(
      "technical-not-building",
    );
  });

  it("A6: reads the level once per call, not once per attempt", async () => {
    const session = await aSession();
    await setTechnicalLevel(LOCAL_OWNER_ID, "technical-not-building");
    const fake = scriptInterviewer([
      {
        kind: "propose-round" as const,
        result: treeRuleViolation.offFrontier(),
      },
      round(proposed()),
    ]);
    let calls = 0;
    setInterviewer({
      ...fake,
      // The request is built before this call, so the level changes at the
      // end of the first attempt: after its request, before the second's.
      proposeRound: async (request, observer) => {
        calls += 1;
        try {
          return await fake.proposeRound(request, observer);
        } finally {
          if (calls === 1) await setTechnicalLevel(LOCAL_OWNER_ID, "builder");
        }
      },
    });

    await requestNextRound.run({ sessionId: session.id });

    expect(calls).toBe(2);
    expect(fake.requests).toHaveLength(2);
    for (const request of fake.requests) {
      expect(request).toMatchObject({ kind: "propose-round" });
      expect(contextOf(request).technicalLevel).toBe("technical-not-building");
    }
  });
});

describe("request-next-round settles a depth queued before the interview", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const IDEA = "A local app that grills me about an idea until it is decided.";

  async function queuedSession(
    columns: Partial<typeof schema.sessions.$inferInsert> = {},
    answeringMode?: "one-at-a-time",
  ) {
    const session = await aSession(answeringMode ? { answeringMode } : {});
    await getDb()
      .update(schema.sessions)
      .set({
        depth: "first-working-version",
        pendingDepth: "proof-of-concept",
        readinessJson: storeReadiness(
          IDEA,
          anAssessReadinessResult({
            verdict: "not-ready",
            missing: ["An objective"],
          }),
          "2026-10-31T09:00:00.000Z",
          null,
          "first-working-version",
        ),
        ...columns,
      })
      .where(eq(schema.sessions.id, session.id));
    return session.id;
  }

  async function row(sessionId: string) {
    const [found] = await getDb()
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId))
      .limit(1);
    return found!;
  }

  it("F1: the first round applies the queue and clears the override, with no re-judge", async () => {
    const id = await queuedSession();
    const interviewer = scriptInterviewer([
      round(proposed()),
      { kind: "assess-readiness", result: anAssessReadinessResult() },
    ]);

    const result = await requestNextRound.run({ sessionId: id });

    expect(result.round?.decisions).toHaveLength(1);
    const after = await row(id);
    expect(after.depth).toBe("proof-of-concept");
    expect(after.pendingDepth).toBeNull();
    expect(after.readinessOverrideJson).toBeNull();
    expect(
      interviewer.requests.filter(
        (request) => request.kind === "assess-readiness",
      ),
    ).toHaveLength(0);
  });

  it("F2: a first proposal of done is withdrawn when the queue applies", async () => {
    const id = await queuedSession();
    scriptInterviewer([
      {
        kind: "propose-round",
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [],
          done: { summary: "Everything is settled." },
        },
      },
    ]);

    await requestNextRound.run({ sessionId: id });

    const after = await row(id);
    expect(after.depth).toBe("proof-of-concept");
    expect(after.pendingDepth).toBeNull();
    expect(after.state).toBe("interviewing");
    expect(after.doneSummary).toBeNull();
  });

  it("F3: a later round leaves the queue alone", async () => {
    const id = await queuedSession({ readinessJson: null });
    const now = new Date().toISOString();
    await getDb().insert(schema.rounds).values({
      id: "round-1",
      sessionId: id,
      submissionState: "submitted",
      createdAt: now,
      submittedAt: now,
    });
    const interviewer = scriptInterviewer([round(proposed())]);

    await requestNextRound.run({ sessionId: id });

    expect(interviewer.requests).toHaveLength(1);
    const after = await row(id);
    expect(after.pendingDepth).toBe("proof-of-concept");
    expect(after.depth).toBe("first-working-version");
  });

  it("F4: the queue applies when the first round opens without a proposal turn", async () => {
    const id = await queuedSession({ readinessJson: null }, "one-at-a-time");
    for (const key of ["shape", "tone"]) {
      const now = new Date().toISOString();
      await getDb()
        .insert(schema.decisions)
        .values({
          id: `decision-${key}`,
          sessionId: id,
          key,
          questionTitle: `Question ${key}?`,
          dependsOnJson: "[]",
          pendingAsk: true,
          createdAt: now,
          updatedAt: now,
        });
    }
    const interviewer = scriptInterviewer([]);

    const result = await requestNextRound.run({ sessionId: id });

    expect(result.round?.decisions).toHaveLength(1);
    expect(interviewer.requests).toHaveLength(0);
    const after = await row(id);
    expect(after.depth).toBe("proof-of-concept");
    expect(after.pendingDepth).toBeNull();
  });

  it("F5: a queue equal to the depth is cleared and the override kept", async () => {
    const id = await queuedSession({ pendingDepth: "first-working-version" });
    scriptInterviewer([round(proposed())]);

    const result = await requestNextRound.run({ sessionId: id });

    expect(result.round?.decisions).toHaveLength(1);
    const after = await row(id);
    expect(after.pendingDepth).toBeNull();
    expect(after.readinessOverrideJson).not.toBeNull();
  });

  it("F7: applying the queue on an interviewing session marks its spec not current", async () => {
    const id = await queuedSession();
    const now = new Date().toISOString();
    await getDb().insert(schema.specs).values({
      id: "spec-1",
      sessionId: id,
      markdown: "## Problem Statement\n\nAn idea.",
      current: true,
      createdAt: now,
      updatedAt: now,
    });
    scriptInterviewer([round(proposed())]);

    await requestNextRound.run({ sessionId: id });

    const [spec] = await getDb()
      .select()
      .from(schema.specs)
      .where(eq(schema.specs.sessionId, id));
    expect(spec!.current).toBe(false);
    expect((await row(id)).depth).toBe("proof-of-concept");
  });

  it("F8: a session deleted during the first turn is not found when the queue is settled", async () => {
    const id = await queuedSession();
    const interviewer = scriptInterviewer([
      {
        kind: "propose-round",
        result: {
          proposedDecisions: [],
          pushBackResponses: [],
          userDecisionPlacements: [],
          done: { summary: "Everything is settled." },
        },
      },
    ]);
    const propose = interviewer.proposeRound.bind(interviewer);
    interviewer.proposeRound = async (request, observer) => {
      const turn = await propose(request, observer);
      await getDb().delete(schema.sessions).where(eq(schema.sessions.id, id));
      return turn;
    };

    await expect(requestNextRound.run({ sessionId: id })).rejects.toMatchObject(
      {
        statusCode: 404,
        message: `Session not found: ${id}`,
      },
    );
  });

  it("F6: a failed first turn leaves the queue and the override", async () => {
    const id = await queuedSession();
    scriptInterviewer([rateLimitedTurn("propose-round")]);

    await expect(requestNextRound.run({ sessionId: id })).rejects.toThrow(
      /rate limited/,
    );

    const after = await row(id);
    expect(after.pendingDepth).toBe("proof-of-concept");
    expect(after.depth).toBe("first-working-version");
    expect(after.readinessOverrideJson).not.toBeNull();
  });
});
