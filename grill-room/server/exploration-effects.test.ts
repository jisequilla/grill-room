import { getDbExec } from "@agent-native/core/db";
import { and, eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it, vi } from "vitest";

import addDecision from "../actions/add-decision.js";
import dispositionDecision from "../actions/disposition-decision.js";
import getCurrentRound from "../actions/get-current-round.js";
import saveDraftAnswer from "../actions/save-draft-answer.js";
import { deriveAttentionLevel } from "../shared/attention-level.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import {
  everything,
  expectFailure,
  heldReplies,
  SEEDED_AT,
  seedExploration,
  sessionRow,
  settled,
  TIMEOUT,
  TONE_TITLE,
  twoCards,
  type TwoCards,
} from "../test/exploration.js";
import {
  finishExploration,
  getExploration,
  retryExplorationReply,
  sendExplorationMessage,
  startExploration,
} from "./exploration.js";
import {
  explorationReplies,
  explorationSummary,
  explorationTurns,
} from "./interviewer/fake-exploration.js";
import {
  resetInterviewer,
  setInterviewer,
  type ExploreDecisionRequest,
  type ExploreDecisionResult,
} from "./interviewer/index.js";
import { findLatestTurn } from "./turn-records.js";

type Reply = ExploreDecisionResult;
type DecisionValues = Partial<typeof schema.decisions.$inferInsert>;
type Card = "storage" | "tone";

/** A reply with the parts given, and every other part null. */
const aReply = (parts: Partial<Reply> = {}): Reply => ({
  ...explorationReplies.plain(),
  ...parts,
});

const A_FILE = { label: "A JSON file", rationale: "Simplest; no queries." };
const REDIS = { label: "Redis", rationale: "Fast." };
const REVISION: NonNullable<Reply["revisedRecommendation"]> = {
  recommendedChoice: 1,
  recommendedAnswer: "Two writers at once rule out the file.",
  giveUp: "Gives up: a server-free setup.",
  changeReason: "A sync job writes alongside them.",
};
const COSTLY: NonNullable<Reply["revisedJudgments"]> = {
  ownerCostly: true,
  closeCall: true,
  pureTaste: false,
  levelReason: "Costly, and a close call.",
};

const adds = (addedChoice: Reply["addedChoice"] = A_FILE) =>
  aReply({ addedChoice });
const revises = (parts: Partial<typeof REVISION> = {}) =>
  aReply({ revisedRecommendation: { ...REVISION, ...parts } });
const judges = (parts: Partial<typeof COSTLY> = {}) =>
  aReply({ revisedJudgments: { ...COSTLY, ...parts } });
const prepares = (text: string, choice: number | null = 1) =>
  aReply({ preparedAnswer: { choice, text } });
const pushesBack = (reason = "Wrong question.") =>
  aReply({ pushBackSuggestion: { reason } });
const offers = (title: string, body = "") =>
  aReply({ offeredDecision: { title, body } });

/** What the revision leaves on `storage`. */
const REVISED = {
  recommendedChoice: 1,
  recommendedAnswer: "Two writers at once rule out the file.",
  giveUp: "Gives up: a server-free setup.",
  recommendationChangeReason: "A sync job writes alongside them.",
  previousRecommendationJson: JSON.stringify({
    recommendedAnswer: "One owner writes at a time, so a file is enough.",
    recommendedChoice: 0,
    giveUp: "Gives up: concurrent writers.",
  }),
};
/** What the added file leaves on `storage`. */
const ADDED = {
  offeredChoicesJson: JSON.stringify([
    "SQLite file",
    "Postgres",
    "A JSON file",
  ]),
  choiceRationalesJson: JSON.stringify([
    "No server to run; one writer at a time.",
    "Many writers; a server to run.",
    "Simplest; no queries.",
  ]),
  choicesAddedByExplorationJson: "[2]",
};

const scripted = (...replies: Reply[]) =>
  twoCards(
    ...replies.map((result) => ({ kind: "explore-decision" as const, result })),
  );

async function decisionRow(decisionId: string) {
  const [row] = await getDb()
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, decisionId));
  return row!;
}

async function setDecision(decisionId: string, values: DecisionValues) {
  await getDb()
    .update(schema.decisions)
    .set(values)
    .where(eq(schema.decisions.id, decisionId));
}

/** A card's exploration open with a reply owed, and its decision last written long ago. */
async function openWithReplyOwed(
  cards: TwoCards,
  card: Card = "storage",
  values: DecisionValues = {},
) {
  await setDecision(cards[card], { ...values, updatedAt: SEEDED_AT });
  await seedExploration({
    ...cards,
    decisionId: cards[card],
    state: "open",
    messages: [
      ["interviewer", "Compared."],
      ["owner", "Why?"],
    ],
  });
}

/** Take `count` replies to the open exploration, the owed one first. */
async function takeReplies(decisionId: string, count: number) {
  await retryExplorationReply(decisionId);
  for (let taken = 1; taken < count; taken += 1) {
    await sendExplorationMessage(decisionId, "Go on.");
  }
}

/** The decision before and after an exploration that got these replies. */
async function changedBy(
  replies: Reply[],
  {
    card = "storage",
    values = {},
  }: { card?: Card; values?: DecisionValues } = {},
) {
  const cards = await scripted(...replies);
  await openWithReplyOwed(cards, card, values);
  const before = await decisionRow(cards[card]);
  await expect(
    takeReplies(cards[card], replies.length),
  ).resolves.toBeUndefined();
  const after = await decisionRow(cards[card]);
  return { cards, before, after };
}

