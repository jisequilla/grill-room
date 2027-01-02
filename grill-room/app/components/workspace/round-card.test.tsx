import { ATTENTION_LEVEL_NAMES } from "@shared/attention-level";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RoundCard } from "@/components/workspace/round-card";
import type { RoundCard as RoundCardData } from "@/lib/decisions";
import {
  isExplorationBusy,
  type CardExploration,
  type OpenHow,
} from "@/lib/exploration";

const EXPLORE: CardExploration = {
  show: "button",
  again: false,
  disabled: false,
  finishFirst: null,
};

const { mutate, saving, clicks, variants, classes } = vi.hoisted(() => ({
  mutate: vi.fn(),
  saving: { isPending: false },
  clicks: {} as Record<string, () => void>,
  variants: {} as Record<string, string | null | undefined>,
  classes: {} as Record<string, string>,
}));

vi.mock("@agent-native/core/client/hooks", () => ({
  useActionMutation: () => ({ mutate, isPending: saving.isPending }),
  actionErrorMessage: () => null,
}));

// Every `section.key` resolves against the app's real English strings, so the
// markup carries the copy the owner reads.
vi.mock("@agent-native/core/client/i18n", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@agent-native/core/client/i18n")>();
  const { default: catalog } = await import("@/i18n/en-US");
  return {
    ...original,
    useT: () => {
      const frameworkT = original.useT();
      return ((key: string, ...rest: unknown[]) => {
        const value = key
          .split(".")
          .reduce<unknown>(
            (node, part) =>
              typeof node === "object" && node !== null
                ? (node as Record<string, unknown>)[part]
                : undefined,
            catalog,
          );
        return typeof value === "string"
          ? value.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
              String((rest[0] as Record<string, unknown>)[name]),
            )
          : (frameworkT as (...args: unknown[]) => string)(key, ...rest);
      }) as typeof frameworkT;
    },
  };
});

// Each Button with a test id records its handler, its variant and the classes
// the real `buttonVariants` resolves for it, then renders a plain button.
vi.mock("@/components/ui/button", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/components/ui/button")>();
  return {
    ...original,
    Button: ({
      onClick,
      variant,
      size: _size,
      className,
      children,
      ...rest
    }: {
      onClick?: () => void;
      variant?: string | null;
      size?: string | null;
      className?: string;
      children?: ReactNode;
      [prop: string]: unknown;
    }) => {
      const testId = rest["data-testid"];
      if (typeof testId === "string") {
        if (onClick) clicks[testId] = onClick;
        variants[testId] = variant;
        classes[testId] = original.buttonVariants({
          variant: variant as never,
          className,
        });
      }
      return (
        <button className={className} {...rest}>
          {children}
        </button>
      );
    },
  };
});

