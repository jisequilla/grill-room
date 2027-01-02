import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Route,
} from "@playwright/test";

import { callAction, chooseScenario, createSession } from "./support";

/**
 * Exploring a card in the panel beside the round (`explore-panel.tsx`,
 * `use-exploration.ts`). The scenarios (`server/interviewer/fake-exploration.ts`)
 * open a round of two cards, `storage` and `tone`. `explore-panel` takes 5 s a
 * turn, long enough to look at the page, or reload it, while the interviewer
 * writes; `explore-panel-failures` fails the opening, the reply and the summary;
 * `explore-results` has a reply that changes the card and offers things on it.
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
const CHANGED = "With the sync job writing too, Postgres is the better pick.";
const SUGGESTED = "This may be the wrong question.";
const BACKUPS = "Who backs up the data?";
const BACKUPS_BODY = "A nightly copy, or none.";
const HOSTING = "Storage is decided by the hosting card.";

type Json = Record<string, any>;

async function openRound(
  page: Page,
  request: APIRequestContext,
  scenario: "explore-panel" | "explore-panel-failures" | "explore-results",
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
  const storage = cards.filter({ hasText: STORAGE }).first();
  return {
    sessionId,
    cards,
    storage,
    explore: storage.getByTestId("explore"),
    read: storage.getByTestId("read-conversation"),
    offered: panel.getByTestId("offered-decision"),
    problem: panel.getByTestId("explore-problem"),
    held: page.getByTestId("submit-blocked"),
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

type Opened = Awaited<ReturnType<typeof openRound>>;

/** The card of `explore-results` after the reply that changes it, its panel open. */
async function exploreResults(page: Page, request: APIRequestContext) {
  const at = await openRound(page, request, "explore-results");
  await at.explore.click();
  await expect(at.messages).toContainText(OPENING);
  await at.box.fill(QUESTION);
  await at.send.click();
  await expect(at.messages.last()).toContainText(CHANGED);
  await expect(at.box).toBeEnabled();
  return at;
}

/** The same card, its exploration done and its panel closed. */
async function exploredResults(page: Page, request: APIRequestContext) {
  const at = await exploreResults(page, request);
  await at.done.click();
  await expect(at.panel).toHaveCount(0);
  await expect(at.read).toBeEnabled();
  return at;
}

/** The name of every mutating action the page calls, from now on. */
function actionsCalled(page: Page) {
  const called: string[] = [];
  page.on("request", (request) => {
    const name = /\/_agent-native\/actions\/([^/?]+)/.exec(request.url())?.[1];
    if (name && request.method() === "POST") called.push(name);
  });
  return called;
}

/** The finished conversation is on screen, with its box and no way to finish it. */
async function readsAndCanSend(at: Opened) {
  await expect(at.box).toBeEnabled();
  await expect(at.done).toHaveCount(0);
  await expect(at.waiting).toHaveCount(0);
  await expect(at.messages.first()).toContainText(OPENING);
  await expect(at.held).toHaveCount(0);
}

/** The finished conversation is on screen, and nothing can be sent in it. */
async function readsOnly(at: Opened) {
  await expect(at.messages.first()).toContainText(OPENING);
  await expect(at.box).toHaveCount(0);
  await expect(at.send).toHaveCount(0);
  await expect(at.done).toHaveCount(0);
  await expect(at.waiting).toHaveCount(0);
}

async function currentRound(
  request: APIRequestContext,
  sessionId: string,
): Promise<Json> {
  const response = await request.get(
    `/_agent-native/actions/get-current-round?sessionId=${sessionId}`,
  );
  return response.json();
}

/** Finishes the session's open exploration as another tab would. */
async function finishElsewhere(request: APIRequestContext, sessionId: string) {
  const { openExplorationDecision } = await currentRound(request, sessionId);
  await callAction(request, "finish-exploration", {
    decisionId: openExplorationDecision.id,
    withoutSummary: false,
  });
}

