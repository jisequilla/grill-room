import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it } from "vitest";

import {
  explorationReplies,
  explorationSummary,
} from "../server/interviewer/fake-exploration.js";
import {
  rateLimitedTurn,
  resetInterviewer,
  type ScriptedTurn,
} from "../server/interviewer/index.js";
import {
  anExploredDecision,
  aScoutProjectResult,
  someProjectServerFacts,
} from "../server/interviewer/test-fixtures.js";
import { setTechnicalLevel } from "../server/owner-profiles.js";
import { findLatestTurn } from "../server/turn-records.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import {
  BATCH_RUNNING,
  everything,
  expectFailure,
  expectRefusal,
  FAILED,
  RATE_LIMITED,
  REFUSALS,
  seedExploration,
  sessionRow,
  setSession,
  STORAGE_TITLE,
  TONE_TITLE,
  twoCards,
  WORKING,
  type TwoCards,
} from "../test/exploration.js";
import dispositionDecision from "./disposition-decision.js";
import getCurrentRound from "./get-current-round.js";
import getExploration from "./get-exploration.js";
import saveDraftAnswer from "./save-draft-answer.js";
import startExploration from "./start-exploration.js";

const opening: ScriptedTurn = {
  kind: "explore-decision",
  result: explorationReplies.opening(),
};
const OPENING_TEXT = explorationReplies.opening().text;

/** The view of an exploration that holds only its opening. */
const justOpened = {
  id: expect.any(String),
  state: "open",
  summary: null,
  messages: [
    {
      seq: 0,
      author: "interviewer",
      text: OPENING_TEXT,
      createdAt: expect.any(String),
    },
  ],
  replyOwed: false,
};

const elsewhere = (title: string) =>
  [
    "exploration-open-elsewhere",
    409,
    `Finish exploring "${title}" first: only one exploration can be open at a time.`,
  ] as const;

function seedDone(cards: TwoCards, decisionId = cards.storage) {
  return seedExploration({
    sessionId: cards.sessionId,
    decisionId,
    roundId: cards.roundId,
    state: "done",
    summary: explorationSummary(),
    messages: [
      ["interviewer", "Compared."],
      ["owner", "Noted."],
    ],
  });
}

