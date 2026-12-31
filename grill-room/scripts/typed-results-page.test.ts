import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { repoPath } from "../test/repo-root.js";

const TSC = path.join(
  path.dirname(
    createRequire(import.meta.url).resolve("typescript-7/package.json"),
  ),
  "bin/tsc",
);

const TIMEOUT_MS = 60_000;

const exampleModule = (): string => {
  const page = readFileSync(repoPath("docs/agents/typed-results.md"), "utf8");
  const blocks = [...page.matchAll(/^```ts\n([\s\S]*?)^```$/gm)];
  expect(blocks).toHaveLength(2);
  return blocks.map((block) => block[1]).join("\n");
};

const typeCheck = (source: string): { status: number | null; out: string } => {
  const dir = mkdtempSync(path.join(tmpdir(), "typed-results-"));
  try {
    writeFileSync(path.join(dir, "example.ts"), source);
    const run = spawnSync(
      process.execPath,
      [TSC, "--noEmit", "--strict", "--pretty", "false", "example.ts"],
      { cwd: dir, encoding: "utf8", timeout: TIMEOUT_MS },
    );
    return { status: run.status, out: `${run.stdout}${run.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("typed-results.md", () => {
  it(
    "the page's examples type-check under strict settings",
    () => {
      expect(typeCheck(exampleModule())).toEqual({ status: 0, out: "" });
    },
    TIMEOUT_MS,
  );

  it(
    "a new failure code stops the example compiling",
    () => {
      const source = exampleModule();
      const widened = source.replace(
        '"rate-limited" | "timed-out"',
        '"rate-limited" | "timed-out" | "overloaded"',
      );
      expect(widened).not.toBe(source);

      expect(typeCheck(widened).out).toMatch(/error TS\d+: .*"overloaded"/);
    },
    TIMEOUT_MS,
  );
});
