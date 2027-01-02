import { describe, expect, it } from "vitest";

import {
  cardExploration,
  conversation,
  explorationReadDue,
  explorePanelView,
  isExplorationBusy,
  isExploringTurn,
  isRefusal,
  messageSaved,
  standing,
  submitHold,
  type Exploration,
  type ExplorationProblem,
} from "@/lib/exploration";

const OTHER = { id: "tone", title: "How blunt?" };
const OWN = { id: "storage", title: "Where does the data live?" };

type Input = Parameters<typeof cardExploration>[0];

const card = (overrides: Partial<Input> = {}) =>
  cardExploration({
    decisionId: "storage",
    explorationState: null,
    answered: false,
    openDecision: null,
    turnStatus: "idle",
    requestPending: false,
    panelDecisionId: null,
    ...overrides,
  });

const open = { explorationState: "open", openDecision: OWN } as const;
const working = { turnStatus: "working" } as const;
const nothing = { show: "nothing" };
const button = {
  show: "button",
  again: false,
  disabled: false,
  finishFirst: null,
};

describe("cardExploration", () => {
  it.each<[string, Partial<Input>, unknown]>([
    [
      "C1: open, with the panel on it",
      { ...open, panelDecisionId: "storage" },
      nothing,
    ],
    [
      "C2: open, with the panel closed",
      open,
      { show: "marker", finishDisabled: false },
    ],
    [
      "C2: open, with the panel on another card",
      { ...open, panelDecisionId: "tone" },
      { show: "marker", finishDisabled: false },
    ],
    [
      "C2: open and answered",
      { ...open, answered: true },
      { show: "marker", finishDisabled: false },
    ],
    [
      "C2: open while a turn works",
      { ...open, ...working },
      { show: "marker", finishDisabled: true },
    ],
    [
      "C2: open while a request is pending",
      { ...open, requestPending: true },
      { show: "marker", finishDisabled: true },
    ],
    ["C3: answered", { answered: true }, nothing],
    [
      "C3: answered, once explored",
      { answered: true, explorationState: "done" },
      nothing,
    ],
    [
      "C3: answered while another is open",
      { answered: true, openDecision: OTHER },
      nothing,
    ],
    [
      "C3: answered while a turn works",
      { answered: true, ...working },
      nothing,
    ],
    [
      "C4: another is open",
      { openDecision: OTHER },
      { ...button, disabled: true, finishFirst: "How blunt?" },
    ],
    [
      "C4: another is open while a turn works",
      { openDecision: OTHER, ...working },
      { ...button, disabled: true, finishFirst: "How blunt?" },
    ],
    [
      "C4: another is open, once explored",
      { openDecision: OTHER, explorationState: "done" },
      { ...button, again: true, disabled: true, finishFirst: "How blunt?" },
    ],
    ["C5: a turn works", working, { ...button, disabled: true }],
    [
      "C5: a request is pending",
      { requestPending: true },
      { ...button, disabled: true },
    ],
    [
      "C5: a turn works, once explored",
      { ...working, explorationState: "done" },
      { ...button, again: true, disabled: true },
    ],
    ["C6: otherwise", {}, button],
    [
      "C6: once explored",
      { explorationState: "done" },
      { ...button, again: true },
    ],
  ])("%s", (_row, input, expected) => {
    expect(card(input)).toEqual(expected);
  });
});

describe("isExploringTurn", () => {
  it("believes the server's kind first, and this tab's request when there is none", () => {
    for (const pending of [false, true]) {
      expect(isExploringTurn("explore-decision", pending)).toBe(true);
      expect(isExploringTurn("explore-summary", pending)).toBe(true);
      expect(isExploringTurn("propose-round", pending)).toBe(false);
      expect(isExploringTurn(null, pending)).toBe(pending);
    }
  });
});

describe("isExplorationBusy", () => {
  it.each([
    ["working", false, true],
    ["idle", true, true],
    ["failed", true, true],
    ["idle", false, false],
    ["failed", false, false],
  ] as const)("%s, with a request pending %s: %s", (status, pending, busy) => {
    expect(isExplorationBusy(status, pending)).toBe(busy);
  });
});