/** The whole row changed as given and in nothing else, `updatedAt` aside, which moved. */
function expectChanged(
  { before, after }: { before: object; after: { updatedAt: string } },
  changes: DecisionValues,
) {
  expect(after).toEqual({ ...before, ...changes, updatedAt: after.updatedAt });
  expect(after.updatedAt > SEEDED_AT).toBe(true);
}

/** One round card's row, as stored. */
async function cardRow(roundId: string, decisionId: string) {
  const [row] = await getDb()
    .select()
    .from(schema.roundDecisions)
    .where(
      and(
        eq(schema.roundDecisions.roundId, roundId),
        eq(schema.roundDecisions.decisionId, decisionId),
      ),
    );
  return row!;
}

const DRAFTS = [
  "accepted-recommendation",
  "own-answer",
  "pushed-back",
  "deferred",
] as const;

const saveDraft = (
  decisionId: string,
  answerKind: (typeof DRAFTS)[number] = "own-answer",
) => saveDraftAnswer.run({ decisionId, answerKind, answer: "Mine" });

describe("what a reply changes on the decision", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("A1: appends the added choice, its rationale and its index", async () => {
    expectChanged(await changedBy([adds()]), ADDED);
  });

  it("A2: a second added choice goes after the first", async () => {
    expectChanged(await changedBy([adds(), adds(REDIS)]), {
      offeredChoicesJson: JSON.stringify([
        "SQLite file",
        "Postgres",
        "A JSON file",
        "Redis",
      ]),
      choiceRationalesJson: JSON.stringify([
        "No server to run; one writer at a time.",
        "Many writers; a server to run.",
        "Simplest; no queries.",
        "Fast.",
      ]),
      choicesAddedByExplorationJson: "[2,3]",
    });
  });

  it("A3: pads the rationales of a row that has none", async () => {
    expectChanged(
      await changedBy([adds()], { values: { choiceRationalesJson: "[]" } }),
      {
        ...ADDED,
        choiceRationalesJson: JSON.stringify(["", "", "Simplest; no queries."]),
      },
    );
  });

  it("A4: adds the first choice of a card with none", async () => {
    const changed = await changedBy([adds()], { card: "tone" });
    expectChanged(changed, {
      offeredChoicesJson: JSON.stringify(["A JSON file"]),
      choiceRationalesJson: JSON.stringify(["Simplest; no queries."]),
      choicesAddedByExplorationJson: "[0]",
    });
    expect(changed.after.recommendedChoice).toBeNull();
  });

  it("A5: stores the label and the rationale trimmed", async () => {
    expectChanged(
      await changedBy([adds({ label: "  Redis ", rationale: " Fast. " })]),
      {
        offeredChoicesJson: JSON.stringify([
          "SQLite file",
          "Postgres",
          "Redis",
        ]),
        choiceRationalesJson: JSON.stringify([
          "No server to run; one writer at a time.",
          "Many writers; a server to run.",
          "Fast.",
        ]),
        choicesAddedByExplorationJson: "[2]",
      },
    );
  });

  it("R1: replaces the recommendation and keeps the one from before", async () => {
    expectChanged(await changedBy([revises()]), REVISED);
  });

  it("R2: a second revision keeps the first original", async () => {
    expectChanged(
      await changedBy([
        revises(),
        revises({
          recommendedChoice: 0,
          recommendedAnswer: "The sync job is gone.",
          giveUp: "Gives up: a second writer.",
          changeReason: "They dropped the job.",
        }),
      ]),
      {
        recommendedChoice: 0,
        recommendedAnswer: "The sync job is gone.",
        giveUp: "Gives up: a second writer.",
        recommendationChangeReason: "They dropped the job.",
        previousRecommendationJson: REVISED.previousRecommendationJson,
      },
    );
  });

  it("R3: a decision with no recommendation keeps an empty one", async () => {
    expectChanged(
      await changedBy([revises()], {
        values: {
          recommendedAnswer: null,
          recommendedChoice: null,
          giveUp: null,
        },
      }),
      {
        ...REVISED,
        previousRecommendationJson: JSON.stringify({
          recommendedAnswer: "",
          recommendedChoice: null,
          giveUp: null,
        }),
      },
    );
  });

  it("R4: a give-up line clears the cost-not-stated mark", async () => {
    expectChanged(
      await changedBy([revises()], { values: { costNotStated: true } }),
      { ...REVISED, costNotStated: false },
    );
  });

  it("R5: a reply may recommend the choice it adds", async () => {
    const changed = await changedBy([
      { ...revises({ recommendedChoice: 2 }), addedChoice: A_FILE },
    ]);
    expectChanged(changed, { ...ADDED, ...REVISED, recommendedChoice: 2 });
    expect(changed.cards.interviewer.requests).toHaveLength(1);
  });

  it("R6: a revision may recommend none of the choices", async () => {
    expectChanged(await changedBy([revises({ recommendedChoice: null })]), {
      ...REVISED,
      recommendedChoice: null,
    });
  });

  it("R7: trims the reason and the give-up line, never the reasoning", async () => {
    expectChanged(
      await changedBy([
        revises({
          changeReason: " Because. ",
          giveUp: " Speed. ",
          recommendedAnswer: " Two writers. ",
        }),
      ]),
      {
        ...REVISED,
        recommendationChangeReason: "Because.",
        giveUp: "Speed.",
        recommendedAnswer: " Two writers. ",
      },
    );
  });

  it.each(DRAFTS)(
    "D1: a revision clears the card's %s draft, and no other",
    async (answerKind) => {
      const cards = await scripted(revises());
      await openWithReplyOwed(cards);
      await getDb().insert(schema.rounds).values({
        id: "earlier-round",
        sessionId: cards.sessionId,
        submissionState: "submitted",
        createdAt: SEEDED_AT,
        submittedAt: SEEDED_AT,
      });
      await getDb().insert(schema.roundDecisions).values({
        id: "earlier-card",
        roundId: "earlier-round",
        decisionId: cards.storage,
        draftAnswer: "Then",
        draftAnswerKind: "own-answer",
      });
      await saveDraft(cards.storage, answerKind);
      await saveDraft(cards.tone);
      const { cards: before } = await everything();
      expect(
        before.find(
          (card) =>
            card.decisionId === cards.storage && card.roundId === cards.roundId,
        ),
      ).toMatchObject({ draftAnswer: "Mine", draftAnswerKind: answerKind });

      await takeReplies(cards.storage, 1);

      expect((await everything()).cards).toEqual(
        before.map((card) =>
          card.decisionId === cards.storage && card.roundId === cards.roundId
            ? { ...card, draftAnswer: null, draftAnswerKind: null }
            : card,
        ),
      );
    },
  );

  it.each([
    ["an added choice", adds()],
    ["revised judgments", judges()],
    ["a prepared answer", prepares("Postgres")],
    ["a push-back suggestion", pushesBack()],
    ["an offered decision", offers("Who pays?")],
  ])("D2: %s keeps the draft", async (_part, reply) => {
    const cards = await scripted(reply);
    await openWithReplyOwed(cards);
    await saveDraft(cards.storage);
    const { cards: before } = await everything();
    await takeReplies(cards.storage, 1);
    expect((await everything()).cards).toEqual(before);
  });

  it("D3: clears a draft saved while the reply was being written", async () => {
    const cards = await scripted(revises());
    await openWithReplyOwed(cards);
    setInterviewer({
      ...cards.interviewer,
      exploreDecision: async (request, observer) => {
        await saveDraft(cards.storage);
        return cards.interviewer.exploreDecision(request, observer);
      },
    });
    const before = await cardRow(cards.roundId, cards.storage);
    expect(before.draftAnswerKind).toBeNull();

    await takeReplies(cards.storage, 1);

    expect(await cardRow(cards.roundId, cards.storage)).toEqual(before);
  });

  it("J1: stores the judgments, trims the reason and flags the moved level", async () => {
    const changed = await changedBy([
      judges({ levelReason: "  Costly, and a close call.\n" }),
    ]);
    expectChanged(changed, { ...COSTLY, levelChangedByExploration: true });
    expect(deriveAttentionLevel(changed.after)).toBe("think-it-through");
  });

  it("J2: judgments that keep the level leave the flag alone", async () => {
    const same = {
      ownerCostly: false,
      closeCall: false,
      pureTaste: false,
      levelReason: "Cheap either way.",
    };
    const changed = await changedBy([judges(same)]);
    expectChanged(changed, same);
    expect(changed.after.levelChangedByExploration).toBeNull();
  });

  it("J3: a later reply that keeps the moved level keeps the flag", async () => {
    expectChanged(
      await changedBy([judges(), judges({ levelReason: "Still so." })]),
      { ...COSTLY, levelReason: "Still so.", levelChangedByExploration: true },
    );
  });

  it("J4: judging a decision for the first time moves its level", async () => {
    expectChanged(
      await changedBy([judges()], {
        values: {
          ownerCostly: null,
          closeCall: null,
          pureTaste: null,
          levelReason: null,
        },
      }),
      { ...COSTLY, levelChangedByExploration: true },
    );
  });

  it("J5: a level moved and moved back is still flagged", async () => {
    const changed = await changedBy([judges(), judges({ ownerCostly: false })]);
    expectChanged(changed, {
      ...COSTLY,
      ownerCostly: false,
      levelChangedByExploration: true,
    });
    expect(deriveAttentionLevel(changed.after)).toBe("quick-look");
  });

  it("J6: pure taste makes it the owner's taste", async () => {
    const taste = {
      ownerCostly: false,
      closeCall: false,
      pureTaste: true,
      levelReason: "A name.",
    };
    const changed = await changedBy([judges(taste)]);
    expectChanged(changed, { ...taste, levelChangedByExploration: true });
    expect(deriveAttentionLevel(changed.after)).toBe("your-taste");
  });

  it("J7: a decision already costly to reverse stays at confirm, unflagged", async () => {
    const changed = await changedBy([judges({ closeCall: false })], {
      values: { adrWorthy: true, closeCall: false },
    });
    expectChanged(changed, { ...COSTLY, closeCall: false });
    expect(changed.after).toMatchObject({
      adrWorthy: true,
      levelChangedByExploration: null,
    });
    expect(deriveAttentionLevel(changed.after)).toBe("confirm");
  });

  it("J7: nor does its level move when the owner's cost is judged low", async () => {
    const cheap = { ...COSTLY, ownerCostly: false, closeCall: false };
    const changed = await changedBy([judges(cheap)], {
      values: { adrWorthy: true, closeCall: false },
    });
    expectChanged(changed, cheap);
    expect(changed.after).toMatchObject({
      adrWorthy: true,
      levelChangedByExploration: null,
    });
    expect(deriveAttentionLevel(changed.after)).toBe("confirm");
  });

  it("N1: text alone changes nothing on the decision", async () => {
    const { before, after } = await changedBy([aReply()]);
    expect(after).toEqual(before);
  });

  it.each([
    ["a prepared answer", prepares("Postgres")],
    ["a push-back suggestion", pushesBack()],
    ["an offered decision", offers("Who pays?")],
  ])("N2: %s changes no decision and no draft", async (_part, reply) => {
    const cards = await scripted(reply);
    await openWithReplyOwed(cards);
    const before = await everything();
    expect(
      (await cardRow(cards.roundId, cards.storage)).draftAnswerKind,
    ).toBeNull();

    await takeReplies(cards.storage, 1);

    const after = await everything();
    expect(after.decisions).toEqual(before.decisions);
    expect(after.cards).toEqual(before.cards);
  });

  it("N3: revises a card set aside meanwhile without unsettling it", async () => {
    const cards = await scripted(revises());
    await openWithReplyOwed(cards);
    await dispositionDecision.run({
      decisionId: cards.storage,
      target: "out-of-scope",
      note: "Not now.",
    });
    await setDecision(cards.storage, { updatedAt: SEEDED_AT });
    const before = await decisionRow(cards.storage);
    expect(before).toMatchObject({
      answerKind: "dispositioned",
      currentAnswer: "Not now.",
      settledAt: expect.any(String),
    });

    await takeReplies(cards.storage, 1);

    expectChanged({ before, after: await decisionRow(cards.storage) }, REVISED);
  });

  it("S1: the opening's own changes land with the exploration it opens", async () => {
    const opening: Reply = { ...revises(), addedChoice: A_FILE };
    const cards = await scripted(opening);
    await setDecision(cards.storage, { updatedAt: SEEDED_AT });
    await saveDraft(cards.storage);
    const before = await decisionRow(cards.storage);

    await startExploration(cards.storage);

    expectChanged(
      { before, after: await decisionRow(cards.storage) },
      { ...ADDED, ...REVISED },
    );
    expect(await cardRow(cards.roundId, cards.storage)).toMatchObject({
      draftAnswer: null,
      draftAnswerKind: null,
    });
    const { explorations, messages } = await everything();
    expect(explorations).toMatchObject([
      { decisionId: cards.storage, roundId: cards.roundId, state: "open" },
    ]);
    const { text, ...payload } = opening;
    expect(messages).toMatchObject([
      {
        explorationId: explorations[0]!.id,
        seq: 0,
        author: "interviewer",
        text,
      },
    ]);
    expect(JSON.parse(messages[0]!.payloadJson!)).toEqual(payload);
  });
});

