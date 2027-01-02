import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { eq } from "@agent-native/core/db/schema";
import { describe, expect, it } from "vitest";

import { storeBriefGrounding } from "../server/brief-grounding.js";
import { exportRetirement, planExportBundle } from "../server/export-bundle.js";
import {
  EXPORT_MANIFEST_FILE,
  formatLocalDate,
  hashExportContent,
  parseExportManifest,
} from "../server/export.js";
import {
  bundlePathFor,
  fillBundlePath,
  FILE_BOUNDARIES_SLOT,
  handoffFingerprint,
  loadHandoffSource,
  renderBrief,
} from "../server/handoff.js";
import type { HandoffScoutResult } from "../server/interviewer/index.js";
import { aHandoffScoutResult } from "../server/interviewer/test-fixtures.js";
import { getProject } from "../server/projects.js";
import { storeReadiness, storeReadinessOverride } from "../server/readiness.js";
import type { ProjectVisibility } from "../shared/session-constants.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import { seedExploration } from "../test/exploration.js";
import { useTempGitRepos } from "../test/git-repos.js";
import createSession from "./create-session.js";
import exportSession from "./export-session.js";
import generateHandoff from "./generate-handoff.js";
import getHandoff from "./get-handoff.js";
import listTickets from "./list-tickets.js";
import previewExport from "./preview-export.js";
import registerProject from "./register-project.js";
import setAdrWorthy from "./set-adr-worthy.js";
import setTicketBlockedBy from "./set-ticket-blocked-by.js";
import updateHandoff from "./update-handoff.js";
import waiveRuleConflict from "./waive-rule-conflict.js";

const repos = useTempGitRepos();

const SPEC_MARKDOWN = [
  "## Problem Statement",
  "",
  "A settled idea.",
  "",
  "## Solution",
  "",
  "A workspace.",
].join("\n");

async function aProject(
  options: {
    workingExportFolder?: string;
    slugPattern?: string;
    files?: Record<string, string>;
    gitignore?: string;
    commit?: boolean;
    visibility?: ProjectVisibility;
  } = {},
) {
  const root = repos.create({
    files: options.files,
    gitignore: options.gitignore,
    commit: options.commit,
  });
  const project = await registerProject.run({
    root,
    verifyCommand: "pnpm test",
    workingExportFolder: options.workingExportFolder ?? ".scratch",
    slugPattern: options.slugPattern,
    visibility: options.visibility,
  });
  return { root, project };
}

async function aSession(title: string, projectId?: string) {
  return createSession.run({
    title,
    idea: "A local app that grills me about an idea until it is decided.",
    projectId,
  });
}

/**
 * `ticketsCurrent: true` sets `ticketsGeneratedAt` to the same timestamp as
 * `updatedAt`, so the spec's tickets are current by construction.
 */
async function insertSpec(
  sessionId: string,
  overrides: Partial<typeof schema.specs.$inferInsert> & {
    ticketsCurrent?: boolean;
  } = {},
) {
  const { ticketsCurrent, ...rest } = overrides;
  const now = new Date().toISOString();
  const [row] = await getDb()
    .insert(schema.specs)
    .values({
      id: randomUUID(),
      sessionId,
      markdown: SPEC_MARKDOWN,
      current: true,
      ticketsGeneratedAt: ticketsCurrent ? now : null,
      createdAt: now,
      updatedAt: now,
      ...rest,
    })
    .returning();
  return row!;
}

async function insertTicket(
  sessionId: string,
  overrides: Partial<typeof schema.tickets.$inferInsert> & {
    number: number;
    slug: string;
  },
) {
  const now = new Date().toISOString();
  const id = overrides.id ?? randomUUID();
  await getDb()
    .insert(schema.tickets)
    .values({
      sessionId,
      title: `Ticket ${overrides.number}`,
      body: `Do the work of ticket ${overrides.number}.`,
      status: "ready",
      blockedByJson: "[]",
      createdAt: now,
      updatedAt: now,
      ...overrides,
      id,
    });
  return id;
}

/** A confirmed-style session in a fresh project with a current spec and two tickets, 02 blocked by 01. */
async function aReadySession(
  options: {
    title?: string;
    workingExportFolder?: string;
    slugPattern?: string;
    files?: Record<string, string>;
    gitignore?: string;
    commit?: boolean;
    visibility?: ProjectVisibility;
  } = {},
) {
  const { root, project } = await aProject(options);
  const session = await aSession(options.title ?? "Grill Room", project.id);
  const blockerId = await insertTicket(session.id, {
    number: 1,
    slug: "build-the-workspace",
  });
  await insertTicket(session.id, {
    number: 2,
    slug: "store-on-disk",
    blockedByJson: JSON.stringify([blockerId]),
  });
  const spec = await insertSpec(session.id, { ticketsCurrent: true });
  return { root, project, session, spec };
}

async function ticketIdFor(sessionId: string, number: number): Promise<string> {
  const { tickets } = await listTickets.run({ sessionId });
  return tickets.find((ticket) => ticket.number === number)!.id;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function readManifest(bundleDir: string) {
  return JSON.parse(
    await fs.readFile(path.join(bundleDir, EXPORT_MANIFEST_FILE), "utf8"),
  );
}

/** The paths the bundle's manifest lists, in order. */
async function manifestPaths(bundleDir: string): Promise<string[]> {
  return (await readManifest(bundleDir)).files.map(
    (file: { path: string }) => file.path,
  );
}

/** Every file under `folder`, as absolute paths, not following symlinks. */
async function listFiles(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const absolute = path.join(folder, entry.name);
    if (entry.isDirectory()) found.push(...(await listFiles(absolute)));
    else found.push(absolute);
  }
  return found.sort();
}

