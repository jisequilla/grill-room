import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, symlinkSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  type HookCheckout,
  createHookCheckouts,
} from "../test/hook-checkouts.js";
import { repoPath } from "../test/repo-root.js";

vi.setConfig({ testTimeout: 120_000 });

const CLEAN = 'export const a = "x";\n';
const UNFORMATTED = "export const  a = 'x'\n";
const FINDING = "export function run() {\n  const unused = 1;\n}\n";
const UNPARSEABLE = "export const = ;\n";
const REDUNDANT_TYPE = "export type T = unknown | string;\n";

const NOT_FORMATTED = "staged files are not formatted";
const NOT_CHECKED = "could not be checked";
const FINDINGS = "lint findings";

const checkouts = createHookCheckouts();

const createCheckout = (where: string): HookCheckout => {
  const main = checkouts.create();
  return where === "a linked worktree" ? main.addWorktree() : main;
};
const BOTH_CHECKOUTS = ["the main checkout", "a linked worktree"];

/** The names under a heading of the hook's output, up to its `Fix:` line. */
const listedUnder = (heading: string, output: string): string[] => {
  const lines = output.split("\n");
  const start = lines.findIndex((line) => line.includes(heading));
  if (start === -1) return [];
  const names = lines.slice(start + 1);
  return names
    .slice(
      0,
      names.findIndex((line) => !line.startsWith("  ")),
    )
    .map((line) => line.trim());
};

describe.each(BOTH_CHECKOUTS)("a commit in %s", (where) => {
  it("accepts clean files", () => {
    const checkout = createCheckout(where);
    checkout.stage({
      "grill-room/server/a.ts": CLEAN,
      "grill-room/a.css": "body {\n  color: red;\n}\n",
    });

    expect(checkout.commit()).toMatchObject({ code: 0 });
  });

  it("refuses a badly formatted file and names the command", () => {
    const checkout = createCheckout(where);
    checkout.stage({ "grill-room/server/$id.ts": UNFORMATTED });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["server/\\$id.ts"]);
    expect(output).toContain("(cd grill-room && pnpm fmt server/\\$id.ts)");
    expect(output).not.toContain(NOT_CHECKED);
    expect(output).not.toContain(FINDINGS);
    expect(output).not.toContain("git add -p");
  });
});