/** Explores one of the round's cards as another tab would, and returns its id. */
async function exploreElsewhere(
  request: APIRequestContext,
  sessionId: string,
  title: string,
): Promise<string> {
  const { round } = await currentRound(request, sessionId);
  const card = round.decisions.find((decision: Json) =>
    Object.values(decision).includes(title),
  );
  await callAction(request, "start-exploration", { decisionId: card.id });
  return card.id;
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

    // G6: a message opens it again, and its reply fails.
    await expect(at.done).toHaveCount(0);
    await at.box.fill(HALF);
    await at.send.click();
    await expect(problem).toContainText("The interviewer did not answer.");
    await expect(at.tryAgain).toBeVisible();
    await expect(at.owners.filter({ hasText: HALF })).toHaveCount(1);
    await expect(at.box).toHaveValue("");
    await expect(at.done).toBeEnabled();
    await at.close.click();
    await expect(at.marker).toBeVisible();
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

test.describe("what an exploration found, at 1280 wide", () => {
  test.use({ viewport: LAPTOP });

  test("the card shows what changed, what is offered and the summary", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const called = actionsCalled(page);
    const count = (name: string) =>
      called.filter((action) => action === name).length;

    // 1. The reply changes the card, and offers two things.
    const at = await openRound(page, request, "explore-results");
    const levels = page.getByTestId("round-summary");
    await expect(levels).toHaveText("1 Quick look");
    await at.explore.click();
    await expect(at.messages).toContainText(OPENING);
    await at.box.fill(QUESTION);
    await at.send.click();
    await expect(at.messages.last()).toContainText(CHANGED);
    const chips = at.storage.getByTestId("choice-chip");
    await expect(chips).toHaveCount(3);
    await expect(page.getByTestId("new-choice")).toHaveCount(1);
    await expect(
      chips.filter({ hasText: "A JSON file" }).getByTestId("new-choice"),
    ).toHaveText("New");
    await expect(at.storage.getByTestId("level-changed")).toHaveText(
      "Level changed",
    );
    await expect(levels).toHaveText("1 needs you: 1 Think it through");
    await expect(at.storage.getByTestId("recommendation-changed")).toHaveText(
      "Changed while exploring: The owner said a sync job writes alongside them.",
    );
    const prepared = at.storage.getByTestId("prepared-answer");
    await expect(prepared).toHaveText(
      "Answer the interviewer preparedPostgresUse this answer",
    );
    const inPanel = at.panel.getByTestId("panel-prepared-answer");
    await expect(inPanel).toHaveText(
      "Answer the interviewer preparedPostgresConfirm it on the card.",
    );
    await expect(at.offered).toHaveText(
      `Belongs in a decision of its own${BACKUPS}${BACKUPS_BODY}Add to the tree…`,
    );

    // 2. The offered decision, cancelled and then added.
    const add = at.offered.getByRole("button", { name: "Add to the tree…" });
    const dialog = page.getByRole("dialog", { name: "Add my own decision" });
    const title = dialog.getByLabel("Question");
    const body = dialog.getByLabel("Detail (optional)");
    await add.click();
    await expect(title).toHaveValue(BACKUPS);
    await expect(body).toHaveValue(BACKUPS_BODY);
    expect(count("add-decision")).toBe(0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(at.offered).toHaveCount(1);
    await expect(at.panel).toBeFocused();
    expect(count("add-decision")).toBe(0);
    await add.click();
    await expect(title).toHaveValue(BACKUPS);
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(at.offered).toHaveCount(0);
    await expect(at.panel).toBeFocused();
    expect(count("add-decision")).toBe(1);
    await page.getByRole("button", { name: "Add my own decision" }).click();
    await expect(title).toHaveValue("");
    await expect(body).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // 3. Done exploring: the summary.
    await expect(at.held).toHaveCount(1);
    await at.done.click();
    await expect(at.panel).toHaveCount(0);
    const summary = at.storage.getByTestId("exploration-summary");
    await expect(summary).toContainText("What exploring found");
    await expect(summary.getByTestId("summary-choice")).toHaveText([
      "SQLite fileForNo server to run.AgainstOne writer at a time.",
      "PostgresForMany writers.AgainstA server to run.",
      "A JSON fileForSimplest.AgainstNo queries.",
    ]);
    await expect(at.held).toHaveCount(0);
    // Only `Explore` opened it: not the message, nor the finish.
    expect(count("start-exploration")).toBe(1);

    // 4. Reading it again asks for nothing and holds nothing.
    const starts = count("start-exploration");
    await at.read.click();
    await readsAndCanSend(at);
    await page.reload();
    await at.read.click();
    await readsAndCanSend(at);
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.held).toHaveCount(0);
    await expect(at.marker).toHaveCount(0);

    // 5. Explore again does the same, until a message is sent.
    await expect(at.explore).toHaveText("Explore again");
    await at.explore.click();
    await readsAndCanSend(at);
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.held).toHaveCount(0);
    expect(count("start-exploration")).toBe(starts);
    await at.explore.click();
    await at.box.fill(HALF);
    const release = await hold(page, "start-exploration");
    await at.send.click();
    await expect(at.owners.last()).toHaveText(`You${HALF}`);
    await expect(at.waiting).toHaveText(WRITING);
    await expect(at.box).toBeDisabled();
    await expect(at.done).toBeDisabled();
    await expect(at.submit).toBeDisabled();
    await expect(at.held).toHaveCount(0);
    release();
    await expect(at.messages.last()).toContainText(SUGGESTED);
    await expect(at.owners).toHaveCount(2);
    await expect(at.done).toBeEnabled();
    expect(count("start-exploration")).toBe(starts + 1);
    await expect(at.held).toHaveText(
      `Finish exploring "${STORAGE}" to submit.`,
    );
    await expect(prepared).toHaveCount(0);
    await expect(inPanel).toHaveCount(0);
    const pushBack = at.storage.getByTestId("push-back-suggestion");
    await expect(pushBack).toContainText(HOSTING);
    await expect(
      at.panel.getByTestId("panel-push-back-suggestion"),
    ).toContainText(HOSTING);
    await at.close.click();
    await expect(at.marker).toBeVisible();
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await at.done.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.held).toHaveCount(0);

    // 6. The push-back is confirmed on the card.
    await pushBack
      .getByRole("button", { name: "Push back with this reason" })
      .click();
    await expect(
      at.storage.getByTestId("answer-band").locator(".."),
    ).toHaveText(`Pushed back${HOSTING}`);
    await at.read.click();
    await readsOnly(at);
    await at.close.click();
    await expect(at.panel).toHaveCount(0);
    await expect(at.read).toBeFocused();
  });

  test("a message in a finished conversation goes back to the box when it is refused", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    const called = actionsCalled(page);
    const starting = "**/_agent-native/actions/start-exploration";
    const sending = "**/_agent-native/actions/send-exploration-message";

    // G4: it could not be opened again, so nothing was sent.
    const ELSEWHERE = `Finish exploring "${TONE}" first.`;
    await page.route(starting, (route) =>
      route.fulfill({
        status: 409,
        json: { error: ELSEWHERE, errorCode: "exploration-open-elsewhere" },
      }),
    );
    await at.read.click();
    await at.box.fill(QUESTION);
    await at.send.click();
    await expect(at.problem).toHaveText(ELSEWHERE);
    await expect(at.box).toHaveValue(QUESTION);
    await expect(at.owners).toHaveCount(1);
    await expect(at.tryAgain).toHaveCount(0);
    await readsAndCanSend(at);
    expect(called).toEqual(["start-exploration"]);
    await noToast(page);

    // G5: it was opened, and the message was refused.
    await page.unroute(starting);
    const REFUSAL = "The interviewer is working on this session.";
    await page.route(sending, (route) =>
      route.fulfill({
        status: 409,
        json: { error: REFUSAL, errorCode: "turn-in-progress" },
      }),
    );
    await at.send.click();
    await expect(at.problem).toHaveText(REFUSAL);
    await expect(at.box).toHaveValue(QUESTION);
    await expect(at.owners).toHaveCount(1);
    await expect(at.tryAgain).toHaveCount(0);
    await expect(at.done).toBeEnabled();
    await expect(at.held).toHaveText(
      `Finish exploring "${STORAGE}" to submit.`,
    );
  });

  test("an answer given while its finished conversation is read leaves the panel there", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    await readsAndCanSend(at);
    await at.storage
      .getByTestId("prepared-answer")
      .getByRole("button", { name: "Use this answer" })
      .click();
    await expect(at.storage.getByTestId("answer-band")).toBeVisible();
    await expect(at.box).toHaveCount(0);
    await readsOnly(at);
    await expect(at.panel).toHaveCount(1);
  });

  test("an open exploration finished in another tab closes its panel", async ({
    page,
    request,
  }) => {
    const at = await exploreResults(page, request);
    await finishElsewhere(request, at.sessionId);
    await expect(at.panel).toHaveCount(0);
    await expect(at.explore).toHaveText("Explore again");
  });

  test("a finished conversation last read while it was open waits to be read again", async ({
    page,
    request,
  }) => {
    const at = await exploreResults(page, request);
    await at.close.click();
    await expect(at.marker).toBeVisible();

    // Held from before the exploration ends, so that what was read last still
    // says it is open.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/_agent-native/actions/get-exploration*",
      async (route) => {
        await released;
        await route.continue();
      },
    );
    await finishElsewhere(request, at.sessionId);
    await expect(at.explore).toHaveText("Explore again");
    await at.explore.click();
    await expect(at.messages).toHaveCount(3);
    await expect(at.box).toBeDisabled();
    await expect(at.done).toBeDisabled();
    await expect(at.waiting).toHaveCount(0);

    release();
    await expect(at.box).toBeEnabled();
    await expect(at.done).toHaveCount(0);
    await readsAndCanSend(at);
    await expect(at.panel).toHaveCount(1);
  });

  test("Continue on a marker that is out of date closes the panel", async ({
    page,
    request,
  }) => {
    const at = await exploreResults(page, request);
    await at.close.click();
    await expect(at.marker).toBeVisible();

    const before = await currentRound(request, at.sessionId);
    const round = "**/_agent-native/actions/get-current-round*";
    await page.route(round, (route) => route.fulfill({ json: before }));
    await finishElsewhere(request, at.sessionId);

    const done = readings(
      page,
      "get-exploration",
      (read) => read.exploration?.state === "done",
    );
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await done;
    await page.unroute(round);
    await at.tone.getByTestId("accept-recommendation").click();
    await expect(at.explore).toHaveText("Explore again");
    await expect(at.panel).toHaveCount(0);
  });

  test("Done exploring on another card's marker moves the panel to it", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.tone.getByTestId("explore").click();
    // The scenario's next reply is the opening here.
    await expect(at.messages).toContainText(SUGGESTED);
    await expect(at.box).toBeEnabled();

    await at.read.click();
    await expect(at.panel.getByRole("heading")).toHaveText(STORAGE);
    await readsOnly(at);
    await expect(at.marker).toHaveCount(1);
    await at.tone.getByRole("button", { name: "Done exploring" }).click();
    await expect(at.panel.getByRole("heading")).toHaveText(TONE);
    await expect(at.waiting).toHaveText("Writing the summary…");
    await expect(at.panel).toHaveCount(0);
    await expect(at.tone.getByTestId("exploration-summary")).toBeVisible();
  });

  test("a message sent while reading makes the panel one on an open exploration", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    await at.box.fill(HALF);
    await at.send.click();
    await expect(at.messages.last()).toContainText(SUGGESTED);
    await expect(at.done).toBeEnabled();
    await finishElsewhere(request, at.sessionId);
    await expect(at.panel).toHaveCount(0);
  });

  test("a message sent while reading does so even when the conversation cannot be read after it", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    await readsAndCanSend(at);
    const reading = "**/_agent-native/actions/get-exploration*";
    await page.route(reading, (route) => route.abort());
    await at.box.fill(HALF);
    await at.send.click();
    await expect(at.waiting).toHaveText(WRITING);
    await expect(at.done).toBeEnabled();
    await page.unroute(reading);
    await finishElsewhere(request, at.sessionId);
    await expect(at.panel).toHaveCount(0);
  });

  test("a message whose answer to opening was lost makes it one too, once sent", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    const called = actionsCalled(page);
    await at.read.click();
    await at.box.fill(HALF);
    await page.route(
      "**/_agent-native/actions/start-exploration",
      async (route) => {
        await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
    await at.send.click();
    await expect(at.problem).toBeVisible();
    await expect(at.box).toHaveValue(HALF);
    await expect(at.done).toBeEnabled();
    await at.send.click();
    await expect(at.messages.last()).toContainText(SUGGESTED);
    await expect(at.done).toBeEnabled();
    expect(called).toEqual(["start-exploration", "send-exploration-message"]);
    await finishElsewhere(request, at.sessionId);
    await expect(at.panel).toHaveCount(0);
  });

  test("a refused message leaves the panel reading, whatever turn starts during the next one", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    let release = () => {};
    let answered = Promise.resolve();
    await page.route(
      "**/_agent-native/actions/start-exploration",
      async (route) => {
        await answered;
        await route.fulfill({
          status: 409,
          json: { error: RATE_LIMITED, errorCode: "turn-in-progress" },
        });
      },
    );
    await at.read.click();
    await at.box.fill(HALF);
    await at.send.click();
    await expect(at.problem).toHaveText(RATE_LIMITED);

    // The next one waits while another tab's round is being written.
    answered = new Promise<void>((resolve) => (release = resolve));
    const idle = await currentRound(request, at.sessionId);
    await page.route("**/_agent-native/actions/get-current-round*", (route) =>
      route.fulfill({
        json: {
          ...idle,
          turnStatus: "working",
          runningTurnKind: "propose-round",
        },
      }),
    );
    const working = readings(page, "get-current-round", isWorking, 2);
    await at.send.click();
    await working;
    release();
    await expect(at.problem).toHaveText(RATE_LIMITED);
    await readsOnly(at);
  });

  test("a failed finish leaves a panel opened to read as it was", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    await readsAndCanSend(at);
    const decisionId = await exploreElsewhere(request, at.sessionId, STORAGE);
    await callAction(request, "send-exploration-message", {
      decisionId,
      text: HALF,
    });
    await expect(at.messages.last()).toContainText(SUGGESTED);
    await expect(at.done).toBeEnabled();
    await page.route(
      "**/_agent-native/actions/finish-exploration",
      (route) => route.abort(),
      { times: 1 },
    );
    await at.done.click();
    await expect(at.tryAgain).toBeEnabled();
    await finishElsewhere(request, at.sessionId);
    await expect(at.held).toHaveCount(0);
    await readsAndCanSend(at);
  });

  test("a message refused after the conversation opened again leaves Done exploring, even unread", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    await readsAndCanSend(at);
    await page.route("**/_agent-native/actions/get-exploration*", (route) =>
      route.abort(),
    );
    await page.route(
      "**/_agent-native/actions/send-exploration-message",
      (route) =>
        route.fulfill({
          status: 409,
          json: { error: RATE_LIMITED, errorCode: "turn-in-progress" },
        }),
    );
    await at.box.fill(HALF);
    await at.send.click();
    await expect(at.problem).toHaveText(RATE_LIMITED);
    await expect(at.box).toHaveValue(HALF);
    await expect(at.done).toBeEnabled();
  });

  test("a finished conversation read at the same instant waits, and can be open when read again", async ({
    page,
    request,
  }) => {
    const at = await exploreResults(page, request);
    await at.close.click();
    // One instant for the last reading and for the press that opens the panel.
    const instant = Date.now() + 60_000;
    await page.clock.setFixedTime(instant);
    await at.marker.getByRole("button", { name: "Continue" }).click();
    await readings(page, "get-exploration", (read) => !!read.exploration);
    await expect(at.done).toBeEnabled();
    await at.close.click();

    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route(
      "**/_agent-native/actions/get-exploration*",
      async (route) => {
        await released;
        await route.continue();
      },
    );
    await finishElsewhere(request, at.sessionId);
    await expect(at.explore).toHaveText("Explore again");
    await at.explore.click();
    await expect(at.messages).toHaveCount(3);
    await expect(at.box).toBeDisabled();
    await expect(at.done).toBeDisabled();

    await exploreElsewhere(request, at.sessionId, STORAGE);
    await page.clock.setFixedTime(instant + 1_000);
    release();
    await expect(at.box).toBeEnabled();
    await expect(at.done).toBeEnabled();
  });

  test("a summary that fails from another card's marker leaves the panel on that card", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    await at.box.fill(HALF);
    await exploreElsewhere(request, at.sessionId, TONE);
    const finish = at.tone.getByRole("button", { name: "Done exploring" });
    await expect(finish).toBeEnabled();
    const finishing = "**/_agent-native/actions/finish-exploration";
    await page.route(finishing, (route) => route.abort());

    await finish.click();
    await expect(at.panel.getByRole("heading")).toHaveText(TONE);
    await expect(at.tryAgain).toBeEnabled();
    await expect(at.box).toHaveValue("");

    // From its own marker with the panel closed, it opens with its text.
    await at.box.fill(QUESTION);
    await at.close.click();
    await finish.click();
    await expect(at.tryAgain).toBeEnabled();
    await expect(at.box).toHaveValue(QUESTION);
    await noToast(page);

    await at.close.click();
    await at.read.click();
    await readsOnly(at);
    await finish.click();
    await expect(at.panel.getByRole("heading")).toHaveText(TONE);
    await expect(at.tryAgain).toBeEnabled();
    await finishElsewhere(request, at.sessionId);
    await expect(at.panel).toHaveCount(0);
  });
});

test.describe("at 390 wide", () => {
  test.use({ viewport: PHONE });

  test("an offered decision is added over the sheet, which stays", async ({
    page,
    request,
  }) => {
    const at = await exploredResults(page, request);
    await at.read.click();
    const sheet = page.getByRole("dialog", { name: STORAGE });
    await expect(sheet.getByTestId("explore-panel")).toBeVisible();

    await at.offered.getByRole("button", { name: "Add to the tree…" }).click();
    const dialog = page.getByRole("dialog", { name: "Add my own decision" });
    await expect(dialog.getByLabel("Question")).toHaveValue(BACKUPS);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(sheet.getByTestId("explore-panel")).toBeVisible();
    await expect(at.panel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });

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
