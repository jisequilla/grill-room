import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Creates a session through the real UI — the same "New session" dialog
 * `smoke.spec.ts` drives, skipping its setup step so the session gets the
 * default depth — and returns its id, read off the workspace URL
 * once the session lands there. Every flow test starts here: a fresh
 * session with its own fake-interviewer queue (see {@link chooseScenario}),
 * untouched by any other test or session.
 */
export async function createSession(
  page: Page,
  { title, idea }: { title: string; idea: string },
): Promise<string> {
  await page.goto("/");
  await page.getByTestId("header-new-session").click();
  await expect(
    page.getByRole("heading", { name: "New session" }),
  ).toBeVisible();

  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Idea").fill(idea);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Set up the grill" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Skip", exact: true }).click();

  await page.waitForURL(/\/sessions\/[^/]+$/);
  const match = /\/sessions\/([^/]+)$/.exec(page.url());
  if (!match) {
    throw new Error(`Could not read a session id off ${page.url()}`);
  }
  return match[1]!;
}

/**
 * Chooses the fake interviewer's scripted scenario for one session, over
 * HTTP the same way an orchestrating agent calls any action — a POST to the
 * action's endpoint with a JSON body (`grill-room/AGENTS.md`, "Logging a
 * build from an agent", shows the same pattern for `set-build-record`).
 * `use-fake-scenario` (`actions/use-fake-scenario.ts`) only works while
 * `GRILL_ROOM_INTERVIEWER=fake` is selected, which `playwright.config.ts`'s
 * `webServer` env asserts for this whole suite.
 *
 * Call this once, right after {@link createSession} returns and before
 * anything that asks the interviewer for a turn (starting the interview,
 * assessing readiness, …): the fake builds the session's queue from the
 * named scenario on its first request.
 */
export async function chooseScenario(
  request: APIRequestContext,
  sessionId: string,
  scenario: string,
): Promise<void> {
  const response = await request.post(
    "/_agent-native/actions/use-fake-scenario",
    { data: { sessionId, scenario } },
  );
  if (!response.ok()) {
    throw new Error(
      `use-fake-scenario(sessionId=${sessionId}, scenario=${scenario}) failed: ${response.status()} ${await response.text()}`,
    );
  }
}

/**
 * Answers one round card by writing an own-text answer: opens "Write my
 * own", fills the textarea, saves. Every scripted card in these scenarios
 * has no choices and no recommendation (`aProposedDecision`'s defaults in
 * `server/interviewer/fake.ts`), so this is the one way to answer them
 * through the UI.
 *
 * `save` names the path the caller expects, so a text the deferral nudge
 * (gr-ibp.1.3) reads differently fails here rather than timing out:
 * - `"save"`: the text decides; no hint shows, and the plain Save saves it.
 * - `"save-past-nudge"`: the text reads as a deferral; the hint shows, and
 *   the owner overrides it with "Save as my answer".
 */
export async function answerOwnText(
  card: Locator,
  text: string,
  save: "save" | "save-past-nudge",
): Promise<void> {
  await card.getByRole("button", { name: "Write my own" }).click();
  await card
    .getByPlaceholder("What you have decided, in your own words")
    .fill(text);
  if (save === "save-past-nudge") {
    await expect(card.getByTestId("deferral-hint")).toBeVisible();
    await card.getByTestId("save-as-answer").click();
    return;
  }
  await expect(card.getByTestId("deferral-hint")).toHaveCount(0);
  await card.getByRole("button", { name: "Save", exact: true }).click();
}

/**
 * Registers a repository as a project, over HTTP the same way
 * {@link chooseScenario} calls `use-fake-scenario` — a POST to the action's
 * endpoint (`actions/register-project.ts`). Returns the created project (at
 * least its `id`), which {@link setSessionProject} then attaches to a
 * session.
 */
export async function registerProject(
  request: APIRequestContext,
  input: {
    root: string;
    verifyCommand: string;
    workingExportFolder?: string;
    durableExportFolder?: string;
    name?: string;
  },
): Promise<{ id: string }> {
  const response = await request.post(
    "/_agent-native/actions/register-project",
    { data: input },
  );
  if (!response.ok()) {
    throw new Error(
      `register-project(root=${input.root}) failed: ${response.status()} ${await response.text()}`,
    );
  }
  return response.json();
}

/**
 * Sets the registered project a session exports into
 * (`actions/set-session-project.ts`), over HTTP as {@link registerProject}
 * and {@link chooseScenario} do.
 */
