import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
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
      cancel: dialog.getByRole("button", { name: "Cancel" }),
    };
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

  /** Leaves the folder field, and waits until the form shows what the detection found there. */
  async function leaveFolder(page: Page, dialog: Locator, root: string) {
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
    const project = await registerProject(request, {
      root: createRepoWithVerifyRecipe(),
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
      name,
    });
    // Every field away from its default, so that a leftover shows.
    await callAction(request, "update-project", {
      id: project.id,
      slugPattern: "{date}-{slug}",
      trackerKind: "beads",
      buildRecordLogging: true,
      visibility: "ignored",
    });

    await page.goto("/projects");
    const dialog = page.getByRole("dialog");
    const fields = fieldsOf(dialog);
    await editButton(page, name).click();
    await expect(fields.name).toHaveValue(name);
    await fields.name.fill("Another name");
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await editButton(page, name).click();
    await expect(fields.name).toHaveValue(name);
    await expect(fields.slug).toHaveValue("{date}-{slug}");
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await expect(fields.root).toHaveValue("");
    await expect(fields.name).toHaveValue("");
    await expect(fields.verify).toHaveValue("");
    await expect(fields.durable).toHaveValue("");
    await expect(fields.working).toHaveValue("");
    await expect(fields.slug).toHaveValue("{slug}");
    await expect(fields.tracker).toHaveText("Markdown");
    await expect(fields.visibility).toHaveText("Tracked by git");
    await expect(fields.logging).not.toBeChecked();
  });

  test("a new project opened after an edit takes the suggested verify command", async ({
    page,
    request,
  }) => {
    const name = `Edit before new ${Date.now()}`;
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
    // Typed by hand, so the form holds that the command was set.
    await fields.verify.fill("pnpm check");
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await newButton(page).click();
    await fields.root.fill(root);
    await leaveFolder(page, dialog, root);
    await expect(fields.verify).toHaveValue("just verify");
  });

  test("a saved verify command stays when the project is edited after a new one was cancelled", async ({
    page,
    request,
  }) => {
    const name = `New before edit ${Date.now()}`;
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
    await newButton(page).click();
    await expect(fields.root).toBeFocused();
    await fields.cancel.click();
    await expect(dialog).toBeHidden();

    await editButton(page, name).click();
    await fields.root.focus();
    await leaveFolder(page, dialog, root);
    await expect(fields.verify).toHaveValue("pnpm test");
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
});