describe("a commit", () => {
  it("refuses a file that only its folder's own .oxfmtrc.json accepts", () => {
    const checkout = checkouts.create();
    checkout.stage({
      "grill-room/sub/.oxfmtrc.json": '{ "singleQuote": true }\n',
      "grill-room/sub/a.ts": "export const a = 'x';\n",
    });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["sub/a.ts"]);
  });

  it("refuses a lint finding and shows its file and line", () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/server/a.ts": FINDING });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain("server/a.ts:2:9: Variable 'unused'");
    expect(output).not.toContain(NOT_FORMATTED);
    expect(output).not.toContain("pnpm typecheck");
  });

  it("shows both problems when two files have one each", () => {
    const checkout = checkouts.create();
    checkout.stage({
      "grill-room/a.ts": UNFORMATTED,
      "grill-room/b.ts": FINDING,
    });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["a.ts"]);
    expect(output).toContain("b.ts:2:9: Variable 'unused'");
  });

  it("accepts a clean version with a bad one on disk", () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/a.ts": CLEAN, "grill-room/b.ts": CLEAN });
    checkout.write("grill-room/a.ts", UNFORMATTED);
    checkout.write("grill-room/b.ts", FINDING);

    expect(checkout.commit()).toMatchObject({ code: 0 });
    expect(checkout.read("grill-room/a.ts")).toBe(UNFORMATTED);
    expect(checkout.read("grill-room/b.ts")).toBe(FINDING);
  });

  it("refuses a bad version with a clean one on disk", () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/a.ts": UNFORMATTED });
    checkout.write("grill-room/a.ts", CLEAN);

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["a.ts"]);
  });

  it.each([
    ["badly formatted", UNFORMATTED],
    ["with a lint finding", FINDING],
  ])("names git add -p for a partly staged file %s", (_, bad) => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/a.ts": bad, "grill-room/whole.ts": bad });
    checkout.write("grill-room/a.ts", `${bad}export const more = 1;\n`);

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toMatch(/git add -p grill-room\/a\.ts$/m);
  });

  it("does not name git add -p for a file whose name matches another as a pattern", () => {
    const checkout = checkouts.create();
    checkout.stage({
      "grill-room/[id].ts": UNFORMATTED,
      "grill-room/i.ts": CLEAN,
    });
    checkout.write("grill-room/i.ts", UNFORMATTED);

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["\\[id\\].ts"]);
    expect(output).not.toContain("git add -p");
  });

  it("starts the formatter once for several badly formatted files", () => {
    const checkout = checkouts.create();
    checkout.remove("grill-room/node_modules");
    checkout.stubTool(
      "oxfmt",
      `echo started >>"${checkout.root}/starts"\nexec "${repoPath("grill-room/node_modules/.bin/oxfmt")}" "$@"`,
    );
    checkout.stubTool("oxlint", "exit 0");
    checkout.stage({
      "grill-room/!a.ts": UNFORMATTED,
      "grill-room/clean.ts": CLEAN,
      "grill-room/server/b.ts": UNFORMATTED,
      "grill-room/server/c d.ts": UNFORMATTED,
    });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual([
      "./\\!a.ts",
      "server/b.ts",
      "server/c\\ d.ts",
    ]);
    expect(checkout.read("starts")).toBe("started\n");
  });

  it.each([
    ["a line break", "x\ny.ts", ["x", "y.ts"], "$'x\\ny.ts'"],
    ["a backslash", "x\\y.ts", ["x/y.ts"], "x\\\\y.ts"],
  ])(
    "does not blame clean files for a bad one with %s in its name",
    (_, bad, clean, shown) => {
      const checkout = checkouts.create();
      checkout.stage(
        Object.fromEntries([
          [`grill-room/${bad}`, UNFORMATTED],
          ...clean.map((name) => [`grill-room/${name}`, CLEAN]),
        ]) as Record<string, string>,
      );

      const { code, output } = checkout.commit();

      expect(code).toBe(1);
      expect(listedUnder(NOT_FORMATTED, output)).toEqual([shown]);
    },
  );

  it.each(["oxfmt", "oxlint"] as const)(
    "is refused when %s fails without a word",
    (tool) => {
      const checkout = checkouts.create();
      checkout.remove("grill-room/node_modules");
      checkout.stubTool("oxfmt", "exit 0");
      checkout.stubTool("oxlint", "exit 0");
      checkout.stubTool(tool, "exit 3");
      checkout.stage({ "grill-room/a.ts": CLEAN });

      const { code, output } = checkout.commit();

      expect(code).toBe(1);
      expect(output).toContain(NOT_CHECKED);
      expect(output).toContain(`${tool} exited with code 3`);
    },
  );

  it("reads the checkout's generated types", () => {
    const checkout = checkouts.create();
    checkout.write(
      "grill-room/.generated/action-types.d.ts",
      "export type Answer = { text: string };\n",
    );
    checkout.stage({
      "grill-room/server/a.ts":
        'import type { Answer } from "../.generated/action-types";\n\nexport type Reply = Answer | string;\n',
    });

    expect(checkout.commit()).toEqual({
      code: 0,
      output: expect.not.stringContaining("no-redundant-type-constituents"),
    });
  });

  it("refuses an ignored promise that only the staged called file returns", () => {
    const checkout = checkouts.create();
    checkout.stage({
      "grill-room/server/dep.ts":
        "export async function dep(): Promise<void> {}\n",
      "grill-room/server/use.ts":
        'import { dep } from "./dep";\n\nexport function use() {\n  dep();\n}\n',
    });
    checkout.write(
      "grill-room/server/dep.ts",
      "export function dep(): void {}\n",
    );

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain("server/use.ts:4:3: Promises must be awaited");
  });

  it("checks files that the linter ignores for format only", () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/e2e/fixtures/finding.ts": FINDING });
    expect(checkout.commit()).toMatchObject({ code: 0 });

    checkout.stage({ "grill-room/e2e/fixtures/bad.ts": UNFORMATTED });
    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["e2e/fixtures/bad.ts"]);
  });

  it.each(["mts", "cts"])("lints a .%s file", (extension) => {
    const checkout = checkouts.create();
    checkout.stage({ [`grill-room/a.${extension}`]: FINDING });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain(`a.${extension}:2:9: Variable 'unused'`);
  });

  it("refuses a badly formatted file that replaces a symbolic link", () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/a.ts": CLEAN });
    symlinkSync("a.ts", checkout.path("grill-room/link.ts"));
    checkout.git("add", "grill-room/link.ts");
    expect(checkout.commit()).toMatchObject({ code: 0 });

    checkout.remove("grill-room/link.ts");
    checkout.stage({ "grill-room/link.ts": UNFORMATTED });
    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["link.ts"]);
  });

  it("reads names with a dash, a space, a line break or a ! as file names", () => {
    const checkout = checkouts.create();
    checkout.stage({
      "grill-room/--write.ts": UNFORMATTED,
      "grill-room/a b\nc.ts": UNFORMATTED,
      "grill-room/!d.ts": UNFORMATTED,
      "grill-room/clean.ts": CLEAN,
    });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output).sort()).toEqual([
      "$'a b\\nc.ts'",
      "--write.ts",
      "./\\!d.ts",
    ]);
    expect(output).not.toContain(NOT_CHECKED);
  });

  it("shows the formatter's error once for a file that does not parse", () => {
    const checkout = checkouts.create();
    checkout.stage({
      "grill-room/broken.ts": UNPARSEABLE,
      "grill-room/b.ts": UNFORMATTED,
      "grill-room/c.ts": FINDING,
    });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain(NOT_CHECKED);
    expect(output.match(/broken\.ts/g)).toHaveLength(1);
    expect(output.match(/Unexpected token/g)).toHaveLength(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["b.ts"]);
    expect(output).toContain("c.ts:2:9: Variable 'unused'");
  });

  it("shows the linter's own error when oxlint-tsgolint is missing", () => {
    const checkout = checkouts.create();
    checkout.unlinkTsgolint();
    checkout.stage({ "grill-room/a.ts": CLEAN });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain(NOT_CHECKED);
    expect(output).toContain("Error running tsgolint");
    expect(output).not.toContain(FINDINGS);
  });

  it("names the install when node_modules is missing", () => {
    const checkout = checkouts.create();
    checkout.remove("grill-room/node_modules");
    checkout.stage({ "grill-room/a.css": "body {\n}\n" });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain(
      "(cd grill-room && pnpm install --frozen-lockfile)",
    );
  });

  it("names the typecheck when code is staged and the generated types are missing", () => {
    const checkout = checkouts.create();
    checkout.remove("grill-room/.generated");
    checkout.stage({ "grill-room/a.ts": CLEAN });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain("(cd grill-room && pnpm typecheck)");
  });

  it("checks code as usual without .react-router/", () => {
    const checkout = checkouts.create();
    checkout.remove("grill-room/.react-router");
    checkout.stage({ "grill-room/a.ts": CLEAN });
    expect(checkout.commit()).toMatchObject({ code: 0 });

    checkout.stage({ "grill-room/b.ts": FINDING });
    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain("b.ts:2:9: Variable 'unused'");
  });

  it("checks the format of CSS and Markdown without the generated types", () => {
    const checkout = checkouts.create();
    checkout.remove("grill-room/.generated");
    checkout.stage({ "grill-room/a.md": "# A\n" });
    expect(checkout.commit()).toMatchObject({ code: 0 });

    checkout.stage({ "grill-room/a.css": "body { color: red }\n" });
    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["a.css"]);
    expect(output).not.toContain("pnpm typecheck");
  });

  it("says that old generated types can cause no-redundant-type-constituents", () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/server/a.ts": REDUNDANT_TYPE });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain("server/a.ts:1:17:");
    expect(output).toMatch(/Out-of-date generated types.*pnpm typecheck/);
  });

  it("leaves a path under local/ to the guard", () => {
    const checkout = checkouts.create();
    checkout.stage({ "local/a.md": "a\n", "grill-room/a.ts": UNFORMATTED });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(output).toContain("refusing to commit local-only paths");
    expect(output).not.toContain(NOT_FORMATTED);
  });
});