describe("preview-export and export-session", () => {
  useTestDatabase();

  it("throws for a session id that does not exist", async () => {
    await expect(previewExport.run({ sessionId: "missing" })).rejects.toThrow(
      "Session not found: missing",
    );
    await expect(
      exportSession.run({ sessionId: "missing", slug: "x" }),
    ).rejects.toThrow("Session not found: missing");
  });

  it("refuses to preview or export a session without a project", async () => {
    const session = await aSession("Grill Room");
    await insertSpec(session.id);

    await expect(
      previewExport.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "no-project",
    });
    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "no-project" });
  });

  it("refuses when the session has no spec, or the spec is not current", async () => {
    const { project } = await aProject();
    const noSpec = await aSession("No spec", project.id);
    await expect(
      previewExport.run({ sessionId: noSpec.id }),
    ).rejects.toMatchObject({
      errorCode: "spec-missing",
    });

    const stale = await aSession("Stale spec", project.id);
    await insertSpec(stale.id, { current: false });
    await expect(
      exportSession.run({ sessionId: stale.id, slug: "stale" }),
    ).rejects.toMatchObject({ errorCode: "spec-not-current" });
  });

  describe("export gate: a current handoff is required", () => {
    it("refuses to export without a handoff, writing nothing", async () => {
      const { root, session } = await aReadySession();

      const preview = await previewExport.run({ sessionId: session.id });
      expect(preview.exportBlocked).toBe(true);
      expect(preview.exportBlockedReason).toBe("handoff-missing");
      // Everything else in the preview still renders; only the gate blocks.
      expect(preview.files.length).toBeGreaterThan(0);

      await expect(
        exportSession.run({ sessionId: session.id, slug: "grill-room" }),
      ).rejects.toMatchObject({ errorCode: "handoff-missing" });
      expect(await pathExists(path.join(root, ".scratch"))).toBe(false);
    });

    it("refuses to export a stale handoff (e.g. after a blocker edit), writing nothing", async () => {
      const { root, session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });

      // Removing ticket 2's blocker changes the handoff's fingerprint without
      // touching the spec's `ticketsGeneratedAt`.
      await setTicketBlockedBy.run({
        ticketId: await ticketIdFor(session.id, 2),
        blockedBy: [],
      });

      const preview = await previewExport.run({ sessionId: session.id });
      expect(preview.exportBlocked).toBe(true);
      expect(preview.exportBlockedReason).toBe("handoff-stale");

      await expect(
        exportSession.run({ sessionId: session.id, slug: "grill-room" }),
      ).rejects.toMatchObject({ errorCode: "handoff-stale" });
      expect(await pathExists(path.join(root, ".scratch"))).toBe(false);
    });

    it("succeeds once the handoff is regenerated", async () => {
      const { session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      await setTicketBlockedBy.run({
        ticketId: await ticketIdFor(session.id, 2),
        blockedBy: [],
      });
      await generateHandoff.run({ sessionId: session.id });

      const preview = await previewExport.run({ sessionId: session.id });
      expect(preview.exportBlocked).toBe(false);
      expect(preview.exportBlockedReason).toBeNull();

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.handoffExported).toBe(true);
    });
  });

  it("previews without side effects, and writes exactly the files the preview listed", async () => {
    const { root, session } = await aReadySession({
      workingExportFolder: "docs/features",
    });
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({ sessionId: session.id });
    const bundleDir = path.join(root, "docs", "features", "grill-room");
    const durableBundleDir = path.join(root, "docs", "specs", "grill-room");

    expect(preview).toMatchObject({
      projectRoot: root,
      workingExportFolder: "docs/features",
      proposedSlug: "grill-room",
      slug: "grill-room",
      folderName: "grill-room",
      bundleDir,
      bundleExists: false,
      removals: [],
      trackerDiagnostic: null,
      ticketsExported: true,
      exportBlocked: false,
      exportBlockedReason: null,
      bundlePath: "docs/features/grill-room",
    });
    expect(preview.files).toEqual([
      path.join(durableBundleDir, "spec.md"),
      path.join(durableBundleDir, "intent.md"),
      path.join(durableBundleDir, EXPORT_MANIFEST_FILE),
      path.join(bundleDir, "HANDOFF.md"),
      path.join(bundleDir, "issues", "01-build-the-workspace.md"),
      path.join(bundleDir, "issues", "02-store-on-disk.md"),
      path.join(bundleDir, "briefs", "01-build-the-workspace.md"),
      path.join(bundleDir, "briefs", "02-store-on-disk.md"),
      path.join(bundleDir, EXPORT_MANIFEST_FILE),
    ]);
    expect(await pathExists(path.join(root, "docs"))).toBe(false);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: preview.slug,
    });

    expect(result.written).toEqual(preview.files);
    expect(result.bundleDir).toBe(bundleDir);
    expect(
      [
        ...(await listFiles(durableBundleDir)),
        ...(await listFiles(bundleDir)),
      ].sort(),
    ).toEqual([...preview.files].sort());
  });

  it("creates missing folders and lays the bundle out as spec.md plus issues/NN-slug.md", async () => {
    const { root, session, spec } = await aReadySession({
      workingExportFolder: "a/b/c",
    });
    await generateHandoff.run({ sessionId: session.id });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, "a", "b", "c", "grill-room");
    const durableBundleDir = path.join(root, "docs", "specs", "grill-room");
    expect(
      await fs.readFile(path.join(durableBundleDir, "spec.md"), "utf8"),
    ).toBe(`# Grill Room\n\nStatus: ready-for-agent\n\n${spec.markdown}`);
    expect(
      await fs.readFile(
        path.join(bundleDir, "issues", "01-build-the-workspace.md"),
        "utf8",
      ),
    ).toBe(
      "# 01 Ticket 1\n\nStatus: ready-for-agent\nBlocked by: none\n\nDo the work of ticket 1.",
    );
    expect(
      await fs.readFile(
        path.join(bundleDir, "issues", "02-store-on-disk.md"),
        "utf8",
      ),
    ).toBe(
      "# 02 Ticket 2\n\nStatus: ready-for-agent\nBlocked by: 01\n\nDo the work of ticket 2.",
    );
    expect(
      await fs.readFile(path.join(durableBundleDir, "intent.md"), "utf8"),
    ).toBe(
      [
        "# Intent: Grill Room",
        "",
        "## Problem Statement",
        "",
        "A settled idea.",
        "",
        "## Solution",
        "",
        "A workspace.",
        "",
        "## The original idea, before the interview",
        "",
        "A local app that grills me about an idea until it is decided.",
        "",
        "## Readiness before the interview",
        "",
        "Not judged for this version of the idea.",
        "",
      ].join("\n"),
    );
    const handoffOpening =
      "# Handoff: Grill Room\n\n## Problem Statement\n\nA settled idea.\n\n## Solution\n\nA workspace.\n\n## The original idea, before the interview\n\nA local app that grills me about an idea until it is decided.\n\n## Where things are\n\n";
    const exportedHandoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(exportedHandoff.slice(0, handoffOpening.length)).toBe(
      handoffOpening,
    );
    const stored = await getHandoff.run({ sessionId: session.id });
    expect(stored.handoff!.markdown.startsWith(handoffOpening)).toBe(true);
    expect(await manifestPaths(durableBundleDir)).toEqual([
      "spec.md",
      "intent.md",
    ]);
    expect(await manifestPaths(bundleDir)).toEqual([
      "HANDOFF.md",
      "issues/01-build-the-workspace.md",
      "issues/02-store-on-disk.md",
      "briefs/01-build-the-workspace.md",
      "briefs/02-store-on-disk.md",
    ]);
  });

  it("intent.md records a stored not-ready override", async () => {
    const { root, session } = await aReadySession();
    const readinessJson = storeReadiness(
      session.idea,
      {
        evidence: [],
        objective: "Grill an idea.",
        objectiveIsProcess: false,
        expectedOutcome: "A decided idea.",
        unknowns: [],
        verdict: "not-ready",
        missing: ["Who pays", "A single buildable thing"],
      },
      "2026-09-01T00:00:00.000Z",
      null,
    );
    await getDb()
      .update(schema.sessions)
      .set({
        readinessJson,
        readinessOverrideJson: storeReadinessOverride(
          JSON.parse(readinessJson),
          "2026-09-01T00:05:00.000Z",
        ),
      })
      .where(eq(schema.sessions.id, session.id));
    await generateHandoff.run({ sessionId: session.id });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    expect(
      await fs.readFile(
        path.join(root, "docs", "specs", "grill-room", "intent.md"),
        "utf8",
      ),
    ).toBe(
      [
        "# Intent: Grill Room",
        "",
        "## Problem Statement",
        "",
        "A settled idea.",
        "",
        "## Solution",
        "",
        "A workspace.",
        "",
        "## The original idea, before the interview",
        "",
        session.idea,
        "",
        "## Readiness before the interview",
        "",
        "Judged at 2026-09-01T00:00:00.000Z, on the idea as first written, before any question was asked.",
        "",
        "- **Objective:** Grill an idea.",
        "- **Expected outcome:** A decided idea.",
        "- **Verdict:** not-ready",
        "",
        "The owner started the interview although readiness judged the idea not ready. Readiness found this missing:",
        "",
        "- Who pays",
        "- A single buildable thing",
        "",
        "decisions.md and spec.md hold what the interview settled.",
        "",
      ].join("\n"),
    );
  });

  it("proposes a slug of at most four title words, and uses an edited slug instead", async () => {
    const { root, session } = await aReadySession({
      title: "Export anywhere, and generate a handoff!",
    });
    await generateHandoff.run({ sessionId: session.id });

    const proposal = await previewExport.run({ sessionId: session.id });
    expect(proposal.proposedSlug).toBe("export-anywhere-and-generate");
    expect(proposal.folderName).toBe("export-anywhere-and-generate");

    const edited = await previewExport.run({
      sessionId: session.id,
      slug: "  Handoff Bundle ",
    });
    expect(edited.proposedSlug).toBe("export-anywhere-and-generate");
    expect(edited.slug).toBe("handoff-bundle");

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "  Handoff Bundle ",
    });
    expect(result.bundleDir).toBe(
      path.join(root, ".scratch", "handoff-bundle"),
    );
    expect(result.written).toEqual(edited.files);
  });

  it("falls back to a session-id slug when the title has no usable word", async () => {
    const { project } = await aProject();
    const session = await aSession("!!! *** ???", project.id);
    await insertSpec(session.id);

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.proposedSlug).toBe(`session-${session.id.slice(0, 8)}`);
  });

  it("refuses a slug that sanitizes to nothing, writing nothing", async () => {
    const { root, session } = await aReadySession();

    await expect(
      previewExport.run({ sessionId: session.id, slug: "!!!" }),
    ).rejects.toMatchObject({ errorCode: "invalid-slug" });
    await expect(
      exportSession.run({ sessionId: session.id, slug: " -- " }),
    ).rejects.toMatchObject({ errorCode: "invalid-slug" });
    expect(await pathExists(path.join(root, ".scratch"))).toBe(false);
  });

  it("applies a {date} pattern with the local date", async () => {
    const { root, session } = await aReadySession({
      slugPattern: "{date}-{slug}",
    });
    await generateHandoff.run({ sessionId: session.id });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    const today = formatLocalDate(new Date());
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(result.folderName).toBe(`${today}-grill-room`);
    expect(result.bundleDir).toBe(
      path.join(root, ".scratch", `${today}-grill-room`),
    );
  });

  it("applies a {seq} pattern as 01 when the export folder has no numbered folders", async () => {
    const { session } = await aReadySession({ slugPattern: "{seq}-{slug}" });

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.folderName).toBe("01-grill-room");
  });

  it("applies a {seq} pattern as one past the highest numeric prefix among existing folders", async () => {
    const { root, session } = await aReadySession({
      slugPattern: "{seq}-{slug}",
      files: {
        ".scratch/03-older-feature/spec.md": "old",
        ".scratch/7-other/spec.md": "other",
        ".scratch/notes/readme.md": "not numbered",
        ".scratch/12-a-file.md": "a file, not a folder",
      },
    });
    await generateHandoff.run({ sessionId: session.id });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(result.folderName).toBe("08-grill-room");
    expect(result.bundleDir).toBe(path.join(root, ".scratch", "08-grill-room"));
  });

  it("re-exports a {seq} bundle into the folder it used before", async () => {
    const { session } = await aReadySession({
      slugPattern: "{seq}-{slug}",
      files: { ".scratch/04-older-feature/spec.md": "old" },
    });
    await generateHandoff.run({ sessionId: session.id });

    const first = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(first.folderName).toBe("05-grill-room");

    const again = await previewExport.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(again.folderName).toBe("05-grill-room");
    expect(again.bundleExists).toBe(true);
  });

  it("re-export removes a dropped ticket's file and brief, the preview's removals match, and hand-written files survive", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    const handWritten = [
      path.join(bundleDir, "notes.txt"),
      path.join(bundleDir, "issues", "99-notes.md"),
      path.join(bundleDir, "issues", "README.txt"),
      path.join(bundleDir, "extra.md"),
    ];
    for (const file of handWritten) await fs.writeFile(file, "written by hand");
    const durableSpec = path.join(
      root,
      "docs",
      "specs",
      "grill-room",
      "spec.md",
    );
    await fs.writeFile(durableSpec, "stale content");

    await getDb().delete(schema.tickets).where(eq(schema.tickets.number, 2));
    // A dropped ticket changes the handoff's fingerprint; without regenerating
    // it, export would now refuse with `handoff-stale`.
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    const dropped = path.join(bundleDir, "issues", "02-store-on-disk.md");
    const droppedBrief = path.join(bundleDir, "briefs", "02-store-on-disk.md");
    expect(preview.bundleExists).toBe(true);
    expect(preview.files).toContain(path.join(bundleDir, EXPORT_MANIFEST_FILE));
    expect(preview.removals).toEqual(
      expect.arrayContaining([dropped, droppedBrief]),
    );
    expect(preview.removals).toHaveLength(2);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
      overridePaths: ["docs/specs/grill-room/spec.md"],
    });

    expect(result.written).toEqual(preview.files);
    expect(result.removed).toEqual(preview.removals);
    expect(await pathExists(dropped)).toBe(false);
    expect(await pathExists(droppedBrief)).toBe(false);
    expect(await fs.readFile(durableSpec, "utf8")).not.toBe("stale content");
    for (const file of handWritten) {
      expect(await fs.readFile(file, "utf8")).toBe("written by hand");
    }
    expect(await manifestPaths(bundleDir)).toEqual([
      "HANDOFF.md",
      "issues/01-build-the-workspace.md",
      "briefs/01-build-the-workspace.md",
    ]);
  });

  it("removes nothing from a bundle that has no manifest", async () => {
    const { root, session } = await aReadySession({
      files: {
        ".scratch/grill-room/issues/03-older-ticket.md":
          "from before manifests",
        ".scratch/grill-room/issues/99-notes.md": "written by hand",
      },
    });
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(preview.bundleExists).toBe(true);
    expect(preview.removals).toEqual([]);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.removed).toEqual([]);

    const issues = path.join(root, ".scratch", "grill-room", "issues");
    expect(await pathExists(path.join(issues, "03-older-ticket.md"))).toBe(
      true,
    );
    expect(await pathExists(path.join(issues, "99-notes.md"))).toBe(true);
  });

  it.each([
    ["unparseable JSON", "{ not json"],
    ["no files array", JSON.stringify({ version: 1 })],
    [
      "a non-string entry",
      JSON.stringify({ version: 1, files: ["issues/03-old.md", 7] }),
    ],
  ])(
    "removes nothing when the manifest is malformed (%s)",
    async (_label, manifest) => {
      const { root, session } = await aReadySession({
        files: {
          [`.scratch/grill-room/${EXPORT_MANIFEST_FILE}`]: manifest,
          ".scratch/grill-room/issues/03-old.md": "listed by a broken manifest",
        },
      });
      await generateHandoff.run({ sessionId: session.id });

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(preview.removals).toEqual([]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.removed).toEqual([]);
      expect(
        await pathExists(
          path.join(root, ".scratch", "grill-room", "issues", "03-old.md"),
        ),
      ).toBe(true);
    },
  );

  it("ignores manifest entries that climb out of the bundle", async () => {
    const { root, session } = await aReadySession({
      files: {
        [`.scratch/grill-room/${EXPORT_MANIFEST_FILE}`]: JSON.stringify({
          version: 1,
          files: [
            "../sibling.md",
            "../../README.md",
            path.join(os.tmpdir(), "x.md"),
          ],
        }),
        ".scratch/sibling.md": "outside the bundle",
      },
    });
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(preview.removals).toEqual([]);

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    expect(await pathExists(path.join(root, ".scratch", "sibling.md"))).toBe(
      true,
    );
    expect(await pathExists(path.join(root, "README.md"))).toBe(true);
  });

  it("refuses to export a session with no tickets, since it can never have a handoff", async () => {
    const { project } = await aProject();

    const noTickets = await aSession("No tickets", project.id);
    await insertSpec(noTickets.id);

    const preview = await previewExport.run({
      sessionId: noTickets.id,
      slug: "no-tickets",
    });
    expect(preview.exportBlocked).toBe(true);
    expect(preview.exportBlockedReason).toBe("handoff-missing");

    await expect(
      exportSession.run({ sessionId: noTickets.id, slug: "no-tickets" }),
    ).rejects.toMatchObject({ errorCode: "handoff-missing" });
    await expect(
      generateHandoff.run({ sessionId: noTickets.id }),
    ).rejects.toMatchObject({ errorCode: "no-tickets" });
  });

  it("exports the spec only, skipping tickets that are out of date, once the handoff is current", async () => {
    const { root, project } = await aProject();

    const staleTickets = await aSession("Stale tickets", project.id);
    await insertSpec(staleTickets.id, {
      updatedAt: "2030-01-02T00:00:00.000Z",
      ticketsGeneratedAt: "2030-01-01T00:00:00.000Z",
    });
    await insertTicket(staleTickets.id, { number: 1, slug: "stale-ticket" });
    // Generating a handoff only needs a spec and at least one ticket row; it
    // does not care whether the tickets are current with the spec, so it
    // succeeds here even though export will still skip the issue files below.
    await generateHandoff.run({ sessionId: staleTickets.id });

    const second = await exportSession.run({
      sessionId: staleTickets.id,
      slug: "stale",
    });
    expect(second.ticketsExported).toBe(false);
    expect(second.ticketsSkippedReason).toMatch(/out of date/i);
    expect(second.written).toEqual([
      path.join(root, "docs", "specs", "stale", "spec.md"),
      path.join(root, "docs", "specs", "stale", "intent.md"),
      path.join(root, "docs", "specs", "stale", EXPORT_MANIFEST_FILE),
      path.join(root, ".scratch", "stale", "HANDOFF.md"),
      path.join(root, ".scratch", "stale", "briefs", "01-stale-ticket.md"),
      path.join(root, ".scratch", "stale", EXPORT_MANIFEST_FILE),
    ]);
    expect(
      await pathExists(path.join(root, ".scratch", "stale", "issues")),
    ).toBe(false);
  });

  it("shows the project's tracker diagnostic as a preview line", async () => {
    const { project, session } = await aReadySession();
    await getDb()
      .update(schema.projects)
      .set({
        trackerDiagnostic: "Tracker block is missing the key: ticket_format",
      })
      .where(eq(schema.projects.id, project.id));

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.trackerDiagnostic).toBe(
      "Tracker block is missing the key: ticket_format",
    );
  });

  it("keeps a malicious ticket slug inside the bundle", async () => {
    const { root, project } = await aProject();
    const session = await aSession("Grill Room", project.id);
    await insertTicket(session.id, { number: 1, slug: "../../evil" });
    await insertSpec(session.id, { ticketsCurrent: true });
    await generateHandoff.run({ sessionId: session.id });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    const durableBundleDir = path.join(root, "docs", "specs", "grill-room");
    expect(result.written).toContain(
      path.join(bundleDir, "issues", "01-evil.md"),
    );
    expect(result.written).toContain(
      path.join(bundleDir, "briefs", "01-evil.md"),
    );
    for (const file of result.written) {
      expect(
        file.startsWith(bundleDir + path.sep) ||
          file.startsWith(durableBundleDir + path.sep),
      ).toBe(true);
    }
    expect(await pathExists(path.join(root, "evil.md"))).toBe(false);
    expect(await pathExists(path.join(root, ".scratch", "evil.md"))).toBe(
      false,
    );
  });

  it("refuses a symlinked export folder that points outside the project root, writing nothing", async () => {
    const outside = repos.plainFolder();
    const { root, session } = await aReadySession({
      workingExportFolder: "exports",
    });
    await fs.symlink(outside, path.join(root, "exports"));

    await expect(
      previewExport.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "export-outside-root",
    });
    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "export-outside-root" });

    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("refuses a symlinked issues folder inside the bundle that points outside the root", async () => {
    const outside = repos.plainFolder();
    const { root, session } = await aReadySession();
    const bundleDir = path.join(root, ".scratch", "grill-room");
    await fs.mkdir(bundleDir, { recursive: true });
    await fs.symlink(outside, path.join(bundleDir, "issues"));

    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "export-outside-root" });

    expect(await fs.readdir(outside)).toEqual([]);
    expect(await pathExists(path.join(bundleDir, "spec.md"))).toBe(false);
  });

  it("refuses a dangling symlink on the way to the bundle", async () => {
    const outside = repos.plainFolder();
    const { root, session } = await aReadySession({
      workingExportFolder: "exports",
    });
    await fs.symlink(path.join(outside, "not-yet"), path.join(root, "exports"));

    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "export-outside-root" });

    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("accepts a symlinked export folder that stays inside the project root", async () => {
    const { root, session } = await aReadySession({
      workingExportFolder: "exports",
    });
    await generateHandoff.run({ sessionId: session.id });
    await fs.mkdir(path.join(root, "real-exports"));
    await fs.symlink(
      path.join(root, "real-exports"),
      path.join(root, "exports"),
    );

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    expect(
      await pathExists(
        path.join(root, "real-exports", "grill-room", "HANDOFF.md"),
      ),
    ).toBe(true);
  });

  it("pads ticket numbers to three digits once there are 100 or more tickets", async () => {
    const { root, project } = await aProject();
    const session = await aSession("Grill Room", project.id);
    const now = new Date().toISOString();
    await getDb()
      .insert(schema.tickets)
      .values(
        Array.from({ length: 100 }, (_, index) => ({
          id: randomUUID(),
          sessionId: session.id,
          number: index + 1,
          slug: `ticket-${index + 1}`,
          title: `Ticket ${index + 1}`,
          body: "Body.",
          status: "ready" as const,
          blockedByJson: "[]",
          createdAt: now,
          updatedAt: now,
        })),
      );
    await insertSpec(session.id, { ticketsCurrent: true });
    await generateHandoff.run({ sessionId: session.id });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    expect(result.written).toContain(
      path.join(bundleDir, "issues", "001-ticket-1.md"),
    );
    expect(result.written).toContain(
      path.join(bundleDir, "issues", "100-ticket-100.md"),
    );
    expect(result.written).toContain(
      path.join(bundleDir, "briefs", "001-ticket-1.md"),
    );
    expect(result.written).toContain(
      path.join(bundleDir, "briefs", "100-ticket-100.md"),
    );
    for (const file of result.written)
      expect(file.startsWith(root + path.sep)).toBe(true);
  });

  describe("post-export visibility report", () => {
    it("reports freshly written files as untracked when the repo has never seen them", async () => {
      const { root, session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(result.visibility.files).toEqual(
        result.written.map((file) => ({
          path: file,
          relativePath: path.relative(root, file).split(path.sep).join("/"),
          visibility: "untracked",
        })),
      );
      expect(result.visibility.hasUntracked).toBe(true);
      expect(result.visibility.hasIgnored).toBe(false);
      expect(result.visibility.warning).toMatch(/will not see/);
      expect(result.visibility.untrackedRemedy).toContain(
        `git -C ${root} add docs/specs/grill-room .scratch/grill-room\n`,
      );
      // The seeded flag ("tracked", since .scratch/ isn't gitignored here) matches: nothing is ignored.
      expect(result.visibility.mismatchWarning).toBeNull();
    });

    it("reports files under a gitignored export folder as ignored, with the check-ignore remedy", async () => {
      const { root, session } = await aReadySession({
        files: { ".gitignore": ".scratch/\n" },
      });
      await generateHandoff.run({ sessionId: session.id });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      const workingFiles = result.visibility.files.filter((file) =>
        file.relativePath.startsWith(".scratch/"),
      );
      expect(workingFiles.length).toBeGreaterThan(0);
      expect(workingFiles.every((file) => file.visibility === "ignored")).toBe(
        true,
      );
      expect(result.visibility.hasIgnored).toBe(true);
      expect(result.visibility.ignoredRemedy).toMatch(/cannot be committed/i);
      expect(result.visibility.ignoredRemedy).toContain(
        `git -C ${root} check-ignore -v .scratch/grill-room/HANDOFF.md`,
      );
      // The flag was seeded from check-ignore at registration, so it already says "ignored".
      expect(result.visibility.mismatchWarning).toBeNull();
    });

    it("warns when the project's visibility flag disagrees with the repository's real state", async () => {
      const root = repos.create({ files: { ".gitignore": ".scratch/\n" } });
      const project = await registerProject.run({
        root,
        verifyCommand: "pnpm test",
        workingExportFolder: ".scratch",
        visibility: "tracked",
      });
      const session = await aSession("Grill Room", project.id);
      await insertTicket(session.id, { number: 1, slug: "ticket-one" });
      await insertSpec(session.id, { ticketsCurrent: true });
      await generateHandoff.run({ sessionId: session.id });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(result.visibility.hasIgnored).toBe(true);
      expect(result.visibility.mismatchWarning).toContain("tracked");
      expect(result.visibility.mismatchWarning).toMatch(/ignored/);
    });

    it("reports no mismatch and no ignored/untracked files once the bundle is already tracked", async () => {
      const { root, session } = await aReadySession({
        files: {
          "docs/specs/grill-room/spec.md": "old committed content",
          "docs/specs/grill-room/intent.md": "old intent",
          [`docs/specs/grill-room/${EXPORT_MANIFEST_FILE}`]: JSON.stringify({
            version: 1,
            files: ["spec.md", "intent.md"],
          }),
          ".scratch/grill-room/HANDOFF.md": "old handoff",
          ".scratch/grill-room/issues/01-build-the-workspace.md": "old",
          ".scratch/grill-room/issues/02-store-on-disk.md": "old",
          ".scratch/grill-room/briefs/01-build-the-workspace.md": "old brief",
          ".scratch/grill-room/briefs/02-store-on-disk.md": "old brief",
          [`.scratch/grill-room/${EXPORT_MANIFEST_FILE}`]: JSON.stringify({
            version: 1,
            files: [
              "HANDOFF.md",
              "issues/01-build-the-workspace.md",
              "issues/02-store-on-disk.md",
              "briefs/01-build-the-workspace.md",
              "briefs/02-store-on-disk.md",
            ],
          }),
        },
      });
      await generateHandoff.run({ sessionId: session.id });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(result.visibility.hasUntracked).toBe(false);
      expect(result.visibility.hasIgnored).toBe(false);
      expect(result.visibility.warning).toBeNull();
      expect(result.visibility.mismatchWarning).toBeNull();
      expect(root.length).toBeGreaterThan(0);
    });
  });

  describe("decisions.md", () => {
    async function insertDecision(
      sessionId: string,
      overrides: Partial<typeof schema.decisions.$inferInsert> & {
        key: string;
      },
    ) {
      const now = new Date().toISOString();
      const [row] = await getDb()
        .insert(schema.decisions)
        .values({
          id: randomUUID(),
          sessionId,
          questionTitle: `Title of ${overrides.key}`,
          currentAnswer: `Answer of ${overrides.key}`,
          answerKind: "own-answer",
          settledAt: now,
          createdAt: now,
          updatedAt: now,
          ...overrides,
        })
        .returning();
      return row!;
    }

    async function storedFolders(
      sessionId: string,
    ): Promise<{ durable: string | null; working: string | null }> {
      const [row] = await getDb()
        .select()
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId));
      return {
        durable: row!.lastDurableExportFolder,
        working: row!.lastWorkingExportFolder,
      };
    }

    it("carries what an exploration found and never the conversation", async () => {
      const { root, session } = await aReadySession();
      const explored = await insertDecision(session.id, {
        key: "storage",
        offeredChoicesJson: JSON.stringify(["SQLite", "Postgres", "Files"]),
        choiceRationalesJson: JSON.stringify([
          "One file.",
          "Scales.",
          "Plain.",
        ]),
        choicesAddedByExplorationJson: "[2]",
        recommendedChoice: 2,
        recommendedAnswer: "Plain files are enough.",
        answerKind: "accepted-recommendation",
        currentAnswer: "Plain files are enough.",
        previousRecommendationJson: "{}",
        recommendationChangeReason: "A sync job writes too.",
      });
      await insertDecision(session.id, { key: "tone" });
      await seedExploration({
        sessionId: session.id,
        decisionId: explored.id,
        state: "done",
        summary: {
          choices: [{ label: "Files", pros: "No server", cons: "No queries" }],
          recommendationChange: null,
        },
        messages: [
          ["interviewer", "SECRET-CHAT-LINE from the interviewer"],
          ["owner", "SECRET-CHAT-LINE from the owner"],
        ],
      });
      await generateHandoff.run({ sessionId: session.id });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      const decisionsPath = path.join(
        root,
        "docs",
        "specs",
        "grill-room",
        "decisions.md",
      );
      const decisionsFile = await fs.readFile(decisionsPath, "utf8");
      expect(result.written).toContain(decisionsPath);
      const everyFile = await listFiles(root);
      expect(everyFile).toEqual(expect.arrayContaining(result.written));
      for (const file of everyFile) {
        expect(await fs.readFile(file, "utf8")).not.toContain(
          "SECRET-CHAT-LINE",
        );
      }

      expect(decisionsFile).toContain(
        [
          '<a id="storage"></a>',
          "### Title of storage",
          "",
          "- **Decision:** Files",
          "- **Why (interviewer's case):** Plain.",
          "- **Recommendation note (interviewer's):** Plain files are enough.",
          "- **Explored before answering:**",
          "  - Files. For: No server. Against: No queries.",
          "- **Recommendation changed while exploring:** A sync job writes too.",
          "- **Origin:** interviewer · accepted recommendation",
        ].join("\n"),
      );
    });

    it("is previewed beside the spec, written, and listed in the manifest", async () => {
      const { root, session } = await aReadySession();
      await insertDecision(session.id, { key: "storage" });
      await generateHandoff.run({ sessionId: session.id });

      const bundleDir = path.join(root, "docs", "specs", "grill-room");
      const decisionsPath = path.join(bundleDir, "decisions.md");
      const preview = await previewExport.run({ sessionId: session.id });
      expect(preview.files.slice(0, 4)).toEqual([
        path.join(bundleDir, "spec.md"),
        path.join(bundleDir, "intent.md"),
        decisionsPath,
        path.join(bundleDir, EXPORT_MANIFEST_FILE),
      ]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: preview.slug,
      });

      expect(result.written).toEqual(preview.files);
      expect(await fs.readFile(decisionsPath, "utf8")).toBe(
        [
          "# Decisions: Grill Room",
          "",
          "Generated by the Grill Room export from this session's settled design tree.",
          "",
          "## Decisions",
          "",
          '<a id="storage"></a>',
          "### Title of storage",
          "",
          "- **Decision:** Answer of storage",
          "- **Origin:** interviewer · own answer",
          "",
        ].join("\n"),
      );
      expect(await manifestPaths(bundleDir)).toContain("decisions.md");
    });

    it("is removed by a re-export that no longer plans it, and nothing else is", async () => {
      const { root, session } = await aReadySession();
      const decision = await insertDecision(session.id, { key: "storage" });
      await generateHandoff.run({ sessionId: session.id });
      const first = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      const bundleDir = path.join(root, "docs", "specs", "grill-room");
      const decisionsPath = path.join(bundleDir, "decisions.md");
      expect(await pathExists(decisionsPath)).toBe(true);

      // Only a kept repo decision remains: Built under alone plans no file.
      await getDb()
        .update(schema.decisions)
        .set({
          introducedBy: "repo",
          answerKind: "repo-established",
          repoSource: "recorded",
          repoCitation: "AGENTS.md:3",
          repoStatement: "Answer of storage",
        })
        .where(eq(schema.decisions.id, decision.id));

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(preview.files).not.toContain(decisionsPath);
      expect(preview.removals).toEqual([decisionsPath]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.removed).toEqual([decisionsPath]);
      expect(await pathExists(decisionsPath)).toBe(false);
      expect(result.written).toEqual(
        first.written.filter((file) => file !== decisionsPath),
      );
      for (const file of result.written)
        expect(await pathExists(file)).toBe(true);
    });

    it("stores both bundle folders on the session after a successful export, relative to the root", async () => {
      const { session } = await aReadySession({
        workingExportFolder: "docs/features",
      });
      expect(await storedFolders(session.id)).toEqual({
        durable: null,
        working: null,
      });
      await generateHandoff.run({ sessionId: session.id });

      await exportSession.run({ sessionId: session.id, slug: "grill-room" });

      expect(await storedFolders(session.id)).toEqual({
        durable: "docs/specs/grill-room",
        working: "docs/features/grill-room",
      });
    });

    it("leaves both stored folders unchanged when an export fails", async () => {
      const { session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      await exportSession.run({ sessionId: session.id, slug: "grill-room" });

      await setTicketBlockedBy.run({
        ticketId: await ticketIdFor(session.id, 2),
        blockedBy: [],
      });
      await expect(
        exportSession.run({ sessionId: session.id, slug: "renamed" }),
      ).rejects.toMatchObject({ errorCode: "handoff-stale" });

      expect(await storedFolders(session.id)).toEqual({
        durable: "docs/specs/grill-room",
        working: ".scratch/grill-room",
      });
    });
  });

  describe("provenance manifest and the edited-file guard", () => {
    const EDITED = "# Grill Room\n\nEdited in the repo by hand.\n";

    /** A ready session with a current handoff, already exported once to `.scratch/grill-room`. */
    async function anExportedSession() {
      const ready = await aReadySession();
      await generateHandoff.run({ sessionId: ready.session.id });
      const first = await exportSession.run({
        sessionId: ready.session.id,
        slug: "grill-room",
      });
      const bundleDir = path.join(ready.root, ".scratch", "grill-room");
      const durableBundleDir = path.join(
        ready.root,
        "docs",
        "specs",
        "grill-room",
      );
      return { ...ready, first, bundleDir, durableBundleDir };
    }

    async function manifestHash(bundleDir: string, relativePath: string) {
      const manifest = await readManifest(bundleDir);
      return manifest.files.find(
        (file: { path: string }) => file.path === relativePath,
      )?.sha256;
    }

    function editedFlags(entries: { relativePath: string; edited: boolean }[]) {
      return Object.fromEntries(
        entries.map((entry) => [entry.relativePath, entry.edited]),
      );
    }

    it("records the session, revision 1, the HEAD commit and a hash of every file written", async () => {
      const { root, session, first, bundleDir, durableBundleDir } =
        await anExportedSession();

      const head = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim();
      for (const dir of [durableBundleDir, bundleDir]) {
        const manifest = await readManifest(dir);
        expect(manifest).toMatchObject({
          version: 3,
          sessionId: session.id,
          revision: 1,
          scoutCommit: null,
          headCommit: head,
        });
        expect(Object.keys(manifest).sort()).toEqual([
          "files",
          "headCommit",
          "otherRootFolder",
          "revision",
          "root",
          "scoutCommit",
          "sessionId",
          "version",
        ]);
      }
      for (const written of first.written) {
        if (written.endsWith(EXPORT_MANIFEST_FILE)) continue;
        const dir = written.startsWith(durableBundleDir + path.sep)
          ? durableBundleDir
          : bundleDir;
        const relativePath = path
          .relative(dir, written)
          .split(path.sep)
          .join("/");
        expect(await manifestHash(dir, relativePath)).toBe(
          hashExportContent(await fs.readFile(written, "utf8")),
        );
      }

      await exportSession.run({ sessionId: session.id, slug: "grill-room" });
      expect((await readManifest(durableBundleDir)).revision).toBe(2);
      expect((await readManifest(bundleDir)).revision).toBe(2);
    });

    it("keeps a file edited on disk, lists it as kept, and keeps its old hash in the manifest", async () => {
      const { session, durableBundleDir } = await anExportedSession();
      const specPath = path.join(durableBundleDir, "spec.md");
      const oldHash = await manifestHash(durableBundleDir, "spec.md");
      await fs.writeFile(specPath, EDITED);

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      const flags = editedFlags(preview.plannedWrites);
      expect(flags["spec.md"]).toBe(true);
      expect(Object.entries(flags).filter(([, edited]) => edited)).toEqual([
        ["spec.md", true],
      ]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.kept).toEqual([specPath]);
      expect(result.written).not.toContain(specPath);
      expect(result.written).toContain(
        path.join(durableBundleDir, "intent.md"),
      );
      expect(await fs.readFile(specPath, "utf8")).toBe(EDITED);
      expect(await manifestHash(durableBundleDir, "spec.md")).toBe(oldHash);
      expect(oldHash).not.toBe(hashExportContent(EDITED));

      // Still flagged by the next preview, since the manifest kept the old hash.
      const again = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(editedFlags(again.plannedWrites)["spec.md"]).toBe(true);
    });

    it("overwrites an edited file whose path is in the override list, and records its new hash", async () => {
      const { session, spec, durableBundleDir } = await anExportedSession();
      const specPath = path.join(durableBundleDir, "spec.md");
      await fs.writeFile(specPath, EDITED);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
        overridePaths: ["docs/specs/grill-room/spec.md"],
      });

      const expected = `# Grill Room\n\nStatus: ready-for-agent\n\n${spec.markdown}`;
      expect(result.kept).toEqual([]);
      expect(result.written).toContain(specPath);
      expect(await fs.readFile(specPath, "utf8")).toBe(expected);
      expect(await manifestHash(durableBundleDir, "spec.md")).toBe(
        hashExportContent(expected),
      );

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(editedFlags(preview.plannedWrites)["spec.md"]).toBe(false);
    });

    it("does not count a CRLF-only difference as an edit", async () => {
      const { session, durableBundleDir } = await anExportedSession();
      const specPath = path.join(durableBundleDir, "spec.md");
      const content = await fs.readFile(specPath, "utf8");
      await fs.writeFile(specPath, content.replace(/\n/g, "\r\n"));

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(editedFlags(preview.plannedWrites)["spec.md"]).toBe(false);
      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.kept).toEqual([]);
    });

    it("keeps an unlisted file already at a planned path, and does not add it to the manifest", async () => {
      const { root, session } = await aReadySession({
        files: { "docs/specs/grill-room/spec.md": EDITED },
      });
      await generateHandoff.run({ sessionId: session.id });
      const bundleDir = path.join(root, "docs", "specs", "grill-room");
      const specPath = path.join(bundleDir, "spec.md");

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      const flags = editedFlags(preview.plannedWrites);
      expect(flags["spec.md"]).toBe(true);
      expect(flags["intent.md"]).toBe(false);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.kept).toEqual([specPath]);
      expect(await fs.readFile(specPath, "utf8")).toBe(EDITED);
      expect(await manifestPaths(bundleDir)).not.toContain("spec.md");
      expect(await manifestPaths(bundleDir)).toContain("intent.md");
      expect((await readManifest(bundleDir)).revision).toBe(1);
    });

    it("trusts a version-1 manifest's files once: overwritten and removed, then guarded", async () => {
      const { root, session } = await aReadySession({
        files: {
          [`docs/specs/grill-room/${EXPORT_MANIFEST_FILE}`]: JSON.stringify({
            version: 1,
            files: ["spec.md", "issues/03-old.md"],
          }),
          "docs/specs/grill-room/spec.md":
            "written by an older export, then edited",
          "docs/specs/grill-room/issues/03-old.md":
            "a ticket since dropped, then edited",
        },
      });
      await generateHandoff.run({ sessionId: session.id });
      const bundleDir = path.join(root, "docs", "specs", "grill-room");
      const specPath = path.join(bundleDir, "spec.md");
      const oldTicket = path.join(bundleDir, "issues", "03-old.md");

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(editedFlags(preview.plannedWrites)["spec.md"]).toBe(false);
      expect(preview.plannedRemovals).toEqual([
        {
          path: oldTicket,
          root: "durable",
          relativePath: "issues/03-old.md",
          rootRelativePath: "docs/specs/grill-room/issues/03-old.md",
          edited: false,
        },
      ]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(result.kept).toEqual([]);
      expect(result.written).toContain(specPath);
      expect(result.removed).toEqual([oldTicket]);
      expect(await fs.readFile(specPath, "utf8")).not.toBe(
        "written by an older export, then edited",
      );
      expect(await readManifest(bundleDir)).toMatchObject({
        version: 3,
        revision: 1,
      });

      // Once: the next edit is caught against the version-3 hash.
      await fs.writeFile(specPath, EDITED);
      const next = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(next.kept).toEqual([specPath]);
      expect((await readManifest(bundleDir)).revision).toBe(2);
    });

    it("keeps an edited file the plan drops, and removes it when overridden", async () => {
      const { session, bundleDir } = await anExportedSession();
      const droppedIssue = path.join(
        bundleDir,
        "issues",
        "02-store-on-disk.md",
      );
      const droppedBrief = path.join(
        bundleDir,
        "briefs",
        "02-store-on-disk.md",
      );
      const oldHash = await manifestHash(
        bundleDir,
        "issues/02-store-on-disk.md",
      );
      await fs.writeFile(droppedIssue, "Ticket 2, rewritten by hand.");

      await getDb().delete(schema.tickets).where(eq(schema.tickets.number, 2));
      await generateHandoff.run({ sessionId: session.id });

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(preview.plannedRemovals).toEqual([
        {
          path: droppedBrief,
          root: "working",
          relativePath: "briefs/02-store-on-disk.md",
          rootRelativePath: ".scratch/grill-room/briefs/02-store-on-disk.md",
          edited: false,
        },
        {
          path: droppedIssue,
          root: "working",
          relativePath: "issues/02-store-on-disk.md",
          rootRelativePath: ".scratch/grill-room/issues/02-store-on-disk.md",
          edited: true,
        },
      ]);

      const kept = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(kept.removed).toEqual([droppedBrief]);
      expect(kept.kept).toEqual([droppedIssue]);
      expect(await fs.readFile(droppedIssue, "utf8")).toBe(
        "Ticket 2, rewritten by hand.",
      );
      expect(await pathExists(droppedBrief)).toBe(false);
      expect(await manifestHash(bundleDir, "issues/02-store-on-disk.md")).toBe(
        oldHash,
      );

      const removed = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
        overridePaths: [".scratch/grill-room/issues/02-store-on-disk.md"],
      });
      expect(removed.removed).toEqual([droppedIssue]);
      expect(removed.kept).toEqual([]);
      expect(await pathExists(droppedIssue)).toBe(false);
      expect(await manifestPaths(bundleDir)).not.toContain(
        "issues/02-store-on-disk.md",
      );
    });

    it("keeps a file edited between the preview and the export", async () => {
      const { session, durableBundleDir } = await anExportedSession();
      const specPath = path.join(durableBundleDir, "spec.md");

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: "grill-room",
      });
      expect(preview.plannedWrites.every((write) => !write.edited)).toBe(true);

      await fs.writeFile(specPath, EDITED);
      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(result.kept).toEqual([specPath]);
      expect(await fs.readFile(specPath, "utf8")).toBe(EDITED);
    });

    it.each([
      ["a path climbing out of the bundle", "../other/spec.md"],
      ["an absolute path", "/etc/hosts"],
    ])(
      "refuses an override outside the bundle (%s), writing nothing",
      async (_label, override) => {
        const { session, bundleDir } = await anExportedSession();
        const specPath = path.join(bundleDir, "spec.md");
        await fs.writeFile(specPath, EDITED);

        await expect(
          exportSession.run({
            sessionId: session.id,
            slug: "grill-room",
            overridePaths: [override],
          }),
        ).rejects.toMatchObject({ errorCode: "override-outside-bundle" });
        expect(await fs.readFile(specPath, "utf8")).toBe(EDITED);
      },
    );

    it("refuses an override that leaves the bundle through a symlink, writing nothing", async () => {
      const { root, session, bundleDir, durableBundleDir } =
        await anExportedSession();
      const elsewhere = path.join(root, "elsewhere");
      await fs.mkdir(elsewhere);
      await fs.writeFile(path.join(elsewhere, "spec.md"), "not the bundle's");
      await fs.symlink(elsewhere, path.join(bundleDir, "escape"));
      const specPath = path.join(durableBundleDir, "spec.md");
      await fs.writeFile(specPath, EDITED);

      await expect(
        exportSession.run({
          sessionId: session.id,
          slug: "grill-room",
          overridePaths: [
            "docs/specs/grill-room/spec.md",
            ".scratch/grill-room/escape/spec.md",
          ],
        }),
      ).rejects.toMatchObject({ errorCode: "override-outside-bundle" });
      expect(await fs.readFile(specPath, "utf8")).toBe(EDITED);
      expect(await fs.readFile(path.join(elsewhere, "spec.md"), "utf8")).toBe(
        "not the bundle's",
      );
    });
  });
});