const BASE: RoundCardData = {
  id: "d-name",
  key: "name",
  questionTitle: "What is it called?",
  questionBody: "The name the owner reads.",
  choices: [],
  recommendedChoice: null,
  recommendedChoiceLabel: null,
  recommendedAnswer: "Keep it on one page.",
  dependsOn: [],
  introducedBy: "interviewer",
  repo: null,
  state: "frontier",
  answer: null,
  supersession: null,
  deferralReason: null,
  restatementText: null,
  restatementNotes: null,
  restatementReason: null,
  replacedBy: null,
  settledBy: null,
  adrWorthy: false,
  consequences: null,
  giveUp: null,
  costNotStated: false,
  attentionLevel: null,
  levelReason: null,
  dispositionTarget: null,
  settledAt: null,
  reopenedAt: null,
  withdrawnAt: null,
  awaitingPlacementSince: null,
  createdAt: "2026-12-05T00:00:00.000Z",
  sortOrder: 0,
  draft: null,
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

const TWO_CHOICES: RoundCardData["choices"] = [
  { label: "Grill Room", rationale: "Says what it does." },
  { label: "Hot Seat", rationale: "Shorter." },
];

const OWN_ANSWER = {
  answerKind: "own-answer",
  answer: "Something else",
} as RoundCardData["draft"];

const ROW_1 = {
  attentionLevel: "quick-look",
  levelReason: "Close, but cheap to change later.",
} as const;
const ROW_4 = {
  attentionLevel: "your-taste",
  levelReason: "Pure taste, and cheap to change.",
} as const;
const ROW_7_GIVE_UP = "Old exports vanish after 30 days.";
const ROW_14 = {
  ...ROW_4,
  choices: TWO_CHOICES,
  recommendedChoice: 0,
} as const;

function render(
  overrides: Partial<RoundCardData> = {},
  props: {
    foldable?: boolean;
    expanded?: boolean;
    disabled?: boolean;
    exploration?: CardExploration;
    explorationBusy?: boolean;
    onOpenExploration?: (how: OpenHow) => void;
    onFinishExploration?: () => void;
  } = {},
  Component: typeof RoundCard = RoundCard,
  renderMarkup: typeof renderToStaticMarkup = renderToStaticMarkup,
): string {
  for (const map of [clicks, variants, classes]) {
    for (const key of Object.keys(map)) delete map[key];
  }
  return renderMarkup(
    <Component
      card={{ ...BASE, ...overrides }}
      index={0}
      disabled={props.disabled ?? false}
      foldable={props.foldable ?? false}
      expanded={props.expanded ?? true}
      onExpandedChange={() => {}}
      exploration={props.exploration ?? EXPLORE}
      explorationBusy={props.explorationBusy ?? false}
      onOpenExploration={props.onOpenExploration ?? (() => {})}
      onFinishExploration={props.onFinishExploration ?? (() => {})}
    />,
  ).replace(/&#x27;/g, "'");
}

/** Where the opening tag of the element carrying the test id starts. */
function openingIndex(markup: string, testId: string): number {
  const at = markup.indexOf(`data-testid="${testId}"`);
  if (at < 0) throw new Error(`no element with data-testid="${testId}"`);
  return markup.lastIndexOf("<", at);
}

/** The opening tag of the element carrying the test id. */
function openingTag(markup: string, testId: string): string {
  const start = openingIndex(markup, testId);
  return markup.slice(start, markup.indexOf(">", start) + 1);
}

/** The element's whole markup, its own tag counted to its matching close. */
function outerMarkup(markup: string, testId: string): string {
  const start = openingIndex(markup, testId);
  const tag = /^<(\w+)/.exec(markup.slice(start))![1]!;
  const tokens = new RegExp(`<${tag}[\\s>]|</${tag}>`, "g");
  tokens.lastIndex = start;
  let depth = 0;
  for (let match = tokens.exec(markup); match; match = tokens.exec(markup)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return markup.slice(start, match.index + match[0].length);
  }
  throw new Error(`unclosed element with data-testid="${testId}"`);
}

/** The element's text, nested elements included. */
function text(markup: string, testId: string): string {
  const outer = outerMarkup(markup, testId);
  return outer
    .slice(outer.indexOf(">") + 1)
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&");
}

function attribute(markup: string, testId: string, name: string): string {
  const match = new RegExp(`${name}="([^"]*)"`).exec(
    openingTag(markup, testId),
  );
  if (!match) throw new Error(`no ${name} on data-testid="${testId}"`);
  return match[1]!;
}

/**
 * The div depth at `to`, starting at `startDepth` at `from`: one more for each
 * `<div` opened, one less for each `</div>` closed.
 */
function divDepth(
  markup: string,
  from: number,
  to: number,
  startDepth: number,
): number {
  const between = markup.slice(from, to);
  return (
    startDepth +
    (between.match(/<div[\s>]/g) ?? []).length -
    (between.match(/<\/div>/g) ?? []).length
  );
}

/** The depth inside the recommendation block at the element's opening tag. */
function depthInRecommendationBlock(markup: string, testId: string): number {
  const blockStart = openingIndex(markup, "recommendation-block");
  const afterBlockTag = markup.indexOf(">", blockStart) + 1;
  return divDepth(markup, afterBlockTag, openingIndex(markup, testId), 1);
}

function classesOf(tag: string): string[] {
  return (/class="([^"]*)"/.exec(tag)?.[1] ?? "").split(/\s+/);
}

describe("the attention level in the header", () => {
  it("row 1: shows the level and its reason inside the header, stamp first", () => {
    const html = render(ROW_1);
    expect(text(html, "attention-level")).toBe("Quick look");
    expect(attribute(html, "attention-level", "data-level")).toBe("quick-look");
    expect(text(html, "level-reason")).toBe(
      "Close, but cheap to change later.",
    );
    const headerStart = html.indexOf("<header");
    const headerEnd = html.indexOf("</header>");
    const stamp = openingIndex(html, "attention-level");
    const reason = openingIndex(html, "level-reason");
    expect(stamp).toBeGreaterThan(headerStart);
    expect(reason).toBeLessThan(headerEnd);
    expect(stamp).toBeLessThan(reason);
  });

  it("row 2: looks the name up per level (Confirm)", () => {
    const html = render({
      attentionLevel: "confirm",
      levelReason: "High stakes, clear answer.",
    });
    expect(text(html, "attention-level")).toBe("Confirm");
    expect(attribute(html, "attention-level", "data-level")).toBe("confirm");
    expect(text(html, "level-reason")).toBe("High stakes, clear answer.");
  });

  it("row 3: Think it through", () => {
    const html = render({
      attentionLevel: "think-it-through",
      levelReason: "Costly for you if wrong, and a close call.",
    });
    expect(text(html, "attention-level")).toBe("Think it through");
    expect(attribute(html, "attention-level", "data-level")).toBe(
      "think-it-through",
    );
    expect(text(html, "level-reason")).toBe(
      "Costly for you if wrong, and a close call.",
    );
  });

  it("row 4: Your taste", () => {
    const html = render(ROW_4);
    expect(text(html, "attention-level")).toBe("Your taste");
    expect(attribute(html, "attention-level", "data-level")).toBe("your-taste");
    expect(text(html, "level-reason")).toBe("Pure taste, and cheap to change.");
  });

  it("row 5: a card with no level shows neither the level nor a reason", () => {
    const html = render();
    expect(html).not.toContain('data-testid="attention-level-row');
    expect(html).not.toContain('data-testid="attention-level"');
    expect(html).not.toContain('data-testid="level-reason"');
  });

  it("row 5a: a level without a reason shows the level alone", () => {
    const html = render({ attentionLevel: "confirm", levelReason: null });
    expect(text(html, "attention-level")).toBe("Confirm");
    expect(html).not.toContain('data-testid="level-reason"');
    expect(html).not.toContain("null");
  });

  it("row 6: a folded card still shows the level row, outside the fold toggle", () => {
    const html = render(
      {
        ...ROW_1,
        draft: { answerKind: "accepted-recommendation", answer: null },
      },
      { foldable: true, expanded: false },
    );
    expect(attribute(html, "round-card", "data-folded")).toBe("true");
    expect(text(html, "attention-level")).toBe("Quick look");
    expect(text(html, "level-reason")).toBe(
      "Close, but cheap to change later.",
    );

    const row = openingIndex(html, "attention-level-row");
    const before = html.slice(0, row);
    const opened = (before.match(/<button[\s>]/g) ?? []).length;
    const closed = (before.match(/<\/button>/g) ?? []).length;
    expect(opened).toBe(closed);

    const headerStart = html.indexOf("<header");
    const afterHeaderTag = html.indexOf(">", headerStart) + 1;
    expect(divDepth(html, afterHeaderTag, row, 0)).toBe(0);
    expect(openingIndex(html, "card-header-row")).toBeGreaterThan(headerStart);
    expect(openingIndex(html, "card-header-row")).toBeLessThan(row);
    expect(row).toBeLessThan(html.indexOf("</header>"));

    const headerRow = openingIndex(html, "card-header-row");
    const toggle = html.indexOf("<button", headerRow);
    expect(toggle).toBeGreaterThan(headerRow);
    expect(html.indexOf("</button>", toggle)).toBeLessThan(row);
    expect(html.slice(toggle, html.indexOf(">", toggle) + 1)).toContain(
      'aria-expanded="false"',
    );
  });
});

describe("the header row keeps what the header held", () => {
  it("numbers the card from 01", () => {
    const html = render({ ...ROW_1 });
    const headerRow = outerMarkup(html, "card-header-row");
    expect(/<span[^>]*>([^<]*)<\/span>/.exec(headerRow)?.[1]).toBe("01");
  });

  it("a card that cannot fold has no toggle button in its header", () => {
    const html = render({ ...ROW_1 });
    expect(outerMarkup(html, "card-header-row")).not.toContain("<button");
  });

  it("an unfolded foldable card announces its toggle as expanded", () => {
    const html = render(
      {
        ...ROW_1,
        draft: { answerKind: "accepted-recommendation", answer: null },
      },
      { foldable: true, expanded: true },
    );
    const headerRow = outerMarkup(html, "card-header-row");
    const toggle = headerRow.indexOf("<button");
    expect(toggle).toBeGreaterThan(0);
    expect(
      headerRow.slice(toggle, headerRow.indexOf(">", toggle) + 1),
    ).toContain('aria-expanded="true"');
  });

  it("the folded header's toggle unfolds the card", () => {
    const onExpandedChange = vi.fn();
    let tree: ReactNode = null;
    // Calling RoundCard inside a host render lends it the host's hooks, so
    // the element tree it returns can be searched for the toggle's handler.
    function Host() {
      tree = (
        RoundCard as (props: Parameters<typeof RoundCard>[0]) => ReactNode
      )({
        card: {
          ...BASE,
          ...ROW_1,
          draft: { answerKind: "accepted-recommendation", answer: null },
        },
        index: 0,
        disabled: false,
        foldable: true,
        expanded: false,
        onExpandedChange,
        exploration: EXPLORE,
        explorationBusy: false,
        onOpenExploration: () => {},
        onFinishExploration: () => {},
      });
      return null;
    }
    renderToStaticMarkup(<Host />);

    function findToggle(node: ReactNode): (() => void) | null {
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findToggle(child);
          if (found) return found;
        }
        return null;
      }
      if (!isValidElement(node)) return null;
      const props = (node as ReactElement<Record<string, unknown>>).props;
      if (typeof props.onToggle === "function") {
        return props.onToggle as () => void;
      }
      return findToggle(props.children as ReactNode);
    }

    const onToggle = findToggle(tree);
    expect(onToggle).not.toBeNull();
    onToggle!();
    expect(onExpandedChange).toHaveBeenCalledTimes(1);
    expect(onExpandedChange).toHaveBeenCalledWith(true);
  });
});