describe("start-exploration", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses an unknown decision", async () => {
    const { interviewer } = await twoCards();
    await expectRefusal(
      () => startExploration.run({ decisionId: "missing" }),
      interviewer,
      ...REFUSALS.unknown,
    );
  });

  it("S1: opens a card never explored with one request, storing the exploration and its opening", async () => {
    const cards = await twoCards(opening);
    const { sessionId, roundId, storage, interviewer } = cards;

    expect(await startExploration.run({ decisionId: storage })).toEqual({
      decisionId: storage,
      exploration: justOpened,
    });

    expect(interviewer.requests).toHaveLength(1);
    const request = interviewer.requests[0]!;
    if (request.kind !== "explore-decision") throw new Error(request.kind);
    expect(request.messages).toEqual([]);
    expect(request.decision).toEqual(anExploredDecision());
    expect(request.rejectionReason).toBeNull();
    expect(request.previousResult).toBeNull();
    expect(request.context).toEqual({
      sessionId,
      idea: "A local app that grills me about an idea until it is decided.",
      title: "Grill Room",
      model: "fable",
      answeringMode: "whole-round",
      docsFolder: null,
      conversationId: null,
      decisions: [
        expect.objectContaining({ key: "storage" }),
        expect.objectContaining({ key: "tone" }),
      ],
      projectContext: null,
      depth: (await sessionRow(sessionId)).depth,
      technicalLevel: "not-technical",
    });

    const { explorations, messages } = await everything();
    expect(explorations).toEqual([
      {
        id: expect.any(String),
        sessionId,
        decisionId: storage,
        roundId,
        state: "open",
        summary: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    ]);
    const { text, ...payload } = explorationReplies.opening();
    expect(messages).toEqual([
      {
        id: expect.any(String),
        explorationId: explorations[0]!.id,
        seq: 0,
        author: "interviewer",
        text,
        payloadJson: JSON.stringify(payload),
        createdAt: expect.any(String),
      },
    ]);
  });

  it("S1: asks with the session's own model, mode, docs folder, depth, project and owner's level", async () => {
    const { sessionId, storage, interviewer } = await twoCards(opening);
    await setSession(sessionId, {
      model: "opus",
      answeringMode: "one-at-a-time",
      docsFolder: "/somewhere/docs",
      depth: "full-spec",
    });
    await setTechnicalLevel((await sessionRow(sessionId)).ownerId, "builder");
    await getDb()
      .insert(schema.scoutReports)
      .values({
        id: "report",
        sessionId,
        factsJson: JSON.stringify(someProjectServerFacts()),
        resultJson: JSON.stringify(aScoutProjectResult()),
        commitRead: "abc1234",
        ideaRead: "An earlier idea.",
        model: "sonnet",
        ranAt: "2026-01-01T00:00:00.000Z",
      });

    await startExploration.run({ decisionId: storage });

    expect(interviewer.requests.map((request) => request.context)).toEqual([
      {
        sessionId,
        idea: "A local app that grills me about an idea until it is decided.",
        title: "Grill Room",
        model: "opus",
        answeringMode: "one-at-a-time",
        docsFolder: "/somewhere/docs",
        conversationId: null,
        decisions: [
          expect.objectContaining({ key: "storage" }),
          expect.objectContaining({ key: "tone" }),
        ],
        projectContext: {
          commitRead: "abc1234",
          stale: true,
          currentState: aScoutProjectResult().currentState,
          droppedDecisions: [],
        },
        depth: "full-spec",
        technicalLevel: "builder",
      },
    ]);
    expect(
      (await findLatestTurn({ sessionId, turnKind: "explore-decision" }))!
        .model,
    ).toBe("opus");
  });

  it("S1: tells the interviewer the card's judgments, and the recommendation the owner saw first", async () => {
    const { storage, interviewer } = await twoCards(opening);
    const before = {
      recommendedChoice: 1,
      recommendedAnswer: "Postgres",
      giveUp: null,
    };
    await getDb()
      .update(schema.decisions)
      .set({
        previousRecommendationJson: JSON.stringify(before),
        adrWorthy: true,
        ownerCostly: true,
        pureTaste: true,
      })
      .where(eq(schema.decisions.id, storage));

    await startExploration.run({ decisionId: storage });

    expect(interviewer.requests[0]).toMatchObject({
      decision: anExploredDecision({
        previousRecommendation: before,
        adrWorthy: true,
        ownerCostly: true,
        pureTaste: true,
      }),
    });
  });

  it("S2: opens a finished exploration again without asking the interviewer", async () => {
    const cards = await twoCards();
    const id = await seedDone(cards);
    const before = await everything();

    const reopened = await startExploration.run({ decisionId: cards.storage });

    expect(reopened).toEqual({
      decisionId: cards.storage,
      exploration: {
        id,
        state: "open",
        summary: explorationSummary(),
        messages: before.messages.map(({ seq, author, text, createdAt }) => ({
          seq,
          author,
          text,
          createdAt,
        })),
        replyOwed: true,
      },
    });
    expect(cards.interviewer.requests).toEqual([]);
    const after = await everything();
    expect(after.messages).toEqual(before.messages);
    expect(
      after.explorations[0]!.updatedAt > before.explorations[0]!.updatedAt,
    ).toBe(true);
  });

  it("S3: returns an exploration already open unchanged, even while a turn is working", async () => {
    const cards = await twoCards(opening);
    const first = await startExploration.run({ decisionId: cards.storage });
    await setSession(cards.sessionId, WORKING);
    const before = await everything();

    expect(await startExploration.run({ decisionId: cards.storage })).toEqual(
      first,
    );

    expect(await everything()).toEqual(before);
    expect(cards.interviewer.requests).toHaveLength(1);
  });

  it("S4: refuses while another card's exploration is open, naming it", async () => {
    const cards = await twoCards(opening);
    await startExploration.run({ decisionId: cards.storage });

    await expectRefusal(
      () => startExploration.run({ decisionId: cards.tone }),
      cards.interviewer,
      ...elsewhere(STORAGE_TITLE),
    );
  });

  it("S5: names the open exploration rather than the turn it is working on", async () => {
    const cards = await twoCards();
    await seedExploration({ ...cards, decisionId: cards.tone, state: "open" });
    await setSession(cards.sessionId, { ...WORKING, ...BATCH_RUNNING });

    await expectRefusal(
      () => startExploration.run({ decisionId: cards.storage }),
      cards.interviewer,
      ...elsewhere(TONE_TITLE),
    );
  });

  it("S6: refuses while a turn is working, on a card never explored and on a finished one", async () => {
    const cards = await twoCards();
    await seedDone(cards);
    await setSession(cards.sessionId, WORKING);

    for (const decisionId of [cards.tone, cards.storage]) {
      await expectRefusal(
        () => startExploration.run({ decisionId }),
        cards.interviewer,
        ...REFUSALS.working,
      );
    }
  });

  it("S7: refuses a decision off the open round before looking at other explorations", async () => {
    const cards = await twoCards();
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "open",
    });
    await getDb()
      .delete(schema.roundDecisions)
      .where(eq(schema.roundDecisions.decisionId, cards.tone));

    await expectRefusal(
      () => startExploration.run({ decisionId: cards.tone }),
      cards.interviewer,
      "not_in_open_round",
      404,
      `Decision ${cards.tone} is not a card of an open round, so it cannot be explored.`,
    );
  });

  it("S7: refuses a card whose round was already submitted", async () => {
    const cards = await twoCards();
    await getDb()
      .update(schema.rounds)
      .set({ submissionState: "submitted" })
      .where(eq(schema.rounds.id, cards.roundId));

    await expectRefusal(
      () => startExploration.run({ decisionId: cards.tone }),
      cards.interviewer,
      "not_in_open_round",
      404,
      `Decision ${cards.tone} is not a card of an open round, so it cannot be explored.`,
    );
  });

  it("S8: explores a Quick look card, a card with no choices, and a card holding a draft, keeping the draft", async () => {
    const quickLook = await twoCards(opening);
    const round = await getCurrentRound.run({ sessionId: quickLook.sessionId });
    expect(
      round.round!.decisions.map((card) => [
        card.key,
        card.attentionLevel,
        card.choices.length,
      ]),
    ).toEqual([
      ["storage", "quick-look", 2],
      ["tone", null, 0],
    ]);
    expect(
      await startExploration.run({ decisionId: quickLook.storage }),
    ).toEqual({
      decisionId: quickLook.storage,
      exploration: justOpened,
    });

    const { sessionId, tone } = await twoCards(opening);
    await saveDraftAnswer.run({
      decisionId: tone,
      answerKind: "own-answer",
      answer: "Kind",
    });
    expect(await startExploration.run({ decisionId: tone })).toEqual({
      decisionId: tone,
      exploration: justOpened,
    });
    const after = await getCurrentRound.run({ sessionId });
    expect(after.round!.decisions.map((card) => card.draft)).toEqual([
      null,
      { answer: "Kind", answerKind: "own-answer" },
    ]);
  });

  it("S9: leaves the card never explored when the opening fails, and starts again", async () => {
    const { storage } = await twoCards(
      rateLimitedTurn("explore-decision"),
      opening,
    );

    await expectFailure(
      startExploration.run({ decisionId: storage }),
      ...RATE_LIMITED,
    );

    expect(await getExploration.run({ decisionId: storage })).toEqual({
      decisionId: storage,
      exploration: null,
    });
    const { explorations, messages } = await everything();
    expect([explorations, messages]).toEqual([[], []]);

    expect(await startExploration.run({ decisionId: storage })).toEqual({
      decisionId: storage,
      exploration: justOpened,
    });
  });

  it("S10: refuses a card set aside from outside the round, even with its own exploration open", async () => {
    const cards = await twoCards();
    await dispositionDecision.run({
      decisionId: cards.storage,
      target: "out-of-scope",
      note: "",
    });
    const refused = () =>
      expectRefusal(
        () => startExploration.run({ decisionId: cards.storage }),
        cards.interviewer,
        "already-answered",
        409,
        "That decision already has an answer, so there is nothing to explore.",
      );

    await refused();
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "open",
    });
    await refused();
  });

  it("S11: refuses on a failed session, keeping its error for the owner's retry", async () => {
    const cards = await twoCards();
    await seedDone(cards);
    await setSession(cards.sessionId, FAILED);

    for (const decisionId of [cards.tone, cards.storage]) {
      await expectRefusal(
        () => startExploration.run({ decisionId }),
        cards.interviewer,
        ...REFUSALS.failed,
      );
    }
    expect(await sessionRow(cards.sessionId)).toMatchObject(FAILED);
  });

  it("S12: ignores an exploration open in another session", async () => {
    const other = await twoCards();
    await seedExploration({
      ...other,
      decisionId: other.storage,
      state: "open",
    });
    const { storage } = await twoCards(opening);

    expect(await startExploration.run({ decisionId: storage })).toEqual({
      decisionId: storage,
      exploration: justOpened,
    });
  });

  it("S13: moves a finished exploration to the round the card is now in", async () => {
    const cards = await twoCards();
    await getDb().insert(schema.rounds).values({
      id: "earlier-round",
      sessionId: cards.sessionId,
      submissionState: "submitted",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await seedExploration({
      ...cards,
      roundId: "earlier-round",
      decisionId: cards.storage,
      state: "done",
    });

    await startExploration.run({ decisionId: cards.storage });

    const { explorations } = await everything();
    expect(
      explorations.map(({ roundId, state }) => ({ roundId, state })),
    ).toEqual([{ roundId: cards.roundId, state: "open" }]);
  });

  it("S14: starts a new exploration beside an archived one, which stays as it was", async () => {
    const cards = await twoCards(opening);
    const archived = await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "archived",
      summary: explorationSummary(),
      messages: [["interviewer", "About the earlier question."]],
    });
    const before = await everything();

    const started = await startExploration.run({ decisionId: cards.storage });

    expect(started).toEqual({
      decisionId: cards.storage,
      exploration: justOpened,
    });
    expect(started.exploration!.id).not.toBe(archived);
    expect(cards.interviewer.requests[0]).toMatchObject({ messages: [] });
    const after = await everything();
    expect(after.explorations.filter((row) => row.id === archived)).toEqual(
      before.explorations,
    );
    expect(
      after.messages.filter((row) => row.explorationId === archived),
    ).toEqual(before.messages);
  });

  it("S15: refuses between two items of a batch, on a card never explored and on a finished one", async () => {
    const cards = await twoCards();
    await seedDone(cards);
    const refusal = [
      "batch-in-progress",
      409,
      "A batch is being applied to this session. Wait for it to finish before exploring.",
    ] as const;

    await setSession(cards.sessionId, BATCH_RUNNING);
    for (const decisionId of [cards.tone, cards.storage]) {
      await expectRefusal(
        () => startExploration.run({ decisionId }),
        cards.interviewer,
        ...refusal,
      );
    }

    // Ahead of the turn a batch's own item is running.
    await setSession(cards.sessionId, WORKING);
    await expectRefusal(
      () => startExploration.run({ decisionId: cards.tone }),
      cards.interviewer,
      ...refusal,
    );
  });
});
