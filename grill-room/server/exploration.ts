/**
 * Exploring one card: the conversation the owner has with the interviewer
 * about a question before answering it.
 *
 * An exploration belongs to a decision and is `open`, `done` or `archived`. A
 * decision has at most one that is not archived, and that is the only one this
 * module sees. A session has at most one open, and submitting its round waits
 * until it is done.
 *
 * A reply may change the decision and clear its draft. That happens as the
 * reply is stored, in the same transaction, and `exploration-effects.ts` says
 * what changes.
 *
 * Every exchange is one interviewer turn under the session's turn lock, in a
 * conversation of its own. A turn that fails leaves the session `idle` rather
 * than `failed`: a broken exploration never takes the round away.
 */
import { randomUUID } from "node:crypto";

import { fail } from "@agent-native/core/action";
import { and, eq, inArray } from "@agent-native/core/db/schema";

import {
  DEFAULT_TECHNICAL_LEVEL,
  type ExplorationMessageAuthor,
  type ExplorationState,
} from "../shared/session-constants.js";
import { getDb, schema } from "./db/index.js";
import {
  applyReply,
  replyGiveUpRejection,
  replyRejectionReasons,
  standingOffers,
  type ExplorationOffers,
} from "./exploration-effects.js";
import { getInterviewer } from "./interviewer/index.js";
import type {
  ExplorationMessage,
  ExploredDecision,
  ExploreDecisionResult,
  ExploreSummaryResult,
  InterviewContext,
  RecommendationBefore,
} from "./interviewer/index.js";
import { getTechnicalLevel } from "./owner-profiles.js";
import { parseBatchProgress } from "./reopen-batch.js";
import {
  deriveTreeStates,
  giveUpGapNote,
  treeFacts,
  type DecisionRow,
} from "./tree.js";
import { TURN_SUCCEEDED, type TurnRecorder } from "./turn-recorder.js";
import {
  completeTurn,
  findLatestCompletedTurn,
  findRunningTurn,
} from "./turn-records.js";
import {
  askUntilAccepted,
  decisionSnapshots,
  failIfTurnInProgress,
  MAX_TURN_RETRIES,
  portKey,
  projectContextFor,
  runTurn,
  TurnRejected,
} from "./turn.js";

/** How long the owner waits for one reply or summary before the turn fails, however many calls it takes. */
export const EXPLORATION_TIMEOUT_MS = 5 * 60 * 1000;

const REPLY_TURN = "explore-decision";
const SUMMARY_TURN = "explore-summary";

type SessionRow = typeof schema.sessions.$inferSelect;
type ExplorationRow = typeof schema.decisionExplorations.$inferSelect;
type Database = ReturnType<typeof getDb>;
type Writer = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** An exploration as the actions return it. */
export interface ExplorationView {
  id: string;
  state: "open" | "done";
  /** The last summary written, also while the exploration is open again. */
  summary: ExploreSummaryResult | null;
  /** In `seq` order. */
  messages: {
    seq: number;
    author: ExplorationMessageAuthor;
    text: string;
    createdAt: string;
  }[];
  /** True when the last message is the owner's. */
  replyOwed: boolean;
}

export interface DecisionExploration {
  decisionId: string;
  /** Null for a decision never explored. */
  exploration: ExplorationView | null;
}

/** Read a decision's exploration. */
export async function getExploration(
  decisionId: string,
): Promise<DecisionExploration> {
  await loadDecision(decisionId);
  return describe(decisionId);
}

/**
 * Open a card's exploration: the interviewer's opening comparison the first
 * time, the same conversation again afterwards. The first opening is stored
 * only once it has arrived, so one that fails leaves the card never explored.
 */
