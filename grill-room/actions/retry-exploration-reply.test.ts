import { afterEach, describe, expect, it } from "vitest";

import { explorationReplies } from "../server/interviewer/fake-exploration.js";
import {
  rateLimitedTurn,
  resetInterviewer,
} from "../server/interviewer/index.js";
import { useTestDatabase } from "../test/db.js";
import {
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
import retryExplorationReply from "./retry-exploration-reply.js";
import sendExplorationMessage from "./send-exploration-message.js";

describe("retry-exploration-reply", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses an unknown decision", async () => {
    const { interviewer } = await twoCards();
    await expectRefusal(
      () => retryExplorationReply.run({ decisionId: "missing" }),
      interviewer,
      ...REFUSALS.unknown,
    );
  });

  it("M6: asks again with the same messages and saves the reply, not a second owner message", async () => {
    const cards = await twoCards(rateLimitedTurn("explore-decision"), {
      kind: "explore-decision",
      result: explorationReplies.plain(),
    });
    const { storage, interviewer } = cards;
    const id = await seedExploration({
      ...cards,
      decisionId: storage,
      state: "open",
      messages: [["interviewer", "Compared."]],
    });
    await expectFailure(
      sendExplorationMessage.run({ decisionId: storage, text: "Why?" }),
      ...RATE_LIMITED,
    );

    const retried = await retryExplorationReply.run({ decisionId: storage });

    const createdAt = expect.any(String);
    expect(retried).toEqual({
      decisionId: storage,
      exploration: {
        id,
        state: "open",
        summary: null,
        messages: [
          {
            seq: 0,
            author: "interviewer",
            text: "Compared.",
            createdAt: SEEDED_AT,
          },
          { seq: 1, author: "owner", text: "Why?", createdAt },
          {
            seq: 2,
            author: "interviewer",
            text: explorationReplies.plain().text,
            createdAt,
          },
        ],
        replyOwed: false,
      },
    });
    const asked = interviewer.requests.map((request) =>
      request.kind === "explore-decision" ? request.messages : request.kind,
    );
    expect(asked).toEqual([
      [
        { author: "interviewer", text: "Compared." },
        { author: "owner", text: "Why?" },
      ],
      asked[0],
    ]);
  });

  it("M7: refuses when the last message is the interviewer's, after naming a working or failed turn", async () => {
    const cards = await twoCards();
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "open",
      messages: [
        ["interviewer", "Compared."],
        ["owner", "Why?"],
        ["interviewer", "Because."],
      ],
    });

    const retry = () =>
      retryExplorationReply.run({ decisionId: cards.storage });
    await expectRefusal(
      retry,
      cards.interviewer,
      "no-reply-owed",
      409,
      "The interviewer has already answered your last message.",
    );
    await setSession(cards.sessionId, WORKING);
    await expectRefusal(retry, cards.interviewer, ...REFUSALS.working);
    await setSession(cards.sessionId, FAILED);
    await expectRefusal(retry, cards.interviewer, ...REFUSALS.failed);
  });

  it("M9: with a reply owed, refuses while a turn works, on a failed session, and once done", async () => {
    const cards = await twoCards();
    const owed: { messages: [["interviewer", string], ["owner", string]] } = {
      messages: [
        ["interviewer", "Compared."],
        ["owner", "Why?"],
      ],
    };
    await seedExploration({
      ...cards,
      ...owed,
      decisionId: cards.storage,
      state: "open",
    });
    await seedExploration({
      ...cards,
      ...owed,
      decisionId: cards.tone,
      state: "done",
    });
    const retry = (decisionId: string) => () =>
      retryExplorationReply.run({ decisionId });

    await expectRefusal(
      retry(cards.tone),
      cards.interviewer,
      ...REFUSALS.notOpen,
    );
    await setSession(cards.sessionId, WORKING);
    await expectRefusal(
      retry(cards.storage),
      cards.interviewer,
      ...REFUSALS.working,
    );
    await setSession(cards.sessionId, FAILED);
    await expectRefusal(
      retry(cards.storage),
      cards.interviewer,
      ...REFUSALS.failed,
    );
  });
});