describe("a reply that cannot be written", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const FULL: Reply = {
    ...revises(),
    addedChoice: A_FILE,
    revisedJudgments: COSTLY,
  };
  const FAILING_WRITES = [
    ["the message insert", "INSERT", "gr_exploration_messages"],
    ["the write to the decision", "UPDATE", "gr_decisions"],
  ] as const;

  /** Run `work` while every write of this kind to the table fails. */
  async function whileFailing(
    write: string,
    table: string,
    work: () => Promise<void>,
  ) {
    const exec = getDbExec();
    await exec.execute(
      "CREATE OR REPLACE FUNCTION refuse_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$",
    );
    await exec.execute(
      `CREATE TRIGGER refuse_write BEFORE ${write} ON ${table} FOR EACH ROW EXECUTE FUNCTION refuse_write()`,
    );
    try {
      await work();
    } finally {
      await exec.execute(`DROP TRIGGER refuse_write ON ${table}`);
      await exec.execute("DROP FUNCTION refuse_write()");
    }
  }

  /** The turn fails with nothing changed and the session idle. */
  async function expectNothingStored(
    cards: TwoCards,
    [write, table]: [string, string],
    run: () => Promise<unknown>,
  ) {
    await saveDraft(cards.storage);
    const before = await everything();

    await whileFailing(write, table, async () => {
      await expect(run()).rejects.toThrow();
    });

    const after = await everything();
    expect(after.decisions).toEqual(before.decisions);
    expect(after.cards).toEqual(before.cards);
    expect(after.explorations).toEqual(before.explorations);
    expect(after.messages).toEqual(before.messages);
    expect(cards.interviewer.requests).toHaveLength(1);
    expect(await sessionRow(cards.sessionId)).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: null,
      turnErrorMessage: null,
    });
    expect(
      await findLatestTurn({
        sessionId: cards.sessionId,
        turnKind: "explore-decision",
      }),
    ).toMatchObject({ outcome: "failed" });
  }

  it.each([
    ["X1", ...FAILING_WRITES[0]],
    ["X2", ...FAILING_WRITES[1]],
  ])(
    "%s: when %s fails, a reply stores nothing",
    async (_row, _what, write, table) => {
      const cards = await scripted(FULL);
      await openWithReplyOwed(cards);
      await expectNothingStored(cards, [write, table], () =>
        retryExplorationReply(cards.storage),
      );
    },
  );

  it.each(FAILING_WRITES)(
    "X3: when %s fails, an opening stores nothing",
    async (_what, write, table) => {
      const cards = await scripted({ ...revises(), addedChoice: A_FILE });
      await expectNothingStored(cards, [write, table], () =>
        startExploration(cards.storage),
      );
      expect((await everything()).explorations).toEqual([]);
    },
  );
});

