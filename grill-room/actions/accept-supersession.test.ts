import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it } from "vitest";

import {
  resetInterviewer,
  scriptInterviewer,
  type ScriptedTurn,
} from "../server/interviewer/index.js";
import { describeDecisions } from "../server/tree.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import acceptSupersession from "./accept-supersession.js";
import answerDecision from "./answer-decision.js";
import createSession from "./create-session.js";
import dismissSupersession from "./dismiss-supersession.js";
import dispositionDecision from "./disposition-decision.js";
import getCurrentRound from "./get-current-round.js";
import listLooseEnds from "./list-loose-ends.js";
import reopenDecision from "./reopen-decision.js";
import requestNextRound from "./request-next-round.js";
import saveDraftAnswer from "./save-draft-answer.js";
import submitRound from "./submit-round.js";

/*
 * `dismiss-supersession`, and every other path that has to drop a pending
 * proposal, travel with `accept-supersession`: the harness builds one database
 * per test file, and what they assert is what this action's counterpart wrote.
 */

const REASON = "The shape decision already commits to data on disk.";

function aSession() {
  return createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
  });
}

async function insertDecision(
  sessionId: string,
  overrides: Partial<typeof schema.decisions.$inferInsert> & {
    id: string;
    key: string;
    questionTitle: string;
  },
) {
  const now = new Date().toISOString();
  await getDb()
    .insert(schema.decisions)
    .values({
      sessionId,
      questionBody: "",
      offeredChoicesJson: "[]",
      dependsOnJson: "[]",
      introducedBy: "interviewer",
      createdAt: now,
      updatedAt: now,
      ...overrides,
    });
}

/** A settled decision, and a loose end carrying a supersession that points at it. */
async function aPendingSupersession(
  overrides: {
    looseEndKind?: "unknown" | "deferred" | "prototype-flagged" | "pushed-back";
  } = {},
) {
  const session = await aSession();
  await insertDecision(session.id, {
    id: "d-shape",
    key: "shape",
    questionTitle: "What shape should this take?",
    answerKind: "own-answer",
    currentAnswer: "A workspace whose data lives on disk",
    settledAt: new Date().toISOString(),
  });
  await insertDecision(session.id, {
    id: "d-storage",
    key: "storage",
    questionTitle: "Where does the data live?",
    answerKind: overrides.looseEndKind ?? "unknown",
    currentAnswer: "Not sure yet",
    proposalKind: "answered-by",
    supersededById: "d-shape",
    supersessionAnswer: "On disk",
    supersessionReason: REASON,
  });
  return session;
}

const REPLACED_REASON = "Storage moved into a synced cloud folder.";

/**
 * Two settled decisions, the first carrying a proposal that the second, which
 * settled later, replaced it.
 */
async function aPendingReplacement() {
  const session = await aSession();
  // The replacing decision goes in first: the proposal column references it.
  await insertDecision(session.id, {
    id: "d-location",
    key: "storage-location",
    questionTitle: "Which disk does the data live on?",
    answerKind: "own-answer",
    currentAnswer: "A synced cloud folder",
    settledAt: "2026-09-01T00:00:02.000Z",
  });
  await insertDecision(session.id, {
    id: "d-storage",
    key: "storage",
    questionTitle: "Where does the data live?",
    answerKind: "accepted-recommendation",
    currentAnswer: "On disk",
    settledAt: "2026-09-01T00:00:01.000Z",
    proposalKind: "replacement",
    supersededById: "d-location",
    supersessionReason: REPLACED_REASON,
  });
  return session;
}

/** The lasting links, set on a row as if earlier acceptances had written them. */
const LINKS = {
  replacedById: "d-elsewhere",
  replacedReason: "Something later changed it.",
  settledById: "d-source",
};

const NO_LINKS = {
  replacedById: null,
  replacedReason: null,
  settledById: null,
};

async function setLinks(decisionId: string) {
  await getDb()
    .update(schema.decisions)
    .set(LINKS)
    .where(eq(schema.decisions.id, decisionId));
}

const NOW_STAMP = "2026-09-01T00:00:00.000Z";

