import { getDbExec, withMigrationRuntime } from "@agent-native/core/db";
import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it, vi } from "vitest";

import finishExplorationAction from "../actions/finish-exploration.js";
import getCurrentRound from "../actions/get-current-round.js";
import saveDraftAnswer from "../actions/save-draft-answer.js";
import retryExplorationReplyAction from "../actions/retry-exploration-reply.js";
import sendExplorationMessageAction from "../actions/send-exploration-message.js";
import startExplorationAction from "../actions/start-exploration.js";
import {
  getDb,
  rebuildTestSchema,
  schema,
  useTestDatabase,
} from "../test/db.js";
import {
  everything,
  expectFailure,
  RATE_LIMITED,
  seedExploration,
  sessionRow,
  setSession,
  STORAGE_TITLE,
  twoCards,
  WORKING,
  type TwoCards,
} from "../test/exploration.js";
import {
  EXPLORATION_TIMEOUT_MS,
  finishExploration,
  getExploration,
  releaseAbandonedExplorations,
  retryExplorationReply,
  sendExplorationMessage,
  startExploration,
} from "./exploration.js";
import {
  explorationReplies,
  explorationSummary,
} from "./interviewer/fake-exploration.js";
import {
  rateLimitedTurn,
  resetInterviewer,
  setInterviewer,
  type ScriptedTurn,
} from "./interviewer/index.js";
import prepareDatabase from "./plugins/db.js";
import { createTurn, findLatestTurn } from "./turn-records.js";

const reply = (
  result = explorationReplies.plain(),
  conversationId?: string,
): ScriptedTurn => ({ kind: "explore-decision", result, conversationId });
const summary = (conversationId?: string): ScriptedTurn => ({
  kind: "explore-summary",
  result: explorationSummary(),
  conversationId,
});

/** `storage`'s exploration open, with a reply owed. */
function openWithReplyOwed(cards: TwoCards) {
  return seedExploration({
    ...cards,
    decisionId: cards.storage,
    state: "open",
    messages: [
      ["interviewer", "Compared."],
      ["owner", "Why?"],
    ],
  });
}

const IDLE = { turnStatus: "idle", turnErrorCode: null, turnErrorMessage: null };

/** The three turns an exploration takes, each run with a limit on the wait. */
const TURNS = [
  {
    name: "an opening",
    kind: "explore-decision",
    seed: async (_cards: TwoCards) => {},
    run: (cards: TwoCards, limitMs?: number) =>
      startExploration(cards.storage, limitMs),
    succeeds: reply(explorationReplies.opening(), "exploration-conversation"),
  },
  {
    name: "a reply",
    kind: "explore-decision",
    seed: openWithReplyOwed,
    run: (cards: TwoCards, limitMs?: number) =>
      retryExplorationReply(cards.storage, limitMs),
    succeeds: reply(explorationReplies.plain(), "exploration-conversation"),
  },
  {
    name: "a summary",
    kind: "explore-summary",
    seed: openWithReplyOwed,
    run: (cards: TwoCards, limitMs?: number) =>
      finishExploration(cards.storage, false, limitMs),
    succeeds: summary("exploration-conversation"),
  },
] as const;

