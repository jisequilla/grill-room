import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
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

/**
 * The folders the typecheck leaves out on purpose: a copy of old code whose
 * imports point nowhere, and the agent skills.
 */
const LEFT_OUT = ["e2e/fixtures/demo-project/", ".agents/"];

const APP = repoPath("grill-room");

/** The tracked `.ts` and `.tsx` files, relative to `grill-room/`. */
const trackedSources = (): string[] => {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
    delete env[name];
  return execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx"], {
    cwd: APP,
    env,
    encoding: "utf8",
  })
    .split("\0")
    .filter((file) => file !== "" && existsSync(path.join(APP, file)));
};

/** The files the compiler reads for `tsconfig.json`, relative to `grill-room/`. */
const compiledFiles = (): Set<string> =>
  new Set(
    execFileSync(
      process.execPath,
      [TSC, "-p", "tsconfig.json", "--listFilesOnly"],
      { cwd: APP, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    )
      .split("\n")
      .filter(Boolean)
      .map((file) => path.relative(APP, file)),
  );

describe("tsconfig.json", () => {
  it(
    "every tracked source file is typechecked",
    () => {
      const tracked = trackedSources().filter(
        (file) => !LEFT_OUT.some((folder) => file.startsWith(folder)),
      );
      expect(tracked).toContain("e2e/smoke.spec.ts");
      expect(tracked).toContain("playwright.config.ts");

      const compiled = compiledFiles();

      expect(tracked.filter((file) => !compiled.has(file))).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