describe("the give-up row and the cost-not-stated marker", () => {
  it("row 7: the give-up row sits inside the block, under the reasoning", () => {
    const html = render({
      attentionLevel: "confirm",
      levelReason: "High stakes, clear answer.",
      giveUp: ROW_7_GIVE_UP,
    });
    expect(text(html, "give-up-label")).toBe("What it gives up");
    expect(text(html, "give-up-text")).toBe(ROW_7_GIVE_UP);

    const row = html.indexOf('data-testid="give-up-row"');
    expect(row).toBeGreaterThan(
      html.indexOf('data-testid="recommendation-block"'),
    );
    expect(row).toBeGreaterThan(html.indexOf("Keep it on one page."));
    expect(row).toBeLessThan(html.indexOf('data-testid="steering-move"'));
    expect(
      depthInRecommendationBlock(html, "give-up-row"),
    ).toBeGreaterThanOrEqual(1);
  });

  it("row 7a: the line is shown as the interviewer wrote it", () => {
    const line = "Gives up nothing: it beats every alternative on every count.";
    const html = render({ giveUp: line });
    expect(text(html, "give-up-text")).toBe(line);
  });

  it("row 8: the row does not depend on a level", () => {
    const html = render({ giveUp: ROW_7_GIVE_UP, attentionLevel: null });
    expect(html).toContain('data-testid="give-up-row"');
  });

  it("row 9: no row on a card without a recommendation", () => {
    const html = render({ giveUp: ROW_7_GIVE_UP, recommendedAnswer: "" });
    expect(html).not.toContain('data-testid="give-up-row"');
    expect(html).not.toContain('data-testid="cost-not-stated"');
    expect(html).toContain("No recommendation");
  });

  it("row 10: nothing invented for an old card", () => {
    const html = render();
    expect(html).not.toContain('data-testid="give-up-row"');
    expect(html).not.toContain('data-testid="cost-not-stated"');
  });

  it("row 11: the marker sits inside the block, with both strings", () => {
    const html = render({ giveUp: null, costNotStated: true });
    const marker = text(html, "cost-not-stated");
    expect(marker).toContain("Cost not stated");
    expect(marker).toContain(
      "The interviewer did not say what this recommendation gives up.",
    );
    expect(html).not.toContain('data-testid="give-up-row"');
    expect(
      depthInRecommendationBlock(html, "cost-not-stated"),
    ).toBeGreaterThanOrEqual(1);
  });

  it("row 12: the marker replaces the row, whatever giveUp holds", () => {
    const html = render({ giveUp: "Speed.", costNotStated: true });
    expect(html).toContain('data-testid="cost-not-stated"');
    expect(html).not.toContain('data-testid="give-up-row"');
  });

  it("row 13: no marker on a card without a recommendation", () => {
    const html = render({ costNotStated: true, recommendedAnswer: "" });
    expect(html).not.toContain('data-testid="cost-not-stated"');
  });

  it("row 20: the answered block stays one line, with no give-up row", () => {
    const html = render({ giveUp: ROW_7_GIVE_UP, draft: OWN_ANSWER });
    expect(html).toContain('data-testid="recommendation-block"');
    expect(html).not.toContain('data-testid="give-up-row"');
    expect(html).not.toContain('data-testid="cost-not-stated"');
  });

  it("row 20a: the marker shows only while unanswered", () => {
    const html = render({
      giveUp: null,
      costNotStated: true,
      draft: OWN_ANSWER,
    });
    expect(html).not.toContain('data-testid="cost-not-stated"');
  });
});

