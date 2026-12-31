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
import { findLatestCompletedTurn } from "../server/turn-records.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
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
import finishExploration from "./finish-exploration.js";
import sendExplorationMessage from "./send-exploration-message.js";
import startExploration from "./start-exploration.js";

const summary: ScriptedTurn = {
  kind: "explore-summary",
  result: explorationSummary(),
};
const summaryFails = rateLimitedTurn("explore-summary");
const earlierSummary = {
  choices: [],
  recommendationChange: "An earlier view.",
};

const conversation: [["interviewer", string], ["owner", string]] = [
  ["interviewer", "Compared."],
  ["owner", "Enough."],
];

/** The two cards, with `storage`'s exploration open; `earlier` is the summary it already has. */
async function anOpenExploration(
  turns: ScriptedTurn[],
  earlier: unknown = null,
) {
  const cards = await twoCards(...turns);
  const id = await seedExploration({
    ...cards,
    decisionId: cards.storage,
    state: "open",
    summary: earlier,
    messages: conversation,
  });
  const view = (state: "open" | "done", current: unknown) => ({
    decisionId: cards.storage,
    exploration: {
      id,
      state,
      summary: current,
      messages: conversation.map(([author, text], seq) => ({
        seq,
        author,
        text,
        createdAt: SEEDED_AT,
      })),
      replyOwed: true,
    },
  });
  return { ...cards, id, view };
}

const finish = (decisionId: string, withoutSummary = false) =>
  finishExploration.run({ decisionId, withoutSummary });

async function explorationRow(id: string) {
  return (await everything()).explorations.find((row) => row.id === id)!;
}

