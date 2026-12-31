import { afterEach, describe, expect, it } from "vitest";

import { explorationReplies } from "../server/interviewer/fake-exploration.js";
import {
  rateLimitedTurn,
  resetInterviewer,
  setInterviewer,
  type ScriptedTurn,
} from "../server/interviewer/index.js";
import { useTestDatabase } from "../test/db.js";
import {
  everything,
  expectFailure,
  expectRefusal,
  FAILED,
  RATE_LIMITED,
  REFUSALS,
  SEEDED_AT,
  seedExploration,
  setSession,
  twoCards,
  WORKING,
} from "../test/exploration.js";
import dispositionDecision from "./disposition-decision.js";
import getExploration from "./get-exploration.js";
import sendExplorationMessage from "./send-exploration-message.js";

const plain: ScriptedTurn = {
  kind: "explore-decision",
  result: explorationReplies.plain(),
};
const PLAIN_TEXT = explorationReplies.plain().text;

/** The two cards, with `storage`'s exploration open on its opening. */
async function anOpenExploration(...turns: ScriptedTurn[]) {
  const cards = await twoCards(...turns);
  const id = await seedExploration({
    ...cards,
    decisionId: cards.storage,
    state: "open",
    messages: [["interviewer", "Compared."]],
  });
  return { ...cards, id };
}

const at = expect.any(String);
const compared = {
  seq: 0,
  author: "interviewer",
  text: "Compared.",
  createdAt: SEEDED_AT,
};

describe("send-exploration-message", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses an unknown decision, and blank text before it", async () => {
    const { interviewer } = await twoCards();
    await expectRefusal(
      () => sendExplorationMessage.run({ decisionId: "missing", text: "Hi" }),
      interviewer,
      ...REFUSALS.unknown,
    );
    await expectRefusal(
      () => sendExplorationMessage.run({ decisionId: "missing", text: "" }),
      interviewer,
      "empty_message",
      400,
      "A message needs some text.",
    );
  });

  it("M1: saves the trimmed message, then asks with the whole conversation, then saves the reply", async () => {
    const { storage, id, interviewer } = await anOpenExploration(plain);
    let whenAsked: Awaited<ReturnType<typeof everything>> | undefined;
    setInterviewer({
      ...interviewer,
      exploreDecision: async (request, observer) => {
        whenAsked = await everything();
        return interviewer.exploreDecision(request, observer);
      },
    });

    const sent = await sendExplorationMessage.run({
      decisionId: storage,
      text: "  Why not Postgres?\n",
    });

    expect(whenAsked!.messages.map(({ text }) => text)).toEqual([
      "Compared.",
      "Why not Postgres?",
    ]);
    expect(sent).toEqual({
      decisionId: storage,
      exploration: {
        id,
        state: "open",
        summary: null,
        messages: [
          compared,
          { seq: 1, author: "owner", text: "Why not Postgres?", createdAt: at },
          { seq: 2, author: "interviewer", text: PLAIN_TEXT, createdAt: at },
        ],
        replyOwed: false,
      },
    });
    expect(whenAsked!.explorations[0]!.updatedAt > SEEDED_AT).toBe(true);
    expect(interviewer.requests).toHaveLength(1);
    expect(interviewer.requests[0]).toMatchObject({
      kind: "explore-decision",
      messages: [
        { author: "interviewer", text: "Compared." },
        { author: "owner", text: "Why not Postgres?" },
      ],
      rejectionReason: null,
      previousResult: null,
    });

    const { messages } = await everything();
    const { text: _text, ...payload } = explorationReplies.plain();
    expect(messages.slice(1).map((row) => row.payloadJson)).toEqual([
      null,
      JSON.stringify(payload),
    ]);
  });

  it("M2: refuses a message that is blank once trimmed", async () => {
    const { storage, interviewer } = await anOpenExploration();
    await expectRefusal(
      () => sendExplorationMessage.run({ decisionId: storage, text: " \n\t " }),
      interviewer,
      "empty_message",
      400,
      "A message needs some text.",
    );
  });

  it("M3: refuses with no open exploration: a finished one while a turn works, and none at all", async () => {
    const cards = await twoCards();
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "done",
    });
    await setSession(cards.sessionId, WORKING);

    for (const decisionId of [cards.storage, cards.tone]) {
      await expectRefusal(
        () => sendExplorationMessage.run({ decisionId, text: "Hi" }),
        cards.interviewer,
        ...REFUSALS.notOpen,
      );
    }
  });

  it("M4: refuses while a turn is working, and on a failed session, without saving the message", async () => {
    const { sessionId, storage, interviewer } = await anOpenExploration();
    const send = () =>
      sendExplorationMessage.run({ decisionId: storage, text: "Hi" });

    await setSession(sessionId, WORKING);
    await expectRefusal(send, interviewer, ...REFUSALS.working);
    await setSession(sessionId, FAILED);
    await expectRefusal(send, interviewer, ...REFUSALS.failed);
  });

  it("M5: keeps the owner's message and owes a reply when the reply fails", async () => {
    const { storage, id } = await anOpenExploration(
      rateLimitedTurn("explore-decision"),
    );

    await expectFailure(
      sendExplorationMessage.run({ decisionId: storage, text: "Why?" }),
      ...RATE_LIMITED,
    );

    expect(await getExploration.run({ decisionId: storage })).toEqual({
      decisionId: storage,
      exploration: {
        id,
        state: "open",
        summary: null,
        messages: [
          compared,
          { seq: 1, author: "owner", text: "Why?", createdAt: at },
        ],
        replyOwed: true,
      },
    });
  });

  it("M8: takes a new message while a reply is owed, and asks once for both", async () => {
    const { storage, interviewer } = await anOpenExploration(
      rateLimitedTurn("explore-decision"),
      plain,
    );
    await expectFailure(
      sendExplorationMessage.run({ decisionId: storage, text: "Why?" }),
      ...RATE_LIMITED,
    );

    const sent = await sendExplorationMessage.run({
      decisionId: storage,
      text: "And backups?",
    });

    expect(sent.exploration!.messages).toEqual([
      compared,
      { seq: 1, author: "owner", text: "Why?", createdAt: at },
      { seq: 2, author: "owner", text: "And backups?", createdAt: at },
      { seq: 3, author: "interviewer", text: PLAIN_TEXT, createdAt: at },
    ]);
    expect(interviewer.requests).toHaveLength(2);
    expect(interviewer.requests[1]).toMatchObject({
      messages: [
        { author: "interviewer", text: "Compared." },
        { author: "owner", text: "Why?" },
        { author: "owner", text: "And backups?" },
      ],
    });
  });

  it("M10: goes on with a card set aside after its exploration was opened", async () => {
    const { storage, id } = await anOpenExploration(plain);
    await dispositionDecision.run({
      decisionId: storage,
      target: "out-of-scope",
      note: "",
    });

    expect(
      await sendExplorationMessage.run({ decisionId: storage, text: "Still?" }),
    ).toEqual({
      decisionId: storage,
      exploration: {
        id,
        state: "open",
        summary: null,
        messages: [
          compared,
          { seq: 1, author: "owner", text: "Still?", createdAt: at },
          { seq: 2, author: "interviewer", text: PLAIN_TEXT, createdAt: at },
        ],
        replyOwed: false,
      },
    });
  });
});