describe("a Your taste card shows its recommendation as a lean", () => {
  it("row 14: lean wording and look, unanswered", () => {
    const html = render(ROW_14);
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("true");
    expect(text(html, "recommendation-label")).toBe("The interviewer's lean");
    expect(text(html, "accept-recommendation")).toBe("Take the lean");
    expect(text(html, "recommended-badge")).toBe("Lean");
    expect(attribute(html, "recommended-badge", "data-lean")).toBe("true");

    const firstChip = openingIndex(html, "choice-chip");
    const badge = openingIndex(html, "recommended-badge");
    expect(badge).toBeGreaterThan(firstChip);
    expect(badge).toBeLessThan(html.indexOf("</button>", firstChip));
    expect(openingTag(html, "choice-chip")).toContain(
      'data-recommended="true"',
    );

    expect(variants["accept-recommendation"]).toBeDefined();
    expect(variants["accept-recommendation"]).not.toBe("default");
    expect(
      classes["accept-recommendation"]!.split(/\s+/).filter((name) =>
        name.includes("primary"),
      ),
    ).toEqual([]);
    expect(classesOf(openingTag(html, "accept-recommendation"))).toEqual(
      expect.arrayContaining(["border", "border-border", "bg-transparent"]),
    );
  });

  it("row 14a: the lean does not wear the Ember recommendation look", () => {
    const html = render(ROW_14);
    expect(
      classesOf(openingTag(html, "recommended-badge")).filter((name) =>
        name.includes("primary"),
      ),
    ).toEqual([]);
    expect(
      classesOf(openingTag(html, "choice-chip")).filter((name) =>
        name.includes("primary"),
      ),
    ).toEqual([]);
    expect(classesOf(openingTag(html, "choice-chip"))).toEqual(
      expect.arrayContaining(["border-dashed", "border-foreground/40"]),
    );
    expect(classesOf(openingTag(html, "recommended-badge"))).toEqual(
      expect.arrayContaining([
        "uppercase",
        "border-dashed",
        "border-foreground/30",
        "font-mono",
      ]),
    );
  });

  it("row 14b: the lean depends on the level and a recommendation, not a marked choice", () => {
    const html = render({
      ...ROW_4,
      choices: [],
      recommendedChoice: null,
      recommendedAnswer: "Keep it on one page.",
    });
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("true");
    expect(text(html, "recommendation-label")).toBe("The interviewer's lean");
    expect(text(html, "accept-recommendation")).toBe("Take the lean");
  });

  it("row 15: lean wording, answered", () => {
    const html = render({
      ...ROW_14,
      draft: { answerKind: "own-answer", answer: "Hot Seat" },
    });
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("true");
    expect(text(html, "recommendation-label")).toBe("The interviewer's lean");
    expect(text(html, "accept-recommendation")).toBe("Take the lean instead");
    expect(text(html, "recommended-badge")).toBe("Lean");
    expect(attribute(html, "recommended-badge", "data-lean")).toBe("true");
  });

  it("row 17: only a Your taste card leans", () => {
    const html = render({
      ...ROW_14,
      attentionLevel: "confirm",
      levelReason: "High stakes, clear answer.",
    });
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("false");
    expect(text(html, "recommendation-label")).toBe("Recommended");
    expect(text(html, "accept-recommendation")).toBe("Accept");
    expect(variants["accept-recommendation"]).toBeUndefined();
    expect(text(html, "recommended-badge")).toBe("Recommended");
    expect(attribute(html, "recommended-badge", "data-lean")).toBe("false");
  });

  it("row 18: an old card reads as today", () => {
    const html = render({ choices: TWO_CHOICES, recommendedChoice: 0 });
    expect(text(html, "recommendation-label")).toBe("Recommended");
    expect(text(html, "accept-recommendation")).toBe("Accept");
    expect(text(html, "recommended-badge")).toBe("Recommended");
    expect(attribute(html, "recommended-badge", "data-lean")).toBe("false");
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("false");
    expect(classesOf(openingTag(html, "choice-chip"))).toContain(
      "border-primary/50",
    );
    expect(classesOf(openingTag(html, "recommended-badge"))).toEqual(
      expect.arrayContaining(["bg-primary/10", "uppercase", "shrink-0"]),
    );
  });

  it("row 18a: an old answered card reads as today", () => {
    const html = render({ draft: OWN_ANSWER });
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("false");
    expect(text(html, "recommendation-label")).toBe("Recommended");
    expect(text(html, "accept-recommendation")).toBe("Accept instead");
  });

  it("row 19: no lean without a recommendation", () => {
    const html = render({ ...ROW_4, recommendedAnswer: "" });
    expect(text(html, "recommendation-label")).toBe("Recommended");
    expect(html).toContain("No recommendation");
    expect(html).not.toContain('data-testid="accept-recommendation"');
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("false");
  });

  it("row 19b: the badge is a lean only when the card has a recommendation", () => {
    const html = render({
      ...ROW_4,
      recommendedAnswer: "",
      choices: TWO_CHOICES,
      recommendedChoice: 0,
    });
    expect(text(html, "recommended-badge")).toBe("Recommended");
    expect(attribute(html, "recommended-badge", "data-lean")).toBe("false");
  });

  it("row 19a: no lean without a recommendation, answered", () => {
    const html = render({ ...ROW_4, recommendedAnswer: "", draft: OWN_ANSWER });
    expect(attribute(html, "recommendation-block", "data-lean")).toBe("false");
    expect(text(html, "recommendation-label")).toBe("Recommended");
    expect(html).not.toContain('data-testid="accept-recommendation"');
  });

  it("taking the lean instead, once answered, saves an accepted recommendation", () => {
    render({
      ...ROW_14,
      draft: { answerKind: "own-answer", answer: "Hot Seat" },
    });
    mutate.mockClear();
    clicks["accept-recommendation"]!();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith({
      decisionId: "d-name",
      answerKind: "accepted-recommendation",
    });
  });

  it("an answered card with no recommendation says so on its one line", () => {
    const html = render({ recommendedAnswer: null, draft: OWN_ANSWER });
    expect(text(html, "recommendation-block")).toContain("No recommendation");
  });

  it("taking the lean saves an accepted recommendation", () => {
    render(ROW_14);
    mutate.mockClear();
    clicks["accept-recommendation"]!();
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith({
      decisionId: "d-name",
      answerKind: "accepted-recommendation",
    });
  });
});