const PAST_THE_END =
  'Decision "storage" sets `recommendedChoice` to 2, which is not one of its 2 choices. Use an index from 0 to 1, or null when the recommendation is none of them.';
const NO_GIVE_UP =
  'Decision "storage" has a recommendation but no `giveUp`. Say what the recommended choice gives up against the best alternative, or say plainly that it gives up nothing because it beats every alternative on every count.';
const INVALID = [
  "invalid-exploration",
  400,
  `The interviewer replied to this exploration wrongly 3 times. Last reason: ${PAST_THE_END}`,
] as const;
const pastTheEnd = () => revises({ recommendedChoice: 2 });

/** The exploration's stored replies, the seeded messages left out. */
async function storedReplies() {
  const { messages } = await everything();
  return messages.slice(2).map(({ text, payloadJson }) => ({
    text,
    ...(JSON.parse(payloadJson!) as object),
  }));
}

const asked = (cards: TwoCards) =>
  (cards.interviewer.requests as ExploreDecisionRequest[]).map(
    ({ rejectionReason, previousResult }) => ({
      rejectionReason,
      previousResult,
    }),
  );
/** What the turn record says of each call. */
async function attemptLog({ sessionId }: TwoCards) {
  const turn = await findLatestTurn({
    sessionId,
    turnKind: "explore-decision",
  });
  return turn!.runs[0]!.attempts.map(({ kind, reason }) => ({ kind, reason }));
}
const FIRST_CALL = { rejectionReason: null, previousResult: null };