/**
 * The answer change fixture: decision X in a confirmed session with a current
 * spec, settled decisions V and W, Y with a pending supersession by X, Z
 * replaced by X, and (where a row says so) W having settled X.
 */
async function anAnswerChangeFixture(
  x: Omit<
    Partial<typeof schema.decisions.$inferInsert>,
    "id" | "key" | "questionTitle"
  > = {},
  session: { turnWorking?: boolean } = {},
) {
  const created = await aSession();
  const sessionId = created.id!;
  await getDb()
    .update(schema.sessions)
    .set({
      state: "confirmed",
      doneSummary: "Everything is settled.",
      ...(session.turnWorking
        ? { turnStatus: "working", turnStartedAt: new Date().toISOString() }
        : {}),
    })
    .where(eq(schema.sessions.id, sessionId));
  await getDb().insert(schema.specs).values({
    id: "spec-1",
    sessionId,
    markdown: "# Grill Room\n",
    current: true,
    createdAt: NOW_STAMP,
    updatedAt: NOW_STAMP,
  });
  for (const id of ["v", "w"]) {
    await insertDecision(sessionId, {
      id: `d-${id}`,
      key: id,
      questionTitle: `Decision ${id.toUpperCase()}`,
      answerKind: "own-answer",
      currentAnswer: `Answer ${id.toUpperCase()}`,
      settledAt: NOW_STAMP,
    });
  }
  await insertDecision(sessionId, {
    id: "d-x",
    key: "x",
    questionTitle: "Decision X",
    questionBody: "X body",
    answerKind: "own-answer",
    currentAnswer: "A",
    settledAt: NOW_STAMP,
    ...x,
  });
  await insertDecision(sessionId, {
    id: "d-y",
    key: "y",
    questionTitle: "Decision Y",
    answerKind: "unknown",
    currentAnswer: "",
    supersededById: "d-x",
    supersessionAnswer: "From X",
    supersessionReason: "X answers it",
  });
  await insertDecision(sessionId, {
    id: "d-z",
    key: "z",
    questionTitle: "Decision Z",
    answerKind: "own-answer",
    currentAnswer: "Old",
    settledAt: NOW_STAMP,
    replacedById: "d-x",
    replacedReason: "X replaced it",
  });
  return sessionId;
}

async function readSpec() {
  const [spec] = await getDb().select().from(schema.specs);
  return spec!;
}

/** Expects the turn lock to refuse the call, writing nothing. */
async function expectTurnLockRefusal(run: () => unknown, message: string) {
  const decisionsBefore = await getDb().select().from(schema.decisions);
  const specBefore = await readSpec();

  const refusal = Promise.resolve(run());

  await expect(refusal).rejects.toMatchObject({
    errorCode: "turn-in-progress",
    statusCode: 409,
  });
  await expect(refusal).rejects.toThrow(message);
  expect(await getDb().select().from(schema.decisionHistory)).toEqual([]);
  expect(await getDb().select().from(schema.decisions)).toEqual(
    decisionsBefore,
  );
  expect(await readSpec()).toEqual(specBefore);
}

function readDecision(id: string) {
  return getDb()
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, id))
    .limit(1)
    .then((rows) => rows[0]);
}

function historyOf(decisionId: string) {
  return getDb()
    .select()
    .from(schema.decisionHistory)
    .where(eq(schema.decisionHistory.decisionId, decisionId));
}