describe("an exploration's turn", () => {
  useTestDatabase();
  afterEach(() => {
    vi.restoreAllMocks();
    resetInterviewer();
  });

  it.each(TURNS)(
    "T1: $name leaves the session its own conversation, succeeded or failed",
    async ({ kind, seed, run, succeeds }) => {
      const cards = await twoCards(rateLimitedTurn(kind), succeeds);
      await seed(cards);
      await setSession(cards.sessionId, { conversationId: "interview-conversation" });

      await expectFailure(run(cards), ...RATE_LIMITED);
      expect((await sessionRow(cards.sessionId)).conversationId).toBe(
        "interview-conversation",
      );

      await run(cards);
      expect(await sessionRow(cards.sessionId)).toMatchObject({
        ...IDLE,
        conversationId: "interview-conversation",
      });
      expect(
        await findLatestTurn({ sessionId: cards.sessionId, turnKind: kind }),
      ).toMatchObject({ outcome: "succeeded", model: "fable" });
    },
  );

  it.each(TURNS)(
    "T2: $name that fails leaves the session idle, and its record closed with the code",
    async ({ kind, seed, run }) => {
      const cards = await twoCards(rateLimitedTurn(kind));
      await seed(cards);

      await expectFailure(run(cards), ...RATE_LIMITED);

      expect(await sessionRow(cards.sessionId)).toMatchObject(IDLE);
      expect(
        await findLatestTurn({ sessionId: cards.sessionId, turnKind: kind }),
      ).toMatchObject({
        outcome: "rate-limited",
        completedAt: expect.any(String),
        runs: [{ attempts: [{ kind: "rate-limit" }] }],
      });
    },
  );

  const TIMEOUT = [
    "exploration-timeout",
    400,
    "The interviewer took too long to answer. Try again.",
  ] as const;

  /** An interviewer that answers only once the test says how. */
  function heldInterviewer() {
    let settle!: { resolve: (answer: unknown) => void; reject: (error: Error) => void };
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

  /** Long enough for anything still waiting on a late answer to have run. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 100));

  it.each(TURNS)(
    "T4, T5: $name past the limit fails, and an answer that comes later changes nothing",
    async ({ kind, seed, run, succeeds }) => {
      const cards = await twoCards();
      await seed(cards);
      const before = await everything();
      const { hold, settle } = heldInterviewer();
      hold(cards);

      await expectFailure(run(cards, 20), ...TIMEOUT);

      const timedOut = await everything();
      expect(timedOut.explorations).toEqual(before.explorations);
      expect(timedOut.messages).toEqual(before.messages);
      expect(timedOut.sessions[0]).toMatchObject(IDLE);
      expect(
        await findLatestTurn({ sessionId: cards.sessionId, turnKind: kind }),
      ).toMatchObject({ outcome: "exploration-timeout" });

      if (!("result" in succeeds)) throw new Error("Not a result.");
      settle.resolve({ result: succeeds.result, conversationId: "late" });
      await settled();
      expect(await everything()).toEqual(timedOut);
    },
  );

  it("T6: a call that rejects after the limit changes nothing and is handled", async () => {
    const cards = await twoCards();
    await openWithReplyOwed(cards);
    const { hold, settle } = heldInterviewer();
    hold(cards);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);

    try {
      await expectFailure(retryExplorationReply(cards.storage, 20), ...TIMEOUT);
      const timedOut = await everything();
      settle.reject(new Error("The process died."));
      await settled();
      expect(await everything()).toEqual(timedOut);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("T4: the actions wait five minutes, and stop the clock once answered", async () => {
    expect(EXPLORATION_TIMEOUT_MS).toBe(300_000);
    const cards = await twoCards(
      reply(),
      rateLimitedTurn("explore-decision"),
      reply(),
      summary(),
    );
    const set = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const limits = () =>
      set.mock.results
        .filter((_result, index) => set.mock.calls[index]![1] === 300_000)
        .map((result) => result.value as unknown);

    await startExplorationAction.run({ decisionId: cards.storage });
    await expectFailure(
      sendExplorationMessageAction.run({ decisionId: cards.storage, text: "Why?" }),
      ...RATE_LIMITED,
    );
    await retryExplorationReplyAction.run({ decisionId: cards.storage });
    await finishExplorationAction.run({ decisionId: cards.storage, withoutSummary: false });

    expect(limits()).toHaveLength(4);
    expect(clear.mock.calls.map(([timer]) => timer)).toEqual(
      expect.arrayContaining(limits()),
    );
  });
});

describe("releasing abandoned explorations", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const PROCESS_STARTED_AT = Date.parse("2026-06-01T12:00:00.000Z");
  const EARLIER = "2026-06-01T11:00:00.000Z";
  const LATER = "2026-06-01T12:00:01.000Z";

  /** A turn record left running since `startedAt`. */
  async function runningTurn(sessionId: string, turnKind: string, startedAt: string) {
    const { turnId } = await createTurn({ sessionId, turnKind, model: "fable" });
    await getDb()
      .update(schema.turns)
      .set({ startedAt })
      .where(eq(schema.turns.id, turnId));
    return turnId;
  }

  /** What a server that died during a turn leaves: the session working, its turn running. */
  async function diedDuring(
    turnKind: string,
    startedAt: string,
    ...turns: ScriptedTurn[]
  ) {
    const cards = await twoCards(...turns);
    await openWithReplyOwed(cards);
    await setSession(cards.sessionId, WORKING);
    const turnId = await runningTurn(cards.sessionId, turnKind, startedAt);
    return { ...cards, turnId };
  }

  const turnRow = async (turnId: string) =>
    (await everything()).turns.find((turn) => turn.id === turnId)!;

  it("R1: frees a session whose reply died with its server, and the reply can be asked for again", async () => {
    const died = await diedDuring("explore-decision", EARLIER, reply());
    await setSession(died.sessionId, {
      turnErrorCode: "rate-limited",
      turnErrorMessage: "Wait.",
    });

    await releaseAbandonedExplorations(PROCESS_STARTED_AT);

    expect(await sessionRow(died.sessionId)).toMatchObject(IDLE);
    expect(await turnRow(died.turnId)).toMatchObject({
      outcome: "abandoned",
      completedAt: expect.any(String),
    });
    expect((await getExploration(died.storage)).exploration).toMatchObject({
      state: "open",
      replyOwed: true,
    });

    const retried = await retryExplorationReply(died.storage);
    expect(retried.exploration!.messages.map(({ text }) => text)).toEqual([
      "Compared.",
      "Why?",
      explorationReplies.plain().text,
    ]);
  });

  it("R2: frees a session whose summary died with its server, and it may end without one", async () => {
    const died = await diedDuring("explore-summary", EARLIER);

    await releaseAbandonedExplorations(PROCESS_STARTED_AT);

    expect(await sessionRow(died.sessionId)).toMatchObject(IDLE);
    expect(await turnRow(died.turnId)).toMatchObject({ outcome: "abandoned" });
    expect((await getExploration(died.storage)).exploration!.state).toBe("open");
    expect(
      (await finishExploration(died.storage, true)).exploration,
    ).toMatchObject({ state: "done", summary: null });
  });

  it("R3: leaves a session working on any other kind of turn", async () => {
    await diedDuring("propose-round", EARLIER);
    const before = await everything();
    await releaseAbandonedExplorations(PROCESS_STARTED_AT);
    expect(await everything()).toEqual(before);
  });

  it("R4: leaves sessions that are not working, whatever record was left unfinished", async () => {
    for (const turnStatus of ["idle", "failed"] as const) {
      const cards = await twoCards();
      await setSession(cards.sessionId, {
        turnStatus,
        turnErrorCode: "rate-limited",
        turnErrorMessage: "Wait.",
      });
      await runningTurn(cards.sessionId, "explore-decision", EARLIER);
    }
    const before = await everything();
    await releaseAbandonedExplorations(PROCESS_STARTED_AT);
    expect((await everything()).sessions).toEqual(before.sessions);
  });

  it("R5: leaves a turn this process started", async () => {
    await diedDuring("explore-decision", LATER);
    const before = await everything();
    await releaseAbandonedExplorations(PROCESS_STARTED_AT);
    expect(await everything()).toEqual(before);
  });

  it("closes a turn abandoned longer ago than its elapsed time can say", async () => {
    const died = await diedDuring("explore-summary", "2020-01-01T00:00:00.000Z");

    await releaseAbandonedExplorations(PROCESS_STARTED_AT);

    expect((await sessionRow(died.sessionId)).turnStatus).toBe("idle");
    expect(await turnRow(died.turnId)).toMatchObject({
      outcome: "abandoned",
      totalElapsedMs: 2_147_483_647,
    });
  });

  it("releases every abandoned session, past one that must stay", async () => {
    const first = await diedDuring("explore-decision", EARLIER);
    const kept = await diedDuring("propose-round", EARLIER);
    const noRecord = await twoCards();
    await setSession(noRecord.sessionId, WORKING);
    const last = await diedDuring("explore-summary", EARLIER);

    await releaseAbandonedExplorations(PROCESS_STARTED_AT);

    const statusOf = async ({ sessionId }: { sessionId: string }) =>
      (await sessionRow(sessionId)).turnStatus;
    expect(await statusOf(first)).toBe("idle");
    expect(await statusOf(kept)).toBe("working");
    expect(await statusOf(noRecord)).toBe("working");
    expect(await statusOf(last)).toBe("idle");
  });

  it("the server releases them as it starts, once the database is migrated", async () => {
    const processStartedAt = Date.now() - process.uptime() * 1000;
    const died = await diedDuring(
      "explore-decision",
      new Date(processStartedAt - 60_000).toISOString(),
    );

    await withMigrationRuntime(() => prepareDatabase(undefined));

    expect((await sessionRow(died.sessionId)).turnStatus).toBe("idle");
    expect((await turnRow(died.turnId)).outcome).toBe("abandoned");
  });

  it("the server starts on a database without the app's tables, which it creates before releasing", async () => {
    const exec = getDbExec();
    await exec.execute("DROP SCHEMA public CASCADE");
    await exec.execute("CREATE SCHEMA public");
    try {
      await expect(
        withMigrationRuntime(() => prepareDatabase(undefined)),
      ).resolves.toBeUndefined();
      expect(await getDb().select().from(schema.sessions)).toEqual([]);
    } finally {
      await rebuildTestSchema();
    }
  });

  it("the server leaves an exploration that began while it was still starting", async () => {
    const died = await diedDuring("explore-decision", new Date().toISOString());

    await withMigrationRuntime(() => prepareDatabase(undefined));

    expect((await sessionRow(died.sessionId)).turnStatus).toBe("working");
  });
});

describe("the round around an exploration", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("C1: saves drafts on the explored card and on another while the exploration is open", async () => {
    const cards = await twoCards(reply());
    await startExploration(cards.storage);

    for (const decisionId of [cards.storage, cards.tone]) {
      const saved = await saveDraftAnswer.run({
        decisionId,
        answerKind: "own-answer",
        answer: "Mine",
      });
      expect(saved).toEqual({
        decisionId,
        roundId: cards.roundId,
        draft: { answer: "Mine", answerKind: "own-answer" },
      });
    }
  });

  it("C6: exploring never changes the decision, whatever the replies carry", async () => {
    const cards = await twoCards(
      reply(explorationReplies.addedChoice()),
      reply(explorationReplies.revisedRecommendation()),
      reply(explorationReplies.revisedJudgments()),
      reply(explorationReplies.addedChoice()),
      summary(),
    );
    const { decisions, cards: placements } = await everything();
    const unchanged = async () => {
      const now = await everything();
      expect(now.decisions).toEqual(decisions);
      expect(now.cards).toEqual(placements);
    };

    await startExploration(cards.storage);
    await unchanged();
    for (const text of ["One", "Two", "Three"]) {
      await sendExplorationMessage(cards.storage, text);
      await unchanged();
    }
    await finishExploration(cards.storage, false);
    await unchanged();

    const { messages } = await everything();
    expect(
      messages
        .filter((message) => message.payloadJson !== null)
        .map((message) => JSON.parse(message.payloadJson!) as unknown),
    ).toEqual(
      [
        explorationReplies.addedChoice(),
        explorationReplies.revisedRecommendation(),
        explorationReplies.revisedJudgments(),
        explorationReplies.addedChoice(),
      ].map(({ text: _text, ...payload }) => payload),
    );
  });
});

