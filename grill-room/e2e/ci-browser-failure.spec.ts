import { expect, test } from "@playwright/test";

test("fails on purpose to show the browser row", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("This text is not on the page")).toBeVisible();
});