describe("accept-supersession", () => {
  useTestDatabase();

  it("throws for a decision id that does not exist", async () => {
    await expect(
      acceptSupersession.run({ decisionId: "missing" }),
    ).rejects.toThrow("Decision not found: missing");
  });

  it("refuses a decision with no supersession pending", async () => {
    const session = await aSession();
    await insertDecision(session.id, {
      id: "d-storage",
      key: "storage",
      questionTitle: "Where does the data live?",
      answerKind: "unknown",
    });

    await expect(
      acceptSupersession.run({ decisionId: "d-storage" }),
    ).rejects.toThrow(/has no supersession to accept/);
  });

  it("settles the loose end with the proposed answer and clears the proposal", async () => {
    const session = await aPendingSupersession();

    const view = await acceptSupersession.run({ decisionId: "d-storage" });

    expect(view).toMatchObject({
      answer: { kind: "own-answer", text: "On disk" },
      supersession: null,
      state: "settled",
    });
    const row = await readDecision("d-storage");
    expect(row).toMatchObject({
      currentAnswer: "On disk",
      answerKind: "own-answer",
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
    expect(row?.settledAt).not.toBeNull();
    expect(await listLooseEnds.run({ sessionId: session.id })).toEqual([]);
  });
});

describe("accept-supersession: the answer change rule", () => {
  useTestDatabase();

  const LOOSE_END = {
    answerKind: "unknown" as const,
    currentAnswer: "dunno",
    settledAt: null,
    proposalKind: "answered-by" as const,
    supersededById: "d-v",
    supersessionAnswer: "B",
    supersessionReason: "V answers it",
  };
  const REPLACED = {
    proposalKind: "replacement" as const,
    supersededById: "d-v",
    supersessionAnswer: null,
    supersessionReason: "V replaced it",
  };
  const LOCK_MESSAGE =
    "The interviewer is working on this session. Wait for the turn to finish before accepting a supersession.";

  it("row 5: settles a loose end with the whole answer change rule", async () => {
    await anAnswerChangeFixture({ ...LOOSE_END, deferralReason: "later" });

    await acceptSupersession.run({ decisionId: "d-x" });

    const row = await readDecision("d-x");
    expect(row).toMatchObject({
      currentAnswer: "B",
      answerKind: "own-answer",
      settledById: "d-v",
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
      deferralReason: null,
    });
    expect(row?.settledAt).not.toBeNull();
    expect(await readDecision("d-y")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
    expect(await readDecision("d-z")).toMatchObject({
      replacedById: null,
      replacedReason: null,
    });
    expect((await readSpec()).current).toBe(false);
    expect(await historyOf("d-x")).toMatchObject([
      {
        answer: "dunno",
        answerKind: "unknown",
        interviewerReason: "V answers it",
      },
    ]);
  });

  it("row 6: a never-answered loose end settles with an empty answer and no history row", async () => {
    await anAnswerChangeFixture({
      ...LOOSE_END,
      answerKind: null,
      currentAnswer: null,
      supersessionAnswer: null,
    });

    await acceptSupersession.run({ decisionId: "d-x" });

    expect(await readDecision("d-x")).toMatchObject({
      currentAnswer: "",
      answerKind: "own-answer",
      settledById: "d-v",
    });
    expect(await historyOf("d-x")).toEqual([]);
  });

  it("gr-wim.3 row 5: the replaced branch stays outside answer change, and marks the spec not current", async () => {
    await anAnswerChangeFixture(REPLACED);

    await acceptSupersession.run({ decisionId: "d-x" });

    expect(await readDecision("d-x")).toMatchObject({
      replacedById: "d-v",
      replacedReason: "V replaced it",
      proposalKind: null,
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
      currentAnswer: "A",
      answerKind: "own-answer",
      settledAt: NOW_STAMP,
    });
    expect(await historyOf("d-x")).toEqual([]);
    expect((await readSpec()).current).toBe(false);
  });

  it("row 8: refuses a loose end's supersession while the interviewer is working, writing nothing", async () => {
    await anAnswerChangeFixture(LOOSE_END, { turnWorking: true });

    await expectTurnLockRefusal(
      () => acceptSupersession.run({ decisionId: "d-x" }),
      LOCK_MESSAGE,
    );
  });

  it("row 8: refuses a replacement while the interviewer is working, writing nothing", async () => {
    await anAnswerChangeFixture(REPLACED, { turnWorking: true });

    await expectTurnLockRefusal(
      () => acceptSupersession.run({ decisionId: "d-x" }),
      LOCK_MESSAGE,
    );
  });

  it("row 9: refuses no-supersession before checking the turn lock", async () => {
    await anAnswerChangeFixture({}, { turnWorking: true });

    await expect(
      acceptSupersession.run({ decisionId: "d-x" }),
    ).rejects.toMatchObject({ errorCode: "no-supersession", statusCode: 409 });
  });

  it("gr-wim.3 row 6: settles a loose end's answered-by with the proposed answer, writing one history row", async () => {
    await anAnswerChangeFixture();
    await getDb()
      .update(schema.decisions)
      .set({
        proposalKind: "answered-by",
        supersededById: "d-v",
        supersessionAnswer: "B",
        supersessionReason: "r",
      })
      .where(eq(schema.decisions.id, "d-y"));

    await acceptSupersession.run({ decisionId: "d-y" });

    expect(await readDecision("d-y")).toMatchObject({
      currentAnswer: "B",
      answerKind: "own-answer",
      settledById: "d-v",
      proposalKind: null,
    });
    expect(await historyOf("d-y")).toHaveLength(1);
  });

  it.each([
    [
      "deferral",
      { proposalKind: "deferral" as const, deferralReason: "later" },
    ],
    [
      "restatement",
      {
        proposalKind: "restatement" as const,
        restatementText: "A clean",
        restatementNotes: "n",
        restatementReason: "r",
      },
    ],
  ])(
    "gr-wim.3 row 9: refuses a pending %s with no-supersession, changing nothing",
    async (_kind, seed) => {
      await anAnswerChangeFixture(seed);
      const before = await readDecision("d-x");

      await expect(
        acceptSupersession.run({ decisionId: "d-x" }),
      ).rejects.toMatchObject({
        errorCode: "no-supersession",
        statusCode: 409,
      });
      expect(await readDecision("d-x")).toEqual(before);
    },
  );

  it("gr-wim.3 row 10: refuses a stale supersededById with no stored kind, with no-supersession", async () => {
    await anAnswerChangeFixture({ proposalKind: null, supersededById: "d-v" });

    await expect(
      acceptSupersession.run({ decisionId: "d-x" }),
    ).rejects.toMatchObject({ errorCode: "no-supersession", statusCode: 409 });
  });

  it("gr-wim.3 row 12: accepts a pending replacement whose reason is null", async () => {
    await anAnswerChangeFixture({ ...REPLACED, supersessionReason: null });

    await acceptSupersession.run({ decisionId: "d-x" });

    expect(await readDecision("d-x")).toMatchObject({
      replacedById: "d-v",
      replacedReason: null,
      proposalKind: null,
    });
  });
});

describe("accept-supersession: the lasting links", () => {
  useTestDatabase();

  it("on a settled decision a later one replaced, keeps its answer and links it to the replacement", async () => {
    const session = await aPendingReplacement();
    const before = await readDecision("d-storage");

    const view = await acceptSupersession.run({ decisionId: "d-storage" });

    expect(await readDecision("d-storage")).toMatchObject({
      currentAnswer: "On disk",
      answerKind: "accepted-recommendation",
      settledAt: before?.settledAt,
      replacedById: "d-location",
      replacedReason: REPLACED_REASON,
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
      settledById: null,
    });
    expect(view).toMatchObject({
      answer: { kind: "accepted-recommendation", text: "On disk" },
      supersession: null,
      replacedBy: { id: "d-location", reason: REPLACED_REASON },
    });
    // The answer did not change, so nothing moves to history.
    expect(await historyOf("d-storage")).toEqual([]);
    expect(await listLooseEnds.run({ sessionId: session.id })).toEqual([]);
  });

  it("K4: accepting a replacement clears the proposal's kind", async () => {
    await aPendingReplacement();
    await getDb()
      .update(schema.decisions)
      .set({ proposalKind: "replacement" })
      .where(eq(schema.decisions.id, "d-storage"));

    await acceptSupersession.run({ decisionId: "d-storage" });

    expect(await readDecision("d-storage")).toMatchObject({
      replacedById: "d-location",
      supersededById: null,
      proposalKind: null,
    });
  });

  it("on a loose end, links it to the decision whose answer settled it", async () => {
    await aPendingSupersession();

    const view = await acceptSupersession.run({ decisionId: "d-storage" });

    expect(await readDecision("d-storage")).toMatchObject({
      settledById: "d-shape",
      replacedById: null,
      supersededById: null,
    });
    expect(view).toMatchObject({ settledBy: { id: "d-shape" } });
  });

  it("reads both links with the other decision's key and title when it is among the rows described", async () => {
    const session = await aPendingReplacement();
    await acceptSupersession.run({ decisionId: "d-storage" });
    await insertDecision(session.id, {
      id: "d-backup",
      key: "backup",
      questionTitle: "Is it backed up?",
      answerKind: "own-answer",
      currentAnswer: "The sync is the backup",
      settledAt: "2026-09-01T00:00:03.000Z",
      settledById: "d-location",
    });

    const rows = await getDb()
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.sessionId, session.id));
    const views = describeDecisions(rows);

    expect(views.find((view) => view.id === "d-storage")?.replacedBy).toEqual({
      id: "d-location",
      key: "storage-location",
      title: "Which disk does the data live on?",
      reason: REPLACED_REASON,
    });
    expect(views.find((view) => view.id === "d-backup")?.settledBy).toEqual({
      id: "d-location",
      key: "storage-location",
      title: "Which disk does the data live on?",
    });
  });

  it("dismissing clears only the proposal, leaving any lasting link", async () => {
    await aPendingReplacement();
    await getDb()
      .update(schema.decisions)
      .set({ settledById: "d-source" })
      .where(eq(schema.decisions.id, "d-storage"));

    await dismissSupersession.run({ decisionId: "d-storage" });

    expect(await readDecision("d-storage")).toMatchObject({
      currentAnswer: "On disk",
      answerKind: "accepted-recommendation",
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
      replacedById: null,
      settledById: "d-source",
    });
  });
});

describe("dismiss-supersession", () => {
  useTestDatabase();

  it("refuses a decision with no supersession pending", async () => {
    const session = await aSession();
    await insertDecision(session.id, {
      id: "d-storage",
      key: "storage",
      questionTitle: "Where does the data live?",
      answerKind: "unknown",
    });

    await expect(
      dismissSupersession.run({ decisionId: "d-storage" }),
    ).rejects.toThrow(/has no supersession to dismiss/);
  });

  it("clears the proposal and leaves the loose end exactly as open as it was", async () => {
    const session = await aPendingSupersession();

    const view = await dismissSupersession.run({ decisionId: "d-storage" });

    expect(view).toMatchObject({
      answer: { kind: "unknown", text: "Not sure yet" },
      supersession: null,
    });
    // Nothing was decided, so nothing is recorded as history.
    expect(await historyOf("d-storage")).toEqual([]);
    expect(await listLooseEnds.run({ sessionId: session.id })).toMatchObject([
      { key: "storage", reason: "unknown", supersession: null },
    ]);
  });
});

describe("a pending supersession the user resolves another way", () => {
  useTestDatabase();

  it("is cleared by answering the loose end", async () => {
    await aPendingSupersession();

    const view = await answerDecision.run({
      decisionId: "d-storage",
      answer: "In memory, and that is deliberate",
    });

    expect(view).toMatchObject({
      answer: { kind: "own-answer", text: "In memory, and that is deliberate" },
      supersession: null,
    });
    expect(await readDecision("d-storage")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
  });

  it("is cleared by setting the loose end aside", async () => {
    await aPendingSupersession();

    const view = await dispositionDecision.run({
      decisionId: "d-storage",
      target: "out-of-scope",
      note: "Not this release.",
    });

    expect(view.supersession).toBeNull();
    expect(await readDecision("d-storage")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
    });
  });

  it("is cleared by reopening the decision it claimed had answered it", async () => {
    const session = await aPendingSupersession();

    await reopenDecision.run({ decisionId: "d-shape" });

    expect(await readDecision("d-storage")).toMatchObject({
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
    const looseEnds = await listLooseEnds.run({ sessionId: session.id });
    expect(
      looseEnds.find((end) => end.key === "storage")?.supersession,
    ).toBeNull();
  });
});

/**
 * The lasting links describe a decision's answer as it stands, so every write
 * that changes that answer drops them, and reopening a replacing decision
 * drops the claim that it replaced anything.
 */
describe("the lasting links, when the answer changes", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const nothingMore: ScriptedTurn = {
    kind: "propose-round",
    result: {
      proposedDecisions: [],
      pushBackResponses: [],
      userDecisionPlacements: [],
      done: null,
    },
  };

  /** A settled decision, and a loose end carrying both links. */
  async function aLooseEndWithLinks(
    answerKind: "unknown" | "deferred" = "unknown",
  ) {
    const session = await aSession();
    await insertDecision(session.id, {
      id: "d-shape",
      key: "shape",
      questionTitle: "What shape should this take?",
      answerKind: "own-answer",
      currentAnswer: "A workspace",
      settledAt: "2026-09-01T00:00:01.000Z",
    });
    await insertDecision(session.id, {
      id: "d-storage",
      key: "storage",
      questionTitle: "Where does the data live?",
      answerKind,
      currentAnswer: "",
      ...LINKS,
    });
    return session;
  }

  /** shape, and storage settled after it and hanging off it, carrying both links. */
  async function aChainWithLinks() {
    const session = await aSession();
    await insertDecision(session.id, {
      id: "d-shape",
      key: "shape",
      questionTitle: "What shape should this take?",
      answerKind: "own-answer",
      currentAnswer: "A workspace",
      settledAt: "2026-09-01T00:00:01.000Z",
    });
    await insertDecision(session.id, {
      id: "d-storage",
      key: "storage",
      questionTitle: "Where does the data live?",
      answerKind: "own-answer",
      currentAnswer: "On disk",
      dependsOnJson: JSON.stringify(["d-shape"]),
      settledAt: "2026-09-01T00:00:02.000Z",
      ...LINKS,
    });
    return session;
  }

  /** Reopens shape and answers it again, running the stale review of storage. */
  async function reopenShapeAndReview(
    sessionId: string,
    verdict: "reconfirm" | "re-ask",
  ) {
    scriptInterviewer([
      {
        kind: "review-stale",
        result: {
          reviews: [
            {
              decisionKey: "storage",
              verdict,
              reason: "A page stores differently.",
              title:
                verdict === "re-ask"
                  ? "Where does a page keep its data?"
                  : null,
              body: null,
              choices: [],
              recommendedChoice: null,
              recommendedAnswer: null,
            },
          ],
        },
      },
      nothingMore,
    ]);
    await reopenDecision.run({ decisionId: "d-shape" });
    const open = await getCurrentRound.run({ sessionId });
    await saveDraftAnswer.run({
      decisionId: "d-shape",
      answerKind: "own-answer",
      answer: "A page, after all",
    });
    await submitRound.run({ id: open.round!.id });
  }

  it("answer-decision clears them", async () => {
    await aLooseEndWithLinks();

    await answerDecision.run({ decisionId: "d-storage", answer: "In memory" });

    expect(await readDecision("d-storage")).toMatchObject(NO_LINKS);
  });

  it("disposition-decision clears them", async () => {
    await aLooseEndWithLinks();

    await dispositionDecision.run({
      decisionId: "d-storage",
      target: "out-of-scope",
      note: "Not this release.",
    });

    expect(await readDecision("d-storage")).toMatchObject(NO_LINKS);
  });

  it("reopen-decision clears them on the reopened decision", async () => {
    await aChainWithLinks();

    await reopenDecision.run({ decisionId: "d-storage" });

    expect(await readDecision("d-storage")).toMatchObject(NO_LINKS);
  });

  it("request-next-round clears them on a deferred decision it asks again", async () => {
    const session = await aLooseEndWithLinks("deferred");
    scriptInterviewer([nothingMore]);

    const next = await requestNextRound.run({ sessionId: session.id });

    expect(next.round?.decisions.map((card) => card.key)).toEqual(["storage"]);
    expect(await readDecision("d-storage")).toMatchObject(NO_LINKS);
  });

  it("submit-round clears them on every decision it answers", async () => {
    const session = await aSession();
    scriptInterviewer([
      {
        kind: "propose-round",
        result: {
          proposedDecisions: [
            {
              key: "shape",
              title: "What shape should this take?",
              body: "",
              choices: [],
              recommendedChoice: null,
              recommendedAnswer: "A workspace",
              dependsOn: [],
              ask: true,
              giveUp: "Gives up: the other answers.",
            },
          ],
          pushBackResponses: [],
          userDecisionPlacements: [],
          done: null,
        },
      },
      nothingMore,
    ]);
    const opened = await requestNextRound.run({ sessionId: session.id });
    const card = opened.round!.decisions[0]!;
    await setLinks(card.id);
    await saveDraftAnswer.run({
      decisionId: card.id,
      answerKind: "own-answer",
      answer: "A workspace",
    });

    await submitRound.run({ id: opened.round!.id });

    expect(await readDecision(card.id)).toMatchObject(NO_LINKS);
  });

  it("a stale review that re-asks clears them", async () => {
    const session = await aChainWithLinks();

    await reopenShapeAndReview(session.id, "re-ask");

    expect(await readDecision("d-storage")).toMatchObject({
      answerKind: null,
      ...NO_LINKS,
    });
  });

  it("a stale review that reconfirms keeps them: the answer stands", async () => {
    const session = await aChainWithLinks();

    await reopenShapeAndReview(session.id, "reconfirm");

    expect(await readDecision("d-storage")).toMatchObject({
      answerKind: "own-answer",
      currentAnswer: "On disk",
      ...LINKS,
    });
  });

  /** A pending proposal on the row, pointing at `byId`. */
  async function setProposal(decisionId: string, byId: string) {
    await getDb()
      .update(schema.decisions)
      .set({
        supersededById: byId,
        supersessionAnswer: "The answer it proposed.",
        supersessionReason: "A later decision changed it.",
      })
      .where(eq(schema.decisions.id, decisionId));
  }

  const NO_PROPOSAL = {
    supersededById: null,
    supersessionAnswer: null,
    supersessionReason: null,
  };

  it("reopen-decision clears the reopened decision's own pending proposal, so it can no longer be accepted", async () => {
    const session = await aChainWithLinks();
    await insertDecision(session.id, {
      id: "d-other",
      key: "other",
      questionTitle: "Something settled later",
      answerKind: "own-answer",
      currentAnswer: "Later",
      settledAt: "2026-09-01T00:00:03.000Z",
    });
    await setProposal("d-storage", "d-other");

    await reopenDecision.run({ decisionId: "d-storage" });

    expect(await readDecision("d-storage")).toMatchObject(NO_PROPOSAL);
    await expect(
      acceptSupersession.run({ decisionId: "d-storage" }),
    ).rejects.toThrow(/has no supersession to accept/);
  });

  it("a stale review that re-asks clears the decision's own pending proposal", async () => {
    const session = await aChainWithLinks();
    await insertDecision(session.id, {
      id: "d-other",
      key: "other",
      questionTitle: "Something settled later",
      answerKind: "own-answer",
      currentAnswer: "Later",
      settledAt: "2026-09-01T00:00:03.000Z",
    });
    await setProposal("d-storage", "d-other");

    await reopenShapeAndReview(session.id, "re-ask");

    expect(await readDecision("d-storage")).toMatchObject({
      answerKind: null,
      ...NO_PROPOSAL,
    });
  });

  it("request-next-round clears the own pending proposal of a deferred decision it asks again", async () => {
    const session = await aLooseEndWithLinks("deferred");
    await setProposal("d-storage", "d-shape");
    scriptInterviewer([nothingMore]);

    await requestNextRound.run({ sessionId: session.id });

    expect(await readDecision("d-storage")).toMatchObject(NO_PROPOSAL);
  });

  it("submit-round clears the own pending proposal of every decision it answers", async () => {
    const session = await aSession();
    scriptInterviewer([
      {
        kind: "propose-round",
        result: {
          proposedDecisions: [
            {
              key: "shape",
              title: "What shape should this take?",
              body: "",
              choices: [],
              recommendedChoice: null,
              recommendedAnswer: "A workspace",
              dependsOn: [],
              ask: true,
              giveUp: "Gives up: the other answers.",
            },
          ],
          pushBackResponses: [],
          userDecisionPlacements: [],
          done: null,
        },
      },
      nothingMore,
    ]);
    const opened = await requestNextRound.run({ sessionId: session.id });
    const card = opened.round!.decisions[0]!;
    await setProposal(card.id, card.id);
    await saveDraftAnswer.run({
      decisionId: card.id,
      answerKind: "own-answer",
      answer: "A workspace",
    });

    await submitRound.run({ id: opened.round!.id });

    expect(await readDecision(card.id)).toMatchObject(NO_PROPOSAL);
  });

  /**
   * The chain, plus the claims other decisions hold about storage's answer: a
   * decision storage replaced, a former loose end storage settled, and a loose
   * end with a pending proposal that storage answers it.
   */
  async function aChainWithClaimsOnStorage() {
    const session = await aChainWithLinks();
    await insertDecision(session.id, {
      id: "d-old",
      key: "old-storage",
      questionTitle: "Where did the data live before?",
      answerKind: "own-answer",
      currentAnswer: "In memory",
      settledAt: "2026-09-01T00:00:00.000Z",
      replacedById: "d-storage",
      replacedReason: REPLACED_REASON,
    });
    await insertDecision(session.id, {
      id: "d-backup",
      key: "backup",
      questionTitle: "Is it backed up?",
      answerKind: "own-answer",
      currentAnswer: "Backed up with the disk",
      settledAt: "2026-09-01T00:00:03.000Z",
      settledById: "d-storage",
    });
    await insertDecision(session.id, {
      id: "d-open",
      key: "retention",
      questionTitle: "How long is data kept?",
      answerKind: "unknown",
      currentAnswer: "",
      supersededById: "d-storage",
      supersessionAnswer: "As long as it is on disk",
      supersessionReason: "Storage already answers it.",
    });
    return session;
  }

  it("a stale review that re-asks a decision clears Superseded by on what it replaced, and keeps Settled by", async () => {
    const session = await aChainWithClaimsOnStorage();

    await reopenShapeAndReview(session.id, "re-ask");

    expect(await readDecision("d-old")).toMatchObject({
      replacedById: null,
      replacedReason: null,
      currentAnswer: "In memory",
    });
    expect(await readDecision("d-backup")).toMatchObject({
      settledById: "d-storage",
    });
  });

  it("a stale review that re-asks a decision withdraws the pending proposals that name it", async () => {
    const session = await aChainWithClaimsOnStorage();

    await reopenShapeAndReview(session.id, "re-ask");

    expect(await readDecision("d-open")).toMatchObject({
      answerKind: "unknown",
      supersededById: null,
      supersessionAnswer: null,
      supersessionReason: null,
    });
  });

  it("a proposal naming a re-asked decision can no longer be accepted", async () => {
    const session = await aChainWithClaimsOnStorage();

    await reopenShapeAndReview(session.id, "re-ask");

    await expect(
      acceptSupersession.run({ decisionId: "d-open" }),
    ).rejects.toThrow(/has no supersession to accept/);
  });

  it("a stale review that reconfirms a decision leaves the claims on it alone", async () => {
    const session = await aChainWithClaimsOnStorage();

    await reopenShapeAndReview(session.id, "reconfirm");

    expect(await readDecision("d-old")).toMatchObject({
      replacedById: "d-storage",
    });
    expect(await readDecision("d-open")).toMatchObject({
      supersededById: "d-storage",
    });
  });

  it("reopening a decision clears Superseded by on what it replaced, and keeps Settled by on what it settled", async () => {
    const session = await aSession();
    await insertDecision(session.id, {
      id: "d-storage",
      key: "storage",
      questionTitle: "Where does the data live?",
      answerKind: "accepted-recommendation",
      currentAnswer: "On disk",
      settledAt: "2026-09-01T00:00:01.000Z",
      replacedById: "d-location",
      replacedReason: REPLACED_REASON,
    });
    await insertDecision(session.id, {
      id: "d-location",
      key: "storage-location",
      questionTitle: "Which disk does the data live on?",
      answerKind: "own-answer",
      currentAnswer: "A synced cloud folder",
      settledAt: "2026-09-01T00:00:02.000Z",
    });
    await insertDecision(session.id, {
      id: "d-backup",
      key: "backup",
      questionTitle: "Is it backed up?",
      answerKind: "own-answer",
      currentAnswer: "The sync is the backup",
      settledAt: "2026-09-01T00:00:03.000Z",
      settledById: "d-location",
    });

    await reopenDecision.run({ decisionId: "d-location" });

    expect(await readDecision("d-storage")).toMatchObject({
      replacedById: null,
      replacedReason: null,
      currentAnswer: "On disk",
    });
    expect(await readDecision("d-backup")).toMatchObject({
      settledById: "d-location",
    });
  });
});