describe("the card's exploration", () => {
  const TITLE = "Where does the data live?";
  const isDisabled = (html: string, testId: string) =>
    / disabled(=|[\s>])/.test(openingTag(html, testId));
  const nothingShown = (html: string) =>
    ["explore", "explore-reason", "exploration-open"].every(
      (testId) => !html.includes(`data-testid="${testId}"`),
    );

  it("C1, C3: shows nothing", () => {
    expect(nothingShown(render({}, { exploration: { show: "nothing" } }))).toBe(
      true,
    );
  });

  it.each([
    ["unanswered", {}, { foldable: true }],
    ["answered", { draft: OWN_ANSWER }, { foldable: true, expanded: true }],
    ["folded", { draft: OWN_ANSWER }, { foldable: true, expanded: false }],
  ])(
    "C2: an %s card shows the marker with both buttons",
    (_name, card, props) => {
      const html = render(card, {
        ...props,
        exploration: { show: "marker", finishDisabled: false },
      });
      expect(attribute(html, "round-card", "data-folded")).toBe(
        String(props.foldable && "expanded" in props && !props.expanded),
      );
      expect(text(html, "exploration-open")).toBe(
        "Exploration openContinueDone exploring",
      );
      expect(text(html, "explore-continue")).toBe("Continue");
      expect(text(html, "explore-finish")).toBe("Done exploring");
      expect(isDisabled(html, "explore-continue")).toBe(false);
      expect(isDisabled(html, "explore-finish")).toBe(false);
      expect(html).not.toContain('data-testid="explore"');
    },
  );

  it("C2: while a turn works, Done exploring is disabled and Continue is not", () => {
    const html = render(
      {},
      { exploration: { show: "marker", finishDisabled: true } },
    );
    expect(isDisabled(html, "explore-finish")).toBe(true);
    expect(isDisabled(html, "explore-continue")).toBe(false);
  });

  it.each([
    [false, "Explore"],
    [true, "Explore again"],
  ])(
    "C4: disabled with a reason tied to the button (again: %s)",
    (again, label) => {
      const html = render(
        {},
        {
          exploration: {
            ...EXPLORE,
            again,
            disabled: true,
            finishFirst: TITLE,
          },
        },
      );
      expect(text(html, "explore")).toBe(label);
      expect(isDisabled(html, "explore")).toBe(true);
      expect(text(html, "explore-reason").replace(/&quot;/g, '"')).toBe(
        `Finish exploring "${TITLE}" first.`,
      );
      const reasonId = attribute(html, "explore-reason", "id");
      expect(reasonId).toContain(BASE.id);
      expect(attribute(html, "explore", "aria-describedby")).toBe(reasonId);
    },
  );

  it("C4: two cards of one page have a reason each", () => {
    const [first, second] = ["d-name", "d-tone"].map((id) =>
      attribute(
        render(
          { id },
          { exploration: { ...EXPLORE, disabled: true, finishFirst: TITLE } },
        ),
        "explore-reason",
        "id",
      ),
    );
    expect(first).not.toBe(second);
  });

  it.each([
    [false, "Explore"],
    [true, "Explore again"],
  ])("C5: disabled with no text (again: %s)", (again, label) => {
    const html = render(
      {},
      { exploration: { ...EXPLORE, again, disabled: true } },
    );
    expect(text(html, "explore")).toBe(label);
    expect(isDisabled(html, "explore")).toBe(true);
    expect(openingTag(html, "explore")).not.toContain("aria-describedby");
    expect(html).not.toContain('data-testid="explore-reason"');
  });

  it.each([
    [false, "Explore"],
    [true, "Explore again"],
  ])(
    "C6: enabled, right after Write my own and in its style (again: %s)",
    (again, label) => {
      const html = render(
        { choices: TWO_CHOICES },
        { exploration: { ...EXPLORE, again } },
      );
      expect(text(html, "explore")).toBe(label);
      expect(isDisabled(html, "explore")).toBe(false);
      expect(html).not.toContain('data-testid="explore-reason"');

      const start = openingIndex(html, "explore");
      const writeOwn = html.lastIndexOf("<button", start - 1);
      const before = html.slice(writeOwn, start);
      expect(before.replace(/<[^>]+>/g, "")).toBe("Write my own");
      expect(before.endsWith("</button>")).toBe(true);
      expect(variants.explore).toBe("outline");
      expect(classesOf(openingTag(html, "explore"))).toEqual(
        classesOf(before.slice(0, before.indexOf(">") + 1)),
      );
    },
  );

  it("a round being submitted disables the button too", () => {
    expect(isDisabled(render({}, { disabled: true }), "explore")).toBe(true);
  });

  it("each button asks for its own thing", () => {
    const onOpenExploration = vi.fn();
    const onFinishExploration = vi.fn();
    render({}, { onOpenExploration, onFinishExploration });
    clicks.explore!();
    expect(onOpenExploration.mock.calls).toEqual([["start"]]);

    render(
      {},
      {
        exploration: { show: "marker", finishDisabled: false },
        onOpenExploration,
        onFinishExploration,
      },
    );
    clicks["explore-continue"]!();
    expect(onOpenExploration.mock.calls).toEqual([["start"], ["continue"]]);
    expect(onFinishExploration).not.toHaveBeenCalled();
    clicks["explore-finish"]!();
    expect(onFinishExploration).toHaveBeenCalledTimes(1);
  });
});

