import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
  type Request,
  type Route,
} from "@playwright/test";

import {
  callAction,
  createSessionWithRound,
  registerProject,
  submitOpenRound,
} from "./support";

/** What a dialog shows when it is opened again, and when its data changes while it is open. */

/** Folders a test made, deleted after it. */
let folders: string[] = [];

test.afterEach(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
  folders = [];
});

function createFolder(): string {
  const folder = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "grill-room-e2e-dialogs-")),
  );
  folders.push(folder);
  return folder;
}

/** Variables that would point git at the repository running the tests instead. */
const INHERITED_REPO_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"];

/** A repository whose `justfile` has a `verify` recipe, so `just verify` is what a detection suggests. */
function createRepoWithVerifyRecipe(): string {
  const root = createFolder();
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of INHERITED_REPO_VARIABLES) delete env[name];
  execFileSync("git", ["-C", root, "init", "-q"], { env, stdio: "ignore" });
  writeFileSync(path.join(root, "justfile"), "verify:\n    true\n");
  return root;
}

const VALID_TRACKER = [
  "tickets_dir: .tickets",
  'ticket_format: "{seq}-{slug}"',
  "commands:",
  "  claim: claim {id}",
];

/** Declares the tracker of the repository at `root`, as the front matter of its tracker document. */
function declareTracker(root: string, lines: string[]): void {
  mkdirSync(path.join(root, "docs/agents"), { recursive: true });
  writeFileSync(
    path.join(root, "docs/agents/issue-tracker.md"),
    ["---", ...lines, "---", ""].join("\n"),
  );
}