describe("get-current-round's explorations", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** What the round reports: each card's exploration by key, and the one that is open. */
  async function reported(sessionId: string) {
    const current = await getCurrentRound.run({ sessionId });
    return {
      cards: current.round?.decisions.map((card) => [
        card.key,
        card.explorationState,
        card.explorationSummary,
      ]),
      open: current.openExplorationDecision,
    };
  }
  const tone = ["tone", null, null];

  it("P1: nothing for cards never explored", async () => {
    const { sessionId } = await twoCards();
    expect(await reported(sessionId)).toEqual({
      cards: [["storage", null, null], tone],
      open: null,
    });
  });

  it("P2, P3, P4: open, then done with its summary, then open again with the earlier one", async () => {
    const { sessionId, storage } = await twoCards(reply(), summary());
    const open = { id: storage, title: STORAGE_TITLE };

    await startExploration(storage);
    expect(await reported(sessionId)).toEqual({
      cards: [["storage", "open", null], tone],
      open,
    });

    await finishExploration(storage, false);
    expect(await reported(sessionId)).toEqual({
      cards: [["storage", "done", explorationSummary()], tone],
      open: null,
    });

    await startExploration(storage);
    expect(await reported(sessionId)).toEqual({
      cards: [["storage", "open", explorationSummary()], tone],
      open,
    });
  });

  it("P5: nothing for an archived exploration, summary and all", async () => {
    const cards = await twoCards();
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "archived",
      summary: explorationSummary(),
    });
    expect(await reported(cards.sessionId)).toEqual({
      cards: [["storage", null, null], tone],
      open: null,
    });
  });

  it("P6: nothing for an exploration open in another session", async () => {
    const other = await twoCards();
    await seedExploration({ ...other, decisionId: other.storage, state: "open" });
    const { sessionId } = await twoCards();
    expect(await reported(sessionId)).toEqual({
      cards: [["storage", null, null], tone],
      open: null,
    });
  });

  it("P7: names the open exploration when no round is open", async () => {
    const cards = await twoCards();
    await seedExploration({ ...cards, decisionId: cards.storage, state: "open" });
    await getDb()
      .update(schema.rounds)
      .set({ submissionState: "submitted" })
      .where(eq(schema.rounds.id, cards.roundId));
    expect(await reported(cards.sessionId)).toEqual({
      cards: undefined,
      open: { id: cards.storage, title: STORAGE_TITLE },
    });
  });
});