describe("what the app refuses", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** `refused` is sent back with exactly `reason`, and the next reply is stored in its place. */
  async function expectRefused(
    refused: Reply,
    reason: string,
    card: Card = "storage",
    values: DecisionValues = {},
  ) {
    const cards = await scripted(refused, aReply());
    await openWithReplyOwed(cards, card, values);
    const before = await decisionRow(cards[card]);

    await retryExplorationReply(cards[card]);

    expect(asked(cards)).toEqual([
      FIRST_CALL,
      { rejectionReason: reason, previousResult: refused },
    ]);
    expect(asked(cards)[1]!.rejectionReason).toBe(reason);
    expect(await storedReplies()).toEqual([aReply()]);
    expect(await decisionRow(cards[card])).toEqual(before);
  }

  /** The reply is stored as sent, after one call. */
  async function expectAccepted(reply: Reply) {
    const cards = await scripted(reply);
    await openWithReplyOwed(cards);
    await expect(retryExplorationReply(cards.storage)).resolves.toBeDefined();
    expect(asked(cards)).toEqual([FIRST_CALL]);
    expect(await storedReplies()).toEqual([reply]);
  }

  it("V1: a recommendation one past the end", async () => {
    await expectRefused(pastTheEnd(), PAST_THE_END);
  });

  it("V1: accepts the choice the reply adds", async () => {
    await expectAccepted({ ...pastTheEnd(), addedChoice: A_FILE });
  });

  it("V1: one past the choice the reply adds", async () => {
    await expectRefused(
      { ...revises({ recommendedChoice: 3 }), addedChoice: A_FILE },
      'Decision "storage" sets `recommendedChoice` to 3, which is not one of its 3 choices. Use an index from 0 to 2, or null when the recommendation is none of them.',
    );
  });

  it("V2: a prepared answer one past the end", async () => {
    await expectRefused(
      prepares("Redis", 2),
      "The prepared answer sets `choice` to 2, which is not one of the 2 choices. Use an index from 0 to 1, or null for an answer in the owner's own words.",
    );
  });

  it("V2: accepts the choice the reply adds", async () => {
    await expectAccepted({
      ...prepares("A JSON file", 2),
      addedChoice: A_FILE,
    });
  });

  it("V2: one past the choice the reply adds", async () => {
    await expectRefused(
      { ...prepares("A JSON file", 3), addedChoice: A_FILE },
      "The prepared answer sets `choice` to 3, which is not one of the 3 choices. Use an index from 0 to 2, or null for an answer in the owner's own words.",
    );
  });

  it("V3: an added choice that repeats one, spaces aside", async () => {
    await expectRefused(
      adds({ label: " Postgres ", rationale: "Again." }),
      '`addedChoice` repeats the existing choice "Postgres". Offer a different one, or set `addedChoice` to null.',
    );
  });

  it("V3: an added choice that repeats one stored with outer spaces", async () => {
    await expectRefused(
      adds({ label: "Postgres", rationale: "Again." }),
      '`addedChoice` repeats the existing choice " Postgres ". Offer a different one, or set `addedChoice` to null.',
      "storage",
      { offeredChoicesJson: JSON.stringify(["SQLite file", " Postgres "]) },
    );
  });

  it("V4: a revision with no give-up line, accepted only on the last call", async () => {
    for (const giveUp of [null, "  "]) {
      const bare = aReply({ revisedRecommendation: { ...REVISION, giveUp } });
      const cards = await scripted(bare, bare, bare);
      await openWithReplyOwed(cards);
      const before = await decisionRow(cards.storage);

      await retryExplorationReply(cards.storage);

      const again = { rejectionReason: NO_GIVE_UP, previousResult: bare };
      expect(asked(cards)).toEqual([FIRST_CALL, again, again]);
      expectChanged(
        { before, after: await decisionRow(cards.storage) },
        { ...REVISED, giveUp: null, costNotStated: true },
      );
      expect(await attemptLog(cards)).toEqual([
        { kind: "tree-rule-refusal", reason: NO_GIVE_UP },
        { kind: "tree-rule-refusal", reason: NO_GIVE_UP },
        {
          kind: "success",
          reason:
            'Accepted after the last retry, with no give-up line on "storage".',
        },
      ]);
    }
  });

  it("V5: three refusals fail the turn, and the owner's message stays", async () => {
    const cards = await scripted(pastTheEnd(), pastTheEnd(), pastTheEnd());
    await openWithReplyOwed(cards);
    const before = await everything();

    await expectFailure(retryExplorationReply(cards.storage), ...INVALID);

    const after = await everything();
    expect(cards.interviewer.requests).toHaveLength(3);
    expect(after.decisions).toEqual(before.decisions);
    expect(after.messages).toEqual(before.messages);
    expect(after.sessions[0]).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: null,
    });
    expect((await getExploration(cards.storage)).exploration!.replyOwed).toBe(
      true,
    );
  });

  it("V6: a refused reply is sent back with its reason, and only the next one is stored", async () => {
    const cards = await scripted(pastTheEnd(), revises());
    await openWithReplyOwed(cards);
    const before = await decisionRow(cards.storage);

    await retryExplorationReply(cards.storage);

    expect(asked(cards)).toEqual([
      FIRST_CALL,
      { rejectionReason: PAST_THE_END, previousResult: pastTheEnd() },
    ]);
    expect(await storedReplies()).toEqual([revises()]);
    expect(await attemptLog(cards)).toEqual([
      { kind: "tree-rule-refusal", reason: PAST_THE_END },
      { kind: "success", reason: null },
    ]);
    expectChanged({ before, after: await decisionRow(cards.storage) }, REVISED);
  });

  it("V7: the last call lets only the give-up line through", async () => {
    const both = aReply({
      revisedRecommendation: {
        ...REVISION,
        recommendedChoice: 2,
        giveUp: null,
      },
    });
    const cards = await scripted(both, both, both);
    await openWithReplyOwed(cards);
    const before = await everything();

    await expectFailure(retryExplorationReply(cards.storage), ...INVALID);

    expect(asked(cards)[1]!.rejectionReason).toBe(
      `${PAST_THE_END} ${NO_GIVE_UP}`,
    );
    const after = await everything();
    expect(after.decisions).toEqual(before.decisions);
    expect(after.messages).toEqual(before.messages);
  });

  it("V8: an added choice with a blank label", async () => {
    await expectRefused(
      adds({ label: "  ", rationale: "What?" }),
      "`addedChoice` has a blank label. Give it one, or set `addedChoice` to null.",
    );
  });

  it("V9: a prepared answer that picks a choice of a card with none", async () => {
    await expectRefused(
      prepares("Blunt", 0),
      "The prepared answer sets `choice` to 0, but this decision has no choices. Use null.",
      "tone",
    );
  });

  it("V10: a prepared answer and a recommendation that pick no choice", async () => {
    await expectAccepted({
      ...revises({ recommendedChoice: null }),
      preparedAnswer: { choice: null, text: "Neither." },
    });
  });

  it("V11: three refused openings leave the card never explored", async () => {
    const cards = await scripted(pastTheEnd(), pastTheEnd(), pastTheEnd());
    await saveDraft(cards.storage);
    const before = await everything();

    await expectFailure(startExploration(cards.storage), ...INVALID);

    const after = await everything();
    expect(cards.interviewer.requests).toHaveLength(3);
    expect(after.explorations).toEqual([]);
    expect(after.messages).toEqual([]);
    expect(after.decisions).toEqual(before.decisions);
    expect(after.cards).toEqual(before.cards);
  });

  it("M1: a summary whose labels match no choice is stored as sent", async () => {
    const strange = {
      choices: [{ label: "A cloud", pros: "Far away.", cons: "Rain." }],
      recommendationChange: null,
    };
    const cards = await twoCards({ kind: "explore-summary", result: strange });
    await openWithReplyOwed(cards);

    await expect(
      finishExploration(cards.storage, false),
    ).resolves.toMatchObject({
      exploration: { state: "done" },
    });

    const { exploration } = await getExploration(cards.storage);
    expect(exploration!.summary).toEqual(strange);
    expect(cards.interviewer.requests).toHaveLength(1);
  });

  it("seam: every reply the scenario scripts is stored on the first call", async () => {
    const [, ...turns] = explorationTurns();
    const cards = await twoCards(...turns);
    const replies = turns.flatMap((turn) =>
      turn.kind === "explore-decision" && "result" in turn ? [turn.result] : [],
    );
    expect(replies).toHaveLength(Object.keys(explorationReplies).length);

    await startExploration(cards.storage);
    expect(cards.interviewer.requests).toHaveLength(1);
    for (let sent = 1; sent < replies.length; sent += 1) {
      await sendExplorationMessage(cards.storage, "Go on.");
      expect(cards.interviewer.requests).toHaveLength(sent + 1);
    }

    const { messages } = await everything();
    expect(
      messages
        .filter((message) => message.author === "interviewer")
        .map(({ text, payloadJson }) => ({
          text,
          ...(JSON.parse(payloadJson!) as object),
        })),
    ).toEqual(replies);
  });
});

