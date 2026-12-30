/**
 * How much of a round needs the owner, counted by attention level. A card with
 * no level is left out, and Quick look is counted apart from the rest.
 */
import type { AttentionLevel } from "@shared/attention-level";

type NeedsYouLevel = Exclude<AttentionLevel, "quick-look">;

/** The order the levels are listed in, whatever order the cards arrive in. */
const NEEDS_YOU_LEVELS: readonly NeedsYouLevel[] = [
  "think-it-through",
  "confirm",
  "your-taste",
];

export interface RoundSummary {
  /** Cards at any level but Quick look. */
  needYou: number;
  /** The levels that need the owner and have at least one card, in this order: think-it-through, confirm, your-taste. */
  levels: { level: NeedsYouLevel; count: number }[];
  quickLook: number;
}

/** Null when no card has a level. */
export function summarizeRound(
  cards: readonly { attentionLevel: AttentionLevel | null }[],
): RoundSummary | null {
  const count = (level: AttentionLevel) =>
    cards.filter((card) => card.attentionLevel === level).length;

  const levels = NEEDS_YOU_LEVELS.map((level) => ({
    level,
    count: count(level),
  })).filter((entry) => entry.count > 0);
  const needYou = levels.reduce((total, entry) => total + entry.count, 0);
  const quickLook = count("quick-look");

  return needYou + quickLook === 0 ? null : { needYou, levels, quickLook };
}
