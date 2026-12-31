import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { HookCheckout, createHookCheckouts } from "../test/hook-checkouts.js";
import { repoPath } from "../test/repo-root.js";

vi.setConfig({ testTimeout: 60_000 });

const checkouts = createHookCheckouts();

describe("scripts/setup-hooks.sh", () => {
  it("run twice in a linked worktree, turns on the main checkout's hook for both", () => {
    const source = checkouts.create();
    const cloneRoot = `${source.root}-clone`;
    source.git("clone", "-q", source.root, cloneRoot);
    const clone = new HookCheckout(cloneRoot, source.env);
    const worktree = clone.addWorktree();
    expect(clone.tryGit("config", "--get-all", "core.hooksPath").output).toBe(
      "",
    );

    for (let run = 1; run <= 2; run++) {
      const { status, stderr } = spawnSync(
        worktree.path("scripts/setup-hooks.sh"),
        { cwd: worktree.root, env: worktree.env, encoding: "utf8" },
      );
      expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    }

    expect(worktree.git("config", "--get-all", "core.hooksPath")).toBe(
      `${clone.path(".beads/hooks")}\n`,
    );
    for (const checkout of [clone, worktree]) {
      checkout.stage({ "local/note.md": "private\n" });
      const { code, output } = checkout.commit();
      expect(code).toBe(1);
      expect(output).toContain("refusing to commit local-only paths");
    }
  });
});

describe("just setup", () => {
  it("installs, then turns on the hooks", () => {
    const justfile = readFileSync(repoPath("justfile"), "utf8");
    const recipe = /^setup:\n((?: {4}.+\n)+)/m.exec(justfile)?.[1];

    expect(
      recipe
        ?.trimEnd()
        .split("\n")
        .map((line) => line.trim()),
    ).toEqual([
      "pnpm install",
      'bash "$(git rev-parse --show-toplevel)/scripts/setup-hooks.sh"',
    ]);
  });
});
