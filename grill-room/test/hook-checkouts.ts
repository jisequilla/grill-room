/**
 * Throwaway checkouts for the tests of the commit hook and the edit hook: the
 * tracked hooks and configuration, with the real tools linked in.
 *
 * Every git call runs in a temporary folder with an environment of its own, so
 * neither the user's configuration nor a parent git can redirect it to the
 * repository that runs the tests.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach } from "vitest";

import { repoPath } from "./repo-root.js";

const TRACKED_FILES = [
  ".beads/hooks/pre-commit",
  "scripts/check-staged.sh",
  "scripts/setup-hooks.sh",
  "grill-room/.gitignore",
  "grill-room/.oxfmtrc.json",
  "grill-room/.oxlintrc.json",
  "grill-room/package.json",
  "grill-room/tsconfig.json",
];

const REAL_NODE_MODULES = repoPath("grill-room/node_modules");

export type RunResult = { code: number | null; output: string };

export class HookCheckout {
  constructor(
    readonly root: string,
    readonly env: NodeJS.ProcessEnv,
  ) {}

  path(name: string): string {
    return join(this.root, name);
  }

  write(name: string, text: string): void {
    mkdirSync(dirname(this.path(name)), { recursive: true });
    writeFileSync(this.path(name), text);
  }

  read(name: string): string {
    return readFileSync(this.path(name), "utf8");
  }

  remove(name: string): void {
    rmSync(this.path(name), { recursive: true, force: true });
  }

  git(...args: string[]): string {
    return execFileSync("git", args, {
      cwd: this.root,
      env: this.env,
      encoding: "utf8",
      stdio: "pipe",
    });
  }

  tryGit(...args: string[]): RunResult {
    const run = spawnSync("git", args, {
      cwd: this.root,
      env: this.env,
      encoding: "utf8",
    });
    return { code: run.status, output: run.stdout + run.stderr };
  }

  /** Writes and stages files. */
  stage(files: Record<string, string>): void {
    for (const [name, text] of Object.entries(files)) this.write(name, text);
    this.git("add", "-f", "--", ...Object.keys(files));
  }

  /** Commits with the commit hook. */
  commit(...args: string[]): RunResult {
    return this.tryGit("commit", "-m", "test", ...args);
  }

  /** What is left in the folder that the hooks use for temporary files. */
  temporaryFiles(): string[] {
    return readdirSync(this.env.TMPDIR ?? "");
  }

  /** The real tools and generated types, as after an install and a typecheck. */
  linkTools(): void {
    symlinkSync(REAL_NODE_MODULES, this.path("grill-room/node_modules"));
    this.write("grill-room/.generated/action-types.d.ts", "export {};\n");
    mkdirSync(this.path("grill-room/.react-router/types"), { recursive: true });
  }

  /** Every installed package except the one that type-aware lint runs. */
  unlinkTsgolint(): void {
    this.remove("grill-room/node_modules");
    mkdirSync(this.path("grill-room/node_modules"));
    for (const entry of readdirSync(REAL_NODE_MODULES)) {
      if (entry === "oxlint-tsgolint") continue;
      symlinkSync(
        join(REAL_NODE_MODULES, entry),
        this.path(`grill-room/node_modules/${entry}`),
      );
    }
  }

  stubTool(tool: "oxfmt" | "oxlint", script: string): void {
    const file = `grill-room/node_modules/.bin/${tool}`;
    this.write(file, `#!/bin/bash\n${script}\n`);
    chmodSync(this.path(file), 0o755);
  }

  addWorktree(): HookCheckout {
    const root = `${this.root}-linked`;
    this.git("worktree", "add", "-q", "-b", "linked", root);
    const worktree = new HookCheckout(root, this.env);
    worktree.linkTools();
    return worktree;
  }
}

const getProgramPath = (name: string): string =>
  execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", name], {
    encoding: "utf8",
  }).trim();

export function createHookCheckouts() {
  const folders: string[] = [];

  afterEach(() => {
    for (const folder of folders.splice(0)) {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  return {
    /** A main checkout with one commit, its commit hook on, and its tools. */
    create(): HookCheckout {
      const folder = realpathSync(
        mkdtempSync(join(tmpdir(), "hook-checkout-")),
      );
      folders.push(folder);
      const root = join(folder, "main");
      for (const name of ["main", "home", "tmp", "bin"]) {
        mkdirSync(join(folder, name));
      }
      symlinkSync(process.execPath, join(folder, "bin/node"));
      for (const name of ["git", "jq"]) {
        symlinkSync(getProgramPath(name), join(folder, "bin", name));
      }
      const checkout = new HookCheckout(root, {
        // Without the folders that can hold `bd`.
        PATH: `${join(folder, "bin")}:/usr/bin:/bin`,
        HOME: join(folder, "home"),
        TMPDIR: join(folder, "tmp"),
        GIT_CEILING_DIRECTORIES: folder,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
        GIT_EDITOR: "true",
      });
      for (const file of TRACKED_FILES) {
        cpSync(repoPath(file), checkout.path(file));
      }
      checkout.git("init", "-q", "-b", "main");
      checkout.git("add", ".");
      checkout.git("commit", "-q", "-m", "first");
      checkout.git("config", "core.hooksPath", checkout.path(".beads/hooks"));
      checkout.linkTools();
      return checkout;
    },
  };
}
