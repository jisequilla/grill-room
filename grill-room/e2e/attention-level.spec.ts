import { expect, test, type Locator } from "@playwright/test";

import { chooseScenario, createSession } from "./support";

/**
 * `attention-levels` (`server/interviewer/fake.ts`) scripts one round of five
 * cards, not grouped by level: Confirm, none, Your taste, Quick look, Think it
 * through. Each levelled card carries its reason and a give-up line; the
 * unlevelled one has no recommendation. This drives them through the real
 * `get-current-round` wiring to the round card.
 */
const CARDS = [
  {
    key: "pricing",
    level: "Confirm",
    reason: "High stakes, clear answer.",
    giveUp: "The free tier's reach.",
  },
  { key: "legacy", level: null, reason: null, giveUp: null },
  {
    key: "name",
    level: "Your taste",
    reason: "Pure taste, and cheap to change.",
    giveUp: "Gives up nothing: it beats every alternative on every count.",
  },
  {
    key: "retention",
    level: "Quick look",
    reason: "Close, but cheap to change later.",
    giveUp: "Old exports vanish after 30 days.",
  },
  {
    key: "storage",
    level: "Think it through",
    reason: "Costly for you if wrong, and a close call.",
    giveUp: "Offline use.",
  },
] as const;

const STEERING = ["I don't know", "Push back", "Defer", "Needs a prototype"];

/** The names of a card's buttons other than its choice rows, in DOM order. */
async function buttonNames(card: Locator): Promise<string[]> {
  const names = await card
    .getByRole("button")
    .and(card.locator(':not([data-testid="choice-chip"])'))
    .allTextContents();
  return names.map((name) => name.trim());
}

test("a round shows each card's level, its reason, its give-up line and the lean", async ({
  page,
  request,
}) => {
  const sessionId = await createSession(page, {
    title: "Attention levels",
    idea: "A tool that turns a loose idea into settled decisions.",
  });
  await chooseScenario(request, sessionId, "attention-levels");

  await page.getByRole("button", { name: "Start the interview" }).click();

  const cards = page.getByTestId("round-card");
  await expect(cards).toHaveCount(5);

  // 1 and 2: each card's own level, reason and give-up line; none on the
  // unlevelled card.
  for (const [index, expected] of CARDS.entries()) {
    const card = cards.nth(index);
    if (expected.level === null) {
      await expect(card.getByTestId("attention-level-row")).toHaveCount(0);
      await expect(card.getByTestId("give-up-row")).toHaveCount(0);
      await expect(
        card
          .getByTestId("recommendation-block")
          .getByText("No recommendation", { exact: true }),
      ).toBeVisible();
      continue;
    }
    await expect(card.getByTestId("attention-level")).toHaveText(
      expected.level,
    );
    await expect(card.getByTestId("level-reason")).toHaveText(expected.reason);
    await expect(card.getByTestId("give-up-text")).toHaveText(expected.giveUp);
  }

  const pricing = cards.nth(0);
  const legacy = cards.nth(1);
  const name = cards.nth(2);

  // 3: the Your taste card leans; a Confirm card recommends.
  await expect(name.getByTestId("recommendation-label")).toHaveText(
    "The interviewer's lean",
  );
  await expect(name.getByTestId("recommended-badge")).toHaveText("Lean");
  await expect(pricing.getByTestId("recommendation-label")).toHaveText(
    "Recommended",
  );

  // 4: each card holds only its own controls, and nothing accepts in bulk.
  const accepting = ["Write my own", "Explore", "Accept", ...STEERING];
  for (const index of [0, 3, 4]) {
    expect(await buttonNames(cards.nth(index))).toEqual(accepting);
  }
  expect(await buttonNames(name)).toEqual([
    "Write my own",
    "Explore",
    "Take the lean",
    ...STEERING,
  ]);
  expect(await buttonNames(legacy)).toEqual([
    "Write my own",
    "Explore",
    ...STEERING,
  ]);
  await expect(
    page.getByRole("button", { name: /\b(all|every|skim)\b/i }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /accept|take the lean/i }),
  ).toHaveCount(4);

  // 5: one tap takes the lean, recorded as accepting the recommendation.
  await name.getByRole("button", { name: "Take the lean" }).click();
  await expect(name.getByTestId("answer-band")).toHaveText(
    "Accepted the recommendation",
  );
  await expect(name.getByTestId("accept-recommendation")).toHaveText(
    "Take the lean instead",
  );
});
