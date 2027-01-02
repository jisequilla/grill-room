import type { AttentionLevel } from "@shared/attention-level";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { RoundCard } from "@/components/workspace/round-card";
import { RoundPanel } from "@/components/workspace/round-panel";
import { roundCardAnchorId } from "@/lib/review-digest";

vi.mock("@/components/workspace/round-nudge", () => ({
  RoundNudge: () => <div data-testid="nudge-marker" />,
}));

vi.mock("@agent-native/core/client/hooks", () => ({
  useActionQuery: () => ({ data: undefined }),
  useActionMutation: () => ({ mutate: vi.fn(), isPending: false }),
  actionErrorMessage: () => null,
}));

vi.mock("@agent-native/core/client/i18n", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@agent-native/core/client/i18n")>();
  const { default: messages } = await import("@/i18n/en-US");
  return {
    ...original,
    useT: () =>
      ((key: string, values: Record<string, unknown> = {}) => {
        if (!key.startsWith("workspace.")) return key;
        const workspace = messages.workspace as Record<string, string>;
        const name = key.slice("workspace.".length);
        const plural = `${name}_${values.count === 1 ? "one" : "other"}`;
        const message =
          (values.count === undefined ? undefined : workspace[plural]) ??
          workspace[name] ??
          key;
        return message.replace(/\{\{(\w+)\}\}/g, (_match, field: string) =>
          String(values[field]),
        );
      }) as ReturnType<typeof original.useT>,
  };
});

const NOT_EXPLORING: Parameters<typeof RoundPanel>[0]["exploration"] = {
  requestKind: null,
  panelDecisionId: null,
  onOpen: () => {},
  onFinish: () => {},
};

const NO_ROUND = {
  sessionId: "s1",
  round: null,
  state: "interviewing",
  turnStatus: "idle",
  runningTurnKind: null,
  openExplorationDecision: null,
} as unknown as Parameters<typeof RoundPanel>[0]["round"];

function render(hasRounds: boolean | undefined): string {
  return renderToStaticMarkup(
    <RoundPanel
      round={NO_ROUND}
      isLoading={false}
      hasRounds={hasRounds}
      decisions={[]}
      lastSubmittedAt={null}
      activeTurn={null}
      staleReviewTurn={null}
      supersessionTurn={null}
      onRequestNextRound={() => {}}
      isRequesting={false}
      onSubmit={() => {}}
      isSubmitting={false}
      onOpenDecision={() => {}}
      exploration={NOT_EXPLORING}
    />,
  );
}

describe("RoundPanel with no open round", () => {
  it("renders the start control from whether a round exists", () => {
    const start = "Start the interview";
    const next = "Ask for the next round";

    const afterRound = render(true);
    expect(afterRound).toContain(next);
    expect(afterRound).not.toContain(start);

    const beforeRound = render(false);
    expect(beforeRound).toContain(start);
    expect(beforeRound).not.toContain(next);

    const unknown = render(undefined);
    expect(unknown).not.toContain(start);
    expect(unknown).not.toContain(next);
  });
});

type Level = AttentionLevel | null;

const ROW_1: Level[] = [
  "your-taste",
  "confirm",
  "quick-look",
  "think-it-through",
  "confirm",
  "quick-look",
  "quick-look",
];

const DRAFT = { answerKind: "accepted-recommendation", answer: null };

/** A card as the round payload carries it, as far as these tests read it. */
function card(attentionLevel: Level, index: number, draft: unknown = null) {
  return {
    id: `d${index}`,
    key: `k${index}`,
    questionTitle: "What is it called?",
    questionBody: "The name the owner reads.",
    choices: [],
    recommendedChoice: null,
    recommendedAnswer: "Keep it.",
    state: "frontier",
    dependsOn: [],
    adrWorthy: false,
    consequences: null,
    giveUp: null,
    costNotStated: false,
    attentionLevel,
    levelReason: null,
    draft,
    explorationState: null,
    explorationSummary: null,
    recommendationChanged: false,
    recommendationChangeReason: null,
    levelChanged: false,
    choicesAddedByExploration: [],
    preparedAnswer: null,
    pushBackSuggestion: null,
    offeredDecisions: [],
  };
}

function cardsAt(levels: Level[]) {
  return levels.map((level, index) => card(level, index));
}