describe.each(BOTH_CHECKOUTS)("a merge commit in %s", (where) => {
  /** A merge of `other` that stopped for a conflict in conflict.ts. */
  const createMerge = (
    options: { other?: string; own?: string } = {},
  ): HookCheckout => {
    const checkout = createCheckout(where);
    const commitUnchecked = (files: Record<string, string>) => {
      checkout.stage(files);
      expect(checkout.commit("--no-verify")).toMatchObject({ code: 0 });
    };
    const conflicting = (value: string) => ({
      "grill-room/conflict.ts": `export const a = "${value}";\n`,
    });
    commitUnchecked(conflicting("base"));
    const branch = checkout.git("branch", "--show-current").trim();
    checkout.git("checkout", "-q", "-b", "other");
    commitUnchecked({
      ...conflicting("other"),
      ...(options.other && { "grill-room/other.ts": options.other }),
    });
    checkout.git("checkout", "-q", branch);
    commitUnchecked({
      ...conflicting("own"),
      ...(options.own && { "grill-room/own.ts": options.own }),
    });
    expect(checkout.tryGit("merge", "other").output).toContain("CONFLICT");
    return checkout;
  };
  const RESOLVED = { "grill-room/conflict.ts": 'export const a = "both";\n' };

  it("accepts a bad file that comes only from the other branch", () => {
    const checkout = createMerge({ other: UNFORMATTED + FINDING });
    checkout.stage(RESOLVED);

    expect(checkout.commit()).toMatchObject({ code: 0 });
    expect(checkout.git("show", "--format=%P", "-s").split(" ")).toHaveLength(
      2,
    );
  });

  it("accepts a bad file that exists only on this branch", () => {
    const checkout = createMerge({ own: UNFORMATTED + FINDING });
    checkout.stage(RESOLVED);

    expect(checkout.commit()).toMatchObject({ code: 0 });
  });

  it("refuses a conflict resolved into badly formatted code", () => {
    const checkout = createMerge();
    checkout.stage({ "grill-room/conflict.ts": UNFORMATTED });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["conflict.ts"]);
  });

  it("refuses a bad new file added while resolving", () => {
    const checkout = createMerge();
    checkout.stage({ ...RESOLVED, "grill-room/new.ts": UNFORMATTED });

    const { code, output } = checkout.commit();

    expect(code).toBe(1);
    expect(listedUnder(NOT_FORMATTED, output)).toEqual(["new.ts"]);
  });
});

