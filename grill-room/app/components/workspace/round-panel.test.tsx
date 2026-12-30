import type { AttentionLevel } from "@shared/attention-level";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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
  const original = await importOriginal<typeof import("@agent-native/core/client/i18n")>();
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

const NO_ROUND = {
  sessionId: "s1",
  round: null,
  state: "interviewing",
  turnStatus: "idle",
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
): string {
  const round = {
    sessionId: "s1",
    round: { id: roundId, decisions: cards },
    state: "interviewing",
    turnStatus: "idle",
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
        summaryText(
          renderCards("names", cards, FreshRoundPanel, freshRender),
        ),
      ).toBe("3 need you: 1 Ponder, 1 Check it, 1 Your pick · 1 Glance");
    } finally {
      vi.doUnmock("@shared/attention-level");
      vi.resetModules();
    }
  });
});