describe("export by lifetime", () => {
  useTestDatabase();

  const SLUG = "a";
  const MANIFEST = EXPORT_MANIFEST_FILE;

  interface Entry {
    root: "durable" | "working";
    rootRelativePath: string;
    edited: boolean;
    kept: boolean;
  }

  function entry(
    root: Entry["root"],
    rootRelativePath: string,
    flags: { edited?: boolean; kept?: boolean } = {},
  ): Entry {
    return {
      root,
      rootRelativePath,
      edited: flags.edited ?? false,
      kept: flags.kept ?? false,
    };
  }

  /** The durable root's planned files, durable folder `docs/specs/a`, in plan order. */
  function durableWrites(
    flags: Record<string, { edited?: boolean; kept?: boolean }> = {},
  ): Entry[] {
    return ["spec.md", "intent.md", MANIFEST].map((file) =>
      entry("durable", `docs/specs/a/${file}`, flags[file]),
    );
  }

  /** The working root's planned files under `folder`, in plan order. */
  function workingWrites(folder = ".scratch/a"): Entry[] {
    return [
      "HANDOFF.md",
      "issues/01-build-the-workspace.md",
      "issues/02-store-on-disk.md",
      "briefs/01-build-the-workspace.md",
      "briefs/02-store-on-disk.md",
      MANIFEST,
    ].map((file) => entry("working", `${folder}/${file}`));
  }

  /**
   * The plan's files and removals as `{ root, rootRelativePath, edited, kept }`,
   * after checking that `preview-export` reports the same entries (it carries
   * no `kept`).
   */
  async function planned(sessionId: string, overridePaths?: string[]) {
    const preview = await previewExport.run({ sessionId, slug: SLUG });
    const plan = await planExportBundle({
      sessionId,
      slug: SLUG,
      overridePaths,
    });
    const shape = (item: {
      root: string;
      rootRelativePath: string;
      edited: boolean;
    }) => ({
      root: item.root,
      rootRelativePath: item.rootRelativePath,
      edited: item.edited,
    });
    expect(preview.plannedWrites.map(shape)).toEqual(plan.files.map(shape));
    expect(preview.plannedRemovals.map(shape)).toEqual(
      plan.removals.map(shape),
    );
    const withKept = (item: Entry) =>
      ({ ...shape(item), kept: item.kept }) as Entry;
    return {
      files: plan.files.map(withKept),
      removals: plan.removals.map(withKept),
    };
  }

  async function manifestOf(bundleDir: string) {
    return parseExportManifest(
      await fs.readFile(path.join(bundleDir, MANIFEST), "utf8"),
    );
  }

  /** A pre-split (version-2) manifest over `files`, as one bundle folder held them, hashing what is on disk. */
  function aV2Manifest(files: Record<string, string>, revision = 2): string {
    return `${JSON.stringify(
      {
        version: 2,
        sessionId: "an-earlier-export",
        revision,
        scoutCommit: null,
        headCommit: null,
        files: Object.entries(files).map(([file, content]) => ({
          path: file,
          sha256: hashExportContent(content),
        })),
      },
      null,
      2,
    )}\n`;
  }

  /** What a pre-split export left in one folder: every file, with a version-2 manifest listing them. */
  function aPreSplitBundle(folder: string): Record<string, string> {
    const contents: Record<string, string> = {
      "spec.md": "old spec\n",
      "intent.md": "old intent\n",
      "decisions.md": "old decisions\n",
      "HANDOFF.md": "old handoff\n",
      "issues/01-build-the-workspace.md": "old issue 1\n",
      "issues/02-store-on-disk.md": "old issue 2\n",
      "briefs/01-build-the-workspace.md": "old brief 1\n",
      "briefs/02-store-on-disk.md": "old brief 2\n",
    };
    return {
      ...Object.fromEntries(
        Object.entries(contents).map(([file, content]) => [
          `${folder}/${file}`,
          content,
        ]),
      ),
      [`${folder}/${MANIFEST}`]: aV2Manifest(contents, 4),
    };
  }

  async function aSessionToExport(
    options: Parameters<typeof aReadySession>[0] & {
      withDecision?: boolean;
    } = {},
  ) {
    const ready = await aReadySession(options);
    if (options.withDecision) {
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: randomUUID(),
        sessionId: ready.session.id,
        key: "storage",
        questionTitle: "Title of storage",
        currentAnswer: "Answer of storage",
        answerKind: "own-answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
    await generateHandoff.run({ sessionId: ready.session.id });
    return {
      ...ready,
      durable: path.join(ready.root, "docs", "specs", SLUG),
      working: path.join(
        ready.root,
        options.workingExportFolder ?? ".scratch",
        SLUG,
      ),
    };
  }

  const absolute = (root: string, entries: readonly Entry[]) =>
    entries.map((item) => path.join(root, item.rootRelativePath));

  describe("routes files by lifetime", () => {
    it("writes spec, intent and decisions to the durable root, HANDOFF, issues and briefs to the working root, a v3 manifest in each, durable first", async () => {
      const { root, session } = await aReadySession();
      const now = new Date().toISOString();
      await getDb().insert(schema.decisions).values({
        id: randomUUID(),
        sessionId: session.id,
        key: "storage",
        questionTitle: "Title of storage",
        currentAnswer: "Answer of storage",
        answerKind: "own-answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
      });
      await generateHandoff.run({ sessionId: session.id });
      const durable = path.join(root, "docs", "specs", SLUG);
      const working = path.join(root, ".scratch", SLUG);

      const expected = [
        entry("durable", "docs/specs/a/spec.md"),
        entry("durable", "docs/specs/a/intent.md"),
        entry("durable", "docs/specs/a/decisions.md"),
        entry("durable", `docs/specs/a/${MANIFEST}`),
        ...workingWrites(),
      ];
      const plan = await planned(session.id);
      expect(plan.files).toEqual(expected);
      expect(plan.removals).toEqual([]);

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(preview.files).toEqual(absolute(root, expected));
      expect(preview.plannedWrites.map((write) => write.relativePath)).toEqual([
        "spec.md",
        "intent.md",
        "decisions.md",
        MANIFEST,
        "HANDOFF.md",
        "issues/01-build-the-workspace.md",
        "issues/02-store-on-disk.md",
        "briefs/01-build-the-workspace.md",
        "briefs/02-store-on-disk.md",
        MANIFEST,
      ]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.written).toEqual(preview.files);
      expect(result.bundleDir).toBe(working);
      expect(result.durableBundleDir).toBe(durable);

      expect(await listFiles(durable)).toEqual(
        ["spec.md", "intent.md", "decisions.md", MANIFEST]
          .map((file) => path.join(durable, file))
          .sort(),
      );
      for (const file of [
        "HANDOFF.md",
        "briefs/01-build-the-workspace.md",
        "briefs/02-store-on-disk.md",
      ]) {
        const content = await fs.readFile(path.join(working, file), "utf8");
        expect(content, file).toContain("docs/specs/a/spec.md");
        expect(content, file).not.toContain("{{DOCS}}");
        expect(content, file).not.toContain(".scratch/a/spec.md");
      }
      expect(await listFiles(working)).toEqual(
        absolute(root, workingWrites()).sort(),
      );

      expect(await manifestOf(durable)).toMatchObject({
        version: 3,
        sessionId: session.id,
        revision: 1,
        root: "durable",
        otherRootFolder: ".scratch/a",
        files: [
          { path: "spec.md" },
          { path: "intent.md" },
          { path: "decisions.md" },
        ],
      });
      expect(await manifestOf(working)).toMatchObject({
        version: 3,
        sessionId: session.id,
        revision: 1,
        root: "working",
        otherRootFolder: "docs/specs/a",
        files: [
          { path: "HANDOFF.md" },
          { path: "issues/01-build-the-workspace.md" },
          { path: "issues/02-store-on-disk.md" },
          { path: "briefs/01-build-the-workspace.md" },
          { path: "briefs/02-store-on-disk.md" },
        ],
      });
    });
  });

  describe("{seq} counts folders in both roots", () => {
    it("durable root holds 07-x, working root 05-y: slug a gives 08-a", async () => {
      const { root, session } = await aReadySession({
        slugPattern: "{seq}-{slug}",
        files: {
          "docs/specs/07-x/spec.md": "x",
          ".scratch/05-y/HANDOFF.md": "y",
        },
      });

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(preview.folderName).toBe("08-a");
      expect(preview.bundleDir).toBe(path.join(root, ".scratch", "08-a"));
      expect(preview.durableBundleDir).toBe(
        path.join(root, "docs", "specs", "08-a"),
      );
    });

    it("durable root holds 02-a, working root nothing: slug a reuses 02-a", async () => {
      const { root, session } = await aReadySession({
        slugPattern: "{seq}-{slug}",
        files: { "docs/specs/02-a/spec.md": "an earlier export" },
      });

      const preview = await previewExport.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(preview.folderName).toBe("02-a");
      expect(preview.bundleDir).toBe(path.join(root, ".scratch", "02-a"));
    });

    it("durable root holds 04-a, working root 01-a: slug a reuses the highest, 04-a, and leaves 01-a as it is", async () => {
      const { root, session } = await aReadySession({
        slugPattern: "{seq}-{slug}",
        files: {
          "docs/specs/04-a/spec.md": "newer",
          ".scratch/01-a/HANDOFF.md": "older",
        },
      });
      await generateHandoff.run({ sessionId: session.id });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.folderName).toBe("04-a");
      expect(result.bundleDir).toBe(path.join(root, ".scratch", "04-a"));
      expect(
        await fs.readFile(
          path.join(root, ".scratch", "01-a", "HANDOFF.md"),
          "utf8",
        ),
      ).toBe("older");
      expect(await listFiles(path.join(root, ".scratch", "01-a"))).toEqual([
        path.join(root, ".scratch", "01-a", "HANDOFF.md"),
      ]);
    });
  });

  describe("a manifest per root", () => {
    it("a fresh export: each root gets its own files and a v3 manifest naming the other root's folder", async () => {
      const { session, root, durable, working } = await aSessionToExport();

      const plan = await planned(session.id);
      expect(plan.files).toEqual([...durableWrites(), ...workingWrites()]);
      expect(plan.removals).toEqual([]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.written).toEqual(
        absolute(root, [...durableWrites(), ...workingWrites()]),
      );
      expect(result.removed).toEqual([]);
      expect(result.kept).toEqual([]);
      expect(await manifestOf(durable)).toMatchObject({
        version: 3,
        revision: 1,
        root: "durable",
        otherRootFolder: ".scratch/a",
      });
      expect(await manifestOf(working)).toMatchObject({
        version: 3,
        revision: 1,
        root: "working",
        otherRootFolder: "docs/specs/a",
      });
    });

    it("a re-export with nothing edited: both roots rewritten, each manifest one revision on", async () => {
      const { session, root, durable, working } = await aSessionToExport();
      await exportSession.run({ sessionId: session.id, slug: SLUG });

      const plan = await planned(session.id);
      expect(plan.files).toEqual([...durableWrites(), ...workingWrites()]);
      expect(plan.removals).toEqual([]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.written).toEqual(
        absolute(root, [...durableWrites(), ...workingWrites()]),
      );
      expect(result.removed).toEqual([]);
      expect(result.kept).toEqual([]);
      expect((await manifestOf(durable))!.revision).toBe(2);
      expect((await manifestOf(working))!.revision).toBe(2);
    });

    it("docs/specs/a/spec.md hand-edited: edited and kept; overriding docs/specs/a/spec.md writes it", async () => {
      const { session, root, durable } = await aSessionToExport();
      await exportSession.run({ sessionId: session.id, slug: SLUG });
      const specPath = path.join(durable, "spec.md");
      await fs.writeFile(specPath, "Edited by hand.\n");

      const plan = await planned(session.id);
      expect(plan.files).toEqual([
        ...durableWrites({ "spec.md": { edited: true, kept: true } }),
        ...workingWrites(),
      ]);
      expect(plan.removals).toEqual([]);

      const kept = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(kept.removed).toEqual([]);
      expect(kept.kept).toEqual([specPath]);
      expect(kept.written).toEqual(
        absolute(root, [...durableWrites(), ...workingWrites()]).filter(
          (file) => file !== specPath,
        ),
      );
      expect(await fs.readFile(specPath, "utf8")).toBe("Edited by hand.\n");

      const overridden = await planned(session.id, ["docs/specs/a/spec.md"]);
      expect(overridden.files[0]).toEqual(
        entry("durable", "docs/specs/a/spec.md", { edited: true, kept: false }),
      );
      const written = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
        overridePaths: ["docs/specs/a/spec.md"],
      });
      expect(written.kept).toEqual([]);
      expect(written.removed).toEqual([]);
      expect(written.written).toEqual(
        absolute(root, [...durableWrites(), ...workingWrites()]),
      );
      expect(await fs.readFile(specPath, "utf8")).not.toBe("Edited by hand.\n");
    });

    it("first re-export of a project whose export folder was not under docs/: the working root removes spec, intent and decisions; an unlisted durable spec.md is kept", async () => {
      const { session, root, durable, working } = await aSessionToExport({
        files: {
          ...aPreSplitBundle(".scratch/a"),
          "docs/specs/a/spec.md": "Already here, listed by no manifest.\n",
        },
      });

      const plan = await planned(session.id);
      expect(plan.files).toEqual([
        ...durableWrites({ "spec.md": { edited: true, kept: true } }),
        ...workingWrites(),
      ]);
      expect(plan.removals).toEqual([
        entry("working", ".scratch/a/decisions.md"),
        entry("working", ".scratch/a/intent.md"),
        entry("working", ".scratch/a/spec.md"),
      ]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.removed).toEqual(
        ["decisions.md", "intent.md", "spec.md"].map((file) =>
          path.join(working, file),
        ),
      );
      expect(result.kept).toEqual([path.join(durable, "spec.md")]);
      expect(result.written).toEqual(
        absolute(root, [...durableWrites(), ...workingWrites()]).filter(
          (file) => file !== path.join(durable, "spec.md"),
        ),
      );
      expect(await fs.readFile(path.join(durable, "spec.md"), "utf8")).toBe(
        "Already here, listed by no manifest.\n",
      );
      expect(await manifestOf(durable)).toMatchObject({
        revision: 1,
        root: "durable",
        files: [{ path: "intent.md" }],
      });
      expect(await manifestOf(working)).toMatchObject({
        revision: 5,
        root: "working",
      });
    });

    it("first re-export of a v66 project (working .grill-room, a pre-split bundle in the durable folder): the durable root removes HANDOFF, issues and briefs, judging spec, intent and decisions against the old manifest; the working root is written fresh", async () => {
      const { session, root, durable, working } = await aSessionToExport({
        workingExportFolder: ".grill-room",
        files: aPreSplitBundle("docs/specs/a"),
        withDecision: true,
      });
      // Hand-edited since that export: judged against the old manifest's hash.
      await fs.writeFile(
        path.join(durable, "spec.md"),
        "old spec, edited by hand\n",
      );

      const durablePlan = [
        entry("durable", "docs/specs/a/spec.md", { edited: true, kept: true }),
        entry("durable", "docs/specs/a/intent.md"),
        entry("durable", "docs/specs/a/decisions.md"),
        entry("durable", `docs/specs/a/${MANIFEST}`),
      ];
      const plan = await planned(session.id);
      expect(plan.files).toEqual([
        ...durablePlan,
        ...workingWrites(".grill-room/a"),
      ]);
      expect(plan.removals).toEqual([
        entry("durable", "docs/specs/a/HANDOFF.md"),
        entry("durable", "docs/specs/a/briefs/01-build-the-workspace.md"),
        entry("durable", "docs/specs/a/briefs/02-store-on-disk.md"),
        entry("durable", "docs/specs/a/issues/01-build-the-workspace.md"),
        entry("durable", "docs/specs/a/issues/02-store-on-disk.md"),
      ]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.removed).toEqual(absolute(root, plan.removals));
      expect(result.kept).toEqual([path.join(durable, "spec.md")]);
      expect(result.written).toEqual(
        absolute(root, [
          ...durablePlan,
          ...workingWrites(".grill-room/a"),
        ]).filter((file) => file !== path.join(durable, "spec.md")),
      );
      expect(await fs.readFile(path.join(durable, "spec.md"), "utf8")).toBe(
        "old spec, edited by hand\n",
      );
      expect(
        await fs.readFile(path.join(durable, "decisions.md"), "utf8"),
      ).not.toBe("old decisions\n");
      for (const removed of result.removed)
        expect(await pathExists(removed)).toBe(false);
      expect(await listFiles(working)).toEqual(
        absolute(root, workingWrites(".grill-room/a")).sort(),
      );
      expect(await manifestOf(durable)).toMatchObject({
        version: 3,
        revision: 5,
        root: "durable",
        otherRootFolder: ".grill-room/a",
        files: [
          { path: "spec.md", sha256: hashExportContent("old spec\n") },
          { path: "intent.md" },
          { path: "decisions.md" },
        ],
      });
      expect(await manifestOf(working)).toMatchObject({
        revision: 1,
        root: "working",
        otherRootFolder: "docs/specs/a",
      });
    });

    it("a durable folder holding a v3 manifest whose root is working counts as no previous manifest", async () => {
      const content = "spec as some export wrote it\n";
      const { session, root, durable } = await aSessionToExport({
        files: {
          "docs/specs/a/spec.md": content,
          "docs/specs/a/HANDOFF.md": "a handoff that manifest lists\n",
          [`docs/specs/a/${MANIFEST}`]: JSON.stringify({
            version: 3,
            sessionId: "s",
            revision: 7,
            root: "working",
            otherRootFolder: "docs/specs/a",
            scoutCommit: null,
            headCommit: null,
            files: [
              { path: "spec.md", sha256: hashExportContent(content) },
              {
                path: "HANDOFF.md",
                sha256: hashExportContent("a handoff that manifest lists\n"),
              },
            ],
          }),
        },
      });

      const plan = await planned(session.id);
      expect(plan.files).toEqual([
        ...durableWrites({ "spec.md": { edited: true, kept: true } }),
        ...workingWrites(),
      ]);
      expect(plan.removals).toEqual([]);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: SLUG,
      });
      expect(result.removed).toEqual([]);
      expect(result.kept).toEqual([path.join(durable, "spec.md")]);
      expect(result.written).toEqual(
        absolute(root, [...durableWrites(), ...workingWrites()]).filter(
          (file) => file !== path.join(durable, "spec.md"),
        ),
      );
      expect(await fs.readFile(path.join(durable, "spec.md"), "utf8")).toBe(
        content,
      );
      expect(await pathExists(path.join(durable, "HANDOFF.md"))).toBe(true);
      expect(await manifestOf(durable)).toMatchObject({
        revision: 1,
        root: "durable",
      });
    });

    it('overridePaths ["spec.md"]: refused override-outside-bundle, nothing written', async () => {
      const { session, durable } = await aSessionToExport();
      await exportSession.run({ sessionId: session.id, slug: SLUG });
      const specPath = path.join(durable, "spec.md");
      await fs.writeFile(specPath, "Edited by hand.\n");

      await expect(
        exportSession.run({
          sessionId: session.id,
          slug: SLUG,
          overridePaths: ["spec.md"],
        }),
      ).rejects.toMatchObject({ errorCode: "override-outside-bundle" });
      expect(await fs.readFile(specPath, "utf8")).toBe("Edited by hand.\n");
    });
  });

  it("a durable folder that is a symlink pointing outside the root is refused, writing nothing in either root", async () => {
    const outside = repos.plainFolder();
    const { root, session } = await aSessionToExport();
    await fs.mkdir(path.join(root, "docs"));
    await fs.symlink(outside, path.join(root, "docs", "specs"));

    await expect(
      previewExport.run({ sessionId: session.id, slug: SLUG }),
    ).rejects.toMatchObject({
      errorCode: "export-outside-root",
    });
    await expect(
      exportSession.run({ sessionId: session.id, slug: SLUG }),
    ).rejects.toMatchObject({ errorCode: "export-outside-root" });

    expect(await fs.readdir(outside)).toEqual([]);
    expect(await pathExists(path.join(root, ".scratch"))).toBe(false);
  });
});