test("a decision half typed and cancelled is gone when the dialog opens again", async ({
  page,
  request,
}) => {
  const sessionId = await createSessionWithRound(request, {
    title: "Add decision, cancelled",
    scenario: "canned-interview",
  });
  await page.goto(`/sessions/${sessionId}`);
  const open = page.getByRole("button", { name: "Add my own decision" });
  const dialog = page.getByRole("dialog");
  const title = dialog.getByLabel("Question");
  const body = dialog.getByLabel("Detail (optional)");

  await open.click();
  await title.fill("How do we handle offline use?");
  await body.fill("On a plane, for one.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  await open.click();
  await expect(title).toHaveValue("");
  await expect(body).toHaveValue("");
});

test("a target and a note picked and cancelled are gone when the dialog opens again", async ({
  page,
  request,
}) => {
  const sessionId = await createSessionWithRound(request, {
    title: "Set aside, cancelled",
    scenario: "canned-interview",
  });
  await submitOpenRound(request, sessionId, [
    { answerKind: "accepted-recommendation" },
    { answerKind: "unknown" },
  ]);
  await page.goto(`/sessions/${sessionId}`);
  const open = page
    .getByTestId("loose-end")
    .getByRole("button", { name: "Set aside" });
  const dialog = page.getByRole("dialog");
  const target = dialog.getByRole("button", { name: /^Open question/ });
  const note = dialog.getByLabel("Note (optional)");

  await open.click();
  await target.click();
  await expect(target).toHaveAttribute("aria-pressed", "true");
  await note.fill("Not for the first version.");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  await open.click();
  await expect(note).toHaveValue("");
  await expect(dialog.locator("[aria-pressed]")).toHaveCount(3);
  await expect(dialog.locator('[aria-pressed="true"]')).toHaveCount(0);
});

test.describe("the docs folder", () => {
  const NOT_FOUND = "That folder does not exist.";

  /** The dialog of a session that reads `docsFolder`, after a save of a missing folder was refused. */
  async function refusedFolder(
    page: Page,
    request: APIRequestContext,
    title: string,
  ) {
    const docsFolder = createFolder();
    const sessionId = await createSessionWithRound(request, {
      title,
      scenario: "canned-interview",
      docsFolder,
    });
    await page.goto(`/sessions/${sessionId}`);
    const open = page
      .getByTestId("docs-folder-chip")
      .getByRole("button", { name: "Change" });
    await open.click();
    const dialog = page.getByRole("dialog");
    const folder = dialog.getByLabel("Folder", { exact: true });
    await expect(folder).toHaveValue(docsFolder);
    await folder.fill(path.join(docsFolder, "missing"));
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByText(NOT_FOUND)).toBeVisible();
    return { sessionId, docsFolder, open, dialog, folder };
  }

  test("a refused folder, cancelled, gives way to the saved one, without the error", async ({
    page,
    request,
  }) => {
    const { docsFolder, open, dialog, folder } = await refusedFolder(
      page,
      request,
      "Docs folder, cancelled",
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await open.click();
    await expect(folder).toHaveValue(docsFolder);
    await expect(dialog.getByText(NOT_FOUND)).toHaveCount(0);
  });

  test("a folder changed from outside replaces the refused one in the open dialog, without the error", async ({
    page,
    request,
  }) => {
    const { sessionId, dialog, folder } = await refusedFolder(
      page,
      request,
      "Docs folder, changed outside",
    );
    const other = createFolder();
    await callAction(request, "set-docs-folder", { sessionId, folder: other });

    await expect(folder).toHaveValue(other);
    await expect(dialog.getByText(NOT_FOUND)).toHaveCount(0);
  });
});

test.describe("a batch of changes", () => {
  async function openBatch(page: Page): Promise<Locator> {
    await page.getByTestId("header-overflow").click();
    await page
      .getByRole("menuitem", { name: "Apply a batch of changes…" })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    return dialog;
  }

  async function openSession(
    page: Page,
    request: APIRequestContext,
    title: string,
  ): Promise<void> {
    const sessionId = await createSessionWithRound(request, {
      title,
      scenario: "reopen-stale-review",
    });
    await page.goto(`/sessions/${sessionId}`);
    // The preview matches rows against the tree, so the tree has to be there.
    await expect(page.getByTestId("tree-row")).toHaveCount(1);
  }

  const ROW = "| What shape should this take? | A workspace. |";

  test("a preview, cancelled, is gone when the dialog opens again", async ({
    page,
    request,
  }) => {
    await openSession(page, request, "Batch preview, cancelled");
    const dialog = await openBatch(page);
    await dialog.getByRole("textbox").fill(ROW);
    await dialog.getByRole("button", { name: "Preview" }).click();
    await expect(dialog.getByTestId("batch-preview")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await openBatch(page);
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await expect(dialog.getByTestId("batch-preview")).toHaveCount(0);
  });

  test("text that does not parse, cancelled, is gone with its error when the dialog opens again", async ({
    page,
    request,
  }) => {
    await openSession(page, request, "Batch error, cancelled");
    const error = "That is not a JSON array this can read.";
    const dialog = await openBatch(page);
    await dialog.getByRole("textbox").fill("[not json");
    await dialog.getByRole("button", { name: "Preview" }).click();
    await expect(dialog.getByText(error)).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await openBatch(page);
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await expect(dialog.getByText(error)).toHaveCount(0);
  });

  test("a batch that ends while the dialog is closed shows its summary once", async ({
    page,
    request,
  }) => {
    await openSession(page, request, "Batch summary");
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/_agent-native/actions/apply-reopen-batch",
      async (route) => {
        const response = await route.fetch();
        await released;
        await route.fulfill({ response });
      },
    );

    const dialog = await openBatch(page);
    await dialog.getByRole("textbox").fill(ROW);
    await dialog.getByRole("button", { name: "Preview" }).click();
    await dialog.getByRole("button", { name: "Apply 1 change" }).click();
    await expect(
      dialog.getByRole("button", { name: "Applying…" }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    const ended = page.waitForResponse(/\/actions\/apply-reopen-batch$/);
    release();
    await ended;

    const summary = dialog.getByTestId("batch-summary");
    await openBatch(page);
    await expect(summary).toBeVisible();
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await expect(dialog).toBeHidden();

    await openBatch(page);
    await expect(dialog.getByRole("textbox")).toHaveValue("");
    await expect(summary).toHaveCount(0);
  });
});

test.describe("a project", () => {
  const LOOKUP = /\/actions\/suggest-project-defaults/;
  const UPDATE = /\/actions\/update-project$/;
  const NOT_FOUND = "That folder does not exist.";
  const ALREADY_REGISTERED = "This repository is already registered.";
  const OUTSIDE = "The export folder must be inside the repository.";
  const OVERLAP = /^The durable and working folders must be separate/;
  const DURABLE_HINT = /^Specs, decisions and intent/;
  const WORKING_HINT = /^Tickets, handoff and briefs/;
  const ROOT_HINT =
    "Any folder inside the repository. It is resolved to the git root; Grill Room never writes to git there.";

  function fieldsOf(dialog: Locator) {
    return {
      root: dialog.getByLabel("Repository folder"),
      name: dialog.getByLabel("Name"),
      verify: dialog.getByLabel("Verify command"),
      durable: dialog.getByLabel("Durable folder"),
      working: dialog.getByLabel("Working folder"),
      slug: dialog.getByLabel("Slug pattern"),
      tracker: dialog.getByLabel("Tracker"),
      visibility: dialog.getByLabel("Export folder visibility"),
      logging: dialog.getByLabel("Log build records"),
      recipe: dialog.getByTestId("project-delivery-recipe"),
      review: dialog.getByTestId("project-adversarial-review"),
      preflight: dialog.getByTestId("project-preflight-step"),
      inFlight: dialog.getByTestId("project-max-tickets-in-flight"),
      cancel: dialog.getByRole("button", { name: "Cancel" }),
    };
  }

  /** The line under each field: a hint, a suggestion or an error. */
  function hintsOf(dialog: Locator) {
    return {
      root: dialog.locator("#project-root-hint"),
      verify: dialog.locator("#project-verify-hint"),
      working: dialog.locator("#project-export-hint"),
      slug: dialog.locator("#project-slug-hint"),
      visibility: dialog.locator("#project-visibility-hint"),
      durable: dialog.locator("#project-durable-hint"),
      inFlight: dialog.locator("#project-max-tickets-in-flight-hint"),
    };
  }

  async function choose(page: Page, select: Locator, option: string) {
    await select.click();
    await page.getByRole("option", { name: option }).click();
    await expect(page.getByRole("listbox")).toBeHidden();
  }

  function editButton(page: Page, name: string): Locator {
    return page
      .getByTestId("project-row")
      .filter({ hasText: name })
      .getByRole("button", { name: "Edit" });
  }

  function newButton(page: Page): Locator {
    return page
      .getByTestId("projects-section")
      .getByRole("button", { name: "Add project" });
  }

  /**
   * Leaves a field that starts a detection, the folder or the working folder,
   * and waits until the form shows what was found. An edit opens with the focus
   * on the folder, so closing it starts a detection too, unless a test leaves
   * the folder this way first. An answer that comes after the form was closed
   * changes no other form.
   */
  async function leaveField(
    page: Page,
    dialog: Locator,
    field: Locator,
    root: string,
  ) {
    await field.focus();
    const answered = page.waitForResponse(
      (response) =>
        response.url().includes("/actions/suggest-project-defaults") &&
        response.ok(),
    );
    await page.keyboard.press("Tab");
    await answered;
    await expect(dialog.locator("#project-root-hint")).toHaveText(
      `Git root: ${root}`,
    );
  }

  test("an edit, cancelled, gives way to the saved project, and a new project starts empty", async ({
    page,
    request,
  }) => {
    const name = `Cancelled edit ${Date.now()}`;
    const root = createRepoWithVerifyRecipe();
    const project = await registerProject(request, {
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      durableExportFolder: "docs/architecture",
      name,
    });
    // Every field away from its default, so that a default or a leftover shows.
    await callAction(request, "update-project", {
      id: project.id,
      slugPattern: "{date}-{slug}",
      trackerKind: "beads",
      buildRecordLogging: true,
      visibility: "ignored",
      deliveryRecipe: "pull-request",
      adversarialReview: false,
      preflightStep: false,
      maxTicketsInFlight: 2,
    });

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    const hints = hintsOf(dialog);

    async function expectSavedProject() {
      await expect(fields.root).toHaveValue(root);
      await expect(hints.root).toHaveText(`Git root: ${root}`);
      await expect(fields.name).toHaveValue(name);
      await expect(fields.name).toHaveAttribute("placeholder", name);
      await expect(fields.verify).toHaveValue("pnpm test");
      await expect(fields.durable).toHaveValue("docs/architecture");
      await expect(fields.working).toHaveValue(".scratch");
      await expect(fields.slug).toHaveValue("{date}-{slug}");
      await expect(fields.tracker).toHaveText("Beads");
      await expect(fields.visibility).toHaveText("Ignored by git");
      await expect(fields.logging).toBeChecked();
      await expect(fields.recipe).toHaveText(/Pull request/);
      await expect(fields.review).not.toBeChecked();
      await expect(fields.preflight).not.toBeChecked();
      await expect(fields.inFlight).toHaveValue("2");
    }

    await editButton(page, name).click();
    await expectSavedProject();
    await leaveField(page, dialog, fields.root, root);
    await fields.name.fill("Another name");
    await fields.verify.fill("pnpm check");
    await fields.durable.fill("docs/other");
    await fields.slug.fill("other-{slug}");
    await choose(page, fields.tracker, "Markdown");
    await choose(page, fields.visibility, "Tracked by git");
    await fields.logging.click();
    await choose(page, fields.recipe, "Local merge");
    await fields.review.click();
    await fields.preflight.click();
    await fields.inFlight.fill("5");
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await editButton(page, name).click();
    await expectSavedProject();
    await leaveField(page, dialog, fields.root, root);
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await expect(fields.root).toHaveValue("");
    await expect(hints.root).toHaveText(ROOT_HINT);
    await expect(fields.name).toHaveValue("");
    await expect(fields.name).toHaveAttribute("placeholder", "");
    await expect(fields.verify).toHaveValue("");
    await expect(fields.durable).toHaveValue("");
    await expect(fields.working).toHaveValue("");
    await expect(fields.slug).toHaveValue("{slug}");
    await expect(fields.tracker).toHaveText("Markdown");
    await expect(fields.visibility).toHaveText("Tracked by git");
    await expect(fields.logging).not.toBeChecked();
  });

  test("suggestions for a new project, cancelled, are gone when the dialog opens again", async ({
    page,
  }) => {
    const root = createRepoWithVerifyRecipe();
    declareTracker(root, VALID_TRACKER);

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    const hints = hintsOf(dialog);
    await newButton(page).click();
    await fields.root.fill(root);
    await leaveField(page, dialog, fields.root, root);
    await expect(fields.working).toHaveValue(".tickets");
    // The visibility is read for the working folder, so it follows that field.
    await leaveField(page, dialog, fields.working, root);
    await expect(hints.visibility).toHaveText(/^Seeded from git check-ignore/);
    await expect(hints.root).toHaveText(`Git root: ${root}`);
    await expect(hints.verify).toHaveText(/^Suggested from/);
    await expect(hints.working).toHaveText(/^Suggested from/);
    await expect(hints.slug).toHaveText(/^Suggested from/);
    await expect(fields.name).toHaveAttribute(
      "placeholder",
      path.basename(root),
    );
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await expect(fields.root).toHaveValue("");
    await expect(hints.root).toHaveText(ROOT_HINT);
    await expect(fields.name).toHaveAttribute("placeholder", "");
    await expect(fields.verify).toHaveValue("");
    await expect(hints.verify).toHaveCount(0);
    await expect(fields.working).toHaveValue("");
    await expect(hints.working).toHaveText(/^Tickets, handoff and briefs/);
    await expect(fields.slug).toHaveValue("{slug}");
    await expect(hints.slug).toHaveText(/^The name of each session's folder/);
    await expect(hints.visibility).toHaveCount(0);
  });

  test("a refused folder for a new project, cancelled, leaves no error when the dialog opens again", async ({
    page,
  }) => {
    const missing = path.join(createFolder(), "missing");

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    const hints = hintsOf(dialog);
    await newButton(page).click();
    await fields.root.fill(missing);
    await page.keyboard.press("Tab");
    await expect(hints.root).toHaveText("That folder does not exist.");
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await expect(hints.root).toHaveText(ROOT_HINT);
    await expect(fields.root).toHaveAttribute("aria-invalid", "false");
  });

  test("a project whose tracker cannot be read says so, and the next one edited does not", async ({
    page,
    request,
  }) => {
    const suffix = Date.now();
    const broken = `Broken tracker ${suffix}`;
    const plain = `No tracker ${suffix}`;
    const brokenRoot = createRepoWithVerifyRecipe();
    declareTracker(brokenRoot, ["tickets_dir: .tickets"]);
    for (const [name, root] of [
      [broken, brokenRoot],
      [plain, createRepoWithVerifyRecipe()],
    ]) {
      await registerProject(request, {
        root,
        verifyCommand: "pnpm test",
        workingExportFolder: ".scratch",
        name,
      });
    }

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const diagnostic = dialog.getByText(/is missing "ticket_format"/);
    await editButton(page, broken).click();
    await expect(diagnostic).toBeVisible();
    await leaveField(page, dialog, fieldsOf(dialog).root, brokenRoot);
    await fieldsOf(dialog).cancel.click();
    await expect(dialog).toBeHidden();

    await editButton(page, plain).click();
    await expect(
      dialog.getByText(/^Re-read docs\/agents\/issue-tracker\.md/),
    ).toBeVisible();
    await expect(diagnostic).toHaveCount(0);
  });

  test("a new project opened after an edit takes the suggested verify command and tracker values", async ({
    page,
    request,
  }) => {
    const name = `Edit before new ${Date.now()}`;
    const root = createRepoWithVerifyRecipe();
    declareTracker(root, VALID_TRACKER);
    await registerProject(request, {
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name,
    });

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    await editButton(page, name).click();
    await leaveField(page, dialog, fields.root, root);
    // Set by hand, so the form holds that the operator chose these values.
    await fields.verify.fill("pnpm check");
    await fields.slug.fill("other-{slug}");
    await choose(page, fields.visibility, "Ignored by git");
    await fields.working.fill(".other");
    await leaveField(page, dialog, fields.working, root);
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await fields.root.fill(root);
    await leaveField(page, dialog, fields.root, root);
    await expect(fields.verify).toHaveValue("just verify");
    await expect(fields.working).toHaveValue(".tickets");
    await expect(fields.slug).toHaveValue("{seq}-{slug}");
    // The visibility is read for the working folder, so it follows that field.
    await leaveField(page, dialog, fields.working, root);
    await expect(hintsOf(dialog).visibility).toHaveText(
      /^Seeded from git check-ignore/,
    );
  });

  test("the saved values stay when the project is edited after a new one was cancelled", async ({
    page,
    request,
  }) => {
    const name = `New before edit ${Date.now()}`;
    const root = createRepoWithVerifyRecipe();
    declareTracker(root, VALID_TRACKER);
    const project = await registerProject(request, {
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name,
    });
    await callAction(request, "update-project", {
      id: project.id,
      slugPattern: "{date}-{slug}",
      visibility: "ignored",
    });

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    await newButton(page).click();
    await expect(fields.root).toBeFocused();
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await editButton(page, name).click();
    await leaveField(page, dialog, fields.root, root);
    await expect(fields.verify).toHaveValue("pnpm test");
    await expect(fields.working).toHaveValue(".scratch");
    await expect(fields.slug).toHaveValue("{date}-{slug}");
    await expect(fields.visibility).toHaveText("Ignored by git");
  });

  test("a project changed from outside fills the open form, and the focus stays where it was", async ({
    page,
    request,
  }) => {
    const name = `Changed outside ${Date.now()}`;
    const project = await registerProject(request, {
      root: createRepoWithVerifyRecipe(),
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name,
    });

    await page.goto(`/projects/${project.id}`);
    await page.getByTestId("project-tab-settings").click();
    await page.getByTestId("project-page-edit").click();
    const fields = fieldsOf(page.getByRole("dialog"));
    await expect(fields.name).toHaveValue(name);
    await fields.verify.focus();

    await callAction(request, "update-project", {
      id: project.id,
      name: `${name}, renamed`,
    });

    await expect(fields.name).toHaveValue(`${name}, renamed`);
    await expect(fields.verify).toBeFocused();
  });

  /**
   * Answers the next request whose URL matches, and no other. It counts the
   * requests itself: when a route limited with `times` is the last one to end,
   * Playwright lets the requests that other routes still hold go on.
   */
  async function answerNext(
    page: Page,
    url: RegExp,
    answer: (route: Route) => Promise<void>,
  ) {
    let answered = false;
    await page.route(url, async (route) => {
      if (answered) return route.fallback();
      answered = true;
      await answer(route);
    });
  }

  /**
   * Holds back the next answer to a request whose URL matches, until `release`.
   * `asked` ends when the server has answered, so its answer no longer depends
   * on what the test does next. `release` ends once the page has handled it.
   */
  async function holdNext(page: Page, url: RegExp) {
    let letGo = () => {};
    const released = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let held: (request: Request) => void = () => {};
    const asked = new Promise<Request>((resolve) => {
      held = resolve;
    });
    await answerNext(page, url, async (route) => {
      const response = await route.fetch();
      held(route.request());
      await released;
      await route.fulfill({ response });
    });
    return {
      asked,
      release: async () => {
        const request = await asked;
        letGo();
        const response = await request.response();
        await response?.finished();
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              );
            }),
        );
      },
    };
  }

  /** Answers the next save of an edit with this refusal. */
  async function refuseNextSave(page: Page, errorCode: string) {
    await answerNext(page, UPDATE, (route) =>
      route.fulfill({ status: 400, json: { error: errorCode, errorCode } }),
    );
  }

  /** A registered project, and the form that edits it, with the focus on the repository folder. */
  async function registerAndOpenEdit(
    page: Page,
    request: APIRequestContext,
    title: string,
  ) {
    const name = `${title} ${Date.now()}`;
    const root = createRepoWithVerifyRecipe();
    await registerProject(request, {
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name,
    });
    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    await editButton(page, name).click();
    await expect(fields.root).toBeFocused();
    return {
      name,
      root,
      dialog,
      fields,
      hints: hintsOf(dialog),
      save: dialog.getByTestId("project-save"),
    };
  }

  function createFolderInside(root: string, name: string): string {
    const folder = path.join(root, name);
    mkdirSync(folder);
    return folder;
  }

  test("a refused save keeps its error when a folder lookup answers", async ({
    page,
    request,
  }) => {
    const { root, fields, hints, save } = await registerAndOpenEdit(
      page,
      request,
      "Refused save",
    );

    const changedFolder = await holdNext(page, LOOKUP);
    await fields.root.fill(createFolderInside(root, "packages"));
    await page.keyboard.press("Tab");
    await changedFolder.asked;
    await fields.durable.fill(".scratch/specs");
    await save.click();
    await expect(hints.durable).toHaveText(OVERLAP);
    await expect(hints.working).toHaveText(OVERLAP);

    await changedFolder.release();
    await expect(hints.root).toHaveText(`Git root: ${root}`);
    await expect(hints.durable).toHaveText(OVERLAP);
    await expect(hints.working).toHaveText(OVERLAP);

    const sameFolder = await holdNext(page, LOOKUP);
    await fields.working.focus();
    await page.keyboard.press("Tab");
    await sameFolder.release();
    await expect(hints.root).toHaveText(`Git root: ${root}`);
    await expect(hints.durable).toHaveText(OVERLAP);
    await expect(hints.working).toHaveText(OVERLAP);
  });

  test("a good folder clears the error of an earlier lookup", async ({
    page,
  }) => {
    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    const hints = hintsOf(dialog);
    const root = createRepoWithVerifyRecipe();
    const later = path.join(root, "later");
    await newButton(page).click();

    await test.step("the folder is created after it was not found", async () => {
      await fields.root.fill(later);
      await page.keyboard.press("Tab");
      await expect(hints.root).toHaveText(NOT_FOUND);
      mkdirSync(later);
      await leaveField(page, dialog, fields.root, root);
      await expect(fields.root).toHaveAttribute("aria-invalid", "false");
    });

    await test.step("a good working folder is typed after a refused one", async () => {
      await fields.working.fill("../outside");
      await page.keyboard.press("Tab");
      await expect(hints.working).toHaveText(OUTSIDE);
      await fields.working.fill(".scratch");
      await expect(hints.working).toHaveText(WORKING_HINT);
      await leaveField(page, dialog, fields.working, root);
      await expect(hints.working).toHaveText(WORKING_HINT);
    });

    await test.step("a good working folder is typed before the refusal comes", async () => {
      const refused = await holdNext(page, LOOKUP);
      await fields.working.fill("../outside");
      await page.keyboard.press("Tab");
      await refused.asked;
      await fields.working.fill(".scratch");
      await refused.release();
      await expect(hints.working).toHaveText(OUTSIDE);
      await leaveField(page, dialog, fields.working, root);
      await expect(hints.working).toHaveText(WORKING_HINT);
    });
  });

  test("editing the repository folder clears the errors under the folders", async ({
    page,
    request,
  }) => {
    const other = createRepoWithVerifyRecipe();
    await registerProject(request, {
      root: other,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name: `Registered already ${Date.now()}`,
    });
    const { root, dialog, fields, hints, save } = await registerAndOpenEdit(
      page,
      request,
      "Folder edited",
    );
    await leaveField(page, dialog, fields.root, root);

    // Soft, so that a run against a form that keeps these errors reports each case.
    await test.step("an overlap refused by a save", async () => {
      await fields.durable.fill(".scratch/specs");
      await save.click();
      await expect(hints.durable).toHaveText(OVERLAP);
      await expect(hints.working).toHaveText(OVERLAP);

      const next = await holdNext(page, LOOKUP);
      await fields.root.fill(createFolderInside(root, "packages"));
      await expect.soft(hints.durable).toHaveText(DURABLE_HINT);
      await expect.soft(hints.working).toHaveText(WORKING_HINT);
      await page.keyboard.press("Tab");
      await next.release();
    });

    await test.step("a working folder refused by a lookup", async () => {
      await fields.durable.fill("docs/specs");
      await fields.working.fill("../outside");
      await page.keyboard.press("Tab");
      await expect(hints.working).toHaveText(OUTSIDE);

      const next = await holdNext(page, LOOKUP);
      await fields.root.fill(root);
      await expect.soft(hints.working).toHaveText(WORKING_HINT);
      await page.keyboard.press("Tab");
      await next.release();
      await fields.working.fill(".scratch");
      await leaveField(page, dialog, fields.working, root);
    });

    await test.step("a repository refused by a save", async () => {
      await fields.root.fill(other);
      await leaveField(page, dialog, fields.root, other);
      await save.click();
      await expect(hints.root).toHaveText(ALREADY_REGISTERED);

      const next = await holdNext(page, LOOKUP);
      await fields.root.fill(root);
      await expect(hints.root).toHaveText(ROOT_HINT);
      await page.keyboard.press("Tab");
      await next.release();
      await expect(hints.root).toHaveText(`Git root: ${root}`);
    });

    await test.step("a repository refused by a lookup", async () => {
      await fields.root.fill(path.join(root, "missing"));
      await page.keyboard.press("Tab");
      await expect(hints.root).toHaveText(NOT_FOUND);

      const next = await holdNext(page, LOOKUP);
      await fields.root.fill(root);
      await expect(hints.root).toHaveText(ROOT_HINT);
      await page.keyboard.press("Tab");
      await next.release();
      await expect(hints.root).toHaveText(`Git root: ${root}`);
    });
  });

  test("a refused save shows its own error over the one of a lookup", async ({
    page,
    request,
  }) => {
    const other = createRepoWithVerifyRecipe();
    await registerProject(request, {
      root: other,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name: `Registered already ${Date.now()}`,
    });
    const { root, fields, hints } = await registerAndOpenEdit(
      page,
      request,
      "Both refused",
    );

    const missing = await holdNext(page, LOOKUP);
    await fields.root.fill(path.join(root, "missing"));
    await page.keyboard.press("Tab");
    await missing.asked;
    // Enter saves without leaving the field, so no newer lookup replaces the held one.
    await fields.root.fill(other);
    await page.keyboard.press("Enter");
    await expect(hints.root).toHaveText(ALREADY_REGISTERED);

    await missing.release();
    await expect(hints.root).toHaveText(ALREADY_REGISTERED);
  });

  test("a lookup of a cancelled edit changes nothing in a new project", async ({
    page,
    request,
  }) => {
    const { dialog, fields, hints } = await registerAndOpenEdit(
      page,
      request,
      "Cancelled, then new",
    );
    const lookup = await holdNext(page, LOOKUP);
    await fields.cancel.click();
    await lookup.asked;
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await expect(fields.root).toHaveValue("");
    // Soft, so that a run against a form that takes the answer reports that too.
    await expect.soft(hints.root).toHaveText(ROOT_HINT);

    await lookup.release();
    await expect.soft(hints.root).toHaveText(ROOT_HINT);
    await expect.soft(fields.verify).toHaveValue("");
    await expect.soft(fields.name).toHaveAttribute("placeholder", "");
  });

  test("a failed lookup of a cancelled edit shows no error in a new project", async ({
    page,
    request,
  }) => {
    const { root, dialog, fields, hints } = await registerAndOpenEdit(
      page,
      request,
      "Cancelled, then failed",
    );
    const lookup = await holdNext(page, LOOKUP);
    await fields.root.fill(path.join(root, "missing"));
    await fields.cancel.click();
    await lookup.asked;
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await expect(fields.root).toHaveValue("");
    await lookup.release();
    await expect(hints.root).toHaveText(ROOT_HINT);
    await expect(fields.root).toHaveAttribute("aria-invalid", "false");
  });

  test("a lookup of a cancelled edit changes nothing in the next project edited", async ({
    page,
    request,
  }) => {
    const nextName = `Edited next ${Date.now()}`;
    const nextRoot = createRepoWithVerifyRecipe();
    await registerProject(request, {
      root: nextRoot,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name: nextName,
    });
    const { dialog, fields, hints } = await registerAndOpenEdit(
      page,
      request,
      "Cancelled, then another",
    );
    const lookup = await holdNext(page, LOOKUP);
    await fields.cancel.click();
    await lookup.asked;
    await expect(dialog).toBeHidden();

    await editButton(page, nextName).click();
    await expect(fields.name).toHaveValue(nextName);
    await lookup.release();
    await expect(hints.root).toHaveText(`Git root: ${nextRoot}`);
    await expect(fields.name).toHaveAttribute("placeholder", nextName);
  });

  test("a lookup that was running when the project changed outside changes nothing", async ({
    page,
    request,
  }) => {
    const name = `Changed during a lookup ${Date.now()}`;
    const renamed = `${name}, renamed`;
    const root = createRepoWithVerifyRecipe();
    const project = await registerProject(request, {
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name,
    });
    await page.goto(`/projects/${project.id}`);
    await page.getByTestId("project-tab-settings").click();
    await page.getByTestId("project-page-edit").click();
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    const hints = hintsOf(dialog);
    await expect(fields.name).toHaveValue(name);

    const lookup = await holdNext(page, LOOKUP);
    await fields.root.fill(createRepoWithVerifyRecipe());
    await page.keyboard.press("Tab");
    await lookup.asked;
    await callAction(request, "update-project", {
      id: project.id,
      name: renamed,
    });
    await expect(fields.name).toHaveValue(renamed);
    await expect(fields.root).toHaveValue(root);
    // Soft, so that a run against a form that takes the answer reports that too.
    await expect.soft(hints.root).toHaveText(`Git root: ${root}`);

    await lookup.release();
    await expect.soft(hints.root).toHaveText(`Git root: ${root}`);
    await expect.soft(fields.name).toHaveAttribute("placeholder", renamed);
  });

  test("a late lookup of a cancelled edit does not replace the results of the new project's own", async ({
    page,
    request,
  }) => {
    const { dialog, fields, hints } = await registerAndOpenEdit(
      page,
      request,
      "Cancelled, then its own",
    );
    const lookup = await holdNext(page, LOOKUP);
    await fields.cancel.click();
    await lookup.asked;
    await expect(dialog).toBeHidden();

    const ownRoot = createRepoWithVerifyRecipe();
    await newButton(page).click();
    await fields.root.fill(ownRoot);
    await leaveField(page, dialog, fields.root, ownRoot);
    // Two lookups: closing and opening the form have numbers of their own.
    await leaveField(page, dialog, fields.root, ownRoot);

    await lookup.release();
    await expect(hints.root).toHaveText(`Git root: ${ownRoot}`);
    await expect(fields.name).toHaveAttribute(
      "placeholder",
      path.basename(ownRoot),
    );
    await expect(fields.verify).toHaveValue("just verify");
  });

  test("a refused save, cancelled, is gone when the dialog opens again", async ({
    page,
    request,
  }) => {
    const { name, root, dialog, fields, hints, save } =
      await registerAndOpenEdit(page, request, "Refused, cancelled");
    await leaveField(page, dialog, fields.root, root);
    await fields.inFlight.fill("11");
    await save.click();
    await expect(hints.inFlight).toHaveText(
      "Tickets in flight must be a whole number from 1 to 10.",
    );
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await editButton(page, name).click();
    await expect(hints.inFlight).toHaveText(/^How many tickets/);
    await expect(fields.inFlight).toHaveAttribute("aria-invalid", "false");
  });

  test("a save refused with an unknown code says so in a toast", async ({
    page,
    request,
  }) => {
    const { root, dialog, fields, save } = await registerAndOpenEdit(
      page,
      request,
      "Unknown refusal",
    );
    await leaveField(page, dialog, fields.root, root);
    await refuseNextSave(page, "a-code-the-form-does-not-know");
    await save.click();
    await expect(page.locator("[data-sonner-toast]")).toContainText(
      "a-code-the-form-does-not-know",
    );
  });

  test("a save and an edit clear the errors they cleared before", async ({
    page,
    request,
  }) => {
    const { root, dialog, fields, hints, save } = await registerAndOpenEdit(
      page,
      request,
      "Errors cleared",
    );
    const missing = path.join(root, "missing");
    const inFlightError =
      "Tickets in flight must be a whole number from 1 to 10.";
    await leaveField(page, dialog, fields.root, root);

    await test.step("a save clears every error while it runs", async () => {
      await fields.inFlight.fill("11");
      await save.click();
      await expect(hints.inFlight).toHaveText(inFlightError);
      await fields.root.fill(missing);
      await page.keyboard.press("Tab");
      await expect(hints.root).toHaveText(NOT_FOUND);
      await expect(hints.inFlight).toHaveText(inFlightError);

      const running = await holdNext(page, UPDATE);
      await save.click();
      await running.asked;
      await expect(
        dialog.getByRole("button", { name: "Saving…" }),
      ).toBeVisible();
      await expect(hints.root).toHaveText(ROOT_HINT);
      await expect(hints.inFlight).toHaveText(/^How many tickets/);
      await running.release();
      await expect(save).toBeEnabled();
    });

    await test.step("an edit of either export folder clears the errors under both", async () => {
      await fields.inFlight.fill("3");
      await fields.root.fill(root);
      await leaveField(page, dialog, fields.root, root);
      await fields.durable.fill(".scratch/specs");
      await save.click();
      await expect(hints.durable).toHaveText(OVERLAP);
      await expect(hints.working).toHaveText(OVERLAP);
      await fields.working.fill(".other");
      await expect(hints.durable).toHaveText(DURABLE_HINT);
      await expect(hints.working).toHaveText(WORKING_HINT);

      await fields.working.fill("../outside");
      await page.keyboard.press("Tab");
      await expect(hints.working).toHaveText(OUTSIDE);
      await fields.durable.fill("docs/specs");
      await expect(hints.working).toHaveText(WORKING_HINT);
      await fields.working.fill(".scratch");
      await leaveField(page, dialog, fields.working, root);
    });

    await fields.root.fill(missing);
    for (const { errorCode, field, hint, error, edited } of [
      {
        errorCode: "verify-command-required",
        field: fields.verify,
        hint: hints.verify,
        error: "Enter the command that verifies a change.",
        edited: "pnpm check",
      },
      {
        errorCode: "invalid-slug-pattern",
        field: fields.slug,
        hint: hints.slug,
        error: "The slug pattern names one folder: no / or ..",
        edited: "{date}-{slug}",
      },
      {
        errorCode: "invalid-max-tickets-in-flight",
        field: fields.inFlight,
        hint: hints.inFlight,
        error: inFlightError,
        edited: "2",
      },
    ]) {
      await test.step(`an edit clears only its own ${errorCode}`, async () => {
        // The lookup fails after the refusal, since a save clears its error too.
        const lookup = await holdNext(page, LOOKUP);
        await fields.root.focus();
        await page.keyboard.press("Tab");
        await lookup.asked;
        await refuseNextSave(page, errorCode);
        await save.click();
        await expect(hint).toHaveText(error);
        await lookup.release();
        await expect(hints.root).toHaveText(NOT_FOUND);
        await expect(hint).toHaveText(error);

        await field.fill(edited);
        await expect(field).toHaveAttribute("aria-invalid", "false");
        await expect(dialog.getByText(error)).toHaveCount(0);
        await expect(hints.root).toHaveText(NOT_FOUND);
      });
    }
  });
});