export async function startExploration(
  decisionId: string,
  limitMs = EXPLORATION_TIMEOUT_MS,
): Promise<DecisionExploration> {
  const db = getDb();
  const decision = await loadDecision(decisionId);

  const roundId = await openRoundOf(decisionId);
  if (!roundId) {
    fail(
      `Decision ${decisionId} is not a card of an open round, so it cannot be explored.`,
      { errorCode: "not_in_open_round", statusCode: 404 },
    );
  }

  const states = deriveTreeStates(
    treeFacts(await sessionDecisions(decision.sessionId)),
  );
  if (states.get(decisionId) === "settled") {
    fail(
      "That decision already has an answer, so there is nothing to explore.",
      { errorCode: "already-answered", statusCode: 409 },
    );
  }

  const existing = await currentExploration(decisionId);
  if (existing?.state === "open") return describe(decisionId);

  const elsewhere = await openExplorationDecision(decision.sessionId);
  if (elsewhere) {
    fail(
      `Finish exploring "${elsewhere.title}" first: only one exploration can be open at a time.`,
      { errorCode: "exploration-open-elsewhere", statusCode: 409 },
    );
  }

  const session = await loadSession(decision.sessionId);
  if (parseBatchProgress(session.batchProgressJson)) {
    fail(
      "A batch is being applied to this session. Wait for it to finish before exploring.",
      { errorCode: "batch-in-progress", statusCode: 409 },
    );
  }
  failIfWorking(session);
  failIfLastTurnFailed(session);

  if (existing) {
    await db
      .update(schema.decisionExplorations)
      .set({ state: "open", roundId, updatedAt: new Date().toISOString() })
      .where(eq(schema.decisionExplorations.id, existing.id));
    return describe(decisionId);
  }

  await askForReply({
    session,
    decision,
    messages: [],
    limitMs,
    store: async (reply) => {
      const id = randomUUID();
      const now = new Date().toISOString();
      await db.transaction(async (tx) => {
        await tx.insert(schema.decisionExplorations).values({
          id,
          sessionId: session.id,
          decisionId,
          roundId,
          state: "open",
          createdAt: now,
          updatedAt: now,
        });
        await addReply(tx, {
          explorationId: id,
          decisionId,
          seq: 0,
          reply,
          now,
        });
      });
    },
  });
  return describe(decisionId);
}

/**
 * Send the owner's message and wait for the reply. The message is saved before
 * the interviewer is asked, so a reply that fails leaves it there to retry.
 */
export async function sendExplorationMessage(
  decisionId: string,
  text: string,
  limitMs = EXPLORATION_TIMEOUT_MS,
): Promise<DecisionExploration> {
  const trimmed = text.trim();
  if (trimmed === "") {
    fail("A message needs some text.", {
      errorCode: "empty_message",
      statusCode: 400,
    });
  }

  const { decision, exploration, session } = await openExploration(decisionId);
  failIfWorking(session);
  failIfLastTurnFailed(session);

  await appendMessage(exploration.id, (tx, seq, now) =>
    addMessage(
      tx,
      exploration.id,
      seq,
      { author: "owner", text: trimmed, payloadJson: null },
      now,
    ),
  );
  await replyToConversation({ decision, exploration, session, limitMs });
  return describe(decisionId);
}

/** Ask again for a reply that never arrived. */
export async function retryExplorationReply(
  decisionId: string,
  limitMs = EXPLORATION_TIMEOUT_MS,
): Promise<DecisionExploration> {
  const { decision, exploration, session } = await openExploration(decisionId);
  failIfWorking(session);
  failIfLastTurnFailed(session);

  if (!isReplyOwed(await conversationOf(exploration.id))) {
    fail("The interviewer has already answered your last message.", {
      errorCode: "no-reply-owed",
      statusCode: 409,
    });
  }

  await replyToConversation({ decision, exploration, session, limitMs });
  return describe(decisionId);
}

/**
 * End an exploration with a summary of the whole conversation, which replaces
 * any earlier one. A summary that fails leaves it open; only then may it end
 * without one.
 */
export async function finishExploration(
  decisionId: string,
  withoutSummary: boolean,
  limitMs = EXPLORATION_TIMEOUT_MS,
): Promise<DecisionExploration> {
  const { decision, exploration, session } = await openExploration(decisionId);
  failIfWorking(session);

  const close = async (summary: string | null) => {
    await getDb()
      .update(schema.decisionExplorations)
      .set({ state: "done", summary, updatedAt: new Date().toISOString() })
      .where(eq(schema.decisionExplorations.id, exploration.id));
  };

  if (withoutSummary) {
    if (!(await summaryJustFailed(exploration))) {
      fail(
        "Finish the exploration with its summary. It can end without one only after the summary fails.",
        { errorCode: "summary-not-failed", statusCode: 409 },
      );
    }
    await close(exploration.summary);
    return describe(decisionId);
  }

  failIfLastTurnFailed(session);
  const messages = asRequestMessages(await conversationOf(exploration.id));
  await runExplorationTurn<ExploreSummaryResult>({
    session,
    decision,
    turnKind: SUMMARY_TURN,
    failedMessage: "The exploration's summary failed.",
    limitMs,
    ask: async ({ context, explored, recorder }) => {
      const turn = await getInterviewer().summarizeExploration(
        {
          kind: SUMMARY_TURN,
          context,
          decision: explored,
          messages,
          rejectionReason: null,
          previousResult: null,
        },
        recorder?.observer,
      );
      return turn.result;
    },
    store: (summary) => close(JSON.stringify(summary)),
  });
  return describe(decisionId);
}