describe("export writes grounded briefs", () => {
  useTestDatabase();

  /** Grounds the session right now: a valid result, today's fingerprint, HEAD as read. */
  async function groundNow(
    sessionId: string,
    root: string,
    result: HandoffScoutResult = aHandoffScoutResult(),
  ): Promise<void> {
    const loaded = await loadHandoffSource(sessionId);
    if (!("source" in loaded)) throw new Error("expected a handoff source");
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    await storeBriefGrounding({
      sessionId,
      result,
      commitRead: head,
      handoffFingerprint: handoffFingerprint(loaded.source),
      model: "sonnet",
      turnId: null,
      ranAt: new Date().toISOString(),
    });
  }

  async function readBrief(
    bundleDir: string,
    relativePath: string,
  ): Promise<string> {
    return fs.readFile(path.join(bundleDir, "briefs", relativePath), "utf8");
  }

  /**
   * Overwrites ticket `number`'s stored brief text directly in the database,
   * without touching `editedAt` — simulating a brief `generate-handoff` wrote
   * under an earlier template version (its exact bytes no longer match
   * today's `renderBrief`), as opposed to one a person edited through
   * `update-handoff` (which always sets `editedAt`).
   */
  async function overwriteStoredBriefText(
    sessionId: string,
    ticketNumber: number,
    markdown: string,
    generatedSha256?: string,
  ): Promise<void> {
    const [row] = await getDb()
      .select()
      .from(schema.handoffs)
      .where(eq(schema.handoffs.sessionId, sessionId))
      .limit(1);
    const briefs = JSON.parse(row!.briefsJson) as {
      ticketNumber: number;
      relativePath: string;
      markdown: string;
    }[];
    const updated = briefs.map((brief) =>
      brief.ticketNumber === ticketNumber
        ? {
            ...brief,
            markdown,
            ...(generatedSha256 === undefined ? {} : { generatedSha256 }),
          }
        : brief,
    );
    await getDb()
      .update(schema.handoffs)
      .set({ briefsJson: JSON.stringify(updated) })
      .where(eq(schema.handoffs.id, row!.id));
  }

  async function editedAtOf(sessionId: string): Promise<string | null> {
    const [row] = await getDb()
      .select()
      .from(schema.handoffs)
      .where(eq(schema.handoffs.sessionId, sessionId))
      .limit(1);
    return row!.editedAt;
  }

  it("HANDOFF says no delegation rules were found once a grounding read the rule sources and found none", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await groundNow(session.id, root, {
      ...aHandoffScoutResult(),
      rulesRead: true,
    });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    const handoff = await fs.readFile(
      path.join(root, ".scratch", "grill-room", "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain("No repository delegation rules were found:");
  });

  it("HANDOFF carries no none-found line when the grounding read the rule sources and proposed a value", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const base = aHandoffScoutResult();
    await groundNow(session.id, root, {
      ...base,
      rulesRead: true,
      delegationProposals: {
        ...base.delegationProposals,
        pruneCommand: {
          command: "just prune-worktrees",
          citation: "CLAUDE.md:40",
        },
      },
    });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    const handoff = await fs.readFile(
      path.join(root, ".scratch", "grill-room", "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).not.toContain("No repository delegation rules were found");
  });

  it("HANDOFF carries no none-found line for a grounding that never recorded reading the rule sources", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await groundNow(session.id, root);

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    const handoff = await fs.readFile(
      path.join(root, ".scratch", "grill-room", "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).not.toContain("No repository delegation rules were found");
  });

  it("exports an unedited brief with the grounded sections", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await groundNow(session.id, root);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.groundedBriefs.sort((a, b) => a - b)).toEqual([1, 2]);
    expect(result.ungroundedBriefs).toEqual([]);
    const bundleDir = path.join(root, ".scratch", "grill-room");

    // Ticket 1 (aHandoffScoutResult's ticket 1: no blockers, cited facts, a Proved by).
    const first = await readBrief(bundleDir, "01-build-the-workspace.md");
    expect(first).toContain("## File boundaries");
    expect(first).toContain("src/ingest/lag-alert.ts");
    expect(first).toContain("## Codebase facts");
    expect(first).toContain("Ingest lag is measured in src/ingest/metrics.ts.");
    expect(first).toContain("## Proved by");
    expect(first).toContain("src/ingest/lag-alert.test.ts");
    expect(first).not.toContain(FILE_BOUNDARIES_SLOT);

    // Ticket 2 (aHandoffScoutResult's ticket 2: blocked by 1, a Builds on entry).
    const second = await readBrief(bundleDir, "02-store-on-disk.md");
    expect(second).toContain("## Builds on");
    expect(second).toContain("The lag alert module.");
    expect(second).toContain(
      "created by ticket 01 at `src/ingest/lag-alert.ts`",
    );
  });

  it("exports a brief edited through update-handoff verbatim, ignoring grounding", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const edited =
      "# Brief 01: Hand-edited\n\nSomeone already wrote this by hand.\n";
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 1, markdown: edited }],
    });
    await groundNow(session.id, root);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.ungroundedBriefs).toEqual([{ ticket: 1, reason: "edited" }]);
    expect(result.groundedBriefs).toEqual([2]);
    const bundleDir = path.join(root, ".scratch", "grill-room");

    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      edited,
    );
  });

  /** The default scout result with a rule on ticket 1 that requires a file outside its boundaries. */
  function aResultWithRuleConflict(): HandoffScoutResult {
    const base = aHandoffScoutResult();
    return {
      ...base,
      tickets: base.tickets.map((entry) =>
        entry.number === 1
          ? {
              ...entry,
              rules: [
                {
                  citation: "AGENTS.md:7",
                  statement: "Every change updates the changelog.",
                  requiredFiles: ["src/ingest/metrics.ts", "CHANGELOG.md"],
                },
              ],
            }
          : entry,
      ),
    };
  }
  const CONFLICT_LINE =
    "- **01 Ticket 1**: `AGENTS.md:7` requires `CHANGELOG.md`, outside its file boundaries.";

  it("exports with rule conflicts present", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await groundNow(session.id, root, aResultWithRuleConflict());

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.groundedBriefs).toContain(1);
    const bundleDir = path.join(root, ".scratch", "grill-room");
    const brief = await readBrief(bundleDir, "01-build-the-workspace.md");
    expect(brief).toContain("**Rule conflicts.**");
    expect(brief).toContain(
      "- `AGENTS.md:7` (Every change updates the changelog.) requires `CHANGELOG.md`, outside your file boundaries.",
    );
    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain(CONFLICT_LINE);
  });

  it("keeps a hand-edited brief verbatim while HANDOFF lists its rule conflict", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const edited =
      "# Brief 01: Hand-edited\n\nSomeone already wrote this by hand.\n";
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 1, markdown: edited }],
    });
    await groundNow(session.id, root);
    const bundleDir = path.join(root, ".scratch", "grill-room");
    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      edited,
    );

    await groundNow(session.id, root, aResultWithRuleConflict());
    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
      overridePaths: [
        ".scratch/grill-room/HANDOFF.md",
        ".scratch/grill-room/briefs/01-build-the-workspace.md",
      ],
    });
    expect(result.ungroundedBriefs).toContainEqual({
      ticket: 1,
      reason: "edited",
    });
    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      edited,
    );
    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain(CONFLICT_LINE);
  });

  it("keeps a hand-edited brief verbatim while HANDOFF lists its accepted rule conflict", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const edited =
      "# Brief 01: Hand-edited\n\nSomeone already wrote this by hand.\n";
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 1, markdown: edited }],
    });
    await groundNow(session.id, root);
    const bundleDir = path.join(root, ".scratch", "grill-room");
    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      edited,
    );

    await groundNow(session.id, root, aResultWithRuleConflict());
    await waiveRuleConflict.run({
      sessionId: session.id,
      ticket: 1,
      citation: "AGENTS.md:7",
      missingFiles: ["CHANGELOG.md"],
      reason: "The changelog is written at release.",
    });
    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
      overridePaths: [
        ".scratch/grill-room/HANDOFF.md",
        ".scratch/grill-room/briefs/01-build-the-workspace.md",
      ],
    });
    expect(result.ungroundedBriefs).toContainEqual({
      ticket: 1,
      reason: "edited",
    });
    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      edited,
    );
    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain(
      `${CONFLICT_LINE} Accepted: The changelog is written at release.`,
    );
    expect(handoff).not.toContain(`${CONFLICT_LINE}\n`);
    expect(handoff).not.toContain("**Rule conflicts.**");
  });

  it("grounds a brief stored under an older template: editedAt null overrides the text mismatch", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    // Simulate a brief `generate-handoff` wrote before a later template
    // wording change (e.g. #54): its stored bytes no longer match today's
    // `renderBrief`, but nothing was hand-edited, so `editedAt` is still
    // null. Without the `editedAt`-first check, this text mismatch alone
    // would wrongly classify the brief as edited and skip grounding.
    const olderTemplateText =
      "# Brief 01: Build the workspace\n\nAn older rendering of this brief, before a template wording change.\n\n<!-- slot: file-boundaries -->\n\n<!-- slot: codebase-facts -->\n";
    await overwriteStoredBriefText(session.id, 1, olderTemplateText);
    expect(await editedAtOf(session.id)).toBeNull();

    await groundNow(session.id, root);

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.groundingState).toBe("current");
    expect(preview.groundedBriefs).toContain(1);
    expect(
      preview.ungroundedBriefs.some(
        (entry: { ticket: number }) => entry.ticket === 1,
      ),
    ).toBe(false);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.groundedBriefs).toContain(1);
    const bundleDir = path.join(root, ".scratch", "grill-room");

    const first = await readBrief(bundleDir, "01-build-the-workspace.md");
    expect(first).not.toContain("An older rendering of this brief");
    expect(first).toContain("## Proved by");
    expect(first).toContain("src/ingest/lag-alert.ts");
  });

  it("with stale grounding, the brief carries the stale line naming the handoff (tickets or project settings)", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await groundNow(session.id, root);

    // Removing ticket 2's blocker and regenerating the handoff keeps the
    // handoff itself current (so export is not blocked) but leaves the
    // grounding — made for the handoff before this edit — stale with reason
    // `handoff-changed`.
    await setTicketBlockedBy.run({
      ticketId: await ticketIdFor(session.id, 2),
      blockedBy: [],
    });
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.exportBlocked).toBe(false);
    expect(preview.groundingState).toBe("stale");
    expect(preview.groundingStaleReason).toBe("handoff-changed");

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    const bundleDir = path.join(root, ".scratch", "grill-room");

    const first = await readBrief(bundleDir, "01-build-the-workspace.md");
    expect(first).toContain("_Grounded at commit `");
    expect(first).toContain(
      "for an earlier version of the handoff (tickets or project settings)._",
    );
    // The grounded content itself is still there under the stale line.
    expect(first).toContain("src/ingest/lag-alert.ts");
  });

  it("with no grounding, the brief is byte-identical to today's (unfilled slots)", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.groundingState).toBe("absent");

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    const bundleDir = path.join(root, ".scratch", "grill-room");

    const loaded = await loadHandoffSource(session.id);
    if (!("source" in loaded)) throw new Error("expected a handoff source");
    const ticket1 = loaded.source.tickets.find(
      (ticket) => ticket.number === 1,
    )!;
    const bundlePath = bundlePathFor(
      loaded.source.project.visibility,
      loaded.source.project.rootPath,
      bundleDir,
    );
    const expected = fillBundlePath(
      renderBrief(loaded.source, ticket1),
      bundlePath,
      "docs/specs/grill-room",
    );

    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      expected,
    );
  });

  it("an older-template handoff with one brief hand-edited: the untouched brief still matches its baseline and is grounded, the edited one is not", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    // Ticket 2's brief sits under an older template, with the baseline
    // `generate-handoff` stored for it then: nobody touches it, and
    // `editedAt` is still null at this point.
    const olderTemplateText =
      "# Brief 02: Store on disk\n\nAn older rendering of this brief, before a template wording change.\n\n<!-- slot: file-boundaries -->\n\n<!-- slot: codebase-facts -->\n";
    await overwriteStoredBriefText(
      session.id,
      2,
      olderTemplateText,
      hashExportContent(olderTemplateText),
    );
    expect(await editedAtOf(session.id)).toBeNull();

    // Editing ticket 1's brief through update-handoff sets `editedAt` for the
    // whole handoff. Ticket 1's text no longer matches its baseline, so it is
    // ineligible; ticket 2's still matches its own, so it stays eligible.
    const handEdited =
      "# Brief 01: Hand-edited\n\nSomeone already wrote this by hand.\n";
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 1, markdown: handEdited }],
    });
    expect(await editedAtOf(session.id)).not.toBeNull();

    await groundNow(session.id, root);

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.groundingState).toBe("current");
    expect(preview.groundedBriefs).toEqual([2]);
    expect(preview.ungroundedBriefs).toEqual([{ ticket: 1, reason: "edited" }]);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.groundedBriefs).toEqual([2]);
    expect(result.ungroundedBriefs).toEqual([{ ticket: 1, reason: "edited" }]);

    // Not every brief is grounded, so HANDOFF.md keeps the fill wording.
    const bundleDir = path.join(root, ".scratch", "grill-room");
    const handoffMarkdown = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoffMarkdown).toContain(
      "Fill the brief's **File boundaries** slot",
    );
    expect(handoffMarkdown).toContain("Fill the **Codebase facts** slot");
    expect(handoffMarkdown).not.toContain("grounded and current");

    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toBe(
      handEdited,
    );
    const second = await readBrief(bundleDir, "02-store-on-disk.md");
    expect(second).not.toContain("An older rendering of this brief");
    expect(second).toContain("## Proved by");
  });

  it("defines an `edited` brief by its generated baseline, in preview-export's description and the UngroundedBrief reason", async () => {
    const baselineRule =
      "no longer matches its generated baseline (or, with no baseline, today's ungrounded render)";
    const oldRule = "no longer matches an ungrounded render";

    const description = previewExport.tool.description;
    expect(description).toContain(`\`edited\` (${baselineRule})`);
    expect(description).not.toContain(oldRule);

    const source = await fs.readFile(
      new URL("../server/export-bundle.ts", import.meta.url),
      "utf8",
    );
    const reasonComment = source
      .slice(
        source.indexOf("Why a brief is not grounded"),
        source.indexOf("export type UngroundedBriefReason"),
      )
      .replace(/\n\s*\*\s*/g, " ");
    expect(reasonComment).toContain(baselineRule);
    expect(reasonComment).not.toContain(oldRule);
  });

  describe("a handoff stored before {{DOCS}}", () => {
    const DURABLE = "docs/specs/grill-room";
    const WORKING = ".scratch/grill-room";

    /** A text as `generate-handoff` wrote it before {{DOCS}}: the spec under {{BUNDLE}}, one folder in `git add`. */
    function beforeDocs(text: string): string {
      return text
        .split("{{DOCS}}/spec.md")
        .join("{{BUNDLE}}/spec.md")
        .split("git add {{DOCS}} {{BUNDLE}}")
        .join("git add {{BUNDLE}}");
    }

    /**
     * Rewrites the stored row in the old-token form, written directly into
     * the row. With baselines, each is the hash of its old text, as
     * `generate-handoff` stored them; without, both are null, as a row
     * stored before baselines existed has none.
     */
    async function storeBeforeDocs(
      sessionId: string,
      options: { baselines: boolean },
    ) {
      const [row] = await getDb()
        .select()
        .from(schema.handoffs)
        .where(eq(schema.handoffs.sessionId, sessionId))
        .limit(1);
      const markdown = beforeDocs(row!.markdown);
      expect(markdown).toContain("- Spec: `{{BUNDLE}}/spec.md`");
      expect(markdown).toContain("git add {{BUNDLE}}\n");
      const briefs = (
        JSON.parse(row!.briefsJson) as {
          ticketNumber: number;
          relativePath: string;
          markdown: string;
        }[]
      ).map(({ ticketNumber, relativePath, markdown: text }) => {
        const old = beforeDocs(text);
        expect(old).toContain("{{BUNDLE}}/spec.md");
        return options.baselines
          ? {
              ticketNumber,
              relativePath,
              markdown: old,
              generatedSha256: hashExportContent(old),
            }
          : { ticketNumber, relativePath, markdown: old };
      });
      await getDb()
        .update(schema.handoffs)
        .set({
          markdown,
          markdownGeneratedSha256: options.baselines
            ? hashExportContent(markdown)
            : null,
          briefsJson: JSON.stringify(briefs),
        })
        .where(eq(schema.handoffs.id, row!.id));
      return { markdown, briefs };
    }

    it("an unedited old brief beside an edited one is grounded, and the unedited old HANDOFF.md is re-rendered", async () => {
      const { root, session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      await storeBeforeDocs(session.id, { baselines: true });
      await updateHandoff.run({
        sessionId: session.id,
        briefs: [{ ticketNumber: 1, markdown: "# Brief 01: hand-edited\n" }],
      });
      await groundNow(session.id, root);

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(result.groundedBriefs).toEqual([2]);
      expect(result.ungroundedBriefs).toEqual([
        { ticket: 1, reason: "edited" },
      ]);
      const bundleDir = path.join(root, WORKING);
      expect(await readBrief(bundleDir, "02-store-on-disk.md")).toContain(
        "## Proved by",
      );
      const handoff = await fs.readFile(
        path.join(bundleDir, "HANDOFF.md"),
        "utf8",
      );
      expect(handoff).toContain(`- Spec: \`${DURABLE}/spec.md\``);
      expect(handoff).toContain(`\ngit add ${DURABLE} ${WORKING}\n`);
      expect(handoff).not.toContain(`${WORKING}/spec.md`);
    });

    it("an edited old brief is written with its spec path moved to the durable folder and its other text kept", async () => {
      const { root, session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      const { briefs } = await storeBeforeDocs(session.id, { baselines: true });
      const edited = `${briefs[0]!.markdown}\nOwner note: keep the store small.\n`;
      await updateHandoff.run({
        sessionId: session.id,
        briefs: [{ ticketNumber: 1, markdown: edited }],
      });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(result.ungroundedBriefs).toEqual(
        expect.arrayContaining([{ ticket: 1, reason: "edited" }]),
      );
      const written = await readBrief(
        path.join(root, WORKING),
        "01-build-the-workspace.md",
      );
      expect(written).toBe(fillBundlePath(edited, WORKING, DURABLE));
      expect(written).toContain(`\`${DURABLE}/spec.md\``);
      expect(written).not.toContain(`${WORKING}/spec.md`);
      expect(written).toContain("Owner note: keep the store small.");
    });

    it("a hand-edited old HANDOFF.md keeps its wording, with its spec path moved and its old git add line filled", async () => {
      const { root, session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      const { markdown } = await storeBeforeDocs(session.id, {
        baselines: true,
      });
      const edited = `${markdown}\nOwner note: commit the bundle first.\n`;
      await updateHandoff.run({ sessionId: session.id, markdown: edited });

      await exportSession.run({ sessionId: session.id, slug: "grill-room" });

      const handoff = await fs.readFile(
        path.join(root, WORKING, "HANDOFF.md"),
        "utf8",
      );
      expect(handoff).toBe(fillBundlePath(edited, WORKING, DURABLE));
      expect(handoff).toContain(`- Spec: \`${DURABLE}/spec.md\``);
      expect(handoff).toContain(`\ngit add ${WORKING}\n`);
      expect(handoff).not.toContain(`git add ${DURABLE}`);
      expect(handoff).toContain("Owner note: commit the bundle first.");
    });

    it("with null baselines, HANDOFF.md is the stored text with its spec path moved and its old git add line kept", async () => {
      const { root, session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      const { markdown } = await storeBeforeDocs(session.id, {
        baselines: false,
      });
      await updateHandoff.run({
        sessionId: session.id,
        briefs: [{ ticketNumber: 1, markdown: "# Brief 01: hand-edited\n" }],
      });

      const result = await exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
      });

      const handoff = await fs.readFile(
        path.join(root, WORKING, "HANDOFF.md"),
        "utf8",
      );
      expect(handoff).toBe(fillBundlePath(markdown, WORKING, DURABLE));
      expect(handoff).toContain(`- Spec: \`${DURABLE}/spec.md\``);
      expect(handoff).toContain(`\ngit add ${WORKING}\n`);
      expect(handoff).not.toContain(`git add ${DURABLE}`);
      // Brief 02 has no baseline either: with its spec path moved it equals today's render, so it stays eligible.
      expect(result.ungroundedBriefs).toEqual(
        expect.arrayContaining([
          { ticket: 1, reason: "edited" },
          { ticket: 2, reason: "no-grounding" },
        ]),
      );
    });
  });

  it("a brief the hash guard kept is not reported as grounded", async () => {
    const { root, session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await groundNow(session.id, root);

    // A first export writes both briefs grounded, so HANDOFF.md says so too.
    const first = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(first.groundedBriefs.sort((a, b) => a - b)).toEqual([1, 2]);
    const bundleDir = path.join(root, ".scratch", "grill-room");
    expect(
      await fs.readFile(path.join(bundleDir, "HANDOFF.md"), "utf8"),
    ).toContain("grounded and current");

    // Someone hand-edits the exported brief file directly in the repo,
    // outside Grill Room, after the export — the hash guard will keep it.
    const editedOnDisk =
      "# Hand-edited directly in the repo, not through update-handoff\n";
    await fs.writeFile(
      path.join(bundleDir, "briefs", "02-store-on-disk.md"),
      editedOnDisk,
    );

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.groundedBriefs).toEqual([1]);
    expect(preview.ungroundedBriefs).toEqual(
      expect.arrayContaining([{ ticket: 2, reason: "kept" }]),
    );

    const second = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(second.groundedBriefs).toEqual([1]);
    expect(second.ungroundedBriefs).toEqual(
      expect.arrayContaining([{ ticket: 2, reason: "kept" }]),
    );
    expect(second.kept.some((p) => p.endsWith("02-store-on-disk.md"))).toBe(
      true,
    );

    // Ticket 2's file on disk is untouched by the export; ticket 1's is
    // still (re-)written grounded.
    expect(await readBrief(bundleDir, "02-store-on-disk.md")).toBe(
      editedOnDisk,
    );
    expect(await readBrief(bundleDir, "01-build-the-workspace.md")).toContain(
      "## Proved by",
    );

    // Not every brief is actually grounded any more (ticket 2 is kept), so
    // the re-exported HANDOFF.md must fall back to the fill-the-slots
    // wording, not still claim the briefs are grounded and current.
    const handoffMarkdown = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoffMarkdown).toContain(
      "Fill the brief's **File boundaries** slot",
    );
    expect(handoffMarkdown).toContain("Fill the **Codebase facts** slot");
    expect(handoffMarkdown).not.toContain("grounded and current");
  });
});

