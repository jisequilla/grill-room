export const ATTENTION_LEVELS = [
  "quick-look",
  "confirm",
  "think-it-through",
  "your-taste",
] as const;
export type AttentionLevel = (typeof ATTENTION_LEVELS)[number];

export const ATTENTION_LEVEL_NAMES: Record<AttentionLevel, string> = {
  "quick-look": "Quick look",
  confirm: "Confirm",
  "think-it-through": "Think it through",
  "your-taste": "Your taste",
};

export interface AttentionJudgments {
  /** The existing costly-to-reverse mark. */
  adrWorthy: boolean;
  /** Costly for the owner if wrong. */
  ownerCostly: boolean | null;
  closeCall: boolean | null;
  pureTaste: boolean | null;
}

/** The level a round card carries, or null for a decision stored before the judgments existed. */
export function deriveAttentionLevel(
  input: AttentionJudgments,
): AttentionLevel | null {
  const { ownerCostly, closeCall, pureTaste } = input;
  if (ownerCostly === null && closeCall === null && pureTaste === null)
    return null;
  if (pureTaste === true) return "your-taste";
  const highStakes = input.adrWorthy || ownerCostly === true;
  if (!highStakes) return "quick-look";
  return closeCall === true ? "think-it-through" : "confirm";
}