const STORAGE: Partial<RoundCardData> = {
  choices: [
    { label: "SQLite file", rationale: "No server to run." },
    { label: "Postgres", rationale: "Many writers." },
    { label: "A JSON file", rationale: "Simplest." },
  ],
  recommendedChoice: 1,
};
const shows = (html: string, testId: string) =>
  html.includes(`data-testid="${testId}"`);
const isDisabled = (html: string, testId: string) =>
  / disabled(=|[\s>])/.test(openingTag(html, testId));

describe("what an exploration changed on the card", () => {
  const REASON = "The owner said a sync job writes alongside them.";
  const OLDER = "An older reason.";
  const changed = {
    ...STORAGE,
    recommendationChanged: true,
    recommendationChangeReason: REASON,
  };
  const summary = { choices: [], recommendationChange: OLDER };

  /** The text of each choice's first line: its label and its badges. */
  const choiceLines = (html: string) =>
    [
      ...html.matchAll(
        /data-testid="choice-chip"[^>]*>(.*?)<span class="mt-1 block/gs,
      ),
    ].map((match) => match[1]!.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));

  it("N1: a choice an exploration added is marked New, beside Recommended when it has both", () => {
    expect(
      choiceLines(render({ ...STORAGE, choicesAddedByExploration: [2] })),
    ).toEqual(["|SQLite file|", "|Postgres|Recommended|", "|A JSON file|New|"]);

    const both = render({ ...STORAGE, choicesAddedByExploration: [1] });
    expect(choiceLines(both)).toEqual([
      "|SQLite file|",
      "|Postgres|Recommended|New|",
      "|A JSON file|",
    ]);
    expect(text(both, "new-choice")).toBe("New");
    expect(shows(render(STORAGE), "new-choice")).toBe(false);
  });

  it.each([
    ["unfolded", {}, {}],
    ["folded", { draft: OWN_ANSWER }, { foldable: true, expanded: false }],
  ])("N2: Level changed is right after the level, %s", (_name, card, props) => {
    const html = render({ ...ROW_1, ...card, levelChanged: true }, props);
    expect(text(html, "level-changed")).toBe("Level changed");
    expect(text(html, "attention-level-row")).toBe(
      `Quick lookLevel changed${ROW_1.levelReason}`,
    );
  });

  it("N2: says nothing when the level did not change", () => {
    expect(shows(render(ROW_1), "level-changed")).toBe(false);
  });

  it("N3: says nothing about a card with no level", () => {
    const html = render({ levelChanged: true });
    expect(shows(html, "level-changed")).toBe(false);
    expect(html).not.toContain("Level changed");
  });

  it("N4: the recommendation says why it changed, above its text", () => {
    const html = render({
      ...changed,
      explorationState: "done",
      explorationSummary: summary,
    });
    expect(text(html, "recommendation-changed")).toBe(
      `Changed while exploring: ${REASON}`,
    );
    expect(html).not.toContain(OLDER);
    expect(
      depthInRecommendationBlock(html, "recommendation-changed"),
    ).toBeGreaterThanOrEqual(1);
    expect(openingIndex(html, "recommendation-changed")).toBeLessThan(
      html.indexOf("Keep it on one page."),
    );
    expect(shows(render(STORAGE), "recommendation-changed")).toBe(false);
  });

  it("N5: with no reason it says only that it changed, whatever the summary says", () => {
    const html = render({
      ...changed,
      recommendationChangeReason: null,
      explorationState: "done",
      explorationSummary: summary,
    });
    expect(text(html, "recommendation-changed")).toBe(
      "Changed while exploring.",
    );
    expect(html).not.toContain(OLDER);
  });

  it("N6: an answered card says nothing about it", () => {
    const html = render({ ...changed, draft: OWN_ANSWER });
    expect(shows(html, "recommendation-block")).toBe(true);
    expect(shows(html, "recommendation-changed")).toBe(false);
    expect(html).not.toContain("Changed while exploring");
  });
});