describe("export-time facts: visibility and greenfield measured from git", () => {
  useTestDatabase();

  const GREENFIELD_PARAGRAPH =
    "This repository has no commits yet (greenfield). A worktree branches from a commit, so make the first commit before delegating the first ticket.";

  /** A ready session with a generated handoff. */
  async function aHandoffSession(options: {
    gitignore?: string;
    commit?: boolean;
    visibility: ProjectVisibility;
  }) {
    const ready = await aReadySession(options);
    await generateHandoff.run({ sessionId: ready.session.id });
    return ready;
  }

  async function exportedFiles(
    bundleDir: string,
  ): Promise<Record<string, string>> {
    const contents: Record<string, string> = {};
    for (const file of await listFiles(bundleDir))
      contents[file] = await fs.readFile(file, "utf8");
    return contents;
  }

  it.each([
    {
      name: ".scratch/* rule, stored tracked (stale)",
      gitignore: ".scratch/*\n",
      commit: true,
      stored: "tracked",
      effective: "ignored",
      greenfield: false,
    },
    {
      name: ".scratch/ rule, stored ignored",
      gitignore: ".scratch/\n",
      commit: true,
      stored: "ignored",
      effective: "ignored",
      greenfield: false,
    },
    {
      name: "no rule, stored ignored (stale)",
      gitignore: undefined,
      commit: true,
      stored: "ignored",
      effective: "tracked",
      greenfield: false,
    },
    {
      name: "no rule, no commit, stored tracked",
      gitignore: undefined,
      commit: false,
      stored: "tracked",
      effective: "tracked",
      greenfield: true,
    },
    {
      name: ".scratch/* rule, no commit, stored tracked",
      gitignore: ".scratch/*\n",
      commit: false,
      stored: "tracked",
      effective: "ignored",
      greenfield: true,
    },
  ] as const)(
    "$name: effective $effective, greenfield $greenfield",
    async (row) => {
      const { root, session } = await aHandoffSession({
        gitignore: row.gitignore,
        commit: row.commit,
        visibility: row.stored,
      });

      const plan = await planExportBundle({
        sessionId: session.id,
        slug: "grill-room",
      });

      expect(plan.project.visibility).toBe(row.stored);
      expect(plan.effectiveVisibility).toBe(row.effective);
      expect(plan.greenfield).toBe(row.greenfield);
      const bundleDir = path.join(root, ".scratch", "grill-room");
      const expectedBundlePath =
        row.effective === "ignored" ? bundleDir : ".scratch/grill-room";
      expect(plan.bundlePath).toBe(expectedBundlePath);
      const handoff = plan.files.find(
        (file) => file.relativePath === "HANDOFF.md",
      )!;
      // The spec lives in the durable folder, which no row's rule ignores.
      expect(handoff.content).toContain(
        "- Spec: `docs/specs/grill-room/spec.md`",
      );
      expect(handoff.content).toContain(
        `- Tickets: \`${expectedBundlePath}/issues/\``,
      );
      expect(handoff.content).not.toContain("git could not say at export");
      const brief = plan.files.find(
        (file) => file.relativePath === "briefs/01-build-the-workspace.md",
      )!;
      expect(brief.content).toContain("`docs/specs/grill-room/spec.md`");
      expect(brief.content).toContain(
        `\`${expectedBundlePath}/issues/01-build-the-workspace.md\``,
      );
    },
  );

  it("root no longer a git repository, stored tracked: falls back to the stored flag, greenfield", async () => {
    const { root, session } = await aHandoffSession({ visibility: "tracked" });
    await fs.rm(path.join(root, ".git"), { recursive: true, force: true });

    const plan = await planExportBundle({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(plan.project.visibility).toBe("tracked");
    expect(plan.effectiveVisibility).toBe("tracked");
    expect(plan.greenfield).toBe(true);
    const handoff = plan.files.find(
      (file) => file.relativePath === "HANDOFF.md",
    )!;
    expect(handoff.content).toContain(
      "- Spec: `docs/specs/grill-room/spec.md`",
    );
    expect(handoff.content).toContain(
      "git could not say at export whether it ignores that folder, so these paths follow the project's visibility flag, `tracked`",
    );
  });

  it("root no longer a git repository, stored ignored: falls back to the stored flag, absolute paths", async () => {
    const { root, session } = await aHandoffSession({ visibility: "ignored" });
    await fs.rm(path.join(root, ".git"), { recursive: true, force: true });

    const plan = await planExportBundle({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(plan.project.visibility).toBe("ignored");
    expect(plan.effectiveVisibility).toBe("ignored");
    expect(plan.greenfield).toBe(true);
    const durableBundleDir = path.join(root, "docs", "specs", "grill-room");
    const handoff = plan.files.find(
      (file) => file.relativePath === "HANDOFF.md",
    )!;
    expect(handoff.content).toContain(
      `- Spec: \`${durableBundleDir}/spec.md\``,
    );
    expect(handoff.content).toContain(
      "git could not say at export whether it ignores that folder, so these paths follow the project's visibility flag, `ignored`",
    );
    const brief = plan.files.find(
      (file) => file.relativePath === "briefs/01-build-the-workspace.md",
    )!;
    expect(brief.content).toContain(
      `the spec at \`${durableBundleDir}/spec.md\``,
    );
  });

  it("export folder is a symlink, stored tracked: the path note says git could not check", async () => {
    const { root, session } = await aHandoffSession({ visibility: "tracked" });
    await fs.mkdir(path.join(root, "actual-export"));
    await fs.symlink("actual-export", path.join(root, ".scratch"));

    const plan = await planExportBundle({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(plan.effectiveVisibility).toBe("tracked");
    const handoff = plan.files.find(
      (file) => file.relativePath === "HANDOFF.md",
    )!;
    expect(handoff.content).toContain(
      "git could not say at export whether it ignores that folder, so these paths follow the project's visibility flag, `tracked`",
    );
  });

  it("checks the bundle folder itself: a negation that un-ignores it wins over its ignored parent's contents", async () => {
    const { root, session } = await aHandoffSession({
      gitignore: ".scratch/*\n!.scratch/grill-room/\n",
      visibility: "ignored",
    });

    const plan = await planExportBundle({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(plan.project.visibility).toBe("ignored");
    expect(plan.effectiveVisibility).toBe("tracked");
    expect(plan.greenfield).toBe(false);
    const handoff = plan.files.find(
      (file) => file.relativePath === "HANDOFF.md",
    )!;
    expect(handoff.content).toContain(
      "- Spec: `docs/specs/grill-room/spec.md`",
    );
    expect(handoff.content).toContain(
      `${root}\`). The bundle lives in \`.scratch\`, which git tracks.`,
    );
  });

  it("never writes the stored flag, still reports it, and keeps the fingerprint independent of git's answer", async () => {
    const { root, project, session } = await aHandoffSession({
      visibility: "tracked",
    });
    const fingerprintOf = async () => {
      const loaded = await loadHandoffSource(session.id);
      if (!("source" in loaded)) throw new Error("expected a handoff source");
      return handoffFingerprint(loaded.source);
    };
    const before = await fingerprintOf();

    // git's answer changes after registration: the stored "tracked" goes stale.
    await fs.writeFile(path.join(root, ".gitignore"), ".scratch/*\n");

    const plan = await planExportBundle({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(plan.effectiveVisibility).toBe("ignored");
    expect(plan.project.visibility).toBe("tracked");
    expect(await fingerprintOf()).toBe(before);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.written.length).toBeGreaterThan(0);
    expect((await getProject(project.id))!.visibility).toBe("tracked");
    expect(await fingerprintOf()).toBe(before);
    // The stored flag still reaches the mismatch warning.
    expect(result.visibility.mismatchWarning).toContain("tracked");
  });

  it("the review's worked case: greenfield, .scratch/* and a stored tracked flag", async () => {
    const { root, session } = await aHandoffSession({
      gitignore: ".scratch/*\n",
      commit: false,
      visibility: "tracked",
    });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    const files = await exportedFiles(bundleDir);
    for (const [file, content] of Object.entries(files)) {
      expect(content, file).not.toContain("which git tracks");
      expect(content, file).not.toContain(
        "The bundle is committed in this repository",
      );
    }
    const handoff = files[path.join(bundleDir, "HANDOFF.md")]!;
    expect(handoff).toContain(
      `Paths below are absolute, into the main checkout at \`${root}\`. The bundle lives in \`.scratch\`, which git ignores`,
    );
    // No remote, so the recipe is local-merge: greenfield first, then its settings paragraph, then the ignored text.
    const section = handoff.slice(
      handoff.indexOf("## Before delegating the first ticket"),
    );
    expect(
      section.startsWith(
        `## Before delegating the first ticket\n\n${GREENFIELD_PARAGRAPH}\n\n`,
      ),
    ).toBe(true);
    // The durable docs/specs folder is tracked, so the spec is committed and the bundle is read by absolute path.
    const ignoredText = section.indexOf(
      `The bundle in \`${bundleDir}\` is ignored by git, so no worktree will ever contain it.`,
    );
    expect(section.indexOf("worktree.baseRef")).toBeGreaterThan(
      section.indexOf(GREENFIELD_PARAGRAPH),
    );
    expect(section.indexOf("git add docs/specs/grill-room\n")).toBeGreaterThan(
      section.indexOf("worktree.baseRef"),
    );
    expect(ignoredText).toBeGreaterThan(
      section.indexOf("git add docs/specs/grill-room\n"),
    );
    expect(handoff).toContain("- Spec: `docs/specs/grill-room/spec.md`");
    for (const brief of ["01-build-the-workspace.md", "02-store-on-disk.md"]) {
      expect(files[path.join(bundleDir, "briefs", brief)]).toContain(
        "Your ticket is ignored by git, so it is NOT in your worktree:",
      );
    }
  });

  it("keeps an owner-edited HANDOFF.md word for word even when the fresh facts differ", async () => {
    const { root, session } = await aHandoffSession({
      gitignore: ".scratch/*\n",
      commit: false,
      visibility: "tracked",
    });
    const [row] = await getDb()
      .select()
      .from(schema.handoffs)
      .where(eq(schema.handoffs.sessionId, session.id))
      .limit(1);
    const edited = `${row!.markdown}\nOwner note: commit the bundle first.\n`;
    await updateHandoff.run({ sessionId: session.id, markdown: edited });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toBe(
      fillBundlePath(edited, bundleDir, "docs/specs/grill-room"),
    );
    expect(handoff).toContain("which git tracks");
    expect(handoff).not.toContain(GREENFIELD_PARAGRAPH);
  });

  it("still re-renders an unedited HANDOFF.md with the fresh facts when only a brief was edited", async () => {
    const { root, session } = await aHandoffSession({
      gitignore: ".scratch/*\n",
      commit: false,
      visibility: "tracked",
    });
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 1, markdown: "# Brief 01: hand-edited\n" }],
    });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain(GREENFIELD_PARAGRAPH);
    expect(handoff).not.toContain("which git tracks");
    expect(
      await fs.readFile(
        path.join(bundleDir, "briefs", "01-build-the-workspace.md"),
        "utf8",
      ),
    ).toBe("# Brief 01: hand-edited\n");
    expect(
      await fs.readFile(
        path.join(bundleDir, "briefs", "02-store-on-disk.md"),
        "utf8",
      ),
    ).toContain(
      "Your ticket is ignored by git, so it is NOT in your worktree:",
    );
  });
});

describe("durable folder tracked, working folder ignored", () => {
  useTestDatabase();

  it("writes the mixed Step 0 in every brief and stages only the durable folder in HANDOFF", async () => {
    const { root, session } = await aReadySession({ gitignore: ".scratch/\n" });
    await generateHandoff.run({ sessionId: session.id });

    const plan = await planExportBundle({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(plan.effectiveVisibility).toBe("ignored");
    expect(plan.durableBundlePath).toBe("docs/specs/grill-room");

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    for (const brief of ["01-build-the-workspace", "02-store-on-disk"]) {
      expect(
        await fs.readFile(
          path.join(bundleDir, "briefs", `${brief}.md`),
          "utf8",
        ),
      ).toContain(
        `\n\nThe spec is committed in this repository, so your worktree has it: read it at \`docs/specs/grill-room/spec.md\`, relative to the repository root in your worktree. Your ticket is ignored by git, so it is NOT in your worktree: read it by absolute path from the main checkout at \`${bundleDir}/issues/${brief}.md\`. Never write to it.\n`,
      );
    }
    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain(
      "```bash\ngit add docs/specs/grill-room\ngit commit -m",
    );
    expect(handoff).toContain(
      `The bundle in \`${bundleDir}\` is ignored by git, so no worktree will ever contain it.`,
    );
    expect(handoff).toContain("- Spec: `docs/specs/grill-room/spec.md`");
  });
});

describe("export separates tickets in one wave that change the same file", () => {
  useTestDatabase();

  const NOT_CHECKED_LINE =
    "Tickets in one wave have no Blocked-by between them. Whether they change the same files was not checked, because the briefs are not grounded against the current code: run them one at a time, or ground the briefs first. Start a wave only once every ticket of the previous wave is merged and verified.";
  const PARALLEL_LINE =
    "Tickets in one wave do not block each other and may run in parallel, each in its own worktree; start with at most 3 at a time. Start a wave only once every ticket of the previous wave is merged and verified.";
  const EDGE_LINE =
    "- Ticket 03 waits for ticket 02: both change `src/shared/store.ts`.";

  /** One grounded ticket that changes `files`, with nothing it builds on. */
  function groundedTicket(number: number, files: string[]) {
    const base = aHandoffScoutResult().tickets[0]!;
    return {
      ...base,
      number,
      filesToChange: files.map((file) => ({
        path: file,
        change: "edit" as const,
      })),
      buildsOn: [],
    };
  }

  /** Three tickets with no Blocked-by at all: 02 and 03 both change `src/shared/store.ts`. */
  async function aSessionWithOverlap() {
    const { root, project } = await aProject();
    const session = await aSession("Grill Room", project.id);
    await insertTicket(session.id, { number: 1, slug: "build-the-workspace" });
    await insertTicket(session.id, { number: 2, slug: "store-on-disk" });
    await insertTicket(session.id, { number: 3, slug: "list-the-store" });
    await insertSpec(session.id, { ticketsCurrent: true });
    await generateHandoff.run({ sessionId: session.id });
    return { root, session };
  }

  async function groundNow(sessionId: string, root: string): Promise<void> {
    const loaded = await loadHandoffSource(sessionId);
    if (!("source" in loaded)) throw new Error("expected a handoff source");
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    await storeBriefGrounding({
      sessionId,
      result: aHandoffScoutResult({
        tickets: [
          groundedTicket(1, ["src/workspace.ts"]),
          groundedTicket(2, ["src/shared/store.ts", "src/disk.ts"]),
          groundedTicket(3, ["src/shared/store.ts", "src/list.ts"]),
        ],
      }),
      commitRead: head,
      handoffFingerprint: handoffFingerprint(loaded.source),
      model: "sonnet",
      turnId: null,
      ranAt: new Date().toISOString(),
    });
  }

  async function exportedHandoff(root: string): Promise<string> {
    return fs.readFile(
      path.join(root, ".scratch", "grill-room", "HANDOFF.md"),
      "utf8",
    );
  }

  function waveHeadingBefore(markdown: string, needle: string): string {
    const at = markdown.indexOf(needle);
    expect(at).toBeGreaterThan(-1);
    const heading = markdown.lastIndexOf("### Wave ", at);
    return markdown.slice(heading, markdown.indexOf("\n", heading));
  }

  it("with current grounding, puts 02 and 03 in different waves and names the shared file", async () => {
    const { root, session } = await aSessionWithOverlap();
    await groundNow(session.id, root);
    expect(
      (await previewExport.run({ sessionId: session.id })).groundingState,
    ).toBe("current");

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const handoff = await exportedHandoff(root);
    expect(handoff).toContain(`${PARALLEL_LINE}\n\n${EDGE_LINE}\n\n### Wave 1`);
    expect(waveHeadingBefore(handoff, "**01 Ticket 1**")).toBe("### Wave 1");
    expect(waveHeadingBefore(handoff, "**02 Ticket 2**")).toBe("### Wave 1");
    expect(waveHeadingBefore(handoff, "**03 Ticket 3**")).toBe("### Wave 2");
    expect(handoff).not.toContain("was not checked");
  });

  it("with stale grounding, carries the not-checked line and the Blocked-by waves", async () => {
    const { root, session } = await aSessionWithOverlap();
    await groundNow(session.id, root);
    await setTicketBlockedBy.run({
      ticketId: await ticketIdFor(session.id, 3),
      blockedBy: [1],
    });
    await generateHandoff.run({ sessionId: session.id });
    expect(
      (await previewExport.run({ sessionId: session.id })).groundingState,
    ).toBe("stale");

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const handoff = await exportedHandoff(root);
    expect(handoff).toContain(`## Waves\n\n${NOT_CHECKED_LINE}\n\n### Wave 1`);
    expect(handoff).not.toContain("do not block each other");
    expect(handoff).not.toContain("waits for ticket");
    expect(waveHeadingBefore(handoff, "**02 Ticket 2**")).toBe("### Wave 1");
    expect(waveHeadingBefore(handoff, "**03 Ticket 3** (blocked by 01)")).toBe(
      "### Wave 2",
    );
  });

  it("with no grounding, carries the not-checked line", async () => {
    const { root, session } = await aSessionWithOverlap();

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const handoff = await exportedHandoff(root);
    expect(handoff).toContain(`## Waves\n\n${NOT_CHECKED_LINE}\n\n### Wave 1`);
    expect(handoff).not.toContain("waits for ticket");
  });

  it("leaves the stored Blocked-by unchanged", async () => {
    const { root, session } = await aSessionWithOverlap();
    await groundNow(session.id, root);
    const before = await listTickets.run({ sessionId: session.id });

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const after = await listTickets.run({ sessionId: session.id });
    expect(after.tickets.map((ticket) => ticket.blockedBy)).toEqual([
      [],
      [],
      [],
    ]);
    expect(after.tickets).toEqual(before.tickets);
    expect(after.waves).toEqual([[1, 2, 3]]);
    expect(await exportedHandoff(root)).toContain(EDGE_LINE);
  });

  it("keeps an edited HANDOFF.md word for word, with current grounding and an overlap", async () => {
    const { root, session } = await aSessionWithOverlap();
    const [row] = await getDb()
      .select()
      .from(schema.handoffs)
      .where(eq(schema.handoffs.sessionId, session.id))
      .limit(1);
    const edited = `${row!.markdown}\nOwner note: run the tickets one at a time.\n`;
    await updateHandoff.run({ sessionId: session.id, markdown: edited });
    await groundNow(session.id, root);

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const bundleDir = path.join(root, ".scratch", "grill-room");
    const handoff = await exportedHandoff(root);
    expect(handoff).toBe(
      fillBundlePath(
        edited,
        bundlePathFor("tracked", root, bundleDir),
        "docs/specs/grill-room",
      ),
    );
    expect(handoff).not.toContain("waits for ticket");
  });

  it("still separates an unedited HANDOFF.md when only a brief was edited", async () => {
    const { root, session } = await aSessionWithOverlap();
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 1, markdown: "# Brief 01: hand-edited\n" }],
    });
    await groundNow(session.id, root);

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    expect(await exportedHandoff(root)).toContain(
      `${PARALLEL_LINE}\n\n${EDGE_LINE}\n\n### Wave 1`,
    );
  });
});

describe("export after a regeneration that kept an edited brief", () => {
  useTestDatabase();

  it("writes the kept brief word for word, and HANDOFF.md and the other briefs from today's render", async () => {
    const { root, session } = await aReadySession();
    await insertTicket(session.id, { number: 3, slug: "export-it" });
    await generateHandoff.run({ sessionId: session.id });
    const mine = "# My brief 2\n";
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [{ ticketNumber: 2, markdown: mine }],
    });
    await setTicketBlockedBy.run({
      ticketId: await ticketIdFor(session.id, 2),
      blockedBy: [],
    });
    const regenerated = await generateHandoff.run({ sessionId: session.id });
    expect(regenerated).toMatchObject({
      stale: false,
      editedBriefs: [2],
      outdatedBriefs: [2],
    });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(result.ungroundedBriefs).toEqual(
      expect.arrayContaining([{ ticket: 2, reason: "edited" }]),
    );
    const bundleDir = path.join(root, ".scratch", "grill-room");
    expect(
      await fs.readFile(
        path.join(bundleDir, "briefs", "02-store-on-disk.md"),
        "utf8",
      ),
    ).toBe(mine);

    const handoffOnDisk = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoffOnDisk).toContain("**02 Ticket 2**");
    expect(handoffOnDisk).not.toContain("**02 Ticket 2** (blocked by 01)");

    const loaded = await loadHandoffSource(session.id);
    if (!("source" in loaded)) throw new Error("expected a handoff source");
    const bundlePath = bundlePathFor(
      loaded.source.project.visibility,
      loaded.source.project.rootPath,
      bundleDir,
    );
    for (const [number, file] of [
      [1, "01-build-the-workspace.md"],
      [3, "03-export-it.md"],
    ] as const) {
      const ticket = loaded.source.tickets.find(
        (candidate) => candidate.number === number,
      )!;
      expect(
        await fs.readFile(path.join(bundleDir, "briefs", file), "utf8"),
      ).toBe(
        fillBundlePath(
          renderBrief(loaded.source, ticket),
          bundlePath,
          "docs/specs/grill-room",
        ),
      );
    }
  });
});

