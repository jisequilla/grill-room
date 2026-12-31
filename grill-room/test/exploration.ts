/**
 * Rows and scripts the exploration tests share: a session whose open round
 * holds two cards, explorations seeded in a given state, and a reading of
 * everything an exploration may write.
 */
import { randomUUID } from "node:crypto";

import { eq } from "@agent-native/core/db/schema";
import { expect } from "vitest";

import createSession from "../actions/create-session.js";
import requestNextRound from "../actions/request-next-round.js";
import { explorationTurns } from "../server/interviewer/fake-exploration.js";
import {
  scriptInterviewer,
  setInterviewer,
  type ExploreDecisionResult,
  type FakeInterviewer,
  type InterviewerTurn,
  type ScriptedTurn,
} from "../server/interviewer/index.js";
import type {
  ExplorationMessageAuthor,
  ExplorationState,
} from "../shared/session-constants.js";
import { getDb, schema } from "./db.js";

export const STORAGE_TITLE = "Where does the data live?";
export const TONE_TITLE = "How blunt?";

/** The interviewer's "nothing further" turn. */
export const nothingMore: ScriptedTurn = {
  kind: "propose-round",
  result: {
    proposedDecisions: [],
    pushBackResponses: [],
    userDecisionPlacements: [],
    done: null,
  },
};

/** The `exploration` scenario's round, plus `tone`, a card with no choices. */
function twoCardRound(): ScriptedTurn {
  const [round] = explorationTurns();
  if (!round || round.kind !== "propose-round" || !("result" in round)) {
    throw new Error("The exploration scenario no longer starts with a round.");
  }
  return {
    ...round,
    result: {
      ...round.result,
      proposedDecisions: [
        ...round.result.proposedDecisions,
        {
          key: "tone",
          title: TONE_TITLE,
          body: "",
          choices: [],
          recommendedChoice: null,
          recommendedAnswer: "Blunt",
          dependsOn: [],
          ask: true,
          giveUp: "Gives up: a gentle voice.",
        },
      ],
    },
  };
}

export interface TwoCards {
  sessionId: string;
  roundId: string;
  /** Decision id of the Quick look card with two choices. */
  storage: string;
  /** Decision id of the card with no choices. */
  tone: string;
  /** Holds the turns given, with the round's own request already dropped. */
  interviewer: FakeInterviewer;
}

/** A session with an open round of two unanswered cards, and `turns` queued next. */
export async function twoCards(...turns: ScriptedTurn[]): Promise<TwoCards> {
  const session = await createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
  });
  const interviewer = scriptInterviewer([twoCardRound(), ...turns]);
  const opened = await requestNextRound.run({ sessionId: session.id });
  interviewer.requests.length = 0;
  const idOf = (key: string) =>
    opened.round!.decisions.find((card) => card.key === key)!.id;
  return {
    sessionId: session.id,
    roundId: opened.round!.id,
    storage: idOf("storage"),
    tone: idOf("tone"),
    interviewer,
  };
}

/** An interviewer that answers only once the test says how. */
export function heldInterviewer() {
  let settle!: {
    resolve: (answer: unknown) => void;
    reject: (error: Error) => void;
  };
  const answer = new Promise<never>((resolve, reject) => {
    settle = { resolve: resolve as (answer: unknown) => void, reject };
  });
  return {
    settle,
    hold: (cards: TwoCards) =>
      setInterviewer({
        ...cards.interviewer,
        exploreDecision: () => answer,
        summarizeExploration: () => answer,
      }),
  };
}

/** Hold each reply asked for on its own: one entry per call made, which answers it. */
export function heldReplies(
  cards: TwoCards,
): ((result: ExploreDecisionResult) => void)[] {
  const calls: ((result: ExploreDecisionResult) => void)[] = [];
  setInterviewer({
    ...cards.interviewer,
    exploreDecision: () =>
      new Promise<InterviewerTurn<ExploreDecisionResult>>((resolve) => {
        calls.push((result) => resolve({ result, conversationId: "held" }));
      }),
  });
  return calls;
}

/** Long enough for anything still waiting on a late answer to have run. */
export const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

/** The failure of a turn the interviewer did not answer within the limit. */
export const TIMEOUT = [
  "exploration-timeout",
  400,
  "The interviewer took too long to answer. Try again.",
] as const;

/** Stamped well before any test runs, so a write to a seeded row shows. */
export const SEEDED_AT = "2026-01-01T00:00:00.000Z";