describe("the exploration's summary on the card", () => {
  const SUMMARY: RoundCardData["explorationSummary"] = {
    choices: [
      { label: "SQLite file", pros: "No server.", cons: "One writer." },
      { label: "Postgres", pros: "Many writers.", cons: "A server." },
    ],
    recommendationChange: "A sync job writes too.",
  };
  const done = {
    explorationState: "done",
    explorationSummary: SUMMARY,
  } as const;
  const FOUND =
    "What exploring foundSQLite fileForNo server.AgainstOne writer.PostgresForMany writers.AgainstA server.Read the conversation";

  it.each([
    ["unanswered", {}],
    ["answered", { draft: OWN_ANSWER }],
  ])("S1: each choice with its pros and cons, %s", (_name, card) => {
    const html = render({ ...STORAGE, ...done, ...card });
    expect(text(html, "exploration-summary")).toBe(FOUND);
    expect(html).not.toContain("A sync job writes too.");
    const at = openingIndex(html, "exploration-summary");
    expect(at).toBeGreaterThan(openingIndex(html, "recommendation-block"));
    expect(at).toBeLessThan(openingIndex(html, "steering-move"));
  });

  it("S1: a folded card does not show it", () => {
    const html = render(
      { ...done, draft: OWN_ANSWER },
      { foldable: true, expanded: false },
    );
    expect(shows(html, "exploration-summary")).toBe(false);
  });

  it("S2: done without a summary still leads to the conversation", () => {
    const html = render({ explorationState: "done" });
    expect(text(html, "exploration-summary")).toBe(
      "Explored without a summaryRead the conversation",
    );
  });

  it.each(["open", null] as const)("S3: nothing while %s", (state) => {
    const html = render({ ...done, explorationState: state });
    expect(shows(html, "exploration-summary")).toBe(false);
    expect(shows(html, "read-conversation")).toBe(false);
  });

  it.each([
    ["a turn is working", "working", false, true],
    ["a request is pending", "idle", true, true],
    ["neither", "idle", false, false],
    ["the session failed", "failed", false, false],
  ] as const)(
    "Read the conversation with %s",
    (_name, turnStatus, requestPending, disabled) => {
      const html = render(done, {
        explorationBusy: isExplorationBusy(turnStatus, requestPending),
      });
      expect(isDisabled(html, "read-conversation")).toBe(disabled);
    },
  );

  it("Read the conversation is enabled while another exploration holds Explore again", () => {
    const html = render(done, {
      exploration: {
        ...EXPLORE,
        again: true,
        disabled: true,
        finishFirst: "How blunt?",
      },
    });
    expect(isDisabled(html, "explore")).toBe(true);
    expect(isDisabled(html, "read-conversation")).toBe(false);
  });

  it("Read the conversation and Explore again ask for the same thing", () => {
    const onOpenExploration = vi.fn();
    render(done, {
      exploration: { ...EXPLORE, again: true },
      onOpenExploration,
    });
    clicks["read-conversation"]!();
    clicks.explore!();
    expect(onOpenExploration.mock.calls).toEqual([["read"], ["read"]]);
  });
});