describe("durable folder ignored", () => {
  useTestDatabase();

  const REFUSAL =
    /The durable folder docs\/specs\/grill-room is ignored by git/;

  async function aSessionIgnoring(gitignore: string) {
    const ready = await aReadySession({ gitignore });
    return ready;
  }

  it("current handoff, durable folder ignored: refused 409 with nothing written in either root", async () => {
    const { root, session } = await aSessionIgnoring("docs/specs/\n");
    await generateHandoff.run({ sessionId: session.id });

    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({
      errorCode: "durable-folder-ignored",
      statusCode: 409,
      message: expect.stringMatching(REFUSAL),
    });
    expect(
      await pathExists(path.join(root, "docs", "specs", "grill-room")),
    ).toBe(false);
    expect(await pathExists(path.join(root, ".scratch", "grill-room"))).toBe(
      false,
    );
  });

  it("current handoff, durable folder not ignored, working folder ignored: exports and warns about the working files", async () => {
    const { root, session } = await aSessionIgnoring(".scratch/\n");
    await generateHandoff.run({ sessionId: session.id });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(result.written.length).toBeGreaterThan(0);
    expect(
      await pathExists(
        path.join(root, "docs", "specs", "grill-room", "spec.md"),
      ),
    ).toBe(true);
    expect(result.visibility.hasIgnored).toBe(true);
  });

  it("current handoff, git cannot tell (symlinked durable folder): exports with the unchecked warning", async () => {
    const { root, session } = await aSessionIgnoring(".scratch/\n");
    await generateHandoff.run({ sessionId: session.id });
    await fs.mkdir(path.join(root, "real-specs"));
    await fs.mkdir(path.join(root, "docs"));
    await fs.symlink(
      path.join(root, "real-specs"),
      path.join(root, "docs", "specs"),
    );

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.durableFolderIgnored).toBe(false);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(result.written.length).toBeGreaterThan(0);
    expect(
      result.visibility.files.some((file) => file.visibility === "unchecked"),
    ).toBe(true);
  });

  it("handoff missing, durable folder ignored: refused handoff-missing, as today", async () => {
    const { root, session } = await aSessionIgnoring("docs/specs/\n");

    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "handoff-missing", statusCode: 409 });
    expect(
      await pathExists(path.join(root, "docs", "specs", "grill-room")),
    ).toBe(false);
    expect(await pathExists(path.join(root, ".scratch", "grill-room"))).toBe(
      false,
    );
  });

  it("handoff stale, durable folder ignored: refused handoff-stale, as today", async () => {
    const { root, session } = await aSessionIgnoring("docs/specs/\n");
    await generateHandoff.run({ sessionId: session.id });
    await setTicketBlockedBy.run({
      ticketId: await ticketIdFor(session.id, 2),
      blockedBy: [],
    });

    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "handoff-stale", statusCode: 409 });
    expect(
      await pathExists(path.join(root, "docs", "specs", "grill-room")),
    ).toBe(false);
    expect(await pathExists(path.join(root, ".scratch", "grill-room"))).toBe(
      false,
    );
  });

  it("current handoff, nothing ignored: exports, as today", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(result.written.length).toBeGreaterThan(0);
  });
});

