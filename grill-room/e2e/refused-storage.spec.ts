import { expect, test, type Page } from "@playwright/test";

import {
  createReviewedSession,
  createSessionWithRound,
  offerWholeRounds,
} from "./support";

/**
 * A browser can refuse storage. What the app keeps there is a convenience, so
 * each screen still works with its defaults.
 */

/**
 * Refuses the app's own keys only: when every key throws, the framework's
 * theme script replaces `localStorage` with its own copy in memory.
 */
async function refuseStorage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    for (const method of ["getItem", "setItem"]) {
      const original = Reflect.get(Storage.prototype, method) as (
        this: Storage,
        ...args: string[]
      ) => unknown;
      Reflect.set(
        Storage.prototype,
        method,
        function (this: Storage, ...args: string[]) {
          if (args[0]?.startsWith("grill-room"))
            throw new DOMException("Storage is refused", "SecurityError");
          return original.apply(this, args);
        },
      );
    }
  });
}

/** Whether the page's storage refuses both a read and a write of the app's keys. */
function storageIsRefused(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const throws = (use: () => void) => {
      try {
        use();
        return false;
      } catch {
        return true;
      }
    };
    return (
      throws(() => window.localStorage.getItem("grill-room.probe")) &&
      throws(() => window.localStorage.setItem("grill-room.probe", "1"))
    );
  });
}

let pageErrors: string[];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  await refuseStorage(page);
});

// The page may still be reading a mocked action when the test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("the sidebar shows expanded, and still collapses", async ({ page }) => {
  await page.goto("/");
  const sidebar = page.locator("aside");
  await expect(sidebar).toHaveAttribute("data-collapsed", "false");
  expect(await storageIsRefused(page)).toBe(true);

  await sidebar.getByRole("button", { name: "Collapse Sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-collapsed", "true");
  expect(pageErrors).toEqual([]);
});

test("the round notice shows, and still goes away when dismissed", async ({
  page,
  request,
}) => {
  const sessionId = await createSessionWithRound(request, {
    title: "Round notice, storage refused",
    scenario: "canned-interview",
  });
  await offerWholeRounds(page);

  await page.goto(`/sessions/${sessionId}`);
  const notice = page.getByTestId("round-nudge");
  await expect(notice).toBeVisible();
  expect(await storageIsRefused(page)).toBe(true);

  await notice.getByRole("button", { name: "Keep one at a time" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByTestId("round-card").first()).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("the What changed digest shows, and still goes away when dismissed", async ({
  page,
  request,
}) => {
  const sessionId = await createReviewedSession(
    request,
    "Digest, storage refused",
  );

  await page.goto(`/sessions/${sessionId}`);
  const digest = page.getByTestId("review-digest");
  await expect(digest).toBeVisible();
  expect(await storageIsRefused(page)).toBe(true);

  await digest.getByRole("button", { name: "Dismiss" }).click();
  await expect(digest).toHaveCount(0);
  await expect(page.getByTestId("round-card")).toBeVisible();
  expect(pageErrors).toEqual([]);
});