/** The decision a session's open exploration is about, or null when none is open. */
export async function openExplorationDecision(
  sessionId: string,
): Promise<{ id: string; title: string } | null> {
  const [open] = await getDb()
    .select({
      id: schema.decisions.id,
      title: schema.decisions.questionTitle,
    })
    .from(schema.decisionExplorations)
    .innerJoin(
      schema.decisions,
      eq(schema.decisions.id, schema.decisionExplorations.decisionId),
    )
    .where(
      and(
        eq(schema.decisionExplorations.sessionId, sessionId),
        eq(schema.decisionExplorations.state, "open"),
      ),
    )
    .limit(1);
  return open ?? null;
}

/** Refuse to go on, `before` what the caller is about to do, while an exploration of the session is open. */
export async function failIfExplorationOpen(
  sessionId: string,
  before: string,
): Promise<void> {
  const open = await openExplorationDecision(sessionId);
  if (!open) return;
  fail(`Finish exploring "${open.title}" before ${before}.`, {
    errorCode: "exploration-open",
    statusCode: 409,
  });
}

/** What a round's card shows of its decision's exploration, beside what it changed on the decision. */
export interface ExplorationOnCard extends ExplorationOffers {
  explorationState: "open" | "done" | null;
  /** The last summary written, or null. */
  explorationSummary: ExploreSummaryResult | null;
}

/**
 * What a round's cards show of their explorations, one entry per decision id
 * given. `sessionRows` is the session's whole tree: a decision offered and
 * already in it is not offered again.
 */
export async function explorationsOnCards(
  decisionIds: string[],
  sessionRows: readonly DecisionRow[],
): Promise<Map<string, ExplorationOnCard>> {
  const explorations = decisionIds.length
    ? await getDb()
        .select()
        .from(schema.decisionExplorations)
        .where(
          and(
            inArray(schema.decisionExplorations.decisionId, decisionIds),
            notArchived(),
          ),
        )
    : [];
  const messages = explorations.length
    ? await getDb()
        .select()
        .from(schema.explorationMessages)
        .where(
          inArray(
            schema.explorationMessages.explorationId,
            explorations.map((exploration) => exploration.id),
          ),
        )
        .orderBy(schema.explorationMessages.seq)
    : [];
  const treeTitles = sessionRows.map((row) => row.questionTitle);

  return new Map(
    decisionIds.map((decisionId) => {
      const exploration = explorations.find(
        (row) => row.decisionId === decisionId,
      );
      const payloads = messages
        .filter((message) => message.explorationId === exploration?.id)
        .map((message) => message.payloadJson);
      return [
        decisionId,
        {
          explorationState: exploration ? liveState(exploration.state) : null,
          explorationSummary: parseSummary(exploration?.summary ?? null),
          ...standingOffers(payloads, treeTitles),
        },
      ];
    }),
  );
}

/**
 * Free every session a dead server left `working` on an exploration turn. A
 * request cannot outlive its server, so a turn that started before this
 * process did will never finish. A turn this process has already started is
 * left alone, since startup does not wait for this to end.
 */
export async function releaseAbandonedExplorations(
  processStartedAtMs: number,
): Promise<void> {
  const db = getDb();
  const working = await db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(eq(schema.sessions.turnStatus, "working"));

  for (const { id } of working) {
    const running = await findRunningTurn(id);
    if (!running) continue;
    if (running.turnKind !== REPLY_TURN && running.turnKind !== SUMMARY_TURN) {
      continue;
    }
    if (Date.parse(running.startedAt) >= processStartedAtMs) continue;

    // The session first: stopping between the two writes must not leave it
    // working with no running turn to find it by.
    await db
      .update(schema.sessions)
      .set({
        turnStatus: "idle",
        turnErrorCode: null,
        turnErrorMessage: null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.sessions.id, id));
    await completeTurn({ turnId: running.id, outcome: "abandoned" });
  }
}