describe("what the interviewer offers on the card", () => {
  const WORDED = "Postgres, on the smallest plan.";
  const REASON = "Storage is decided by the hosting card.";
  const prepared = (answer: string, choice: number | null = 1) => ({
    ...STORAGE,
    preparedAnswer: { choice, text: answer },
  });
  const pushBack = { ...STORAGE, pushBackSuggestion: { reason: REASON } };

  /** What pressing a button saves, after a check that rendering saved nothing. */
  function saved(card: Partial<RoundCardData>, button: string) {
    mutate.mockClear();
    render(card);
    expect(mutate).not.toHaveBeenCalled();
    clicks[button]!();
    expect(mutate).toHaveBeenCalledTimes(1);
    return mutate.mock.calls[0]![0] as unknown;
  }

  it("O1: the prepared answer is above the choices, with its button", () => {
    const html = render(prepared(WORDED));
    expect(text(html, "prepared-answer")).toBe(
      `Answer the interviewer prepared${WORDED}Use this answer`,
    );
    expect(openingIndex(html, "prepared-answer")).toBeLessThan(
      openingIndex(html, "choice-chip"),
    );
    expect(shows(html, "push-back-suggestion")).toBe(false);
    expect(variants["prepared-answer-confirm"]).toBe("outline");
  });

  it.each([
    ["a text that is no label", WORDED, 1],
    ["the label of a choice that is not recommended", "SQLite file", 0],
    ["a text with space around it", `  ${WORDED}\n`, 1],
  ])("O2: %s is saved as it is shown", (_name, answer, choice) => {
    expect(saved(prepared(answer, choice), "prepared-answer-confirm")).toEqual({
      decisionId: "d-name",
      answerKind: "own-answer",
      answer,
    });
  });

  it("O2: with nothing recommended, a label is an own answer", () => {
    const card = {
      ...prepared("Postgres"),
      recommendedChoice: null,
      recommendedAnswer: null,
    };
    expect(saved(card, "prepared-answer-confirm")).toEqual({
      decisionId: "d-name",
      answerKind: "own-answer",
      answer: "Postgres",
    });
  });

  it.each(["Postgres", " Postgres\n"])(
    "O3: the recommended choice's label (%j) accepts the recommendation",
    (answer) => {
      const accepted = saved(prepared(answer, null), "prepared-answer-confirm");
      expect(accepted).toEqual({
        decisionId: "d-name",
        answerKind: "accepted-recommendation",
      });
    },
  );

  it("O4: the push-back suggestion saves its reason, and Push back stays", () => {
    const html = render(pushBack);
    expect(text(html, "push-back-suggestion")).toBe(
      `The interviewer suggests pushing back${REASON}Push back with this reason`,
    );
    expect(shows(html, "prepared-answer")).toBe(false);
    expect(html).toMatch(/data-testid="steering-move"[^>]*>Push back</);
    expect(saved(pushBack, "push-back-suggestion-confirm")).toEqual({
      decisionId: "d-name",
      answerKind: "pushed-back",
      answer: REASON,
    });
  });

  it("O5: an answered card shows neither", () => {
    const html = render({
      ...prepared(WORDED),
      ...pushBack,
      draft: OWN_ANSWER,
    });
    expect(shows(html, "choice-chip")).toBe(true);
    expect(shows(html, "prepared-answer")).toBe(false);
    expect(shows(html, "push-back-suggestion")).toBe(false);
  });

  it("O6: both buttons wait for a round being submitted and an answer being saved", () => {
    const both = { ...prepared(WORDED), ...pushBack };
    const disabled = (html: string) =>
      ["prepared-answer-confirm", "push-back-suggestion-confirm"].map((id) =>
        isDisabled(html, id),
      );
    expect(disabled(render(both))).toEqual([false, false]);
    expect(disabled(render(both, { disabled: true }))).toEqual([true, true]);
    saving.isPending = true;
    try {
      expect(disabled(render(both))).toEqual([true, true]);
    } finally {
      saving.isPending = false;
    }
  });

  it("O7: both show, the prepared answer first", () => {
    const html = render({ ...prepared(WORDED), ...pushBack });
    const order = ["prepared-answer", "push-back-suggestion", "choice-chip"];
    expect(order.map((testId) => shows(html, testId))).toEqual([
      true,
      true,
      true,
    ]);
    const at = order.map((testId) => openingIndex(html, testId));
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});

describe("the level names", () => {
  it("the tests compare against the shared names", () => {
    expect(ATTENTION_LEVEL_NAMES).toEqual({
      "quick-look": "Quick look",
      confirm: "Confirm",
      "think-it-through": "Think it through",
      "your-taste": "Your taste",
    });
  });

  it("the level name is read from ATTENTION_LEVEL_NAMES", async () => {
    vi.resetModules();
    vi.doMock("@shared/attention-level", () => ({
      ATTENTION_LEVEL_NAMES: {
        "quick-look": "Quick look",
        confirm: "Check it",
        "think-it-through": "Think it through",
        "your-taste": "Your taste",
      },
    }));
    try {
      const { renderToStaticMarkup: freshRender } =
        await import("react-dom/server");
      const { RoundCard: FreshRoundCard } =
        await import("@/components/workspace/round-card");
      const html = render(
        {
          attentionLevel: "confirm",
          levelReason: "High stakes, clear answer.",
        },
        {},
        FreshRoundCard,
        freshRender,
      );
      expect(text(html, "attention-level")).toBe("Check it");
    } finally {
      vi.doUnmock("@shared/attention-level");
      vi.resetModules();
    }
  });
});