describe("the limit on one turn", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** The number of calls made reaches `count`. */
  const reached = (calls: unknown[], count: number) =>
    vi.waitFor(() => expect(calls).toHaveLength(count), {
      interval: 5,
      timeout: 5000,
    });
  const wait = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  it("L1: a refusable reply after the limit is not sent back", async () => {
    const cards = await scripted();
    await openWithReplyOwed(cards);
    const calls = heldReplies(cards);

    await expectFailure(retryExplorationReply(cards.storage, 20), ...TIMEOUT);
    const timedOut = await everything();
    calls[0]!(pastTheEnd());
    await settled();

    expect(calls).toHaveLength(1);
    expect(await everything()).toEqual(timedOut);
  });

  it("L2: the limit passing during the second call stores nothing", async () => {
    const cards = await scripted();
    await openWithReplyOwed(cards);
    const before = await everything();
    const calls = heldReplies(cards);

    const failed = expectFailure(
      retryExplorationReply(cards.storage, 1000),
      ...TIMEOUT,
    );
    await reached(calls, 1);
    calls[0]!(pastTheEnd());
    await reached(calls, 2);
    await failed;
    calls[1]!(revises());
    await settled();

    const after = await everything();
    expect(after.decisions).toEqual(before.decisions);
    expect(after.messages).toEqual(before.messages);
    expect(after.explorations).toEqual(before.explorations);
  });

  it("L3: the limit covers the calls together, not each", async () => {
    const cards = await scripted();
    await openWithReplyOwed(cards);
    const before = await everything();
    const calls = heldReplies(cards);

    const failed = expectFailure(
      retryExplorationReply(cards.storage, 1000),
      ...TIMEOUT,
    );
    await reached(calls, 1);
    await wait(600);
    calls[0]!(pastTheEnd());
    await reached(calls, 2);
    await wait(600);
    calls[1]!(revises());
    await failed;
    await settled();

    const after = await everything();
    expect(after.decisions).toEqual(before.decisions);
    expect(after.messages).toEqual(before.messages);
  });
});