/** Store an exploration as it would stand, without asking the interviewer. */
export async function seedExploration(input: {
  sessionId: string;
  decisionId: string;
  roundId?: string | null;
  state: ExplorationState;
  summary?: unknown;
  messages?: [ExplorationMessageAuthor, string][];
}): Promise<string> {
  const id = randomUUID();
  await getDb()
    .insert(schema.decisionExplorations)
    .values({
      id,
      sessionId: input.sessionId,
      decisionId: input.decisionId,
      roundId: input.roundId ?? null,
      state: input.state,
      summary: input.summary ? JSON.stringify(input.summary) : null,
      createdAt: SEEDED_AT,
      updatedAt: SEEDED_AT,
    });
  for (const [seq, [author, text]] of (input.messages ?? []).entries()) {
    await getDb()
      .insert(schema.explorationMessages)
      .values({
        id: randomUUID(),
        explorationId: id,
        seq,
        author,
        text,
        payloadJson: author === "owner" ? null : "{}",
        createdAt: SEEDED_AT,
      });
  }
  return id;
}

export async function setSession(
  sessionId: string,
  values: Partial<typeof schema.sessions.$inferInsert>,
): Promise<void> {
  await getDb()
    .update(schema.sessions)
    .set(values)
    .where(eq(schema.sessions.id, sessionId));
}

export const WORKING = { turnStatus: "working" } as const;
export const FAILED = {
  turnStatus: "failed",
  turnErrorCode: "rate-limited",
  turnErrorMessage: "Wait and retry.",
} as const;
/** A batch between two of its items: its progress is stored and no turn works. */
export const BATCH_RUNNING = {
  batchProgressJson: JSON.stringify({
    total: 2,
    completed: 1,
    current: null,
    outcomes: [],
  }),
};

/** Every row of every session an exploration or a submit could write, so a refusal can be shown to write nothing. */
export async function everything() {
  const db = getDb();
  return {
    sessions: await db
      .select()
      .from(schema.sessions)
      .orderBy(schema.sessions.id),
    rounds: await db.select().from(schema.rounds).orderBy(schema.rounds.id),
    cards: await db
      .select()
      .from(schema.roundDecisions)
      .orderBy(schema.roundDecisions.id),
    decisions: await db
      .select()
      .from(schema.decisions)
      .orderBy(schema.decisions.id),
    explorations: await db
      .select()
      .from(schema.decisionExplorations)
      .orderBy(schema.decisionExplorations.id),
    messages: await db
      .select()
      .from(schema.explorationMessages)
      .orderBy(
        schema.explorationMessages.explorationId,
        schema.explorationMessages.seq,
      ),
    turns: await db.select().from(schema.turns).orderBy(schema.turns.id),
  };
}

export async function sessionRow(sessionId: string) {
  const [row] = await getDb()
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  return row!;
}

/** What an action failed with. Fails the test when it did not fail. */
async function failureOf(action: unknown) {
  const outcome = await Promise.resolve(action).then(
    () => null,
    (error: unknown) => error as Error & Record<string, unknown>,
  );
  if (!outcome)
    throw new Error("Expected the action to fail, but it succeeded.");
  return outcome;
}

/** The action fails with exactly this code, status and message. */
export async function expectFailure(
  action: unknown,
  code: string,
  status: number,
  message: string,
): Promise<void> {
  const failure = await failureOf(action);
  expect(failure.message).toBe(message);
  expect(failure.errorCode).toBe(code);
  expect(failure.statusCode).toBe(status);
}

/** The action is refused as {@link expectFailure} says, and nothing is written or asked. */
export async function expectRefusal(
  action: () => unknown,
  interviewer: FakeInterviewer,
  code: string,
  status: number,
  message: string,
): Promise<void> {
  const before = await everything();
  const asked = interviewer.requests.length;
  await expectFailure(action(), code, status, message);
  expect(await everything()).toEqual(before);
  expect(interviewer.requests.length).toBe(asked);
}

/** The refusals more than one action shares, as `[code, status, message]`. */
export const REFUSALS = {
  notOpen: [
    "exploration-not-open",
    409,
    "That decision has no open exploration.",
  ],
  working: [
    "turn-in-progress",
    409,
    "The interviewer is working on this session. Wait for the turn to finish.",
  ],
  failed: [
    "turn-failed",
    409,
    "The interviewer's last turn failed. Retry it before exploring.",
  ],
  unknown: ["decision-not-found", 404, "Decision not found: missing"],
  summaryNotFailed: [
    "summary-not-failed",
    409,
    "Finish the exploration with its summary. It can end without one only after the summary fails.",
  ],
} as const satisfies Record<string, readonly [string, number, string]>;

/** The failure of a `rateLimitedTurn`, as an action reports it. */
export const RATE_LIMITED = [
  "rate-limited",
  400,
  "The Claude subscription is rate limited right now. This is not an interviewer failure: wait and retry the turn.",
] as const;
