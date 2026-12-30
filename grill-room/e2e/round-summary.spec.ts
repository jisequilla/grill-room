import { expect, test } from "@playwright/test";

import { chooseScenario, createSession } from "./support";

/**
 * `attention-levels` scripts one round of five cards: Confirm, none, Your
 * taste, Quick look, Think it through.
 */
test("a round starts with one line counting its cards by level", async ({
  page,
  request,
}) => {
  const sessionId = await createSession(page, {
    title: "Round summary",
    idea: "A tool that turns a loose idea into settled decisions.",
  });
  await chooseScenario(request, sessionId, "attention-levels");

  await page.getByRole("button", { name: "Start the interview" }).click();

  const cards = page.getByTestId("round-card");
  await expect(cards).toHaveCount(5);

  const summary = page.getByTestId("round-summary");
  const line =
    "3 need you: 1 Think it through, 1 Confirm, 1 Your taste · 1 Quick look";
  // The line is on screen first, so a count of no buttons cannot pass on an
  // absent line.
  await expect(summary).toBeVisible();
  await expect(summary.getByRole("button")).toHaveCount(0);
  await expect(summary).toHaveText(line);

  const first = cards.nth(0);
  await first.getByTestId("accept-recommendation").click();
  await expect(first.getByTestId("answer-band")).toBeVisible();
  await expect(summary).toHaveText(line);
});