/** The fields an exploration adds to a round card. */
async function cardFields(cards: TwoCards, card: Card = "storage") {
  const { round } = await getCurrentRound.run({ sessionId: cards.sessionId });
  const {
    recommendationChanged,
    recommendationChangeReason,
    levelChanged,
    choicesAddedByExploration,
    preparedAnswer,
    pushBackSuggestion,
    offeredDecisions,
  } = round!.decisions.find(({ id }) => id === cards[card])!;
  return {
    recommendationChanged,
    recommendationChangeReason,
    levelChanged,
    choicesAddedByExploration,
    preparedAnswer,
    pushBackSuggestion,
    offeredDecisions,
  };
}

const NEVER_EXPLORED = {
  recommendationChanged: false,
  recommendationChangeReason: null,
  levelChanged: false,
  choicesAddedByExploration: [],
  preparedAnswer: null,
  pushBackSuggestion: null,
  offeredDecisions: [],
};

describe("what the round's card reports", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  async function exploredWith(...replies: Reply[]) {
    const { cards } = await changedBy(replies);
    return cards;
  }

  async function answersOffered(...replies: Reply[]) {
    const fields = await cardFields(await exploredWith(...replies));
    return [fields.preparedAnswer, fields.pushBackSuggestion];
  }

  const A = { choice: 1, text: "A" };
  const B = { choice: null, text: "B" };
  const WRONG = { reason: "Wrong question." };

  it("O1: a prepared answer stands after a plain reply", async () => {
    expect(await answersOffered(prepares("A"), aReply())).toEqual([A, null]);
  });

  it("O2: a second prepared answer replaces the first", async () => {
    expect(await answersOffered(prepares("A"), prepares("B", null))).toEqual([
      B,
      null,
    ]);
  });

  it("O3: a push-back replaces a prepared answer", async () => {
    expect(await answersOffered(prepares("A"), pushesBack())).toEqual([
      null,
      WRONG,
    ]);
  });

  it("O4: a prepared answer replaces a push-back", async () => {
    expect(await answersOffered(pushesBack(), prepares("A"))).toEqual([
      A,
      null,
    ]);
  });

  it("O5: a later revision drops a prepared answer", async () => {
    expect(await answersOffered(prepares("A"), revises())).toEqual([
      null,
      null,
    ]);
  });

  it("O6: a revision keeps the prepared answer of its own message", async () => {
    expect(await answersOffered({ ...revises(), preparedAnswer: A })).toEqual([
      A,
      null,
    ]);
  });

  it("O7: a finished exploration's offers stand", async () => {
    const cards = await twoCards(
      { kind: "explore-decision", result: prepares("A") },
      { kind: "explore-decision", result: offers("Who pays?") },
      { kind: "explore-summary", result: explorationSummary() },
    );
    await openWithReplyOwed(cards);
    await takeReplies(cards.storage, 2);
    await finishExploration(cards.storage, false);

    expect(await cardFields(cards)).toEqual({
      ...NEVER_EXPLORED,
      preparedAnswer: A,
      offeredDecisions: [{ title: "Who pays?", body: "" }],
    });
  });

  it("O8: an archived exploration's offers do not, but its changes do", async () => {
    const cards = await exploredWith(
      { ...revises(), addedChoice: A_FILE, revisedJudgments: COSTLY },
      prepares("A"),
      { ...pushesBack(), preparedAnswer: A },
      offers("Who pays?"),
    );
    const changed = {
      recommendationChanged: true,
      recommendationChangeReason: "A sync job writes alongside them.",
      levelChanged: true,
      choicesAddedByExploration: [2],
    };
    expect(await cardFields(cards)).toEqual({
      ...changed,
      preparedAnswer: A,
      pushBackSuggestion: WRONG,
      offeredDecisions: [{ title: "Who pays?", body: "" }],
    });

    await getDb()
      .update(schema.decisionExplorations)
      .set({ state: "archived" });

    expect(await cardFields(cards)).toEqual({ ...NEVER_EXPLORED, ...changed });
  });

  it("O13: a later revision drops a push-back", async () => {
    expect(await answersOffered(pushesBack(), revises())).toEqual([null, null]);
  });

  it("O14: one message may offer both", async () => {
    expect(
      await answersOffered({ ...pushesBack(), preparedAnswer: A }),
    ).toEqual([A, WRONG]);
  });

  const PAYS = { title: "Who pays?", body: "" };
  const BACKS_UP = { title: "Who backs up the data?", body: "" };
  const offered = async (cards: TwoCards) =>
    (await cardFields(cards)).offeredDecisions;
  /** O9's conversation, with `Who backs up the data?` then added to the tree. */
  async function oneOfTwoAdded() {
    const cards = await exploredWith(
      offers(PAYS.title),
      offers(BACKS_UP.title),
    );
    const added = await addDecision.run({
      sessionId: cards.sessionId,
      title: BACKS_UP.title,
      body: "",
    });
    return { cards, addedId: added!.id };
  }

  it("O9: every decision offered stands, in order", async () => {
    const cards = await exploredWith(
      offers(PAYS.title),
      offers(BACKS_UP.title),
    );
    expect(await offered(cards)).toEqual([PAYS, BACKS_UP]);
  });

  it("O9: a later revision keeps a decision offered", async () => {
    const cards = await exploredWith(offers(PAYS.title), revises());
    expect(await offered(cards)).toEqual([PAYS]);
  });

  it("O10: a decision offered again keeps its place and takes the later body", async () => {
    const cards = await exploredWith(
      offers(PAYS.title),
      offers(BACKS_UP.title),
      offers(` ${PAYS.title} `, "Now or later?"),
      offers(PAYS.title, "The owner or the user?"),
    );
    expect(await offered(cards)).toEqual([
      { title: "Who pays?", body: "The owner or the user?" },
      BACKS_UP,
    ]);
  });

  it("O11: a decision the owner added is no longer offered", async () => {
    expect(await offered((await oneOfTwoAdded()).cards)).toEqual([PAYS]);
  });

  it("O12: nor is one added and then withdrawn", async () => {
    const { cards, addedId } = await oneOfTwoAdded();
    await setDecision(addedId, { withdrawnAt: SEEDED_AT });
    expect(await offered(cards)).toEqual([PAYS]);
  });

  it("O15: a question the interviewer already asked is not offered", async () => {
    const cards = await exploredWith(offers(TONE_TITLE), offers(PAYS.title));
    expect(await offered(cards)).toEqual([PAYS]);
  });

  it("O16: titles compare without outer spaces, and with their case", async () => {
    const cards = await exploredWith(
      offers(" Who pays? "),
      offers("who pays?"),
    );
    expect(await offered(cards)).toEqual([
      PAYS,
      { title: "who pays?", body: "" },
    ]);
    await addDecision.run({
      sessionId: cards.sessionId,
      title: PAYS.title,
      body: "",
    });
    expect(await offered(cards)).toEqual([{ title: "who pays?", body: "" }]);
  });

  it("O16: a title in the tree compares without its outer spaces", async () => {
    const cards = await exploredWith(
      offers(PAYS.title),
      offers(BACKS_UP.title),
    );
    await setDecision(cards.tone, { questionTitle: " Who pays? " });
    expect(await offered(cards)).toEqual([BACKS_UP]);
  });

  it("a card never explored reports no change and no offer", async () => {
    const cards = await twoCards();
    expect(await cardFields(cards)).toEqual(NEVER_EXPLORED);
    expect(await cardFields(cards, "tone")).toEqual(NEVER_EXPLORED);
  });

  it("a card never explored reports nothing of another card's exploration", async () => {
    const cards = await exploredWith({
      ...prepares("A"),
      offeredDecision: PAYS,
    });
    expect(await cardFields(cards)).toEqual({
      ...NEVER_EXPLORED,
      preparedAnswer: A,
      offeredDecisions: [PAYS],
    });
    expect(await cardFields(cards, "tone")).toEqual(NEVER_EXPLORED);
  });
});
