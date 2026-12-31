import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Route,
} from "@playwright/test";

import { chooseScenario, createSession } from "./support";

/**
 * Exploring a card in the panel beside the round (`explore-panel.tsx`,
 * `use-exploration.ts`). Both scenarios (`server/interviewer/fake-exploration.ts`)
 * open a round of two cards, `storage` and `tone`. `explore-panel` takes 5 s a
 * turn, long enough to look at the page, or reload it, while the interviewer
 * writes; `explore-panel-failures` fails the opening, the reply and the summary.
 */
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 720 };

const STORAGE = "Where does the data live?";
const TONE = "How blunt?";
const OPENING = "SQLite file: no server to run";
const REPLY = "A second writer would only come with a second owner.";
const WRITING = "The interviewer is writing…";
const RATE_LIMITED = "The Claude subscription is rate limited right now.";
const QUESTION = "Why not Postgres?";
const HALF = "Half a thought";

type Json = Record<string, any>;

async function openRound(
  page: Page,
  request: APIRequestContext,
  scenario: "explore-panel" | "explore-panel-failures",
) {
  const sessionId = await createSession(page, {
    title: "Exploring a card",
    idea: "A tool that turns a loose idea into settled decisions.",
  });
  await chooseScenario(request, sessionId, scenario);
  await page.getByRole("button", { name: "Start the interview" }).click();

  const cards = page.getByTestId("round-card");
  await expect(cards).toHaveCount(2);
  const panel = page.getByTestId("explore-panel");
  return {
    cards,
    storage: cards.filter({ hasText: STORAGE }).first(),
    tone: cards.filter({ has: page.getByRole("heading", { name: TONE }) }),
    panel,
    messages: panel.getByTestId("explore-message"),
    owners: panel.locator(
      '[data-testid="explore-message"][data-author="owner"]',
    ),
    waiting: panel.getByTestId("explore-waiting"),
    box: panel.getByLabel("Your message"),
    send: panel.getByRole("button", { name: "Send" }),
    done: panel.getByRole("button", { name: "Done exploring" }),
    tryAgain: panel.getByRole("button", { name: "Try again" }),
    close: panel.getByRole("button", { name: "Close the exploration" }),
    marker: page.getByTestId("exploration-open"),
    submit: page.getByRole("button", { name: "Submit round" }),
    tab: page.getByTestId("tree-tab"),
    toast: page.locator("[data-sonner-toast]"),
  };
}

/** The next `count` readings of an action that satisfy `holds`. */
function readings(
  page: Page,
  action: "get-current-round" | "get-exploration",
  holds: (body: Json) => boolean,
  count = 1,
) {
  let seen = 0;
  return page.waitForResponse(async (response) => {
    if (!response.url().includes(`/_agent-native/actions/${action}`)) {
      return false;
    }
    const body = await response.json().catch(() => null);
    if (body && holds(body as Json)) seen += 1;
    return seen >= count;
  });
}

/**
 * Keeps the next request to an action waiting until the returned function is
 * called, then settles it. Without `settle` the server answers it.
 */
async function hold(
  page: Page,
  action: string,
  settle: (route: Route) => Promise<void> = (route) => route.continue(),
) {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    `**/_agent-native/actions/${action}`,
    async (route) => {
      await released;
      await settle(route);
    },
    { times: 1 },
  );
  return release;
}

/** When each request that reads an exploration was made, from now on. */
function explorationReads(page: Page) {
  const reads: number[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/_agent-native/actions/get-exploration")) {
      reads.push(Date.now());
    }
  });
  return {
    /** How many are made in the next `ms`. */
    async during(ms: number) {
      const before = reads.length;
      await page.waitForTimeout(ms);
      return reads.length - before;
    },
    count: () => reads.length,
  };
}

/**
 * No toast is on screen. Waits for one raised just now to appear, then reads
 * once: an assertion that retries would pass when the toast went away.
 */