export async function setSessionProject(
  request: APIRequestContext,
  sessionId: string,
  projectId: string,
): Promise<void> {
  const response = await request.post(
    "/_agent-native/actions/set-session-project",
    { data: { sessionId, projectId } },
  );
  if (!response.ok()) {
    throw new Error(
      `set-session-project(sessionId=${sessionId}, projectId=${projectId}) failed: ${response.status()} ${await response.text()}`,
    );
  }
}

/** Calls one of the app's mutating actions over HTTP, as an agent does. */
export async function callAction<Result>(
  request: APIRequestContext,
  action: string,
  data: Record<string, unknown>,
): Promise<Result> {
  const response = await request.post(`/_agent-native/actions/${action}`, {
    data,
  });
  if (!response.ok()) {
    throw new Error(
      `${action} failed: ${response.status()} ${await response.text()}`,
    );
  }
  return response.json();
}

/**
 * Creates a session on `scenario` and asks for its first round, over HTTP,
 * for a test that is about a screen the interview has already reached.
 */
export async function createSessionWithRound(
  request: APIRequestContext,
  {
    title,
    scenario,
    docsFolder,
  }: { title: string; scenario: string; docsFolder?: string },
): Promise<string> {
  const { id } = await callAction<{ id: string }>(request, "create-session", {
    title,
    idea: "A tool that turns a loose idea into settled decisions.",
    docsFolder,
  });
  await chooseScenario(request, id, scenario);
  await callAction(request, "request-next-round", { sessionId: id });
  return id;
}

/** One card's answer, in the shape `save-draft-answer` takes. */
export interface CardAnswer {
  answerKind: "accepted-recommendation" | "own-answer" | "unknown";
  answer?: string;
}

/** Answers the cards of the session's open round, in order, and submits it. */
export async function submitOpenRound(
  request: APIRequestContext,
  sessionId: string,
  answers: CardAnswer[],
): Promise<{ decisionIds: string[] }> {
  const response = await request.get(
    `/_agent-native/actions/get-current-round?sessionId=${encodeURIComponent(sessionId)}`,
  );
  const { round } = (await response.json()) as {
    round: { id: string; decisions: { id: string }[] };
  };
  const decisionIds = round.decisions.map((card) => card.id);
  expect(decisionIds).toHaveLength(answers.length);
  for (const [index, answer] of answers.entries()) {
    await callAction(request, "save-draft-answer", {
      decisionId: decisionIds[index],
      ...answer,
    });
  }
  await callAction(request, "submit-round", { id: round.id });
  return { decisionIds };
}

/**
 * A session whose stale review has just finished, so its workspace shows the
 * "What changed" digest above an open round: the story
 * `reopen-stale-review.spec.ts` walks through the UI.
 */
export async function createReviewedSession(
  request: APIRequestContext,
  title: string,
): Promise<string> {
  const sessionId = await createSessionWithRound(request, {
    title,
    scenario: "reopen-stale-review",
  });
  const {
    decisionIds: [root],
  } = await submitOpenRound(request, sessionId, [
    { answerKind: "own-answer", answer: "A workspace." },
  ]);
  await submitOpenRound(request, sessionId, [
    { answerKind: "own-answer", answer: "On disk." },
    { answerKind: "own-answer", answer: "Whatever the shape needs." },
  ]);
  await callAction(request, "reopen-decision", { decisionId: root });
  await submitOpenRound(request, sessionId, [
    { answerKind: "own-answer", answer: "A page, after all." },
  ]);
  return sessionId;
}

/** How many one-card rounds {@link offerWholeRounds} puts before the open one. */
export const OFFERED_ROUNDS = 10;

/**
 * Makes every session with an open round look like ten rounds of one card came
 * before it, answered one at a time, which is when the round notice shows.
 * Only `list-rounds` and `get-session` are answered here; the rest is real.
 */
export async function offerWholeRounds(page: Page): Promise<void> {
  await page.route("**/_agent-native/actions/get-session?**", async (route) => {
    const response = await route.fetch();
    const session = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...session, answeringMode: "one-at-a-time" },
    });
  });
  await page.route("**/_agent-native/actions/list-rounds?**", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      rounds: { id: string; createdAt: string; decisions: unknown[] }[];
    };
    const open = body.rounds[0]!;
    const earlier = Array.from({ length: OFFERED_ROUNDS }, (_, index) => ({
      ...open,
      id: `${open.id}-${index}`,
      submissionState: "submitted",
      submittedAt: open.createdAt,
      decisions: open.decisions.slice(0, 1),
    }));
    await route.fulfill({
      response,
      json: { ...body, rounds: [...earlier, ...body.rounds] },
    });
  });
}
