import { eq } from "@agent-native/core/db/schema";
import { describe, expect, it } from "vitest";

import createSession from "../actions/create-session.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import { seedExploration } from "../test/exploration.js";
import { explorationRecords } from "./exploration-record.js";

const SUMMARY_CHOICES = [
  { label: "SQLite file", pros: "No server to run.", cons: "One writer." },
  { label: "Postgres", pros: "Many writers.", cons: "A server to run." },
];
const S = "The summary says readers also write.";
const R = "A sync job writes too.";

function summaryOf(
  recommendationChange: string | null,
  choices = SUMMARY_CHOICES,
) {
  return { choices, recommendationChange };
}

async function aDecision(
  overrides: Partial<typeof schema.decisions.$inferInsert> = {},
) {
  const session = await createSession.run({ title: "T", idea: "An idea." });
  const now = new Date().toISOString();
  await getDb()
    .insert(schema.decisions)
    .values({
      id: "d1",
      sessionId: session.id,
      questionTitle: "Where does the data live?",
      createdAt: now,
      updatedAt: now,
      ...overrides,
    });
  return session.id;
}

const CHANGED = { previousRecommendationJson: "{}" };

function seed(
  sessionId: string,
  state: "open" | "done" | "archived",
  summary?: unknown,
) {
  return seedExploration({ sessionId, decisionId: "d1", state, summary });
}

async function records() {
  const rows = await getDb()
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, "d1"));
  return explorationRecords(rows);
}

function only(
  weighed: typeof SUMMARY_CHOICES,
  recommendationChange: { reason: string | null } | null,
) {
  return new Map([["d1", { weighed, recommendationChange }]]);
}

describe("explorationRecords", () => {
  useTestDatabase();

  it("R1: a summary with no change gives its choices", async () => {
    const sessionId = await aDecision();
    await seed(sessionId, "done", summaryOf(null));
    expect(await records()).toEqual(only(SUMMARY_CHOICES, null));
  });

  it("R2: the row's reason comes before the summary's", async () => {
    const sessionId = await aDecision({
      ...CHANGED,
      recommendationChangeReason: R,
    });
    await seed(sessionId, "done", summaryOf(S));
    expect(await records()).toEqual(only(SUMMARY_CHOICES, { reason: R }));
  });

  it("R3: the summary's reason stands in when the row has none", async () => {
    const sessionId = await aDecision(CHANGED);
    await seed(sessionId, "done", summaryOf(S));
    expect(await records()).toEqual(only(SUMMARY_CHOICES, { reason: S }));
  });

  it("R4: a change with no summary gives the row's reason", async () => {
    const sessionId = await aDecision({
      ...CHANGED,
      recommendationChangeReason: R,
    });
    await seed(sessionId, "done");
    expect(await records()).toEqual(only([], { reason: R }));
  });

  it("R5: a change with no reason anywhere is still a change", async () => {
    const sessionId = await aDecision(CHANGED);
    await seed(sessionId, "done");
    expect(await records()).toEqual(only([], { reason: null }));
  });

  it("R6: nothing weighed and nothing changed is no entry", async () => {
    const sessionId = await aDecision();
    await seed(sessionId, "done");
    expect(await records()).toEqual(new Map());
  });

  it("R7: the row says whether the recommendation changed", async () => {
    const sessionId = await aDecision();
    await seed(sessionId, "done", summaryOf(S));
    expect(await records()).toEqual(only(SUMMARY_CHOICES, null));
  });

  it("R8: an archived exploration alone is no entry", async () => {
    const sessionId = await aDecision({
      ...CHANGED,
      recommendationChangeReason: R,
    });
    await seed(sessionId, "archived", summaryOf(null));
    expect(await records()).toEqual(new Map());
  });

  it.each(["second", "first"] as const)(
    "R9: the archived summary is ignored, inserted %s",
    async (position) => {
      const sessionId = await aDecision();
      const old = [{ label: "Old", pros: "Old.", cons: "Old." }];
      const current = [{ label: "New", pros: "New.", cons: "New." }];
      const archived = () => seed(sessionId, "archived", summaryOf(null, old));
      const done = () => seed(sessionId, "done", summaryOf(null, current));
      for (const insert of position === "first"
        ? [archived, done]
        : [done, archived]) {
        await insert();
      }
      expect(await records()).toEqual(only(current, null));
    },
  );

  it("R10: a decision never explored is no entry", async () => {
    await aDecision();
    expect(await records()).toEqual(new Map());
  });

  it("R11: an exploration open again keeps the summary it had", async () => {
    const sessionId = await aDecision();
    await seed(sessionId, "open", summaryOf(null));
    expect(await records()).toEqual(only(SUMMARY_CHOICES, null));
  });
});