function renderCards(
  roundId: string,
  cards: ReturnType<typeof card>[],
  Panel: typeof RoundPanel = RoundPanel,
  renderMarkup: typeof renderToStaticMarkup = renderToStaticMarkup,
  session: Record<string, unknown> = {},
  exploration: Partial<typeof NOT_EXPLORING> = {},
): string {
  const round = {
    sessionId: "s1",
    round: { id: roundId, decisions: cards },
    state: "interviewing",
    turnStatus: "idle",
    runningTurnKind: null,
    openExplorationDecision: null,
    ...session,
  } as unknown as Parameters<typeof RoundPanel>[0]["round"];
  return renderMarkup(
    <Panel
      round={round}
      isLoading={false}
      hasRounds
      decisions={[]}
      lastSubmittedAt={null}
      activeTurn={null}
      staleReviewTurn={null}
      supersessionTurn={null}
      onRequestNextRound={() => {}}
      isRequesting={false}
      onSubmit={() => {}}
      isSubmitting={false}
      onOpenDecision={() => {}}
      exploration={{ ...NOT_EXPLORING, ...exploration }}
    />,
  );
}

/** The summary element's whole text, or null when there is no such element. */
function summaryText(markup: string): string | null {
  const match = /<(\w+)[^>]*data-testid="round-summary"[^>]*>(.*?)<\/\1>/.exec(
    markup,
  );
  return match ? match[2]!.replace(/<[^>]+>/g, "") : null;
}

describe("the round summary line", () => {
  it("row 7: counts the levels that need you, then the quick looks", () => {
    expect(summaryText(renderCards("r7", cardsAt(ROW_1)))).toBe(
      "4 need you: 1 Think it through, 2 Confirm, 1 Your taste · 3 Quick look",
    );
  });

  it("row 8: one card needs you", () => {
    expect(summaryText(renderCards("r8", cardsAt(["your-taste"])))).toBe(
      "1 needs you: 1 Your taste",
    );
  });

  it("row 9: quick looks alone", () => {
    const cards = cardsAt(["quick-look", "quick-look"]);
    expect(summaryText(renderCards("r9", cards))).toBe("2 Quick look");
  });

  it("row 10: no line for a round of cards with no level", () => {
    const markup = renderCards("r10", cardsAt([null, null]));
    expect(markup).not.toContain('data-testid="round-summary"');
  });

  it("row 11: an answered card still counts", () => {
    const cards = [
      card("confirm", 0, DRAFT),
      card(null, 1),
      card("quick-look", 2),
    ];
    expect(summaryText(renderCards("r11", cards))).toBe(
      "1 needs you: 1 Confirm · 1 Quick look",
    );
  });

  it("row 12: follows the cards from one render to the next", () => {
    renderCards("r12", cardsAt(ROW_1));
    const changed = cardsAt(["quick-look", ...ROW_1.slice(1)]);
    expect(summaryText(renderCards("r12", changed))).toBe(
      "3 need you: 1 Think it through, 2 Confirm · 4 Quick look",
    );
  });

  it("keeps the cards in payload order", () => {
    const cards = cardsAt(ROW_1);
    const markup = renderCards("r13", cards);
    const anchors = [...markup.matchAll(/ id="(round-card-[^"]*)"/g)].map(
      (match) => match[1],
    );
    expect(anchors).toEqual(cards.map(({ id }) => roundCardAnchorId(id)));
  });

  it("sits above the first card", () => {
    const markup = renderCards("placement", cardsAt(ROW_1));
    const marker = markup.indexOf('data-testid="nudge-marker"');
    const line = markup.indexOf('data-testid="round-summary"');
    const first = markup.indexOf(`id="${roundCardAnchorId("d0")}"`);
    expect(marker).toBeGreaterThanOrEqual(0);
    expect(line).toBeGreaterThan(marker);
    expect(first).toBeGreaterThan(line);
  });

  it("the level names are read from ATTENTION_LEVEL_NAMES", async () => {
    vi.resetModules();
    vi.doMock("@shared/attention-level", () => ({
      ATTENTION_LEVEL_NAMES: {
        "quick-look": "Glance",
        confirm: "Check it",
        "think-it-through": "Ponder",
        "your-taste": "Your pick",
      },
    }));
    try {
      const { renderToStaticMarkup: freshRender } =
        await import("react-dom/server");
      const { RoundPanel: FreshRoundPanel } =
        await import("@/components/workspace/round-panel");
      const cards = cardsAt([
        "quick-look",
        "confirm",
        "think-it-through",
        "your-taste",
      ]);
      expect(
        summaryText(renderCards("names", cards, FreshRoundPanel, freshRender)),
      ).toBe("3 need you: 1 Ponder, 1 Check it, 1 Your pick · 1 Glance");
    } finally {
      vi.doUnmock("@shared/attention-level");
      vi.resetModules();
    }
  });
});