describe("nothing is changed or left behind", () => {
  it.each([
    ["an accepted commit", CLEAN, 0, " M grill-room/a.ts\n"],
    ["a refused commit", UNFORMATTED, 1, "AM grill-room/a.ts\n"],
  ])("after %s", (_, staged, code, status) => {
    const checkout = checkouts.create();
    const onDisk = `${staged}export const  unfinished = 'y'\n`;
    checkout.stage({ "grill-room/a.ts": staged });
    checkout.write("grill-room/a.ts", onDisk);

    expect(checkout.commit()).toMatchObject({ code });

    expect(checkout.read("grill-room/a.ts")).toBe(onDisk);
    expect(checkout.git("show", ":grill-room/a.ts")).toBe(staged);
    expect(checkout.git("status", "--porcelain")).toBe(status);
    expect(checkout.temporaryFiles()).toEqual([]);
  });
});

describe("the tools do not start when nothing is to be checked", () => {
  const createStubbed = () => {
    const checkout = checkouts.create();
    checkout.stage({ "grill-room/old.ts": CLEAN });
    expect(checkout.commit()).toMatchObject({ code: 0 });
    checkout.remove("grill-room/node_modules");
    for (const tool of ["oxfmt", "oxlint"] as const) {
      checkout.stubTool(tool, `touch "${checkout.root}/started-${tool}"`);
    }
    return checkout;
  };
  const started = (checkout: HookCheckout) =>
    ["oxfmt", "oxlint"].filter((tool) =>
      existsSync(checkout.path(`started-${tool}`)),
    );

  it("the stubs report that they started", () => {
    const checkout = createStubbed();
    checkout.stage({ "grill-room/a.ts": CLEAN });

    expect(checkout.commit()).toMatchObject({ code: 0 });
    expect(started(checkout)).toEqual(["oxfmt", "oxlint"]);
  });

  it("for a commit outside grill-room/", () => {
    const checkout = createStubbed();
    checkout.stage({ "docs/a.ts": UNFORMATTED });

    expect(checkout.commit()).toMatchObject({ code: 0 });
    expect(started(checkout)).toEqual([]);
  });

  it("and need not be installed", () => {
    const checkout = createStubbed();
    checkout.remove("grill-room/node_modules");
    checkout.stage({ "docs/a.ts": UNFORMATTED });

    expect(checkout.commit()).toMatchObject({ code: 0 });
  });

  it("for a commit with only a deletion", () => {
    const checkout = createStubbed();
    checkout.git("rm", "-q", "grill-room/old.ts");

    expect(checkout.commit()).toMatchObject({ code: 0 });
    expect(started(checkout)).toEqual([]);
  });
});