describe("gates", () => {
  useTestDatabase();

  const ACCOUNT =
    "A live account on the payment platform, with API keys issued.";
  const GATE_BODY =
    "The owner opens the account; it is in place once API keys are issued.";

  /** One grounded ticket that changes `files`, with nothing it builds on. */
  function groundedTicket(number: number, files: string[]) {
    const base = aHandoffScoutResult().tickets[0]!;
    return {
      ...base,
      number,
      filesToChange: files.map((file) => ({
        path: file,
        change: "edit" as const,
      })),
      buildsOn: [],
    };
  }

  /**
   * 01 build; 02 a gate; 03 build, unblocked; 04 build blocked by 01 and the
   * gate. 01 and 03 both change `src/shared/store.ts`, so separating them
   * adds an edge in the gate's own wave.
   */
  async function aSessionWithGate() {
    const { root, project } = await aProject();
    const session = await aSession("Grill Room", project.id);
    const first = await insertTicket(session.id, {
      number: 1,
      slug: "build-the-workspace",
    });
    const gate = await insertTicket(session.id, {
      number: 2,
      slug: "payment-account",
      title: "Payment account is live",
      body: GATE_BODY,
      kind: "gate",
      waitsFor: ACCOUNT,
    });
    await insertTicket(session.id, { number: 3, slug: "list-the-store" });
    await insertTicket(session.id, {
      number: 4,
      slug: "take-payments",
      blockedByJson: JSON.stringify([first, gate]),
    });
    await insertSpec(session.id, { ticketsCurrent: true });
    await generateHandoff.run({ sessionId: session.id });

    const loaded = await loadHandoffSource(session.id);
    if (!("source" in loaded)) throw new Error("expected a handoff source");
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    await storeBriefGrounding({
      sessionId: session.id,
      result: aHandoffScoutResult({
        tickets: [
          groundedTicket(1, ["src/shared/store.ts", "src/workspace.ts"]),
          groundedTicket(3, ["src/shared/store.ts", "src/list.ts"]),
          groundedTicket(4, ["src/payments.ts"]),
        ],
      }),
      commitRead: head,
      handoffFingerprint: handoffFingerprint(loaded.source),
      model: "sonnet",
      turnId: null,
      ranAt: new Date().toISOString(),
    });
    return {
      root,
      session,
      bundleDir: path.join(root, ".scratch", "grill-room"),
    };
  }

  it("writes the gate's issue file, with its wait", async () => {
    const { session, bundleDir } = await aSessionWithGate();

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    expect(
      await fs.readFile(
        path.join(bundleDir, "issues", "02-payment-account.md"),
        "utf8",
      ),
    ).toBe(
      `# 02 Payment account is live\n\nStatus: ready-for-human\nBlocked by: none\nWait for: ${ACCOUNT}\n\n${GATE_BODY}`,
    );
    expect(
      await fs.readFile(
        path.join(bundleDir, "issues", "04-take-payments.md"),
        "utf8",
      ),
    ).toBe(
      "# 04 Ticket 4\n\nStatus: ready-for-agent\nBlocked by: 01, 02\n\nDo the work of ticket 4.",
    );
  });

  it("plans and writes no brief for the gate, and never names it among grounded or ungrounded briefs", async () => {
    const { session, bundleDir } = await aSessionWithGate();

    const preview = await previewExport.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(
      preview.plannedWrites
        .map((write) => write.relativePath)
        .filter((p) => p.startsWith("briefs/")),
    ).toEqual([
      "briefs/01-build-the-workspace.md",
      "briefs/03-list-the-store.md",
      "briefs/04-take-payments.md",
    ]);
    expect(preview.groundedBriefs.sort((a, b) => a - b)).toEqual([1, 3, 4]);
    expect(preview.ungroundedBriefs).toEqual([]);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });

    expect(result.groundedBriefs.sort((a, b) => a - b)).toEqual([1, 3, 4]);
    expect(result.ungroundedBriefs).toEqual([]);
    expect((await fs.readdir(path.join(bundleDir, "briefs"))).sort()).toEqual([
      "01-build-the-workspace.md",
      "03-list-the-store.md",
      "04-take-payments.md",
    ]);
  });

  it("carries the gate's wait in HANDOFF.md, and adds no implicit edge involving it", async () => {
    const { session, bundleDir } = await aSessionWithGate();

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const handoff = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoff).toContain(
      `- **02 Payment account is live** (gate)\n  - Wait for: ${ACCOUNT}\n`,
    );
    expect(handoff).toContain(
      "- Ticket 03 waits for ticket 01: both change `src/shared/store.ts`.",
    );
    expect(handoff).not.toMatch(/Ticket 02 waits for|waits for ticket 02/);
    const wave1 = handoff.slice(
      handoff.indexOf("### Wave 1"),
      handoff.indexOf("### Wave 2"),
    );
    expect(wave1).toContain("**02 Payment account is live** (gate)");
  });
});