async function noToast(page: Page) {
  await page.waitForTimeout(300);
  expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
}

const isWorking = (round: Json) => round.turnStatus === "working";
const holdsQuestion = (read: Json) =>
  read.exploration?.messages.some(({ text }: Json) => text === QUESTION) &&
  !read.exploration.messages.some(({ text }: Json) => text === REPLY);

test.describe("at 1280 wide", () => {
  test.use({ viewport: LAPTOP });

  test("a card is explored beside the round, from Explore to Done exploring", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel");
    const tree = page.getByTestId("tree-row");
    const column = page.locator("aside").filter({ has: at.panel });

    // 1. The cards stay while the opening is written. Two readings, since the
    // first could still be unrendered when it is seen.
    const working = readings(page, "get-current-round", isWorking, 2);
    await at.storage
      .getByRole("button", { name: "Explore", exact: true })
      .click();
    await expect(at.waiting).toHaveText(WRITING);
    await expect(at.box).toHaveCount(0);
    await working;
    // Read at once: an assertion that retries would wait for the opening.
    expect(await at.waiting.isVisible()).toBe(true);
    expect(await page.getByTestId("turn-working").count()).toBe(0);
    expect(await at.storage.isVisible()).toBe(true);
    expect(await at.tone.isVisible()).toBe(true);
    await expect(page.getByTestId("submit-blocked")).toHaveText(
      "The interviewer is opening an exploration.",
    );

    // 2. The opening, and a card that has to wait for it but can be answered.
    await expect(at.messages).toHaveCount(1);
    await expect(at.messages).toContainText(OPENING);
    await expect(at.waiting).toHaveCount(0);
    await expect(at.marker).toHaveCount(0);
    await expect(at.tone.getByTestId("explore")).toBeDisabled();
    await expect(at.tone.getByTestId("explore-reason")).toHaveText(
      `Finish exploring "${STORAGE}" first.`,
    );
    await at.tone.getByTestId("accept-recommendation").click();
    await expect(at.tone.getByTestId("answer-band")).toBeVisible();
    await expect(at.panel).toBeVisible();

    // 3. The tree in its tab.
    await expect(
      column.getByRole("heading", { name: "Exploring" }),
    ).toBeVisible();
    await expect(at.tab).toHaveText("Design tree0 of 2 settled");
    await expect(at.tab).toHaveAttribute("aria-expanded", "false");
    await expect(tree).toHaveCount(0);
    await at.tab.click();
    await expect(at.tab).toHaveAttribute("aria-expanded", "true");
    await expect(tree).toHaveCount(2);
    await expect(tree.first()).toBeInViewport();
    // The conversation is shorter than its one message now: read from the top.
    await expect(at.messages.getByText("Interviewer")).toBeInViewport();
    const boxes = await Promise.all(
      [at.panel, page.getByTestId("tree-tab-content"), at.tab].map((locator) =>
        locator.boundingBox(),
      ),
    );
    expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.y + boxes[0]!.height);
    expect(boxes[2]!.y).toBeGreaterThanOrEqual(boxes[1]!.y + boxes[1]!.height);
    expect(Math.abs(boxes[0]!.height - boxes[1]!.height)).toBeLessThan(8);
    await tree.first().click();
    const detail = page.getByRole("dialog", { name: STORAGE });
    await expect(detail).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();
    await at.tab.click();
    await expect(tree).toHaveCount(0);
    await expect(at.tab).toHaveAttribute("aria-expanded", "false");

    // 4. A message shows once: at once, once saved, and with its reply.
    const saved = readings(page, "get-exploration", holdsQuestion, 2);
    await expect(at.send).toBeDisabled();
    await at.box.fill(QUESTION);
    await at.send.click();
    await expect(at.owners).toHaveText(`You${QUESTION}`, { timeout: 1_000 });
    await expect(at.box).toHaveValue("");
    await expect(at.box).toBeDisabled();
    await expect(at.waiting).toHaveText(WRITING);
    await saved;
    expect(await at.waiting.isVisible()).toBe(true);
    expect(await at.owners.count()).toBe(1);
    expect(await at.messages.count()).toBe(2);
    await expect(at.messages).toHaveCount(3);
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.owners).toHaveCount(1);
    await expect(at.waiting).toHaveCount(0);
    await expect(at.box).toBeEnabled();

    // 5. Closing the panel ends nothing.
    await at.tab.click();
    await expect(tree).toHaveCount(2);
    await expect(at.messages.last().getByText("Interviewer")).toBeInViewport();
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.tab).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Design tree" }),
    ).toBeVisible();
    await expect(tree).toHaveCount(2);
    await expect(at.marker).toContainText("Exploration open");
    await expect(
      at.marker.getByRole("button", { name: "Continue" }),
    ).toBeFocused();
    await expect(at.submit).toBeDisabled();
    await expect(page.getByTestId("submit-blocked")).toHaveText(
      `Finish exploring "${STORAGE}" to submit.`,
    );

    // 6. The tab starts collapsed again.
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await expect(at.messages).toHaveCount(3);
    await expect(at.tab).toHaveAttribute("aria-expanded", "false");
    await expect(tree).toHaveCount(0);

    // 7. One panel at either width, with the text being written kept.
    await at.box.fill("Half a thought");
    await page.setViewportSize(PHONE);
    await expect(
      page.getByRole("dialog").getByTestId("explore-panel"),
    ).toHaveCount(1);
    await expect(at.panel).toHaveCount(1);
    await expect(at.box).toHaveValue("Half a thought");
    await page.setViewportSize(LAPTOP);
    await expect(column.getByTestId("explore-panel")).toHaveCount(1);
    await expect(at.panel).toHaveCount(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // 8. Done exploring.
    await at.done.click();
    await expect(at.waiting).toHaveText("Writing the summary…");
    await expect(at.panel).toHaveCount(0);
    await expect(tree).toHaveCount(2);
    await expect(at.marker).toHaveCount(0);
    await expect(at.storage.getByTestId("explore")).toHaveText("Explore again");
    await expect(at.storage.getByTestId("explore")).toBeEnabled();
    await expect(page.getByTestId("submit-blocked")).toHaveCount(0);
    await at.storage.getByTestId("accept-recommendation").click();
    await expect(at.submit).toBeEnabled();
    await noToast(page);
  });

  test("a reply cut off by a reload arrives once the panel is opened again", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel");
    await at.storage.getByTestId("explore").click();
    await expect(at.messages).toContainText(OPENING);

    const working = readings(page, "get-current-round", isWorking);
    await at.box.fill(QUESTION);
    await at.send.click();
    await working;
    await page.reload();

    await expect(at.marker).toBeVisible();
    await expect(at.panel).toHaveCount(0);
    await expect(
      at.marker.getByRole("button", { name: "Done exploring" }),
    ).toBeDisabled();
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await expect(at.waiting).toHaveText(WRITING);
    await expect(at.owners).toHaveText(`You${QUESTION}`);
    await expect(at.box).toBeDisabled();

    await expect(at.messages).toHaveCount(3);
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.waiting).toHaveCount(0);
    await expect(at.box).toBeEnabled();
    await expect(at.panel.getByTestId("explore-problem")).toHaveCount(0);

    // A summary cut off the same way closes the panel once it is written,
    // though this tab has no request of its own left to close it with.
    const summarising = readings(page, "get-current-round", isWorking);
    await at.done.click();
    await summarising;
    await page.reload();
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await expect(at.waiting).toHaveText("Writing the summary…");
    await expect(at.panel).toHaveCount(0);
    await expect(at.storage.getByTestId("explore")).toHaveText("Explore again");
  });

  test("the panel stays behind when another session is opened", async ({
    page,
    request,
  }) => {
    const other = await createSession(page, {
      title: "Another idea",
      idea: "A tool that has nothing to explore yet.",
    });
    const at = await openRound(page, request, "explore-panel");
    const explored = new URL(page.url()).pathname;
    await at.storage.getByTestId("explore").click();
    await expect(at.messages).toContainText(OPENING);
    await at.box.fill("Half a thought");

    // Links inside the app: the page is the same one from session to session.
    const recent = page.getByTestId("recent-session");
    await recent.and(page.locator(`[href="/sessions/${other}"]`)).click();
    await expect(
      page.getByRole("button", { name: "Start the interview" }),
    ).toBeVisible();
    await expect(at.panel).toHaveCount(0);
    await expect(page.getByTestId("tree-tab")).toHaveCount(0);

    await recent.and(page.locator(`[href="${explored}"]`)).click();
    await expect(at.marker).toBeVisible();
    await expect(at.panel).toHaveCount(0);
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await expect(at.box).toHaveValue("");
  });

  test("an opening, a reply and a summary that fail each leave a way on", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel-failures");
    const problem = at.panel.getByTestId("explore-problem");

    /** The round goes on, and the failure is said in the panel alone. */
    async function onlyThePanelSaysSo() {
      await expect(problem).toContainText(RATE_LIMITED);
      await expect(at.tryAgain).toBeInViewport();
      await expect(at.cards).toHaveCount(2);
      await expect(page.getByTestId("turn-failed")).toHaveCount(0);
      await noToast(page);
    }

    await at.storage.getByTestId("explore").click();
    await onlyThePanelSaysSo();
    await expect(at.messages).toHaveCount(0);
    await expect(at.box).toHaveCount(0);

    await at.tryAgain.click();
    await expect(problem).toHaveCount(0);
    await expect(at.messages).toContainText(OPENING);

    await at.box.fill(QUESTION);
    await at.send.click();
    await onlyThePanelSaysSo();
    await expect(problem).toContainText("The interviewer did not answer.");
    await expect(at.owners).toHaveText(`You${QUESTION}`);
    await expect(at.box).toHaveValue("");
    await expect(at.box).toBeEnabled();

    await at.tryAgain.click();
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.owners).toHaveCount(1);
    await expect(at.messages).toHaveCount(3);
    await expect(problem).toHaveCount(0);

    const end = at.panel.getByRole("button", { name: "End without a summary" });
    await at.done.click();
    await onlyThePanelSaysSo();
    await expect(end).toBeEnabled();
    await at.tryAgain.click();
    await expect(at.waiting).toHaveText("Writing the summary…");
    await expect(end).toHaveCount(0);
    await onlyThePanelSaysSo();

    await at.box.fill("Half a thought");
    // An exploration that ended closes the panel even when it cannot be read
    // again: what was read last still says it is open.
    const reading = "**/_agent-native/actions/get-exploration*";
    await page.route(reading, (route) => route.abort());
    await end.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.marker).toHaveCount(0);
    await expect(at.storage.getByTestId("explore")).toHaveText("Explore again");
    await expect(at.cards).toHaveCount(2);
    await noToast(page);
    await page.unroute(reading);

    // What was left in the box ended with the exploration.
    await at.storage.getByTestId("explore").click();
    await expect(at.box).toBeEnabled();
    await expect(at.box).toHaveValue("");
  });

  test("a message that was never saved goes back to the box", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel");
    await at.storage.getByTestId("explore").click();
    await expect(at.messages).toContainText(OPENING);

    const REFUSAL =
      "The interviewer is working on this session. Wait for the turn to finish.";
    const sending = "**/_agent-native/actions/send-exploration-message";
    await page.route(sending, (route) =>
      route.fulfill({
        status: 409,
        json: { error: REFUSAL, errorCode: "turn-in-progress" },
      }),
    );
    await at.box.fill(QUESTION);
    await at.send.click();
    const problem = at.panel.getByTestId("explore-problem");
    await expect(problem).toHaveText(REFUSAL);
    await expect(at.box).toHaveValue(QUESTION);
    await expect(at.owners).toHaveCount(0);
    await expect(at.messages).toHaveCount(1);
    await expect(at.tryAgain).toHaveCount(0);
    await noToast(page);

    // With the connection lost, the conversation cannot be read either.
    await page.unroute(sending);
    const reading = "**/_agent-native/actions/get-exploration*";
    await page.route(sending, (route) => route.abort());
    await page.route(reading, (route) => route.abort());
    await at.send.click();
    await expect(problem).toHaveText(
      "The request did not reach the interviewer or got no answer back.",
    );
    await expect(at.box).toHaveValue(QUESTION);
    await expect(at.owners).toHaveCount(0);
    await expect(at.tryAgain).toHaveCount(0);

    await page.unroute(sending);
    await page.unroute(reading);
    await at.send.click();
    await expect(problem).toHaveCount(0);
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.owners).toHaveCount(1);
    await expect(at.box).toHaveValue("");
    // Read again: while the reply was awaited no problem could show.
    await expect(at.box).toBeEnabled();
    await expect(problem).toHaveCount(0);
  });

  test("a failure with the panel closed is a toast, and a failed summary opens the panel", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel-failures");
    const explore = at.storage.getByTestId("explore");

    await explore.click();
    await expect(at.waiting).toHaveText(WRITING);
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.toast).toHaveCount(1);
    await expect(at.toast).toContainText(RATE_LIMITED);
    await expect(explore).toHaveText("Explore");
    await expect(explore).toBeEnabled();
    await expect(at.panel).toHaveCount(0);

    await explore.click();
    await expect(at.messages).toContainText(OPENING);
    await at.box.fill(QUESTION);
    await at.send.click();
    await at.tryAgain.click();
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.toast).toHaveCount(0);

    await at.box.fill(HALF);
    await at.tab.click();
    await expect(at.tab).toHaveAttribute("aria-expanded", "true");
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    const summarising = page.waitForRequest("**/actions/finish-exploration");
    await at.marker.getByRole("button", { name: "Done exploring" }).click();
    await summarising;
    // Read at once: the panel opens when the summary fails.
    expect(await at.panel.count()).toBe(0);
    await expect(
      at.marker.getByRole("button", { name: "Done exploring" }),
    ).toBeDisabled();
    await expect(
      at.panel.getByRole("button", { name: "End without a summary" }),
    ).toBeEnabled();
    await expect(at.panel.getByTestId("explore-problem")).toContainText(
      RATE_LIMITED,
    );
    await expect(at.messages).toHaveCount(3);
    await expect(at.tab).toHaveAttribute("aria-expanded", "false");
    await expect(at.box).toHaveValue(HALF);
    await noToast(page);

    // A panel opened again before the summary fails is left as the owner has it.
    await at.close.click();
    const fail = await hold(page, "finish-exploration");
    await at.marker.getByRole("button", { name: "Done exploring" }).click();
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await at.tab.click();
    await expect(at.tab).toHaveAttribute("aria-expanded", "true");
    fail();
    await expect(at.panel.getByTestId("explore-problem")).toContainText(
      RATE_LIMITED,
    );
    await expect(at.tab).toHaveAttribute("aria-expanded", "true");
    await expect(at.box).toHaveValue(HALF);
    await noToast(page);
  });

  test("a request that succeeds with its panel closed says nothing", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel");
    await at.storage.getByTestId("explore").click();
    await expect(at.waiting).toHaveText(WRITING);
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    // Enabled again once the request of this tab has settled.
    await expect(
      at.marker.getByRole("button", { name: "Done exploring" }),
    ).toBeEnabled();
    await noToast(page);
  });

  test("a request that settles once another session is open leaves that one alone", async ({
    page,
    request,
  }) => {
    /** A session whose exploration has its opening, and the link to it. */
    async function explored() {
      const at = await openRound(page, request, "explore-panel");
      await at.storage.getByTestId("explore").click();
      await expect(at.messages).toContainText(OPENING);
      await expect(at.box).toBeEnabled();
      const { pathname } = new URL(page.url());
      const link = page
        .getByTestId("recent-session")
        .and(page.locator(`[href="${pathname}"]`));
      return { ...at, pathname, link };
    }
    const other = await explored();
    const at = await explored();
    // The scenario has a reply before its summary.
    await at.box.fill(QUESTION);
    await at.send.click();
    await expect(at.messages.last()).toContainText(REPLY);
    await at.close.click();

    /** `Done exploring` on the marker, then the other session's panel in use. */
    async function finishAndLeave() {
      await at.marker.getByRole("button", { name: "Done exploring" }).click();
      await other.link.click();
      await page.waitForURL(`**${other.pathname}`);
      await other.marker.getByRole("button", { name: "Continue" }).click();
      await other.box.fill(HALF);
    }
    async function otherIsAsItWas() {
      await expect(other.panel).toHaveCount(1);
      await expect(other.box).toHaveValue(HALF);
      await expect(other.box).toBeEnabled();
      await expect(other.panel.getByTestId("explore-problem")).toHaveCount(0);
    }

    // It fails: a toast, since the panel that is open is not its own.
    const FAILURE = "The summary could not be written.";
    const fail = await hold(page, "finish-exploration", (route) =>
      route.fulfill({
        status: 502,
        json: { error: FAILURE, errorCode: "interviewer-failed" },
      }),
    );
    await finishAndLeave();
    fail();
    await expect(at.toast).toHaveCount(1);
    await expect(at.toast).toContainText(FAILURE);
    await otherIsAsItWas();

    // It succeeds: the panel that is open does not close.
    await at.link.click();
    await page.waitForURL(`**${at.pathname}`);
    const succeed = await hold(page, "finish-exploration");
    await finishAndLeave();
    const settled = readings(
      page,
      "get-exploration",
      (read) => read.exploration?.state === "done",
    );
    succeed();
    await settled;
    // Long enough for a panel that is going to close to have closed.
    await page.waitForTimeout(1_000);
    await otherIsAsItWas();
  });

  test("the conversation is read while its panel is open and its turn runs, at the round's pace", async ({
    page,
    request,
  }) => {
    const reads = explorationReads(page);
    const at = await openRound(page, request, "explore-panel");
    expect(reads.count()).toBe(0);

    // The round is read every 3 s while it says a turn works.
    const opening = readings(page, "get-current-round", isWorking);
    await at.storage.getByTestId("explore").click();
    await opening;
    await page.waitForTimeout(300);
    expect(await reads.during(2_000)).toBeLessThanOrEqual(1);
    expect(await at.waiting.isVisible()).toBe(true);

    // Nothing is read once the turn is over and its last readings are in.
    await expect(at.messages).toContainText(OPENING);
    await expect(at.box).toBeEnabled();
    await page.waitForTimeout(1_000);
    expect(await reads.during(4_000)).toBe(0);

    // Every 500 ms until the round says the turn works, which is kept from it.
    const round = "**/_agent-native/actions/get-current-round*";
    await page.route(round, async (route) => {
      const response = await route.fetch();
      const json = {
        ...(await response.json()),
        turnStatus: "idle",
        runningTurnKind: null,
      };
      await route.fulfill({ response, json });
    });
    await at.box.fill(QUESTION);
    await at.send.click();
    expect(await reads.during(2_000)).toBeGreaterThanOrEqual(2);
    await page.unroute(round);
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.box).toBeEnabled();
    await page.waitForTimeout(1_000);

    // Nor is it read for a turn that starts with the panel closed, or that
    // ends when this tab has explored nothing since it was loaded.
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    const before = reads.count();
    const summarising = readings(page, "get-current-round", isWorking);
    await at.marker.getByRole("button", { name: "Done exploring" }).click();
    await summarising;
    await page.waitForTimeout(300);
    expect(reads.count()).toBe(before);
    const stillSummarising = readings(page, "get-current-round", isWorking);
    await page.reload();
    await stillSummarising;
    await expect(at.storage.getByTestId("explore")).toHaveText("Explore again");
    await page.waitForTimeout(500);
    expect(reads.count()).toBe(before);
  });

  test("a reply that came after the last poll is read once the turn is over", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel");
    await at.storage.getByTestId("explore").click();
    await expect(at.messages).toContainText(OPENING);
    const asked = readings(page, "get-exploration", holdsQuestion);
    const working = readings(page, "get-current-round", isWorking);
    await at.box.fill(QUESTION);
    await at.send.click();
    const oldConversation = (await (await asked).json()) as Json;
    const oldRound = (await (await working).json()) as Json;

    // The page is told that the turn still runs until the old conversation has
    // been seen, however long the reload takes. After that the round is the
    // real one, and once it says that the turn is over, every reading of the
    // conversation is kept waiting until it is released.
    let seen = false;
    let over = false;
    let held = () => {};
    const holding = new Promise<void>((resolve) => (held = resolve));
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/_agent-native/actions/get-current-round*",
      async (route) => {
        if (!seen) return route.fulfill({ json: oldRound });
        const response = await route.fetch();
        const json = await response.json();
        over ||= !isWorking(json);
        await route.fulfill({ response, json });
      },
    );
    await page.route(
      "**/_agent-native/actions/get-exploration*",
      async (route) => {
        if (!over) return route.fulfill({ json: oldConversation });
        held();
        await released;
        await route.continue();
      },
    );
    await page.reload();
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await expect(at.owners).toHaveText(`You${QUESTION}`);
    expect(await at.waiting.isVisible()).toBe(true);
    seen = true;

    // The turn is over and the last reading is not in yet: still waiting, with
    // nothing said about a reply that did not come.
    await holding;
    expect(await at.panel.getByTestId("explore-problem").count()).toBe(0);
    expect(await at.waiting.isVisible()).toBe(true);
    release();

    await expect(at.messages).toHaveCount(3);
    await expect(at.messages.last()).toContainText(REPLY);
    await expect(at.waiting).toHaveCount(0);
  });
});

