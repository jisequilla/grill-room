import type { AttentionLevel } from "@shared/attention-level";
import { describe, expect, it } from "vitest";

import { summarizeRound, type RoundSummary } from "@/lib/round-summary";

const TABLE: [string, (AttentionLevel | null)[], RoundSummary | null][] = [
  [
    "row 1: levels in their fixed order, Quick look apart",
    [
      "your-taste",
      "confirm",
      "quick-look",
      "think-it-through",
      "confirm",
      "quick-look",
      "quick-look",
    ],
    {
      needYou: 4,
      levels: [
        { level: "think-it-through", count: 1 },
        { level: "confirm", count: 2 },
        { level: "your-taste", count: 1 },
      ],
      quickLook: 3,
    },
  ],
  [
    "row 2: a card with no level is not counted",
    ["confirm", null, "quick-look"],
    { needYou: 1, levels: [{ level: "confirm", count: 1 }], quickLook: 1 },
  ],
  [
    "row 3: Quick look alone",
    ["quick-look", "quick-look"],
    { needYou: 0, levels: [], quickLook: 2 },
  ],
  [
    "row 4: Your taste needs the owner",
    ["your-taste"],
    { needYou: 1, levels: [{ level: "your-taste", count: 1 }], quickLook: 0 },
  ],
  ["row 5: a round of old cards", [null, null], null],
  ["row 6: an empty round", [], null],
];

describe("summarizeRound", () => {
  it.each(TABLE)("%s", (_row, levels, expected) => {
    expect(
      summarizeRound(levels.map((attentionLevel) => ({ attentionLevel }))),
    ).toEqual(expected);
  });
});