async function loadDecision(decisionId: string): Promise<DecisionRow> {
  const [decision] = await getDb()
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, decisionId))
    .limit(1);
  if (!decision) {
    fail(`Decision not found: ${decisionId}`, {
      errorCode: "decision-not-found",
      statusCode: 404,
    });
  }
  return decision;
}

async function loadSession(sessionId: string): Promise<SessionRow> {
  const [session] = await getDb()
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId))
    .limit(1);
  // The foreign key guarantees a decision's session exists.
  return session!;
}

function sessionDecisions(sessionId: string): Promise<DecisionRow[]> {
  return getDb()
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.sessionId, sessionId))
    .orderBy(schema.decisions.createdAt, schema.decisions.id);
}

/** The open round a decision is a card of, or null. */
async function openRoundOf(
  decisionId: string,
  db: Writer = getDb(),
): Promise<string | null> {
  const [placement] = await db
    .select({ roundId: schema.rounds.id })
    .from(schema.roundDecisions)
    .innerJoin(
      schema.rounds,
      eq(schema.rounds.id, schema.roundDecisions.roundId),
    )
    .where(
      and(
        eq(schema.roundDecisions.decisionId, decisionId),
        eq(schema.rounds.submissionState, "open"),
      ),
    )
    .limit(1);
  return placement?.roundId ?? null;
}

/** An archived exploration belongs to an earlier version of its question and is ignored everywhere. */
function notArchived() {
  return inArray(schema.decisionExplorations.state, ["open", "done"]);
}

