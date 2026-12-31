import { expect, test, type Page } from "@playwright/test";

import {
  createReviewedSession,
  createSessionWithRound,
  offerWholeRounds,
  OFFERED_ROUNDS,
} from "./support";

/**
 * A dismissed notice is remembered per session, in the browser's storage. The
 * round notice and the "What changed" digest each keep their own.
 */

/** Records, from before the page's first script, whether `testId` was ever in the page. */
async function watchFor(page: Page, testId: string): Promise<void> {
  await page.addInitScript((id) => {
    const seen = window as unknown as { noticeSeen: boolean };
    seen.noticeSeen = false;
    new MutationObserver(() => {
      if (document.querySelector(`[data-testid="${id}"]`))
        seen.noticeSeen = true;
    }).observe(document, { childList: true, subtree: true });
  }, testId);
}

function wasSeen(page: Page): Promise<boolean> {
  return page.evaluate(
    () => (window as unknown as { noticeSeen: boolean }).noticeSeen,
  );
}

/** Opens a session by its link in the sidebar, so the page is not loaded again. */
async function openFromSidebar(page: Page, title: string): Promise<void> {
  await page.getByTestId("recent-session").filter({ hasText: title }).click();
  await expect(page.getByTestId("session-title")).toHaveText(title);
}

async function roundsAreShown(page: Page): Promise<void> {
  await expect(page.getByTestId("round-card").first()).toBeVisible();
  await expect(page.getByTestId("round-history").locator("> *")).toHaveCount(
    OFFERED_ROUNDS,
  );
}

async function treeIsShown(page: Page): Promise<void> {
  await expect(page.getByTestId("tree-row")).toHaveCount(3);
  await expect(page.getByTestId("round-card")).toHaveCount(1);
}

test.describe("the round notice", () => {
  // The page may still be reading when the test ends.
  test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

  test("dismissed, it never appears after a reload, and another session still shows it", async ({
    page,
    request,
  }) => {
    const scenario = "canned-interview";
    const stamp = Date.now();
    const a = await createSessionWithRound(request, {
      title: `Round notice A ${stamp}`,
      scenario,
    });
    const b = await createSessionWithRound(request, {
      title: `Round notice B ${stamp}`,
      scenario,
    });
    await offerWholeRounds(page);
    await watchFor(page, "round-nudge");
    const notice = page.getByTestId("round-nudge");

    await page.goto(`/sessions/${a}`);
    await expect(notice).toBeVisible();
    expect(await wasSeen(page)).toBe(true);
    await notice.getByRole("button", { name: "Keep one at a time" }).click();
    await expect(notice).toHaveCount(0);

    const rounds = page.waitForResponse(/\/actions\/list-rounds\?/);
    await page.reload();
    await rounds;
    await roundsAreShown(page);
    expect(await wasSeen(page)).toBe(false);

    await page.goto(`/sessions/${b}`);
    await expect(notice).toBeVisible();
  });

  test("dismissed in one session, it stays hidden there after a visit to another, which shows its own", async ({
    page,
    request,
  }) => {
    const scenario = "canned-interview";
    const stamp = Date.now();
    const titleA = `Round notice switch A ${stamp}`;
    const titleB = `Round notice switch B ${stamp}`;
    await createSessionWithRound(request, { title: titleB, scenario });
    const a = await createSessionWithRound(request, {
      title: titleA,
      scenario,
    });
    await offerWholeRounds(page);
    const notice = page.getByTestId("round-nudge");

    await page.goto(`/sessions/${a}`);
    await notice.getByRole("button", { name: "Keep one at a time" }).click();
    await expect(notice).toHaveCount(0);

    await openFromSidebar(page, titleB);
    await expect(notice).toBeVisible();

    await openFromSidebar(page, titleA);
    await roundsAreShown(page);
    await expect(notice).toHaveCount(0);
  });
});

test.describe("the What changed digest", () => {
  test("dismissed, it never appears after a reload, and another session still shows it", async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    // B's review finishes first: a digest shows only what is newer than its
    // dismissal, so B would stay hidden if it read A's.
    const b = await createReviewedSession(request, `Digest B ${stamp}`);
    const a = await createReviewedSession(request, `Digest A ${stamp}`);
    await watchFor(page, "review-digest");
    const digest = page.getByTestId("review-digest");

    await page.goto(`/sessions/${a}`);
    await expect(digest).toBeVisible();
    expect(await wasSeen(page)).toBe(true);
    await digest.getByRole("button", { name: "Dismiss" }).click();
    await expect(digest).toHaveCount(0);

    await page.reload();
    await treeIsShown(page);
    expect(await wasSeen(page)).toBe(false);

    await page.goto(`/sessions/${b}`);
    await expect(digest).toBeVisible();
  });

  test("dismissed in one session, it stays hidden there after a visit to another, which shows its own", async ({
    page,
    request,
  }) => {
    const stamp = Date.now();
    const titleA = `Digest switch A ${stamp}`;
    const titleB = `Digest switch B ${stamp}`;
    await createReviewedSession(request, titleB);
    const a = await createReviewedSession(request, titleA);
    const digest = page.getByTestId("review-digest");

    await page.goto(`/sessions/${a}`);
    await digest.getByRole("button", { name: "Dismiss" }).click();
    await expect(digest).toHaveCount(0);

    await openFromSidebar(page, titleB);
    await expect(digest).toBeVisible();

    await openFromSidebar(page, titleA);
    await treeIsShown(page);
    await expect(digest).toHaveCount(0);
  });
});