describe("the round while a card is explored", () => {
  const TITLE = "Where does the data live?";
  const OPEN = { openExplorationDecision: { id: "d0", title: TITLE } };
  const working = (runningTurnKind: string | null) => ({
    turnStatus: "working",
    runningTurnKind,
    turnStartedAt: null,
  });
  const answered = [card(null, 0, DRAFT), card(null, 1, DRAFT)];
  const halfAnswered = [card(null, 0), card(null, 1, DRAFT)];

  const show = (
    cards: ReturnType<typeof card>[],
    session: Record<string, unknown> = {},
    exploration: Partial<typeof NOT_EXPLORING> = {},
  ) =>
    renderCards(
      "r",
      cards,
      RoundPanel,
      renderToStaticMarkup,
      session,
      exploration,
    );

  const cardCount = (markup: string) =>
    markup.split('data-testid="round-card"').length - 1;
  const hasWorkingPanel = (markup: string) =>
    markup.includes('data-testid="turn-working"');
  /** Whether the submit button is disabled, and the reason beside it. */
  function submit(markup: string) {
    const button = /<button([^>]*)>Submit round<\/button>/.exec(markup)!;
    const reason = /data-testid="submit-blocked"[^>]*>(.*?)<\/p>/.exec(markup);
    const describedBy = /aria-describedby="([^"]*)"/.exec(button[1]!)?.[1];
    if (reason) expect(markup).toContain(`id="${describedBy}"`);
    else expect(describedBy).toBeUndefined();
    return {
      disabled: / disabled=/.test(button[1]!),
      reason: reason ? reason[1]!.replace(/&quot;/g, '"') : null,
    };
  }
  const FINISH = `Finish exploring "${TITLE}" to submit.`;
  const OPENING = "The interviewer is opening an exploration.";

  it.each([
    ["explore-decision", null],
    ["explore-summary", null],
    [null, "start"],
    [null, "send"],
    [null, "retry"],
    [null, "finish"],
  ] as const)(
    "P1: keeps the cards while working on %s with a %s request",
    (kind, requestKind) => {
      const markup = show(
        halfAnswered,
        { ...working(kind), ...OPEN },
        { requestKind },
      );
      expect(cardCount(markup)).toBe(2);
      expect(hasWorkingPanel(markup)).toBe(false);
      expect(markup).toContain('data-testid="steering-move"');
    },
  );

  it.each([
    ["propose-round", null, {}],
    ["propose-round", null, OPEN],
    ["propose-round", "send", OPEN],
    ["review-stale", null, OPEN],
    [null, null, {}],
    [null, null, OPEN],
  ] as const)(
    "P2: shows the working panel while working on %s with a %s request",
    (kind, requestKind, open) => {
      const markup = show(
        answered,
        { ...working(kind), ...open },
        { requestKind },
      );
      expect(hasWorkingPanel(markup)).toBe(true);
      expect(cardCount(markup)).toBe(0);
    },
  );

  it("P3: an open exploration holds a complete round, and says which", () => {
    expect(submit(show(answered, OPEN))).toEqual({
      disabled: true,
      reason: FINISH,
    });
  });

  it("P4: the reason shows with a card unanswered too", () => {
    expect(submit(show(halfAnswered, OPEN))).toEqual({
      disabled: true,
      reason: FINISH,
    });
  });

  it("P3: stands while the open exploration's own turn runs", () => {
    for (const kind of ["explore-decision", "explore-summary"]) {
      expect(submit(show(answered, { ...working(kind), ...OPEN }))).toEqual({
        disabled: true,
        reason: FINISH,
      });
    }
  });

  it("P5: a first opening holds the round, from another tab or this one", () => {
    const blocked = { disabled: true, reason: OPENING };
    expect(submit(show(answered, working("explore-decision")))).toEqual(
      blocked,
    );
    expect(submit(show(answered, {}, { requestKind: "start" }))).toEqual(
      blocked,
    );
    expect(submit(show(halfAnswered, {}, { requestKind: "start" }))).toEqual(
      blocked,
    );
  });

  it("P6: an exploration that is just ending holds the round without a reason", () => {
    const silent = { disabled: true, reason: null };
    expect(submit(show(answered, working("explore-summary")))).toEqual(silent);
    expect(submit(show(answered, {}, { requestKind: "finish" }))).toEqual(
      silent,
    );
  });

  it("P7: submits as ever with nothing explored", () => {
    expect(submit(show(answered))).toEqual({ disabled: false, reason: null });
    expect(submit(show(halfAnswered))).toEqual({
      disabled: true,
      reason: null,
    });
  });

  it("gives each card its own exploration", () => {
    const cards = [
      { ...card(null, 0), explorationState: "open" },
      { ...card(null, 1) },
    ] as ReturnType<typeof card>[];
    const markers = (markup: string) =>
      markup.split('data-testid="exploration-open"').length - 1;

    const closed = show(cards, OPEN);
    expect(markers(closed)).toBe(1);
    expect(closed.indexOf('data-testid="exploration-open"')).toBeLessThan(
      closed.indexOf(`id="${roundCardAnchorId("d1")}"`),
    );
    expect(closed).toContain('data-testid="explore-reason"');

    expect(markers(show(cards, OPEN, { panelDecisionId: "d0" }))).toBe(0);
    expect(markers(show(cards, OPEN, { panelDecisionId: "d1" }))).toBe(1);
  });

  /** For each `Explore` button of the round, whether it is disabled. */
  const exploreButtons = (markup: string) =>
    [...markup.matchAll(/<button[^>]*data-testid="explore"[^>]*>/g)].map(
      ([tag]) => / disabled=/.test(tag),
    );

  it("C5: this tab's pending request disables Explore before the round says a turn works", () => {
    const cards = cardsAt([null, null]);
    expect(exploreButtons(show(cards))).toEqual([false, false]);
    for (const requestKind of ["start", "send", "retry", "finish"] as const) {
      expect(exploreButtons(show(cards, {}, { requestKind }))).toEqual([
        true,
        true,
      ]);
    }
  });

  it("Read the conversation waits for a turn and for this tab's request, not for another exploration", () => {
    const cards = [
      { ...card(null, 0), explorationState: "done" },
      card(null, 1),
    ] as ReturnType<typeof card>[];
    const readDisabled = (markup: string) =>
      / disabled=/.test(
        /<button[^>]*data-testid="read-conversation"[^>]*>/.exec(markup)![0],
      );
    const elsewhere = {
      openExplorationDecision: { id: "d1", title: "How blunt?" },
    };
    expect(readDisabled(show(cards))).toBe(false);
    expect(readDisabled(show(cards, elsewhere))).toBe(false);
    expect(readDisabled(show(cards, working("explore-decision")))).toBe(true);
    for (const requestKind of ["start", "send", "retry", "finish"] as const) {
      expect(readDisabled(show(cards, {}, { requestKind }))).toBe(true);
    }
  });

  it("C3: an answered card has no Explore, even unfolded", () => {
    // The only card of a round never folds, so the row Explore sits in shows.
    const unanswered = show([card(null, 0)]);
    const alone = show([card(null, 0, DRAFT)]);
    expect(exploreButtons(unanswered)).toEqual([false]);
    expect(alone).toContain("Write my own");
    expect(exploreButtons(alone)).toEqual([]);
  });

  it("each card asks for its own exploration", async () => {
    type CardProps = ComponentProps<typeof RoundCard>;
    const rendered: CardProps[] = [];
    vi.resetModules();
    vi.doMock("@/components/workspace/round-card", () => ({
      RoundCard: (props: CardProps) => {
        rendered.push(props);
        return null;
      },
    }));
    try {
      const { renderToStaticMarkup: freshRender } =
        await import("react-dom/server");
      const { RoundPanel: FreshRoundPanel } =
        await import("@/components/workspace/round-panel");
      const onOpen = vi.fn();
      const onFinish = vi.fn();
      renderCards(
        "own",
        cardsAt([null, null]),
        FreshRoundPanel,
        freshRender,
        {},
        {
          onOpen,
          onFinish,
        },
      );
      const [first, second] = rendered;
      first!.onOpenExploration("start");
      second!.onOpenExploration("continue");
      expect(onOpen.mock.calls).toEqual([
        ["d0", "start"],
        ["d1", "continue"],
      ]);
      expect(onFinish).not.toHaveBeenCalled();
      second!.onFinishExploration();
      expect(onFinish.mock.calls).toEqual([["d1"]]);
    } finally {
      vi.doUnmock("@/components/workspace/round-card");
      vi.resetModules();
    }
  });
});