/** The decision's exploration: its one row that is not archived. */
async function currentExploration(
  decisionId: string,
): Promise<ExplorationRow | null> {
  const [row] = await getDb()
    .select()
    .from(schema.decisionExplorations)
    .where(
      and(
        eq(schema.decisionExplorations.decisionId, decisionId),
        notArchived(),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** A decision with its open exploration and session, or the refusal that it has none. */
async function openExploration(decisionId: string) {
  const decision = await loadDecision(decisionId);
  const exploration = await currentExploration(decisionId);
  if (exploration?.state !== "open") {
    fail("That decision has no open exploration.", {
      errorCode: "exploration-not-open",
      statusCode: 409,
    });
  }
  return {
    decision,
    exploration,
    session: await loadSession(decision.sessionId),
  };
}

function failIfWorking(session: SessionRow): void {
  failIfTurnInProgress(
    session,
    "The interviewer is working on this session. Wait for the turn to finish.",
  );
}

/** `runTurn` clears a failed turn as it starts, which would take the owner's retry of it away. */
function failIfLastTurnFailed(session: SessionRow): void {
  if (session.turnStatus !== "failed") return;
  fail("The interviewer's last turn failed. Retry it before exploring.", {
    errorCode: "turn-failed",
    statusCode: 409,
  });
}

/** Whether the session's last turn was this exploration's summary failing, with nothing changed since. */
async function summaryJustFailed(
  exploration: ExplorationRow,
): Promise<boolean> {
  const latest = await findLatestCompletedTurn(exploration.sessionId);
  return (
    latest?.completedAt != null &&
    latest.turnKind === SUMMARY_TURN &&
    latest.outcome !== TURN_SUCCEEDED &&
    latest.completedAt >= exploration.updatedAt
  );
}

function conversationOf(explorationId: string) {
  return getDb()
    .select()
    .from(schema.explorationMessages)
    .where(eq(schema.explorationMessages.explorationId, explorationId))
    .orderBy(schema.explorationMessages.seq);
}

function isReplyOwed(
  messages: readonly { author: ExplorationMessageAuthor }[],
): boolean {
  return messages[messages.length - 1]?.author === "owner";
}

function asRequestMessages(
  messages: readonly ExplorationMessage[],
): ExplorationMessage[] {
  return messages.map(({ author, text }) => ({ author, text }));
}

type NewMessage = Pick<
  typeof schema.explorationMessages.$inferSelect,
  "author" | "text" | "payloadJson"
>;

/** A reply as it is stored: its text, and everything else it carries as the payload. */
function replyMessage(reply: ExploreDecisionResult): NewMessage {
  const { text, ...payload } = reply;
  return {
    author: "interviewer",
    text,
    payloadJson: JSON.stringify(payload),
  };
}

async function addMessage(
  db: Writer,
  explorationId: string,
  seq: number,
  message: NewMessage,
  createdAt: string,
): Promise<void> {
  await db
    .insert(schema.explorationMessages)
    .values({ id: randomUUID(), explorationId, seq, ...message, createdAt });
}

/** Store a reply: its message, and what it changes on the decision. */
async function addReply(
  tx: Writer,
  input: {
    explorationId: string;
    decisionId: string;
    seq: number;
    reply: ExploreDecisionResult;
    now: string;
  },
): Promise<void> {
  const { explorationId, decisionId, seq, reply, now } = input;
  await addMessage(tx, explorationId, seq, replyMessage(reply), now);
  await applyReply(tx, {
    decisionId,
    roundId: await openRoundOf(decisionId, tx),
    reply,
    now,
  });
}

/** Add a message at the end of an exploration, in one transaction with all that `add` writes. */
async function appendMessage(
  explorationId: string,
  add: (tx: Writer, seq: number, now: string) => Promise<void>,
): Promise<void> {
  // Messages are only ever added at the end, so the next `seq` is their count.
  const seq = (await conversationOf(explorationId)).length;
  const now = new Date().toISOString();
  await getDb().transaction(async (tx) => {
    await add(tx, seq, now);
    await tx
      .update(schema.decisionExplorations)
      .set({ updatedAt: now })
      .where(eq(schema.decisionExplorations.id, explorationId));
  });
}

/** Ask for one reply to the conversation as stored, and store it as the next message. */
async function replyToConversation(input: {
  session: SessionRow;
  decision: DecisionRow;
  exploration: ExplorationRow;
  limitMs: number;
}): Promise<void> {
  const { exploration, ...turn } = input;
  await askForReply({
    ...turn,
    messages: asRequestMessages(await conversationOf(exploration.id)),
    store: (reply) =>
      appendMessage(exploration.id, (tx, seq, now) =>
        addReply(tx, {
          explorationId: exploration.id,
          decisionId: exploration.decisionId,
          seq,
          reply,
          now,
        }),
      ),
  });
}

/**
 * Ask for a reply until the app can store it. On the last attempt a revised
 * recommendation with no give-up line no longer refuses the reply: it is
 * stored as a cost not stated, and the attempt log says so.
 */
async function askForReply(input: {
  session: SessionRow;
  decision: DecisionRow;
  messages: ExplorationMessage[];
  limitMs: number;
  store: (reply: ExploreDecisionResult) => Promise<void>;
}): Promise<void> {
  const { messages, store, ...turn } = input;
  const key = portKey(input.decision);
  await runExplorationTurn<ExploreDecisionResult>({
    ...turn,
    turnKind: REPLY_TURN,
    failedMessage: "The interviewer's reply failed.",
    ask: async ({ context, explored, recorder, failIfLimitPassed }) => {
      let attemptsAsked = 0;
      let previousResult: ExploreDecisionResult | null = null;
      const accepted = await askUntilAccepted<ExploreDecisionResult>({
        conversationId: null,
        recorder,
        ask: async ({ rejectionReason, observer }) => {
          failIfLimitPassed();
          attemptsAsked += 1;
          const reply = await getInterviewer().exploreDecision(
            {
              kind: REPLY_TURN,
              context,
              decision: explored,
              messages,
              rejectionReason,
              previousResult,
            },
            observer,
          );
          previousResult = reply.result;
          return reply;
        },
        reasonsToRefuse: (reply) => {
          const reasons = replyRejectionReasons(explored, reply);
          const gap = replyGiveUpRejection(key, reply);
          return gap && attemptsAsked <= MAX_TURN_RETRIES
            ? [...reasons, gap]
            : reasons;
        },
        exhausted: (lastReason) =>
          new TurnRejected(
            "invalid-exploration",
            `The interviewer replied to this exploration wrongly ${MAX_TURN_RETRIES + 1} times. Last reason: ${lastReason}`,
          ),
      });
      return accepted.result;
    },
    store: async (reply, recorder) => {
      if (replyGiveUpRejection(key, reply)) {
        await recorder?.noted(giveUpGapNote([key]));
      }
      await store(reply);
    },
  });
}

/** What one exploration turn asks the interviewer with. */
interface ExplorationAsk {
  context: InterviewContext;
  explored: ExploredDecision;
  recorder: TurnRecorder | null;
  /** Throws once the owner has stopped waiting, so nothing more is asked. */
  failIfLimitPassed: () => void;
}

/**
 * One exchange with the interviewer under the session's turn lock. The answer
 * is stored only if it arrives within the limit, which covers every call
 * `ask` makes; one that comes later is dropped.
 */
async function runExplorationTurn<Result>(input: {
  session: SessionRow;
  decision: DecisionRow;
  turnKind: typeof REPLY_TURN | typeof SUMMARY_TURN;
  failedMessage: string;
  limitMs: number;
  ask: (turn: ExplorationAsk) => Promise<Result>;
  store: (result: Result, recorder: TurnRecorder | null) => Promise<void>;
}): Promise<void> {
  const { session, decision } = input;
  await runTurn({
    sessionId: session.id,
    failedMessage: input.failedMessage,
    record: { turnKind: input.turnKind, model: session.model },
    onFailure: "idle",
    take: async (recorder) => {
      const context = await explorationContext(session);
      const explored = exploredDecision(decision, context);
      const result = await withinLimit(
        (failIfLimitPassed) =>
          input.ask({ context, explored, recorder, failIfLimitPassed }),
        input.limitMs,
      );
      await input.store(result, recorder);
      // An exploration runs in a conversation of its own, so the session keeps
      // the one it has.
      return session.conversationId;
    },
  });
}

async function explorationContext(
  session: SessionRow,
): Promise<InterviewContext> {
  return {
    sessionId: session.id,
    idea: session.idea,
    title: session.title,
    model: session.model,
    answeringMode: session.answeringMode,
    docsFolder: session.docsFolder,
    conversationId: null,
    decisions: await decisionSnapshots(await sessionDecisions(session.id)),
    projectContext: await projectContextFor(session),
    depth: session.depth,
    technicalLevel:
      (await getTechnicalLevel(session.ownerId)) ?? DEFAULT_TECHNICAL_LEVEL,
  };
}

function exploredDecision(
  row: DecisionRow,
  context: InterviewContext,
): ExploredDecision {
  const snapshot = context.decisions.find(
    (candidate) => candidate.key === portKey(row),
  );
  if (!snapshot) throw new Error(`Decision ${row.id} is not in the tree.`);
  return {
    ...snapshot,
    adrWorthy: row.adrWorthy,
    giveUp: row.giveUp,
    ownerCostly: row.ownerCostly,
    closeCall: row.closeCall,
    pureTaste: row.pureTaste,
    levelReason: row.levelReason,
    previousRecommendation: row.previousRecommendationJson
      ? (JSON.parse(row.previousRecommendationJson) as RecommendationBefore)
      : null,
  };
}

/**
 * What `ask` answers, or an `exploration-timeout` refusal once the limit
 * passes. A call already made is not stopped; `ask` checks the limit before
 * making another.
 */
async function withinLimit<Answer>(
  ask: (failIfLimitPassed: () => void) => Promise<Answer>,
  limitMs: number,
): Promise<Answer> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let passed: TurnRejected | null = null;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      passed = new TurnRejected(
        "exploration-timeout",
        "The interviewer took too long to answer. Try again.",
      );
      reject(passed);
    }, limitMs);
  });
  const failIfLimitPassed = () => {
    if (passed) throw passed;
  };
  try {
    return await Promise.race([ask(failIfLimitPassed), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function parseSummary(json: string | null): ExploreSummaryResult | null {
  return json ? (JSON.parse(json) as ExploreSummaryResult) : null;
}

/** The state of a row already read as not archived. */
function liveState(state: ExplorationState): "open" | "done" {
  return state === "open" ? "open" : "done";
}

async function describe(decisionId: string): Promise<DecisionExploration> {
  const exploration = await currentExploration(decisionId);
  if (!exploration) return { decisionId, exploration: null };

  const messages = await conversationOf(exploration.id);
  return {
    decisionId,
    exploration: {
      id: exploration.id,
      state: liveState(exploration.state),
      summary: parseSummary(exploration.summary),
      messages: messages.map(({ seq, author, text, createdAt }) => ({
        seq,
        author,
        text,
        createdAt,
      })),
      replyOwed: isReplyOwed(messages),
    },
  };
}