describe("standing", () => {
  const offers = {
    preparedAnswer: { choice: 1, text: "Postgres" },
    pushBackSuggestion: { reason: "Hosting decides it." },
  };

  it("is what the card holds, both included, until it has a draft", () => {
    expect(standing({ ...offers, draft: null })).toEqual(offers);
    const one = { ...offers, preparedAnswer: null };
    expect(standing({ ...one, draft: null })).toEqual(one);
    expect(
      standing({
        ...offers,
        draft: { answer: null, answerKind: "accepted-recommendation" },
      }),
    ).toEqual({ preparedAnswer: null, pushBackSuggestion: null });
  });
});

describe("explorationReadDue", () => {
  it.each([
    ["explore-decision", null, true],
    ["explore-summary", null, true],
    ["explore-decision", "propose-round", true],
    [null, "explore-decision", false],
    [null, null, false],
    ["propose-round", null, false],
    ["explore-decision", "explore-decision", false],
  ])("%s to %s: %s", (before, now, due) => {
    expect(explorationReadDue(before, now)).toBe(due);
  });
});

describe("submitHold", () => {
  it("names the open exploration ahead of whatever turn is running", () => {
    expect(
      submitHold({
        openDecision: OWN,
        runningTurnKind: "explore-decision",
        requestKind: "send",
      }),
    ).toEqual({ reason: "finish", title: OWN.title });
  });

  it("tells an opening from an exploration that is just ending", () => {
    const hold = (
      runningTurnKind: string | null,
      requestKind: Parameters<typeof submitHold>[0]["requestKind"],
    ) => submitHold({ openDecision: null, runningTurnKind, requestKind });
    expect(hold("explore-decision", null)).toEqual({ reason: "opening" });
    expect(hold(null, "start")).toEqual({ reason: "opening" });
    expect(hold("explore-summary", null)).toEqual({ reason: "ending" });
    expect(hold(null, "finish")).toEqual({ reason: "ending" });
  });

  it("holds nothing for another kind of turn", () => {
    expect(
      submitHold({
        openDecision: null,
        runningTurnKind: "propose-round",
        requestKind: null,
      }),
    ).toBeNull();
  });
});

describe("isRefusal", () => {
  it.each([
    "turn-in-progress",
    "turn-failed",
    "batch-in-progress",
    "exploration-not-open",
    "exploration-open-elsewhere",
    "already-answered",
    "not_in_open_round",
    "no-reply-owed",
    "summary-not-failed",
    "empty_message",
    "decision-not-found",
  ])("%s is a refusal", (code) => {
    expect(isRefusal(code)).toBe(true);
  });

  it("anything else is a failure, no code included", () => {
    for (const code of [
      "rate-limited",
      "exploration-timeout",
      "failed",
      undefined,
    ]) {
      expect(isRefusal(code)).toBe(false);
    }
  });
});

