import { describe, expect, it } from "vitest";

import {
  ATTENTION_LEVEL_NAMES,
  ATTENTION_LEVELS,
  deriveAttentionLevel,
  type AttentionLevel,
} from "./attention-level.js";

type Row = [
  number,
  boolean,
  boolean | null,
  boolean | null,
  boolean | null,
  AttentionLevel | null,
];

describe("deriveAttentionLevel", () => {
  it.each<Row>([
    [1, false, false, false, false, "quick-look"],
    [2, false, false, true, false, "quick-look"],
    [3, true, false, false, false, "confirm"],
    [4, false, true, false, false, "confirm"],
    [5, true, false, true, false, "think-it-through"],
    [6, false, true, true, false, "think-it-through"],
    [7, false, false, false, true, "your-taste"],
    [8, false, true, true, true, "your-taste"],
    [9, true, false, false, true, "your-taste"],
    [10, true, null, null, null, null],
    [11, false, null, null, null, null],
    [12, false, true, null, null, "confirm"],
    [13, false, null, true, null, "quick-look"],
    [14, false, null, null, true, "your-taste"],
  ])(
    "row %i: adrWorthy=%s ownerCostly=%s closeCall=%s pureTaste=%s",
    (_row, adrWorthy, ownerCostly, closeCall, pureTaste, expected) => {
      expect(
        deriveAttentionLevel({ adrWorthy, ownerCostly, closeCall, pureTaste }),
      ).toBe(expected);
    },
  );

  // [adrWorthy, ownerCostly, closeCall, pureTaste, expected]
  const allSixteen: [boolean, boolean, boolean, boolean, AttentionLevel][] = [
    [false, false, false, false, "quick-look"],
    [false, false, false, true, "your-taste"],
    [false, false, true, false, "quick-look"],
    [false, false, true, true, "your-taste"],
    [false, true, false, false, "confirm"],
    [false, true, false, true, "your-taste"],
    [false, true, true, false, "think-it-through"],
    [false, true, true, true, "your-taste"],
    [true, false, false, false, "confirm"],
    [true, false, false, true, "your-taste"],
    [true, false, true, false, "think-it-through"],
    [true, false, true, true, "your-taste"],
    [true, true, false, false, "confirm"],
    [true, true, false, true, "your-taste"],
    [true, true, true, false, "think-it-through"],
    [true, true, true, true, "your-taste"],
  ];

  it("covers every combination of the four judgments", () => {
    expect(allSixteen).toHaveLength(16);
    for (const [
      adrWorthy,
      ownerCostly,
      closeCall,
      pureTaste,
      expected,
    ] of allSixteen) {
      expect(
        deriveAttentionLevel({ adrWorthy, ownerCostly, closeCall, pureTaste }),
      ).toBe(expected);
    }
  });

  it("never gives Quick look to a high-stakes decision", () => {
    const highStakes = allSixteen.filter(
      ([adrWorthy, ownerCostly]) => adrWorthy || ownerCostly,
    );
    expect(highStakes).toHaveLength(12);
    for (const [adrWorthy, ownerCostly, closeCall, pureTaste] of highStakes) {
      expect(
        deriveAttentionLevel({ adrWorthy, ownerCostly, closeCall, pureTaste }),
      ).not.toBe("quick-look");
    }
  });

  it("names each level", () => {
    expect(ATTENTION_LEVELS).toEqual([
      "quick-look",
      "confirm",
      "think-it-through",
      "your-taste",
    ]);
    expect(ATTENTION_LEVEL_NAMES).toEqual({
      "quick-look": "Quick look",
      confirm: "Confirm",
      "think-it-through": "Think it through",
      "your-taste": "Your taste",
    });
  });
});