test.describe("at 390 wide", () => {
  test.use({ viewport: PHONE });

  test("the panel is a sheet, and closing it leaves the exploration open", async ({
    page,
    request,
  }) => {
    const at = await openRound(page, request, "explore-panel");
    await at.storage.getByTestId("explore").click();

    const sheet = page.getByRole("dialog", { name: STORAGE });
    await expect(sheet.getByTestId("explore-panel")).toBeVisible();
    await expect(sheet).toHaveAccessibleDescription(
      "Your conversation with the interviewer about this card.",
    );
    await expect(sheet.getByTestId("explore-waiting")).toHaveText(WRITING);
    await expect(at.panel).toHaveCount(1);
    await expect(at.tab).toHaveCount(0);
    await expect(at.messages).toContainText(OPENING);

    // Wide enough for the sheet to leave some of the page beside it.
    await page.setViewportSize({ width: 800, height: 844 });
    await expect
      .poll(() => sheet.boundingBox())
      .toEqual({ x: 352, y: 0, width: 448, height: 844 });
    await page.setViewportSize(PHONE);

    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(at.panel).toHaveCount(0);
    await expect(at.marker).toBeVisible();
    await expect(
      at.marker.getByRole("button", { name: "Continue" }),
    ).toBeFocused();
    await expect(page.getByTestId("tree-sheet-trigger")).toBeVisible();

    await at.marker.getByRole("button", { name: "Continue" }).click();
    await expect(at.messages).toHaveCount(1);
    await at.close.click();
    await expect(sheet).toHaveCount(0);
    await expect(at.marker).toBeVisible();
  });
});