describe("a stopped check leaves nothing behind", () => {
  const isAlive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const readPid = (file: string): number =>
    existsSync(file) ? Number(readFileSync(file, "utf8")) : 0;

  it.each(
    (["oxfmt", "oxlint"] as const).flatMap((tool) =>
      (
        [
          ["SIGTERM", 143],
          ["SIGINT", 130],
          ["SIGHUP", 129],
        ] as const
      ).map(([signal, code]) => ({ tool, signal, code })),
    ),
  )("$signal while $tool runs", async ({ tool, signal, code }) => {
    const checkout = checkouts.create();
    checkout.remove("grill-room/node_modules");
    checkout.stubTool("oxfmt", "exit 0");
    checkout.stubTool("oxlint", "exit 0");
    const pidFile = checkout.path("pid");
    checkout.stubTool(tool, `echo $$ >"${pidFile}"; exec sleep 60`);
    checkout.stage({ "grill-room/a.ts": CLEAN });

    const check = spawn(checkout.path("scripts/check-staged.sh"), {
      cwd: checkout.root,
      env: checkout.env,
      stdio: "ignore",
    });
    const exited = new Promise<number | null>((resolve) => {
      check.on("exit", (status) => resolve(status));
    });
    try {
      await vi.waitUntil(() => readPid(pidFile) > 0, { timeout: 20_000 });
      expect(checkout.temporaryFiles()).toHaveLength(1);

      const sentAt = Date.now();
      check.kill(signal);

      expect(await exited).toBe(code);
      expect(Date.now() - sentAt).toBeLessThan(5_000);
      expect(isAlive(readPid(pidFile))).toBe(false);
      expect(checkout.temporaryFiles()).toEqual([]);
    } finally {
      const pid = readPid(pidFile);
      if (pid > 0 && isAlive(pid)) process.kill(pid, "SIGKILL");
      check.kill("SIGKILL");
    }
  });
});

describe("the pre-commit file", () => {
  const LINE = '"$(dirname "$0")/../../scripts/check-staged.sh" || exit 1';
  const ORIGINAL_SHA256 =
    "0a2478449d4a8558c99bc92826f86dd8cbc3aeba2c9d83d4727c84e04e96d592";
  const lines = readFileSync(repoPath(".beads/hooks/pre-commit"), "utf8").split(
    "\n",
  );

  it("gains one line and changes nothing else", () => {
    const others = lines.filter((line) => line !== LINE);

    expect(others).toHaveLength(lines.length - 1);
    expect(createHash("sha256").update(others.join("\n")).digest("hex")).toBe(
      ORIGINAL_SHA256,
    );
  });

  it("calls the check after the guard and before the beads block", () => {
    const line = lines.indexOf(LINE);
    const guard = lines.findIndex((text) => text.includes("^local/"));
    const guardEnd = lines.indexOf("fi", guard);
    const block = lines.findIndex((text) =>
      text.startsWith("# --- BEGIN BEADS INTEGRATION"),
    );

    expect(guard).toBeGreaterThan(-1);
    expect(line).toBeGreaterThan(guardEnd);
    expect(line).toBeLessThan(block);
  });
});