describe("the message being sent", () => {
  const message = (
    seq: number,
    author: "owner" | "interviewer",
    text: string,
  ) => ({
    seq,
    author,
    text,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const exploration = (
    ...messages: ReturnType<typeof message>[]
  ): Exploration => ({
    id: "e1",
    state: "open",
    summary: null,
    messages,
    replyOwed: false,
  });
  const compared = message(0, "interviewer", "Compared.");
  const sending = {
    kind: "send",
    decisionId: "storage",
    text: " Why?\n",
    after: 1,
  } as const;
  const shown = (from: Exploration | undefined) =>
    conversation(from, sending).map(({ author, text }) => [author, text]);

  it("shows at the end, trimmed, until the saved one arrives in its place", () => {
    const expected = [
      ["interviewer", "Compared."],
      ["owner", "Why?"],
    ];
    const saved = exploration(compared, message(1, "owner", "Why?"));
    expect(shown(exploration(compared))).toEqual(expected);
    expect(shown(saved)).toEqual(expected);
    expect(conversation(exploration(compared), sending)).toEqual(
      conversation(saved, null),
    );
  });

  it("shows after a message another tab saved first", () => {
    const other = exploration(compared, message(1, "owner", "And backups?"));
    expect(messageSaved(other, sending)).toBe(false);
    expect(shown(other)).toEqual([
      ["interviewer", "Compared."],
      ["owner", "And backups?"],
      ["owner", "Why?"],
    ]);
  });

  it("is not taken for an earlier message with the same words", () => {
    const again = { ...sending, after: 2 };
    const asked = exploration(compared, message(1, "owner", "Why?"));
    expect(messageSaved(asked, again)).toBe(false);
    expect(conversation(asked, again)).toHaveLength(3);
  });

  it("is not taken for the interviewer saying the same words", () => {
    const echoed = exploration(compared, message(1, "interviewer", "Why?"));
    expect(messageSaved(echoed, sending)).toBe(false);
    expect(conversation(echoed, sending)).toHaveLength(3);
  });

  it("counts as not saved when the conversation could not be read", () => {
    expect(messageSaved(undefined, sending)).toBe(false);
  });

  it("another request adds nothing to the conversation", () => {
    const retrying = { kind: "retry", decisionId: "storage" } as const;
    expect(conversation(exploration(compared), retrying)).toHaveLength(1);
    expect(conversation(null, null)).toEqual([]);
  });
});

describe("explorePanelView", () => {
  const exploration = (replyOwed: boolean): Exploration => ({
    id: "e1",
    state: "open",
    summary: null,
    messages: [],
    replyOwed,
  });
  const failed = (
    during: ExplorationProblem["during"],
  ): ExplorationProblem => ({
    decisionId: "storage",
    during,
    refused: false,
    coded: true,
    unsent: false,
    message: "Rate limited.",
  });
  const view = (overrides: Partial<Parameters<typeof explorePanelView>[0]>) =>
    explorePanelView({
      exploration: exploration(false),
      outdated: false,
      card: { id: OWN.id, draft: null },
      openDecision: OWN,
      turnStatus: "idle",
      runningTurnKind: null,
      request: null,
      problem: null,
      ...overrides,
    });
  const quiet = {
    waiting: null,
    unanswered: false,
    problem: null,
    tryAgain: null,
    endWithoutSummary: false,
  };
  const otherTurn = {
    turnStatus: "working",
    runningTurnKind: "propose-round",
  } as const;

  it.each<[string, Parameters<typeof view>[0], unknown]>([
    ["X4", {}, { ...quiet, controls: "enabled" }],
    [
      "X6",
      { exploration: exploration(true) },
      { ...quiet, unanswered: true, tryAgain: "retry", controls: "enabled" },
    ],
    [
      "X6, with an old failed opening",
      { exploration: exploration(true), problem: failed("start") },
      { ...quiet, unanswered: true, tryAgain: "retry", controls: "enabled" },
    ],
    [
      "X7",
      { problem: failed("finish") },
      {
        ...quiet,
        problem: "Rate limited.",
        tryAgain: "finish",
        endWithoutSummary: true,
        controls: "enabled",
      },
    ],
    ["X8", otherTurn, { ...quiet, controls: "disabled" }],
    [
      "X8, with a conversation nobody has read yet",
      { exploration: undefined, ...otherTurn },
      { ...quiet, controls: "none" },
    ],
  ])("%s", (_row, input, expected) => {
    expect(view(input)).toEqual(expected);
  });

  const read: Exploration = { ...exploration(false)!, state: "done" };
  const draft = { answer: "Postgres", answerKind: "own-answer" } as const;
  const sending = {
    kind: "send",
    decisionId: "storage",
    text: "Why?",
    after: 0,
  } as const;
  const G1 = { ...quiet, controls: "send-only" };
  const G2 = { ...quiet, controls: "none" };
  const refused = { ...failed("send"), refused: true, unsent: true };

  it.each<[string, Parameters<typeof view>[0], unknown]>([
    ["G1", {}, G1],
    [
      "G1, when the round still says this one is open",
      { openDecision: OWN },
      G1,
    ],
    ["G2: answered", { card: { id: OWN.id, draft } }, G2],
    ["G2: another is open", { openDecision: OTHER }, G2],
    ["G2: another kind of turn works", otherTurn, G2],
    [
      "G2: another card's turn works",
      { turnStatus: "working", runningTurnKind: "explore-decision" },
      G2,
    ],
    ["G2: the session failed", { turnStatus: "failed" }, G2],
    ["G2: not in the open round", { card: null }, G2],
    [
      "G3",
      { request: sending },
      { ...quiet, waiting: "reply", controls: "disabled" },
    ],
    ["G4", { problem: refused }, { ...G1, problem: "Rate limited." }],
    [
      "G4, then G2",
      { problem: refused, openDecision: OTHER },
      { ...G2, problem: "Rate limited." },
    ],
  ])("a finished exploration, %s", (_row, input, expected) => {
    expect(view({ exploration: read, openDecision: null, ...input })).toEqual(
      expected,
    );
  });

  it("G11: what was read as open before the panel was opened has its controls disabled", () => {
    expect(view({ outdated: true })).toEqual({
      ...quiet,
      controls: "disabled",
    });
    expect(view({ outdated: true, exploration: undefined }).controls).toBe(
      "none",
    );
  });
});