describe("get-current-round's running turn", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const runningTurnKind = async (sessionId: string) =>
    (await getCurrentRound.run({ sessionId })).runningTurnKind;

  it.each([
    ["K1", "explore-decision"],
    ["K2", "propose-round"],
  ])("%s: names the %s turn a working session is running", async (_row, turnKind) => {
    const { sessionId } = await twoCards();
    await setSession(sessionId, WORKING);
    await createTurn({ sessionId, turnKind, model: "fable" });
    expect(await runningTurnKind(sessionId)).toBe(turnKind);
  });

  it("K2: names it when no round is open", async () => {
    const { sessionId, roundId } = await twoCards();
    await getDb()
      .update(schema.rounds)
      .set({ submissionState: "submitted" })
      .where(eq(schema.rounds.id, roundId));
    await setSession(sessionId, WORKING);
    await createTurn({ sessionId, turnKind: "propose-round", model: "fable" });
    expect(await getCurrentRound.run({ sessionId })).toMatchObject({
      round: null,
      runningTurnKind: "propose-round",
    });
  });

  it("K3: nothing on an idle session, whatever record was left unfinished", async () => {
    const { sessionId } = await twoCards();
    await createTurn({ sessionId, turnKind: "explore-decision", model: "fable" });
    expect(await runningTurnKind(sessionId)).toBeNull();
  });

  it("K4: nothing on a working session with no turn record", async () => {
    const { sessionId } = await twoCards();
    await setSession(sessionId, WORKING);
    expect(await runningTurnKind(sessionId)).toBeNull();
  });
});