describe("finish-exploration", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses an unknown decision", async () => {
    const { interviewer } = await twoCards();
    await expectRefusal(
      () => finish("missing"),
      interviewer,
      ...REFUSALS.unknown,
    );
  });

  it("F1: asks once for a summary of the whole conversation, stores it and is done", async () => {
    const { storage, id, view, interviewer } = await anOpenExploration([
      summary,
    ]);

    expect(await finishExploration.run({ decisionId: storage })).toEqual(
      view("done", explorationSummary()),
    );

    expect(interviewer.requests).toHaveLength(1);
    expect(interviewer.requests[0]).toMatchObject({
      kind: "explore-summary",
      decision: { key: "storage" },
      messages: conversation.map(([author, text]) => ({ author, text })),
      rejectionReason: null,
      previousResult: null,
    });
    const row = await explorationRow(id);
    expect(row.summary).toBe(JSON.stringify(explorationSummary()));
    expect(row.updatedAt > SEEDED_AT).toBe(true);
  });

  it("F2: replaces the earlier summary after the exploration was opened again", async () => {
    const cards = await twoCards(summary);
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "done",
      summary: earlierSummary,
      messages: conversation,
    });
    const reopened = await startExploration.run({ decisionId: cards.storage });
    expect(reopened.exploration!.summary).toEqual(earlierSummary);

    const finished = await finish(cards.storage);

    expect(finished).toEqual({
      ...reopened,
      exploration: {
        ...reopened.exploration,
        state: "done",
        summary: explorationSummary(),
      },
    });
  });

  it("F3: refuses with no open exploration, while a turn works, and on a failed session", async () => {
    const { sessionId, storage, tone, interviewer } = await anOpenExploration(
      [],
    );

    await setSession(sessionId, WORKING);
    for (const withoutSummary of [false, true]) {
      await expectRefusal(
        () => finish(tone, withoutSummary),
        interviewer,
        ...REFUSALS.notOpen,
      );
      await expectRefusal(
        () => finish(storage, withoutSummary),
        interviewer,
        ...REFUSALS.working,
      );
    }

    await setSession(sessionId, FAILED);
    await expectRefusal(() => finish(storage), interviewer, ...REFUSALS.failed);
    await expectRefusal(
      () => finish(storage, true),
      interviewer,
      ...REFUSALS.summaryNotFailed,
    );
  });

  it.each([
    ["none", null],
    ["an earlier one", earlierSummary],
  ])(
    "F4, F5: a failed summary leaves it open with %s, and it may then end without a new one",
    async (_label, earlier) => {
      const { storage, id, view, interviewer } = await anOpenExploration(
        [summaryFails],
        earlier,
      );
      const before = await explorationRow(id);

      await expectFailure(finish(storage), ...RATE_LIMITED);
      expect(await explorationRow(id)).toEqual(before);

      expect(await finish(storage, true)).toEqual(view("done", earlier));
      expect((await explorationRow(id)).summary).toBe(before.summary);
      expect(interviewer.requests).toHaveLength(1);
    },
  );

  it("F5: ends without a summary when the exploration last changed the moment the summary failed", async () => {
    const { sessionId, storage, id, view } = await anOpenExploration([
      summaryFails,
    ]);
    await expectFailure(finish(storage), ...RATE_LIMITED);
    const failed = await findLatestCompletedTurn(sessionId);
    await getDb()
      .update(schema.decisionExplorations)
      .set({ updatedAt: failed!.completedAt! })
      .where(eq(schema.decisionExplorations.id, id));

    expect(await finish(storage, true)).toEqual(view("done", null));
  });

  it("F4: the summary can be asked for again after it failed", async () => {
    const { storage, view } = await anOpenExploration([summaryFails, summary]);
    await expectFailure(finish(storage), ...RATE_LIMITED);
    expect(await finish(storage)).toEqual(view("done", explorationSummary()));
  });

  it("F6: refuses to end without a summary when none has failed", async () => {
    const { storage, interviewer } = await anOpenExploration([]);
    await expectRefusal(
      () => finish(storage, true),
      interviewer,
      ...REFUSALS.summaryNotFailed,
    );
  });

  it("F6: a summary that succeeded is not a failed one, even with nothing changed since", async () => {
    const { storage, id, interviewer } = await anOpenExploration([summary]);
    await finish(storage);
    await getDb()
      .update(schema.decisionExplorations)
      .set({ state: "open", updatedAt: SEEDED_AT })
      .where(eq(schema.decisionExplorations.id, id));

    await expectRefusal(
      () => finish(storage, true),
      interviewer,
      ...REFUSALS.summaryNotFailed,
    );
  });

  it("F7: refuses to end without a summary once the conversation went on after the failure", async () => {
    const { storage, interviewer } = await anOpenExploration([
      summaryFails,
      { kind: "explore-decision", result: explorationReplies.plain() },
    ]);
    await expectFailure(finish(storage), ...RATE_LIMITED);
    await sendExplorationMessage.run({
      decisionId: storage,
      text: "One more.",
    });

    await expectRefusal(
      () => finish(storage, true),
      interviewer,
      ...REFUSALS.summaryNotFailed,
    );
  });

  it("F8: one exploration's failed summary does not let another end without one", async () => {
    const cards = await anOpenExploration([summaryFails]);
    const other = await seedExploration({
      ...cards,
      decisionId: cards.tone,
      state: "done",
      messages: conversation,
    });
    await expectFailure(finish(cards.storage), ...RATE_LIMITED);
    await finish(cards.storage, true);
    await startExploration.run({ decisionId: cards.tone });
    const failed = await findLatestCompletedTurn(cards.sessionId);
    await getDb()
      .update(schema.decisionExplorations)
      .set({
        updatedAt: new Date(
          Date.parse(failed!.completedAt!) + 1000,
        ).toISOString(),
      })
      .where(eq(schema.decisionExplorations.id, other));

    await expectRefusal(
      () => finish(cards.tone, true),
      cards.interviewer,
      ...REFUSALS.summaryNotFailed,
    );
  });

  it("F9: a failed reply is not a failed summary", async () => {
    const { storage, id, interviewer } = await anOpenExploration([
      rateLimitedTurn("explore-decision"),
    ]);
    await expectFailure(
      sendExplorationMessage.run({ decisionId: storage, text: "Why?" }),
      ...RATE_LIMITED,
    );
    // Only the turn's kind is left to refuse it by.
    await getDb()
      .update(schema.decisionExplorations)
      .set({ updatedAt: SEEDED_AT })
      .where(eq(schema.decisionExplorations.id, id));

    await expectRefusal(
      () => finish(storage, true),
      interviewer,
      ...REFUSALS.summaryNotFailed,
    );
  });

  it("F10: finishes on a card set aside after its exploration was opened", async () => {
    const { storage, view } = await anOpenExploration([summary]);
    await dispositionDecision.run({
      decisionId: storage,
      target: "out-of-scope",
      note: "",
    });

    expect(await finish(storage)).toEqual(view("done", explorationSummary()));
  });
});