describe("exportRetirement", () => {
  useTestDatabase();

  const WORKING = ".scratch/grill-room";
  const DURABLE = "docs/specs/grill-room";

  async function anExportedSession() {
    const ready = await aReadySession();
    await generateHandoff.run({ sessionId: ready.session.id });
    await exportSession.run({
      sessionId: ready.session.id,
      slug: "grill-room",
    });
    return {
      ...ready,
      workingDir: path.join(ready.root, WORKING),
      durableDir: path.join(ready.root, DURABLE),
    };
  }

  async function rewriteDurableManifest(
    durableDir: string,
    patch: Record<string, unknown>,
  ) {
    const manifest = await readManifest(durableDir);
    await fs.writeFile(
      path.join(durableDir, EXPORT_MANIFEST_FILE),
      JSON.stringify({ ...manifest, ...patch }, null, 2),
      "utf8",
    );
  }

  it("v3 durable manifest of this session, working folder deleted: retired, naming the folder", async () => {
    const { session, workingDir } = await anExportedSession();
    await fs.rm(workingDir, { recursive: true });

    expect(await exportRetirement(session.id)).toEqual({
      retired: true,
      workingFolder: WORKING,
    });
  });

  it("v3 durable manifest of this session, working folder present: not retired, naming the folder", async () => {
    const { session } = await anExportedSession();

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: WORKING,
    });
  });

  it("another session's id in the manifest, working folder deleted: not retired", async () => {
    const { session, workingDir, durableDir } = await anExportedSession();
    await rewriteDurableManifest(durableDir, { sessionId: "someone-else" });
    await fs.rm(workingDir, { recursive: true });

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: null,
    });
  });

  it("a v2 (pre-split) manifest: not retired", async () => {
    const { session, workingDir, durableDir } = await anExportedSession();
    const manifest = await readManifest(durableDir);
    await fs.writeFile(
      path.join(durableDir, EXPORT_MANIFEST_FILE),
      JSON.stringify({
        version: 2,
        sessionId: manifest.sessionId,
        revision: manifest.revision,
        scoutCommit: manifest.scoutCommit,
        headCommit: manifest.headCommit,
        files: manifest.files,
      }),
      "utf8",
    );
    await fs.rm(workingDir, { recursive: true });

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: null,
    });
  });

  it("a durable-folder manifest whose root is working: not retired", async () => {
    const { session, workingDir, durableDir } = await anExportedSession();
    await rewriteDurableManifest(durableDir, { root: "working" });
    await fs.rm(workingDir, { recursive: true });

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: null,
    });
  });

  it("a session that never exported: not retired", async () => {
    const { session } = await aReadySession();

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: null,
    });
  });

  it("a session id that does not exist: not retired", async () => {
    expect(await exportRetirement("missing")).toEqual({
      retired: false,
      workingFolder: null,
    });
  });

  it("the durable folder itself deleted: not retired", async () => {
    const { session, workingDir, durableDir } = await anExportedSession();
    await fs.rm(durableDir, { recursive: true });
    await fs.rm(workingDir, { recursive: true });

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: null,
    });
  });

  for (const [label, otherRootFolder] of [
    ["../x", "../x"],
    [
      "an absolute path",
      path.join(os.tmpdir(), "grill-room-retirement-elsewhere"),
    ],
    ["an empty string", ""],
    [".", "."],
  ] as const) {
    it(`otherRootFolder escapes the root (${label}): not retired`, async () => {
      const { session, durableDir } = await anExportedSession();
      await rewriteDurableManifest(durableDir, { otherRootFolder });

      expect(await exportRetirement(session.id)).toEqual({
        retired: false,
        workingFolder: null,
      });
    });
  }

  it("otherRootFolder through a symlink to a folder outside the root: not retired", async () => {
    const { session, root, durableDir } = await anExportedSession();
    const outside = await fs.mkdtemp(
      path.join(os.tmpdir(), "grill-room-outside-"),
    );
    try {
      await fs.symlink(outside, path.join(root, "link"));
      await rewriteDurableManifest(durableDir, { otherRootFolder: "link/x" });

      expect(await exportRetirement(session.id)).toEqual({
        retired: false,
        workingFolder: null,
      });
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("the working folder's parent is a regular file (ENOTDIR): not retired, naming the folder", async () => {
    const { session, root } = await anExportedSession();
    await fs.rm(path.join(root, ".scratch"), { recursive: true });
    await fs.writeFile(path.join(root, ".scratch"), "not a folder", "utf8");

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: WORKING,
    });
  });

  it("a file where the working folder should be counts as existing: not retired", async () => {
    const { session, workingDir } = await anExportedSession();
    await fs.rm(workingDir, { recursive: true });
    await fs.writeFile(workingDir, "a file", "utf8");

    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: WORKING,
    });
  });
});

describe("re-export after retirement", () => {
  useTestDatabase();

  const WORKING = ".scratch/grill-room";
  const REFUSAL =
    "The working folder .scratch/grill-room from this session's last export has been deleted, so its build is done. Re-exporting puts its tickets and handoff back. Pass reexportRetired: true to export anyway.";

  async function aRetiredSession() {
    const ready = await aReadySession();
    await generateHandoff.run({ sessionId: ready.session.id });
    await exportSession.run({
      sessionId: ready.session.id,
      slug: "grill-room",
    });
    const workingDir = path.join(ready.root, WORKING);
    await fs.rm(workingDir, { recursive: true });
    return {
      ...ready,
      workingDir,
      durableDir: path.join(ready.root, "docs", "specs", "grill-room"),
    };
  }

  async function durableSnapshot(durableDir: string) {
    return Promise.all(
      (await listFiles(durableDir)).map(async (file) => [
        file,
        await fs.readFile(file, "utf8"),
      ]),
    );
  }

  it("retired, no override, everything else clear: refused export-retired with nothing written in either root", async () => {
    const { session, root, workingDir, durableDir } = await aRetiredSession();
    const durableBefore = await durableSnapshot(durableDir);

    expect(
      (await previewExport.run({ sessionId: session.id })).exportBlockedReason,
    ).toBe("export-retired");
    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({
      errorCode: "export-retired",
      statusCode: 409,
      message: REFUSAL,
    });
    await expect(
      exportSession.run({
        sessionId: session.id,
        slug: "grill-room",
        reexportRetired: false,
      }),
    ).rejects.toMatchObject({ errorCode: "export-retired" });

    expect(await pathExists(workingDir)).toBe(false);
    expect(await pathExists(path.join(root, ".scratch"))).toBe(true);
    expect(await durableSnapshot(durableDir)).toEqual(durableBefore);
  });

  it("retired, reexportRetired true, everything else clear: exports the working folder fresh, removes nothing, and is no longer retired", async () => {
    const { session, workingDir } = await aRetiredSession();

    const preview = await previewExport.run({
      sessionId: session.id,
      reexportRetired: true,
    });
    expect(preview.exportBlockedReason).toBeNull();
    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
      reexportRetired: true,
    });

    expect(result.removed).toEqual([]);
    expect(result.written).toContain(path.join(workingDir, "HANDOFF.md"));
    expect(result.written).toContain(
      path.join(workingDir, EXPORT_MANIFEST_FILE),
    );
    expect((await readManifest(workingDir)).revision).toBe(1);
    expect(await exportRetirement(session.id)).toEqual({
      retired: false,
      workingFolder: WORKING,
    });
  });

  it("retired and durable folder ignored: refused durable-folder-ignored, nothing written", async () => {
    const { session, root, workingDir, durableDir } = await aRetiredSession();
    await fs.writeFile(path.join(root, ".gitignore"), "docs/specs/\n", "utf8");
    const durableBefore = await durableSnapshot(durableDir);

    expect(
      (await previewExport.run({ sessionId: session.id })).exportBlockedReason,
    ).toBe("durable-folder-ignored");
    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({
      errorCode: "durable-folder-ignored",
      statusCode: 409,
    });

    expect(await pathExists(workingDir)).toBe(false);
    expect(await pathExists(path.join(root, ".scratch"))).toBe(true);
    expect(await durableSnapshot(durableDir)).toEqual(durableBefore);
  });

  it("retired, no override, handoff stale: refused handoff-stale, as today", async () => {
    const { session } = await aRetiredSession();
    await setTicketBlockedBy.run({
      ticketId: await ticketIdFor(session.id, 2),
      blockedBy: [],
    });

    expect(
      (await previewExport.run({ sessionId: session.id })).exportBlockedReason,
    ).toBe("handoff-stale");
    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "handoff-stale", statusCode: 409 });
  });

  it("not retired, reexportRetired true: exports as today, the override ignored", async () => {
    const ready = await aReadySession();
    await generateHandoff.run({ sessionId: ready.session.id });
    await exportSession.run({
      sessionId: ready.session.id,
      slug: "grill-room",
    });

    const result = await exportSession.run({
      sessionId: ready.session.id,
      slug: "grill-room",
      reexportRetired: true,
    });

    expect(result.written.length).toBeGreaterThan(0);
    expect((await readManifest(path.join(ready.root, WORKING))).revision).toBe(
      2,
    );
  });

  it("retired, a different slug: still refused export-retired, writing nothing", async () => {
    const { session, root } = await aRetiredSession();

    expect(
      (await previewExport.run({ sessionId: session.id, slug: "another" }))
        .exportBlockedReason,
    ).toBe("export-retired");
    await expect(
      exportSession.run({ sessionId: session.id, slug: "another" }),
    ).rejects.toMatchObject({
      errorCode: "export-retired",
      statusCode: 409,
    });
    expect(await pathExists(path.join(root, "docs", "specs", "another"))).toBe(
      false,
    );
    expect(await pathExists(path.join(root, ".scratch", "another"))).toBe(
      false,
    );
  });
});

describe("ADR suggestions", () => {
  useTestDatabase();

  const SLUG = "a";

  async function aSessionWithDecision() {
    const ready = await aReadySession();
    const now = new Date().toISOString();
    const decisionId = randomUUID();
    await getDb().insert(schema.decisions).values({
      id: decisionId,
      sessionId: ready.session.id,
      key: "storage-engine",
      questionTitle: "Title of storage-engine",
      currentAnswer: "SQLite",
      answerKind: "own-answer",
      settledAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await setAdrWorthy.run({
      decisionId,
      adrWorthy: true,
      consequences: "Commits us to a file.",
    });
    await generateHandoff.run({ sessionId: ready.session.id });
    return {
      ...ready,
      decisionId,
      durable: path.join(ready.root, "docs", "specs", SLUG),
      working: path.join(ready.root, ".scratch", SLUG),
    };
  }

  it("writes adr-suggestions/<key>.md under the working bundle folder and lists it in its manifest only", async () => {
    const { session, durable, working } = await aSessionWithDecision();

    await exportSession.run({ sessionId: session.id, slug: SLUG });

    const content = await fs.readFile(
      path.join(working, "adr-suggestions", "storage-engine.md"),
      "utf8",
    );
    expect(content).toContain("# Title of storage-engine");
    expect(content).toContain("- **Decision key:** `storage-engine`");
    expect(await manifestPaths(working)).toContain(
      "adr-suggestions/storage-engine.md",
    );
    expect(await pathExists(path.join(durable, "adr-suggestions"))).toBe(false);
    expect(await manifestPaths(durable)).not.toContain(
      "adr-suggestions/storage-engine.md",
    );
  });

  it("lists earlier answers from the decision's history, oldest first, without a restatement's original or the current answer", async () => {
    const { session, decisionId, working } = await aSessionWithDecision();
    const entry = (
      id: string,
      recordedAt: string,
      answer: string,
      operatorNotes: string | null = null,
    ) => ({
      id,
      decisionId,
      questionTitle: "Title of storage-engine",
      questionBody: "",
      answer,
      answerKind: "own-answer" as const,
      operatorNotes,
      recordedAt,
    });
    await getDb()
      .insert(schema.decisionHistory)
      .values([
        entry("h-d", "2026-09-04T00:00:00.000Z", "SQLite"),
        entry("h-a", "2026-09-03T00:00:00.000Z", "MySQL"),
        entry(
          "h-c",
          "2026-09-02T00:00:00.000Z",
          "Mongo",
          "Asked the AI to pick.",
        ),
        entry("h-b", "2026-09-01T00:00:00.000Z", "Postgres"),
      ]);

    await exportSession.run({ sessionId: session.id, slug: SLUG });

    const content = await fs.readFile(
      path.join(working, "adr-suggestions", "storage-engine.md"),
      "utf8",
    );
    expect(content).toContain(
      "## Alternatives\n\n- Previously answered: Postgres\n- Previously answered: MySQL\n\n## Consequences",
    );
    expect(content).not.toContain("Mongo");
  });

  it("removes the file on a re-export after the decision is unflagged", async () => {
    const { session, decisionId, working } = await aSessionWithDecision();
    await exportSession.run({ sessionId: session.id, slug: SLUG });
    const file = path.join(working, "adr-suggestions", "storage-engine.md");
    expect(await pathExists(file)).toBe(true);

    await setAdrWorthy.run({ decisionId, adrWorthy: false });
    await generateHandoff.run({ sessionId: session.id });
    const result = await exportSession.run({
      sessionId: session.id,
      slug: SLUG,
    });

    expect(await pathExists(file)).toBe(false);
    expect(result.removed).toContain(file);
    expect(await manifestPaths(working)).not.toContain(
      "adr-suggestions/storage-engine.md",
    );
  });

  it("keeps a hand-edited suggestion on removal unless overridden", async () => {
    const { session, decisionId, root, working } = await aSessionWithDecision();
    await exportSession.run({ sessionId: session.id, slug: SLUG });
    const file = path.join(working, "adr-suggestions", "storage-engine.md");
    await fs.appendFile(file, "\nMy own note.\n", "utf8");
    await setAdrWorthy.run({ decisionId, adrWorthy: false });
    await generateHandoff.run({ sessionId: session.id });

    const kept = await exportSession.run({ sessionId: session.id, slug: SLUG });
    expect(kept.kept).toContain(file);
    expect(await fs.readFile(file, "utf8")).toContain("My own note.");

    const overridden = await exportSession.run({
      sessionId: session.id,
      slug: SLUG,
      overridePaths: [path.relative(root, file)],
    });
    expect(overridden.removed).toContain(file);
    expect(await pathExists(file)).toBe(false);
  });

  it("keeps a hand-edited suggestion on rewrite unless overridden", async () => {
    const { session, root, working } = await aSessionWithDecision();
    await exportSession.run({ sessionId: session.id, slug: SLUG });
    const file = path.join(working, "adr-suggestions", "storage-engine.md");
    await fs.appendFile(file, "\nMy own note.\n", "utf8");

    const kept = await exportSession.run({ sessionId: session.id, slug: SLUG });
    expect(kept.kept).toContain(file);
    expect(await fs.readFile(file, "utf8")).toContain("My own note.");

    await exportSession.run({
      sessionId: session.id,
      slug: SLUG,
      overridePaths: [path.relative(root, file)],
    });
    expect(await fs.readFile(file, "utf8")).not.toContain("My own note.");
  });

  it("writes the ADR ticket's issue file", async () => {
    const { session, working } = await aSessionWithDecision();

    await exportSession.run({ sessionId: session.id, slug: SLUG });

    const issues = (await fs.readdir(path.join(working, "issues"))).sort();
    expect(issues).toEqual([
      "01-build-the-workspace.md",
      "02-store-on-disk.md",
      "03-record-adrs-from-suggestions.md",
    ]);
    expect(
      await fs.readFile(
        path.join(working, "issues", "03-record-adrs-from-suggestions.md"),
        "utf8",
      ),
    ).toBe(
      [
        "# 03 Record ADRs from suggestions",
        "",
        "Status: ready-for-agent",
        "Blocked by: 01, 02",
        "",
        "Record the repo's ADRs from the suggestions Grill Room wrote for this build.",
        "",
        "The suggestions are in `.scratch/a/adr-suggestions/`, one per decision:",
        "- `storage-engine.md`: Title of storage-engine",
        "",
        "If that folder is not in your worktree, read it from the main checkout at the same path. Never write to it.",
        "",
        "For each suggestion, write an ADR in the repo's own ADR folder, in its own convention and numbering, from the suggestion's sections. Where a suggestion has an Amends section, the new ADR amends that existing ADR: link them the way the repo does, and never delete or rewrite the old one. Set each ADR's status the way the repo marks an accepted decision once the tickets that build it have landed.",
        "",
        "No ADR convention was detected in this repository. Ask the owner where ADRs go, and how they are numbered, before writing them.",
        "",
        "Done when every suggestion listed above has a committed ADR in the repo. Close this ticket before the working folder is deleted: the suggestions are deleted with it.",
      ].join("\n"),
    );
    expect(await fs.readdir(path.join(working, "briefs"))).toEqual([
      "01-build-the-workspace.md",
      "02-store-on-disk.md",
    ]);
    expect(await manifestPaths(working)).toContain(
      "issues/03-record-adrs-from-suggestions.md",
    );
  });

  it("writes no ADR ticket file when the tickets are not current", async () => {
    const { root, project } = await aProject();
    const session = await aSession("Stale tickets", project.id);
    await insertSpec(session.id, {
      updatedAt: "2030-01-02T00:00:00.000Z",
      ticketsGeneratedAt: "2030-01-01T00:00:00.000Z",
    });
    await insertTicket(session.id, { number: 1, slug: "stale-ticket" });
    const now = new Date().toISOString();
    const decisionId = randomUUID();
    await getDb().insert(schema.decisions).values({
      id: decisionId,
      sessionId: session.id,
      key: "storage-engine",
      questionTitle: "Title of storage-engine",
      currentAnswer: "SQLite",
      answerKind: "own-answer",
      settledAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await setAdrWorthy.run({
      decisionId,
      adrWorthy: true,
      consequences: "Commits us to a file.",
    });
    await generateHandoff.run({ sessionId: session.id });

    await exportSession.run({ sessionId: session.id, slug: "stale" });

    const working = path.join(root, ".scratch", "stale");
    expect(await pathExists(path.join(working, "issues"))).toBe(false);
    expect(
      await pathExists(
        path.join(working, "briefs", "02-record-adrs-from-suggestions.md"),
      ),
    ).toBe(false);
  });
});
