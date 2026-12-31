import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { useTempGitRepos } from "../test/git-repos.js";
import { runGit } from "./git.js";
import {
  buildVisibilityReport,
  buildVisibilityWarnings,
  classifyVisibility,
  type FileVisibility,
} from "./visibility.js";

const repos = useTempGitRepos();

/** Variables that would point git at the repository running the tests instead. */
const INHERITED_REPO_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"];

/** Set one git config key on a real test repo (`user.name`/`.email` are already set by `useTempGitRepos`). */
function setGitConfig(root: string, key: string, value: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of INHERITED_REPO_VARIABLES) delete env[name];
  execFileSync("git", ["-C", root, "config", key, value], {
    env,
    stdio: "ignore",
  });
}

describe("classifyVisibility", () => {
  it("classifies tracked, ignored, and untracked files against a real repo", async () => {
    const root = repos.create({
      gitignore: "ignored-dir/\n",
      files: {
        "issues/01-tracked.md": "tracked ticket",
      },
    });
    // Written after the commit, so these never entered the index.
    await fs.mkdir(path.join(root, "ignored-dir"), { recursive: true });
    await fs.writeFile(
      path.join(root, "ignored-dir", "spec.md"),
      "ignored spec",
    );
    await fs.writeFile(
      path.join(root, "issues", "99-untracked.md"),
      "untracked ticket",
    );

    const files = await classifyVisibility(root, [
      path.join(root, "issues", "01-tracked.md"),
      path.join(root, "ignored-dir", "spec.md"),
      path.join(root, "issues", "99-untracked.md"),
    ]);

    expect(files).toEqual([
      {
        path: path.join(root, "issues", "01-tracked.md"),
        relativePath: "issues/01-tracked.md",
        visibility: "tracked",
      },
      {
        path: path.join(root, "ignored-dir", "spec.md"),
        relativePath: "ignored-dir/spec.md",
        visibility: "ignored",
      },
      {
        path: path.join(root, "issues", "99-untracked.md"),
        relativePath: "issues/99-untracked.md",
        visibility: "untracked",
      },
    ]);
  });

  it("classifies a path that does not exist on disk yet, by pattern alone", async () => {
    const root = repos.create({ gitignore: ".scratch/\n" });

    const files = await classifyVisibility(root, [
      path.join(root, ".scratch", "05-feature", "spec.md"),
    ]);

    expect(files).toEqual([
      {
        path: path.join(root, ".scratch", "05-feature", "spec.md"),
        relativePath: ".scratch/05-feature/spec.md",
        visibility: "ignored",
      },
    ]);
  });

  it("returns an empty list for no paths, without calling git", async () => {
    expect(await classifyVisibility("/nonexistent", [])).toEqual([]);
  });

  it("never changes the target repository's git state", async () => {
    const root = repos.create({
      gitignore: "ignored-dir/\n",
      files: { "issues/01-tracked.md": "tracked" },
    });
    await fs.mkdir(path.join(root, "ignored-dir"), { recursive: true });
    await fs.writeFile(path.join(root, "ignored-dir", "spec.md"), "ignored");
    await fs.writeFile(path.join(root, "untracked.md"), "untracked");

    const before = await runGit(root, ["status", "--porcelain", "--ignored"]);

    await classifyVisibility(root, [
      path.join(root, "issues", "01-tracked.md"),
      path.join(root, "ignored-dir", "spec.md"),
      path.join(root, "untracked.md"),
    ]);

    const after = await runGit(root, ["status", "--porcelain", "--ignored"]);
    expect(after.stdout).toBe(before.stdout);
  });

  it("refuses any git subcommand that could write, even from this module's own repo handle", async () => {
    const root = repos.create();
    await expect(runGit(root, ["commit", "-m", "nope"])).rejects.toThrow(
      /read-only/,
    );
    await expect(runGit(root, ["add", "."])).rejects.toThrow(/read-only/);
  });

  describe.each([
    ["core.quotePath=true", true],
    ["core.quotePath=false", false],
  ] as const)("check-ignore hardening under %s", (_label, quotePath) => {
    it("classifies a decomposed (NFD) name under an ignored folder as ignored", async () => {
      const root = repos.create({ gitignore: "dist/\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));
      // "é" written as "e" + a combining acute accent (U+0301), not the
      // single precomposed code point U+00E9 — the shape `check-ignore`
      // echoes back precomposed under `core.precomposeUnicode`, which a
      // text comparison against this exact string would miss.
      setGitConfig(root, "core.precomposeUnicode", "true");
      const nfdPath = "dist/é.js";

      const files = await classifyVisibility(root, [path.join(root, nfdPath)]);

      expect(files).toEqual([
        {
          path: path.join(root, nfdPath),
          relativePath: nfdPath,
          visibility: "ignored",
        },
      ]);
    });

    it("classifies a name containing a quote, under an ignored folder, as ignored", async () => {
      const root = repos.create({ gitignore: "dist/\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));
      const quotedPath = 'dist/a"b.js';

      const files = await classifyVisibility(root, [
        path.join(root, quotedPath),
      ]);

      expect(files).toEqual([
        {
          path: path.join(root, quotedPath),
          relativePath: quotedPath,
          visibility: "ignored",
        },
      ]);
    });

    it("judges a path of `:/x` as the literal path, not `:/`-magic to `x`", async () => {
      // Rooted so it matches only a literal top-level `x`, never a path with
      // a `:` segment in front of it.
      const root = repos.create({ gitignore: "/x\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));

      const files = await classifyVisibility(root, [path.join(root, ":/x")]);

      expect(files).toEqual([
        {
          path: path.join(root, ":/x"),
          relativePath: ":/x",
          visibility: "untracked",
        },
      ]);
    });

    it("treats a negation re-include (`keep/*` + `!keep/keep.js`) as not ignored", async () => {
      const root = repos.create({ gitignore: "keep/*\n!keep/keep.js\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));

      const files = await classifyVisibility(root, [
        path.join(root, "keep/keep.js"),
      ]);

      expect(files).toEqual([
        {
          path: path.join(root, "keep/keep.js"),
          relativePath: "keep/keep.js",
          visibility: "untracked",
        },
      ]);
    });
  });

  describe("unchecked (git could not tell)", () => {
    it("classifies a path under a symlinked directory as unchecked, not untracked — `check-ignore` exits 128 ('beyond a symbolic link') on it", async () => {
      const root = repos.create({ gitignore: "dist/\n" });
      await fs.mkdir(path.join(root, "real-dir"), { recursive: true });
      await fs.writeFile(path.join(root, "real-dir", "foo.txt"), "hello");
      await fs.symlink(
        path.join(root, "real-dir"),
        path.join(root, "linked-dir"),
      );

      const files = await classifyVisibility(root, [
        path.join(root, "linked-dir", "foo.txt"),
      ]);

      expect(files).toEqual([
        {
          path: path.join(root, "linked-dir", "foo.txt"),
          relativePath: "linked-dir/foo.txt",
          visibility: "unchecked",
        },
      ]);
    });

    // `ls-files` does not fail on a path beyond a symlink (it just reports it
    // not tracked), so a tracked path classifies normally even when another
    // path in the same call makes `check-ignore` fail for the whole batch.
    it("leaves a tracked path in the same call classified as tracked", async () => {
      const root = repos.create({
        gitignore: "dist/\n",
        files: { "issues/01-tracked.md": "tracked ticket" },
      });
      await fs.mkdir(path.join(root, "real-dir"), { recursive: true });
      await fs.writeFile(path.join(root, "real-dir", "foo.txt"), "hello");
      await fs.symlink(
        path.join(root, "real-dir"),
        path.join(root, "linked-dir"),
      );

      const files = await classifyVisibility(root, [
        path.join(root, "issues", "01-tracked.md"),
        path.join(root, "linked-dir", "foo.txt"),
      ]);

      expect(files).toEqual([
        {
          path: path.join(root, "issues", "01-tracked.md"),
          relativePath: "issues/01-tracked.md",
          visibility: "tracked",
        },
        {
          path: path.join(root, "linked-dir", "foo.txt"),
          relativePath: "linked-dir/foo.txt",
          visibility: "unchecked",
        },
      ]);
    });
  });
});

describe("buildVisibilityWarnings", () => {
  const root = "/repo";
  const durable = "docs/specs/05-feature";
  const working = ".scratch/05-feature";
  const bundleRelativePaths = [durable, working];
  const workingBundleRelativePath = working;

  function file(
    relativePath: string,
    visibility: "tracked" | "ignored" | "untracked" | "unchecked",
  ) {
    return { path: `/repo/${relativePath}`, relativePath, visibility };
  }

  it("warns about nothing when every file is tracked and the flag says tracked", () => {
    const result = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [
        file(`${durable}/spec.md`, "tracked"),
        file(`${working}/issues/01-a.md`, "tracked"),
      ],
      visibility: "tracked",
    });

    expect(result).toEqual({
      hasUntracked: false,
      hasIgnored: false,
      hasUnchecked: false,
      warning: null,
      untrackedRemedy: null,
      ignoredRemedy: null,
      uncheckedWarning: null,
      mismatchWarning: null,
    });
  });

  it("warns and gives the add/commit/push remedy for untracked files, naming the real root and bundle path", () => {
    const result = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [
        file(`${durable}/spec.md`, "tracked"),
        file(`${working}/issues/01-a.md`, "untracked"),
      ],
      visibility: "tracked",
    });

    expect(result.hasUntracked).toBe(true);
    expect(result.hasIgnored).toBe(false);
    expect(result.warning).toMatch(/will not see/);
    expect(result.untrackedRemedy).toContain(`git -C ${root} add ${working}\n`);
    expect(result.untrackedRemedy).toMatch(/git -C \/repo commit -m/);
    expect(result.untrackedRemedy).toContain(`git -C ${root} push`);
    expect(result.ignoredRemedy).toBeNull();
    expect(result.mismatchWarning).toBeNull();
  });

  it("warns and gives the check-ignore remedy per ignored file, naming the real root", () => {
    const result = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [
        file(`${working}/issues/01-a.md`, "ignored"),
        file(`${working}/issues/02-b.md`, "ignored"),
      ],
      visibility: "ignored",
    });

    expect(result.hasIgnored).toBe(true);
    expect(result.warning).toMatch(/will not see/);
    expect(result.ignoredRemedy).toMatch(/cannot be committed/i);
    expect(result.ignoredRemedy).toContain(
      `git -C ${root} check-ignore -v ${working}/issues/01-a.md`,
    );
    expect(result.ignoredRemedy).toContain(
      `git -C ${root} check-ignore -v ${working}/issues/02-b.md`,
    );
    expect(result.untrackedRemedy).toBeNull();
  });

  it("reports both remedies at once when a bundle has both untracked and ignored files", () => {
    const result = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [
        file(`${working}/issues/01-a.md`, "untracked"),
        file(`${working}/issues/02-b.md`, "ignored"),
      ],
      visibility: "tracked",
    });

    expect(result.untrackedRemedy).not.toBeNull();
    expect(result.ignoredRemedy).not.toBeNull();
  });

  it("sets uncheckedWarning naming each unchecked file, says git could not tell, and does not set hasUntracked or hasIgnored", () => {
    const result = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [
        file(`${working}/issues/01-a.md`, "unchecked"),
        file(`${working}/issues/02-b.md`, "unchecked"),
      ],
      visibility: "tracked",
    });

    expect(result.hasUnchecked).toBe(true);
    expect(result.hasUntracked).toBe(false);
    expect(result.hasIgnored).toBe(false);
    expect(result.uncheckedWarning).not.toBeNull();
    expect(result.uncheckedWarning).toMatch(/could not tell/);
    expect(result.uncheckedWarning).toContain(
      `git -C ${root} check-ignore -v ${working}/issues/01-a.md`,
    );
    expect(result.uncheckedWarning).toContain(
      `git -C ${root} check-ignore -v ${working}/issues/02-b.md`,
    );
  });

  it("leaves untrackedRemedy null when the only non-tracked files are unchecked", () => {
    const result = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [
        file(`${durable}/spec.md`, "tracked"),
        file(`${working}/issues/01-a.md`, "unchecked"),
      ],
      visibility: "tracked",
    });

    expect(result.untrackedRemedy).toBeNull();
    expect(result.uncheckedWarning).not.toBeNull();
  });

  it.each([
    ["tracked", "tracked" as const, [], false],
    ["tracked", "tracked" as const, ["ignored"], true],
    ["ignored", "ignored" as const, ["ignored"], false],
    ["ignored", "ignored" as const, ["tracked"], true],
    ["ignored", "ignored" as const, ["untracked"], true],
    ["ignored", "ignored" as const, ["unchecked"], false],
    // A tracked file still contradicts the "ignored" flag even when another
    // file in the same bundle could not be checked at all: the unchecked
    // file explains nothing about the tracked one.
    ["ignored", "ignored" as const, ["tracked", "unchecked"], true],
  ] as const)(
    "mismatch for flag %s with working-root file visibilities %s -> %s",
    (_label, flag, visibilities, expectMismatch) => {
      const result = buildVisibilityWarnings({
        root,
        bundleRelativePaths,
        workingBundleRelativePath,
        files: visibilities.map((visibility, index) =>
          file(`${working}/f${index}.md`, visibility),
        ),
        visibility: flag,
      });

      if (expectMismatch) {
        expect(result.mismatchWarning).not.toBeNull();
        expect(result.mismatchWarning).toContain(flag);
      } else {
        expect(result.mismatchWarning).toBeNull();
      }
    },
  );

  it("names both the flag and the observed state in the mismatch warning", () => {
    const trackedFlagMismatch = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [file(`${working}/HANDOFF.md`, "ignored")],
      visibility: "tracked",
    });
    expect(trackedFlagMismatch.mismatchWarning).toContain("tracked");
    expect(trackedFlagMismatch.mismatchWarning).toMatch(/ignored/);

    const ignoredFlagMismatch = buildVisibilityWarnings({
      root,
      bundleRelativePaths,
      workingBundleRelativePath,
      files: [file(`${working}/HANDOFF.md`, "tracked")],
      visibility: "ignored",
    });
    expect(ignoredFlagMismatch.mismatchWarning).toContain("ignored");
  });

  describe("two roots: the remedy stages folders with an untracked file, the mismatch reads the working root", () => {
    const untrackedRemedyLines = (folders: string) =>
      [
        `git -C ${root} add ${folders}`,
        `git -C ${root} commit -m "Add exported session bundle"`,
        `git -C ${root} push`,
      ].join("\n");

    function bothRoots(
      durableVisibility: FileVisibility,
      workingVisibility: FileVisibility,
    ) {
      return buildVisibilityWarnings({
        root,
        bundleRelativePaths,
        workingBundleRelativePath,
        files: [
          file(`${durable}/spec.md`, durableVisibility),
          file(`${durable}/.grill-room-export.json`, durableVisibility),
          file(`${working}/HANDOFF.md`, workingVisibility),
          file(`${working}/.grill-room-export.json`, workingVisibility),
        ],
        visibility: "tracked",
      });
    }

    it("durable untracked, working untracked: stages both, durable first; no mismatch", () => {
      const result = bothRoots("untracked", "untracked");
      expect(result.untrackedRemedy).toBe(
        untrackedRemedyLines(`${durable} ${working}`),
      );
      expect(result.mismatchWarning).toBeNull();
    });

    it("durable untracked, working ignored: stages the durable folder only; the mismatch comes from the working root", () => {
      const result = bothRoots("untracked", "ignored");
      expect(result.untrackedRemedy).toBe(untrackedRemedyLines(durable));
      expect(result.mismatchWarning).not.toBeNull();
      expect(result.mismatchWarning).toContain("tracked");
    });

    it("durable tracked, working untracked: stages the working folder only; no mismatch", () => {
      const result = bothRoots("tracked", "untracked");
      expect(result.untrackedRemedy).toBe(untrackedRemedyLines(working));
      expect(result.mismatchWarning).toBeNull();
    });

    it("durable ignored, working tracked: stages nothing; no mismatch, since the flag describes the working root", () => {
      const result = bothRoots("ignored", "tracked");
      expect(result.untrackedRemedy).toBeNull();
      expect(result.hasIgnored).toBe(true);
      expect(result.mismatchWarning).toBeNull();
    });
  });
});

describe("buildVisibilityReport", () => {
  it("classifies real files and attaches the warnings in one call", async () => {
    const root = repos.create({ gitignore: ".scratch/\n" });
    const bundleDir = path.join(root, ".scratch", "05-feature");
    await fs.mkdir(bundleDir, { recursive: true });
    const specFile = path.join(bundleDir, "spec.md");
    await fs.writeFile(specFile, "# Spec");

    const report = await buildVisibilityReport({
      root,
      bundleDirs: [path.join(root, "docs", "specs", "05-feature"), bundleDir],
      workingBundleDir: bundleDir,
      absolutePaths: [specFile],
      visibility: "tracked",
    });

    expect(report.files).toEqual([
      {
        path: specFile,
        relativePath: ".scratch/05-feature/spec.md",
        visibility: "ignored",
      },
    ]);
    expect(report.hasIgnored).toBe(true);
    expect(report.warning).not.toBeNull();
    expect(report.ignoredRemedy).toContain(
      `git -C ${root} check-ignore -v .scratch/05-feature/spec.md`,
    );
    // The project declares "tracked" but the directory is really ignored.
    expect(report.mismatchWarning).toContain("tracked");
  });
});
