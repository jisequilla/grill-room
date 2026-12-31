import { expect, test } from "@playwright/test";

import { chooseScenario, createSession } from "./support";

/**
 * `timed-out-then-retry` (`server/interviewer/fake.ts`) scripts round 1's call
 * stopped at its time limit, then accepted on a manual retry, with no delay on
 * either. The failure is shown in the panel only, and the next turn can start.
 */
test("a round that times out says so in the panel alone, and a retry succeeds", async ({
  page,
  request,
}) => {
  const sessionId = await createSession(page, {
    title: "Timed out then retried",
    idea: "A tool that turns a loose idea into settled decisions.",
  });
  await chooseScenario(request, sessionId, "timed-out-then-retry");

  await page.getByRole("button", { name: "Start the interview" }).click();

  const failed = page.getByTestId("turn-failed");
  await expect(failed).toHaveAttribute("data-error-code", "timed-out");
  await expect(
    failed.getByRole("heading", {
      name: "The interviewer took too long to answer.",
    }),
  ).toBeVisible();
  await expect(failed).toContainText(
    "Nothing was lost. Try again, and if it keeps happening, check that the claude command works in a terminal.",
  );

  const retry = failed.getByRole("button", { name: "Try again" });
  await expect(retry).toBeEnabled();
  await retry.click();

  const cards = page.getByTestId("round-card");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("What shape should this take?");

  // Read once: an assertion that retries would pass when a notice went away.
  expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
});
