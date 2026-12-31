import { afterEach, describe, expect, it } from "vitest";

import { explorationSummary } from "../server/interviewer/fake-exploration.js";
import { resetInterviewer } from "../server/interviewer/index.js";
import { useTestDatabase } from "../test/db.js";
import {
  expectRefusal,
  REFUSALS,
  SEEDED_AT,
  seedExploration,
  twoCards,
} from "../test/exploration.js";
import getExploration from "./get-exploration.js";
import startExploration from "./start-exploration.js";

const createdAt = SEEDED_AT;

describe("get-exploration", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses an unknown decision", async () => {
    const { interviewer } = await twoCards();
    await expectRefusal(
      () => getExploration.run({ decisionId: "missing" }),
      interviewer,
      ...REFUSALS.unknown,
    );
  });

  it("reads null for a decision never explored", async () => {
    const { storage } = await twoCards();
    expect(await getExploration.run({ decisionId: storage })).toEqual({
      decisionId: storage,
      exploration: null,
    });
  });

  it("reads an open exploration, its messages in order and without their payloads", async () => {
    const cards = await twoCards();
    const id = await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "open",
      messages: [
        ["interviewer", "Compared."],
        ["owner", "Why?"],
      ],
    });

    expect(await getExploration.run({ decisionId: cards.storage })).toEqual({
      decisionId: cards.storage,
      exploration: {
        id,
        state: "open",
        summary: null,
        messages: [
          { seq: 0, author: "interviewer", text: "Compared.", createdAt },
          { seq: 1, author: "owner", text: "Why?", createdAt },
        ],
        replyOwed: true,
      },
    });
  });

  it("reads a finished exploration, and the same summary once it is opened again", async () => {
    const cards = await twoCards();
    const id = await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "done",
      summary: explorationSummary(),
      messages: [["interviewer", "Compared."]],
    });
    const view = (state: "open" | "done") => ({
      decisionId: cards.storage,
      exploration: {
        id,
        state,
        summary: explorationSummary(),
        messages: [
          { seq: 0, author: "interviewer", text: "Compared.", createdAt },
        ],
        replyOwed: false,
      },
    });

    expect(await getExploration.run({ decisionId: cards.storage })).toEqual(
      view("done"),
    );
    await startExploration.run({ decisionId: cards.storage });
    expect(await getExploration.run({ decisionId: cards.storage })).toEqual(
      view("open"),
    );
  });

  it("reads null when the only exploration is archived", async () => {
    const cards = await twoCards();
    await seedExploration({
      ...cards,
      decisionId: cards.storage,
      state: "archived",
      summary: explorationSummary(),
      messages: [["interviewer", "About the earlier question."]],
    });

    expect(await getExploration.run({ decisionId: cards.storage })).toEqual({
      decisionId: cards.storage,
      exploration: null,
    });
  });
});
