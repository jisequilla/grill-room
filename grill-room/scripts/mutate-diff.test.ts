import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { useTempGitRepos } from "../test/git-repos";
import { repoPath } from "../test/repo-root";
import {
  CAP,
  KILL_GRACE_MS,
  RUN_BUDGET_MS,
  countMutantLines,
  dryRunFailureFrom,
  inMutationScope,
  isEntryPoint,
  loadTestIndex,
  planStrykerRun,
  preferNotCoveredFor,
  rangesFromCoverage,
  rangesFromDiff,
  judgeMutants,
  listMutants,
  mutantsStartingIn,
  notJudgedEntries,
  parseResults,
  runStryker,
  scopeFor,
  strykerArgs,
  summarize,
  trimToCap,
  uncoveredPreferred,
  type CommandRun,
  type Judgement,
  type LineCount,
  type Mutant,
  type RunRecord,
  type TestIndex,
} from "./mutate-diff";

function diffOf(file: string, hunks: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    "index 1111111..2222222 100644",
    `--- a/${file}`,
    `+++ b/${file}`,
    ...hunks,
  ].join("\n");
}

describe("rangesFromDiff", () => {
  const rows: Array<[string, string, string[]]> = [
    [
      "two hunks",
      diffOf("server/b.ts", [
        "@@ -3,0 +4,2 @@",
        "+a",
        "+b",
        "@@ -20 +22 @@",
        "-x",
        "+y",
      ]),
      ["server/b.ts:4-5", "server/b.ts:22-22"],
    ],
    ["deletion only", diffOf("server/b.ts", ["@@ -9,3 +8,0 @@", "-a"]), []],
    ["test file", diffOf("server/b.test.ts", ["@@ -1,0 +2,4 @@"]), []],
    ["under e2e/", diffOf("e2e/flow.ts", ["@@ -1,0 +1,3 @@"]), []],
    ["under test/", diffOf("test/db.ts", ["@@ -1,0 +1,3 @@"]), []],
    ["tsx without a test", diffOf("app/x.tsx", ["@@ -5,0 +6,1 @@"]), []],
    [
      "mjs",
      diffOf("scripts/tool.mjs", ["@@ -1,0 +1,2 @@"]),
      ["scripts/tool.mjs:1-2"],
    ],
    ["js", diffOf("shared/old.js", ["@@ -4,0 +5,1 @@"]), ["shared/old.js:5-5"]],
    ["markdown", diffOf("docs/notes.md", ["@@ -1,0 +1,2 @@"]), []],
    ["cjs", diffOf("server/c.cjs", ["@@ -2,0 +3,1 @@"]), ["server/c.cjs:3-3"]],
    ["jsx", diffOf("app/w.jsx", ["@@ -7,0 +8,2 @@"]), ["app/w.jsx:8-9"]],
    ["snapshot", diffOf("fixtures/out.snap", ["@@ -1,0 +1,2 @@"]), []],
    ["stryker config", diffOf("stryker.config.mjs", ["@@ -1,0 +1,9 @@"]), []],
    ["vitest config", diffOf("vitest.config.ts", ["@@ -3,0 +4,2 @@"]), []],
    [
      "agent-native config",
      diffOf("agent-native.config.ts", ["@@ -1,0 +1,1 @@"]),
      [],
    ],
    [
      "playwright config",
      diffOf("playwright.config.ts", ["@@ -1,0 +1,1 @@"]),
      [],
    ],
    [
      "react-router config",
      diffOf("react-router.config.ts", ["@@ -1,0 +1,1 @@"]),
      [],
    ],
    ["vite config", diffOf("vite.config.ts", ["@@ -1,0 +1,1 @@"]), []],
    [
      "a module named .config.ts in a folder",
      diffOf("server/foo.config.ts", ["@@ -1,0 +1,1 @@"]),
      ["server/foo.config.ts:1-1"],
    ],
    [
      "a config at the root that is not in the list",
      diffOf("new.config.ts", ["@@ -1,0 +1,1 @@"]),
      ["new.config.ts:1-1"],
    ],
    [
      "vite config in a folder",
      diffOf("app/vite.config.ts", ["@@ -1,0 +1,1 @@"]),
      ["app/vite.config.ts:1-1"],
    ],
    [
      "a name that only contains config",
      diffOf("server/config.ts", ["@@ -1,0 +1,1 @@"]),
      ["server/config.ts:1-1"],
    ],
    [
      "config only midway through the name",
      diffOf("app/theme.config.json.ts", ["@@ -1,0 +1,1 @@"]),
      ["app/theme.config.json.ts:1-1"],
    ],
    [
      "context text after the header",
      diffOf("server/d.ts", ["@@ -1,0 +2 @@ export function d() {"]),
      ["server/d.ts:2-2"],
    ],
    [
      "deleted file",
      [
        "diff --git a/server/gone.ts b/server/gone.ts",
        "deleted file mode 100644",
        "--- a/server/gone.ts",
        "+++ /dev/null",
        "@@ -1,3 +0,0 @@",
        "-a",
      ].join("\n"),
      [],
    ],
    [
      "mode change and binary file",
      [
        "diff --git a/server/run.ts b/server/run.ts",
        "old mode 100644",
        "new mode 100755",
        "diff --git a/app/logo.png b/app/logo.png",
        "Binary files a/app/logo.png and b/app/logo.png differ",
      ].join("\n"),
      [],
    ],
    [
      "rename shown as deletion plus addition",
      [
        "diff --git a/server/a.ts b/server/a.ts",
        "deleted file mode 100644",
        "--- a/server/a.ts",
        "+++ /dev/null",
        "@@ -1,3 +0,0 @@",
        "-a",
        diffOf("server/b.ts", ["@@ -0,0 +1,3 @@"]),
      ].join("\n"),
      ["server/b.ts:1-3"],
    ],
    [
      "diff order is kept",
      [
        diffOf("server/z.ts", ["@@ -1,0 +1,1 @@"]),
        diffOf("server/a.ts", ["@@ -1,0 +1,1 @@"]),
        diffOf("app/m.ts", ["@@ -1,0 +1,1 @@"]),
      ].join("\n"),
      ["server/z.ts:1-1", "server/a.ts:1-1", "app/m.ts:1-1"],
    ],
  ];

  it("rangesFromDiff: each table row", () => {
    expect(
      rows.map(([name, diff]) => [name, rangesFromDiff(diff, [])]),
    ).toEqual(rows.map(([name, , expected]) => [name, expected]));
  });
});

describe("rangesFromCoverage", () => {
  const root = "/work/grill-room";
  const statement = (start: number, end = start) => ({
    start: { line: start },
    end: { line: end },
  });
  const coverageFor = (statements: Array<[number, number, number]>) => ({
    statementMap: Object.fromEntries(
      statements.map(([start, end], index) => [
        String(index),
        statement(start, end),
      ]),
    ),
    s: Object.fromEntries(
      statements.map(([, , hits], index) => [String(index), hits]),
    ),
  });

  it("rangesFromCoverage: each table row", () => {
    const cases: Array<
      [string, Record<string, ReturnType<typeof coverageFor>>, string[]]
    > = [
      [
        "merges consecutive hit lines",
        {
          [`${root}/server/a.ts`]: coverageFor([
            [3, 3, 1],
            [4, 4, 1],
            [5, 5, 2],
            [6, 6, 0],
            [7, 7, 1],
          ]),
        },
        ["server/a.ts:3-5", "server/a.ts:7-7"],
      ],
      [
        "multi-line statement",
        { [`${root}/server/a.ts`]: coverageFor([[10, 12, 1]]) },
        ["server/a.ts:10-12"],
      ],
      [
        "one hit and one unhit statement on a line",
        {
          [`${root}/server/a.ts`]: coverageFor([
            [20, 20, 1],
            [20, 20, 0],
          ]),
        },
        ["server/a.ts:20-20"],
      ],
      [
        "test file",
        { [`${root}/server/a.test.ts`]: coverageFor([[1, 1, 1]]) },
        [],
      ],
      [
        "under test/",
        { [`${root}/test/helper.ts`]: coverageFor([[1, 1, 1]]) },
        [],
      ],
      [
        "outside root",
        { "/elsewhere/node_modules/x/index.js": coverageFor([[1, 1, 1]]) },
        [],
      ],
      [
        "tooling config out, a module named .config.ts in",
        {
          [`${root}/vitest.config.ts`]: coverageFor([[1, 1, 1]]),
          [`${root}/server/foo.config.ts`]: coverageFor([[1, 1, 1]]),
        },
        ["server/foo.config.ts:1-1"],
      ],
      [
        "key order kept",
        {
          [`${root}/server/q.ts`]: coverageFor([[4, 4, 1]]),
          [`${root}/app/c.ts`]: coverageFor([[2, 2, 1]]),
        },
        ["server/q.ts:4-4", "app/c.ts:2-2"],
      ],
      [
        "lines hit out of order",
        {
          [`${root}/server/a.ts`]: coverageFor([
            [11, 11, 1],
            [9, 9, 1],
            [10, 10, 1],
          ]),
        },
        ["server/a.ts:9-11"],
      ],
    ];
    expect(
      cases.map(([name, coverage]) => [
        name,
        rangesFromCoverage(coverage, root, []),
      ]),
    ).toEqual(cases.map(([name, , expected]) => [name, expected]));
  });
});

describe("trimToCap", () => {
  it("trimToCap: each table row", () => {
    const cases: Array<
      [string, Array<[string, number, number]>, string[], string[]]
    > = [
      [
        "fits exactly",
        [
          ["a.ts", 10, 3],
          ["a.ts", 11, 97],
          ["b.ts", 5, 1],
        ],
        ["a.ts:10-11"],
        ["b.ts:5-5"],
      ],
      [
        "stops at the first line that does not fit",
        [
          ["a.ts", 10, 60],
          ["a.ts", 11, 50],
          ["b.ts", 5, 10],
        ],
        ["a.ts:10-10"],
        ["a.ts:11-11", "b.ts:5-5"],
      ],
      ["single oversized line", [["b.ts", 7, 120]], [], ["b.ts:7-7"]],
      [
        "no merge across a gap",
        [
          ["a.ts", 10, 40],
          ["a.ts", 12, 30],
        ],
        ["a.ts:10-10", "a.ts:12-12"],
        [],
      ],
      [
        "no merge across files",
        [
          ["a.ts", 11, 5],
          ["b.ts", 12, 5],
        ],
        ["a.ts:11-11", "b.ts:12-12"],
        [],
      ],
    ];
    const run = (lines: Array<[string, number, number]>) =>
      trimToCap(
        lines.map(([file, line, count]) => ({ file, line, count })),
        100,
      );
    expect(cases.map(([name, lines]) => [name, run(lines)])).toEqual(
      cases.map(([name, , kept, dropped]) => [name, { kept, dropped }]),
    );
  });
});

describe("countMutantLines", () => {
  it("countMutantLines: zero-count lines stay in the list so one range survives", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "mutate-count-"));
    try {
      writeFileSync(
        path.join(cwd, "f.ts"),
        [
          "export function f(a: number) {",
          "  if (a > 1) {",
          "    return a + 1;",
          "  }",
          "",
          "  return a - 1;",
          "}",
          "",
        ].join("\n"),
      );
      const counted = await countMutantLines(["f.ts:1-7"], cwd);
      expect(counted).toEqual([
        { file: "f.ts", line: 1, count: 1 },
        { file: "f.ts", line: 2, count: 5 },
        { file: "f.ts", line: 3, count: 1 },
        { file: "f.ts", line: 4, count: 0 },
        { file: "f.ts", line: 5, count: 0 },
        { file: "f.ts", line: 6, count: 1 },
        { file: "f.ts", line: 7, count: 0 },
      ]);
      expect(trimToCap(counted, 100)).toEqual({
        kept: ["f.ts:1-7"],
        dropped: [],
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("planStrykerRun", () => {
  it("planStrykerRun: kept lines without a mutant do not start Stryker", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "mutate-plan-"));
    try {
      const heavy = `export const total = ${Array.from({ length: 104 }, () => "a").join(" + ")};`;
      writeFileSync(path.join(cwd, "f.ts"), `// comment\n${heavy}\n`);
      const counted = await countMutantLines(["f.ts:1-2"], cwd);
      expect(counted[0]).toEqual({ file: "f.ts", line: 1, count: 0 });
      expect(counted[1].count).toBeGreaterThan(100);

      const plan = planStrykerRun(counted, 100);
      expect(plan).toEqual({
        kept: ["f.ts:1-1"],
        dropped: ["f.ts:2-2"],
        startable: false,
      });
      expect(
        summarize(null, {
          outcome: "nothing-kept",
          base: null,
          scope: ["f.ts:1-2"],
          dropped: plan.dropped,
          command: null,
          elapsedMs: null,
          exitCode: null,
          stderrTail: null,
          preferNotCovered: [],
          dryRunFailure: null,
        }),
      ).toEqual({
        status: "truncated",
        base: null,
        scope: ["f.ts:1-2"],
        dropped: ["f.ts:2-2"],
        command: null,
        elapsedMs: null,
        mutants: 0,
        score: null,
        survivors: [],
        notJudged: [],
        exitCode: null,
        stderrTail: null,
        preferNotCovered: [],
        dryRunFailure: null,
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("planStrykerRun: a kept line with mutants is startable", () => {
    expect(
      planStrykerRun(
        [
          { file: "a.ts", line: 1, count: 0 },
          { file: "a.ts", line: 2, count: 3 },
        ],
        100,
      ),
    ).toEqual({ kept: ["a.ts:1-2"], dropped: [], startable: true });
  });
});

describe("summarize", () => {
  const mutant = (line: number): Mutant => ({
    file: "server/a.ts",
    startLine: line,
    startColumn: 1,
    endLine: line + 1,
    endColumn: 5,
    mutator: "ConditionalExpression",
    replacement: "true",
  });
  const judgement: Judgement = {
    judged: [
      { mutant: mutant(3), status: "Killed", confirmed: true },
      { mutant: mutant(9), status: "NoCoverage", confirmed: false },
      { mutant: mutant(7), status: "Survived", confirmed: true },
      { mutant: mutant(11), status: "Timeout", confirmed: true },
    ],
    notJudged: [
      {
        claimed: true,
        reason: "static",
        count: 1,
        spans: ["server/a.ts:13-14"],
      },
    ],
  };
  const unjudged: Judgement = { judged: [], notJudged: judgement.notJudged };
  const run: RunRecord = {
    outcome: "finished",
    base: "origin/main",
    scope: ["server/a.ts:1-20"],
    dropped: [],
    command: "pnpm exec stryker run --mutate server/a.ts:1-20",
    elapsedMs: 4200,
    exitCode: 0,
    stderrTail: null,
    preferNotCovered: [],
    dryRunFailure: null,
  };
  const { outcome: _outcome, ...shared } = run;
  const survivors = [
    {
      file: "server/a.ts",
      line: 7,
      endLine: 8,
      mutator: "ConditionalExpression",
      status: "Survived",
      confirmed: true,
    },
    {
      file: "server/a.ts",
      line: 9,
      endLine: 10,
      mutator: "ConditionalExpression",
      status: "NoCoverage",
      confirmed: false,
    },
  ];
  const judged = {
    mutants: 4,
    score: 50,
    survivors,
    notJudged: judgement.notJudged,
  };
  const unknown = { mutants: null, score: null, survivors: null };
  const nothing = { mutants: 0, score: null, survivors: [], notJudged: [] };

  it("summarize: survivors, mutants and score", () => {
    const { mutants, score, survivors: listed } = summarize(judgement, run);
    expect({ mutants, score, survivors: listed }).toEqual({
      mutants: 4,
      score: 50,
      survivors,
    });
  });

  it("summarize: every status's full shape", () => {
    const dropped = ["server/a.ts:30-31"];
    const failure = {
      outcome: "runner-failed",
      exitCode: 1,
      stderrTail: "boom",
      dryRunFailure: { kind: "failed-tests", detail: "t1: m1" },
    } as const;
    const { outcome: _failed, ...failed } = failure;
    const stopped = {
      outcome: "overrun",
      exitCode: null,
      stderrTail: "partial output",
    } as const;
    const rows: Array<[Judgement | null, Partial<RunRecord>, object]> = [
      [judgement, {}, { status: "ok", ...shared, ...judged }],
      [
        judgement,
        { dropped, preferNotCovered: ["y.ts:1-5"] },
        {
          status: "truncated",
          ...shared,
          dropped,
          preferNotCovered: ["y.ts:1-5"],
          ...judged,
        },
      ],
      [
        null,
        { outcome: "nothing-kept", dropped },
        { status: "truncated", ...shared, dropped, ...nothing },
      ],
      [
        null,
        { outcome: "no-scope" },
        { status: "no-scope", ...shared, ...nothing },
      ],
      [
        unjudged,
        {},
        {
          status: "ok",
          ...shared,
          ...nothing,
          notJudged: judgement.notJudged,
        },
      ],
      [
        judgement,
        { ...stopped, dropped },
        {
          status: "partial",
          ...shared,
          dropped,
          ...judged,
          exitCode: null,
          stderrTail: "partial output",
        },
      ],
      [
        judgement,
        failure,
        { status: "partial", ...shared, ...judged, ...failed },
      ],
      [
        unjudged,
        stopped,
        {
          status: "overrun",
          ...shared,
          ...unknown,
          notJudged: judgement.notJudged,
          exitCode: null,
          stderrTail: null,
        },
      ],
      [
        unjudged,
        failure,
        {
          status: "runner-failed",
          ...shared,
          ...unknown,
          notJudged: judgement.notJudged,
          ...failed,
        },
      ],
      [
        null,
        failure,
        {
          status: "runner-failed",
          ...shared,
          ...unknown,
          notJudged: null,
          ...failed,
        },
      ],
    ];
    expect(
      rows.map(([given, change]) => summarize(given, { ...run, ...change })),
    ).toEqual(rows.map(([, , expected]) => expected));
  });
});

describe("parseResults", () => {
  it("parseResults: a line cut short by a kill is skipped", () => {
    const result = {
      file: "a.ts",
      startLine: 1,
      startColumn: 2,
      endLine: 1,
      endColumn: 3,
      mutator: "BooleanLiteral",
      replacement: "false",
      status: "Killed",
      reason: null,
    };
    const lines = [
      '{"event":"tests","found":true}',
      '{"event":"plan","coverageData":false}',
      JSON.stringify({ event: "mutant", ...result }),
      '{"event":"mutant","file":"a.t',
    ];
    expect(["", lines.join("\n")].map(parseResults)).toEqual([
      { testsFound: null, coverageData: null, results: [] },
      { testsFound: true, coverageData: false, results: [result] },
    ]);
  });
});

describe("dryRunFailureFrom", () => {
  it("dryRunFailureFrom: each table row", () => {
    const FAILED = "One or more tests failed in the initial test run:";
    const ERROR = "One or more tests resulted in an error:";
    const TIMEOUT = "Initial test run timed out!";
    const LOG = "12:00:05 (123) INFO DryRunExecutor done";
    const text = (...lines: string[]) => lines.join("\n");
    const rows: Array<[string, string]> = [
      [
        "one test",
        text(FAILED, "\tsuite a test b", "\t\texpected true to be false"),
      ],
      [
        "two tests",
        text(
          FAILED,
          "\tsuite a test 1",
          "\t\tmessage 1",
          "\tsuite a test 2",
          "\t\tmessage 2",
        ),
      ],
      ["timeout", text(TIMEOUT)],
      ["error", text(ERROR, "\tConfigError: x")],
      [
        "no header",
        text(
          "12:00:01 (123) INFO MutationTestExecutor Done in 3 seconds.",
          "\tnot an item",
        ),
      ],
      [
        "diff lines skipped",
        text(
          FAILED,
          "\tt1",
          "\t\tm1",
          "  - expected",
          "  + received",
          "\tt2",
          "\t\tm2",
          LOG,
        ),
      ],
      ["no message line", text(FAILED, "\tsuite a test b", LOG)],
      [
        "message belongs to the nearest item",
        text(FAILED, "\tt1", "\tt2", "\t\tm2"),
      ],
      ["empty item skipped", text(FAILED, "\t", "\tt2", "\t\tm2")],
      ["name trimmed", text(FAILED, "\tt1  ", "\t\tm1")],
      [
        "other line before the message",
        text(FAILED, "\tt1", "  - expected", "\t\tm1"),
      ],
      ["message before any item", text(FAILED, "\t\tm0", "\tt1")],
      ["header with no item", text(FAILED, LOG)],
      ["blank message", text(FAILED, "\tt1", "\t\t   ")],
      [
        "only the first message line",
        text(FAILED, "\tt1", "\t\t   ", "\t\treal", LOG),
      ],
      [
        "coloured",
        text(
          `\x1B[91m12:00:01 (123) ERROR DryRunExecutor\x1B[39m ${FAILED}`,
          "\tt1",
          "\t\t\x1B[31mexpected\x1B[39m 1",
          "\x1B[90m12:00:02 (123) INFO X\x1B[39m done",
          "\tt9",
        ),
      ],
      [
        "error with a stack",
        text(ERROR, "\tConfigError: x", "    at y (z.js:1)", "\tTypeError: w"),
      ],
      [
        "error block ends at a log line",
        text(ERROR, "\tConfigError: x", "\t\tdetail", LOG, "\tt9"),
      ],
      ["long message", text(FAILED, "\tt1", `\t\t${"a".repeat(1500)}`)],
      [
        "log-prefixed header",
        text(
          `12:00:01 (123) ERROR DryRunExecutor ${FAILED}`,
          "\tsuite a test b",
          "\t\texpected true to be false",
        ),
      ],
      ["timeout first", text(TIMEOUT, LOG, FAILED, "\tt1", "\t\tm1")],
      ["failed tests first", text(FAILED, "\tt1", "\t\tm1", LOG, TIMEOUT)],
    ];
    expect(
      rows.map(([name, stdout]) => [name, dryRunFailureFrom(stdout)]),
    ).toEqual([
      [
        "one test",
        {
          kind: "failed-tests",
          detail: "suite a test b: expected true to be false",
        },
      ],
      [
        "two tests",
        {
          kind: "failed-tests",
          detail: "suite a test 1: message 1; suite a test 2: message 2",
        },
      ],
      ["timeout", { kind: "timeout", detail: "Initial test run timed out!" }],
      ["error", { kind: "error", detail: "ConfigError: x" }],
      ["no header", null],
      [
        "diff lines skipped",
        { kind: "failed-tests", detail: "t1: m1; t2: m2" },
      ],
      ["no message line", { kind: "failed-tests", detail: "suite a test b" }],
      [
        "message belongs to the nearest item",
        { kind: "failed-tests", detail: "t1; t2: m2" },
      ],
      ["empty item skipped", { kind: "failed-tests", detail: "t2: m2" }],
      ["name trimmed", { kind: "failed-tests", detail: "t1: m1" }],
      [
        "other line before the message",
        { kind: "failed-tests", detail: "t1: m1" },
      ],
      ["message before any item", { kind: "failed-tests", detail: "t1" }],
      ["header with no item", { kind: "failed-tests", detail: "" }],
      ["blank message", { kind: "failed-tests", detail: "t1" }],
      ["only the first message line", { kind: "failed-tests", detail: "t1" }],
      ["coloured", { kind: "failed-tests", detail: "t1: expected 1" }],
      [
        "error with a stack",
        { kind: "error", detail: "ConfigError: x; TypeError: w" },
      ],
      [
        "error block ends at a log line",
        { kind: "error", detail: "ConfigError: x" },
      ],
      [
        "long message",
        { kind: "failed-tests", detail: `t1: ${"a".repeat(996)}` },
      ],
      [
        "log-prefixed header",
        {
          kind: "failed-tests",
          detail: "suite a test b: expected true to be false",
        },
      ],
      [
        "timeout first",
        { kind: "timeout", detail: "Initial test run timed out!" },
      ],
      ["failed tests first", { kind: "failed-tests", detail: "t1: m1" }],
    ]);
  });
});

describe("scopeFor", () => {
  const repos = useTempGitRepos();

  function git(root: string, args: string[]): string {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
      delete env[name];
    return execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=Grill Room Tests",
        "-c",
        "user.email=tests@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { env, encoding: "utf8" },
    ).trim();
  }

  function commitChange(
    root: string,
    change: {
      write?: Record<string, string>;
      remove?: string[];
      rename?: [string, string];
    },
  ): string {
    const base = git(root, ["rev-parse", "HEAD"]);
    for (const [file, contents] of Object.entries(change.write ?? {})) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), contents);
    }
    for (const file of change.remove ?? []) rmSync(path.join(root, file));
    if (change.rename) git(root, ["mv", change.rename[0], change.rename[1]]);
    git(root, ["add", "-A"]);
    git(root, ["commit", "-q", "-m", "change"]);
    return base;
  }

  it("scopeFor: source diff", () => {
    const root = repos.create({
      files: {
        "server/a.ts": "export const a = 1;\n",
        "server/a.test.ts": "// t\n",
      },
    });
    const base = commitChange(root, {
      write: {
        "server/a.ts":
          "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
        "server/a.test.ts": "// t\n// more\n",
      },
    });
    expect(scopeFor(base, root, [])).toEqual({
      kind: "ranges",
      ranges: ["server/a.ts:2-3"],
      testFiles: ["server/a.test.ts"],
      changedTests: ["server/a.test.ts"],
    });
  });

  it("scopeFor: an app in a subfolder yields paths relative to it and skips files outside it", () => {
    const repo = repos.create({
      files: {
        "grill-room/server/a.ts": "export const a = 1;\n",
        "other/b.ts": "export const b = 1;\n",
      },
    });
    const app = path.join(repo, "grill-room");
    const base = commitChange(repo, {
      write: {
        "grill-room/server/a.ts": "export const a = 1;\nexport const c = 3;\n",
        "other/b.ts": "export const b = 1;\nexport const d = 4;\n",
      },
    });
    expect(scopeFor(base, app, [])).toEqual({
      kind: "ranges",
      ranges: ["server/a.ts:2-2"],
      testFiles: [],
      changedTests: [],
    });
  });

  it("scopeFor: each test-only row", () => {
    const rows: Array<{
      name: string;
      files: Record<string, string>;
      change: Parameters<typeof commitChange>[1];
      expected: ReturnType<typeof scopeFor>;
    }> = [
      {
        name: "modifies a test",
        files: { "x.test.ts": "// 1\n" },
        change: { write: { "x.test.ts": "// 1\n// 2\n" } },
        expected: { kind: "coverage", testFiles: ["x.test.ts"] },
      },
      {
        name: "deletes one test, adds another",
        files: { "old.test.ts": "// old\n" },
        change: { remove: ["old.test.ts"], write: { "y.test.ts": "// y\n" } },
        expected: { kind: "coverage", testFiles: ["y.test.ts"] },
      },
      {
        name: "renames a test unchanged",
        files: { "a.test.ts": "// a\n// b\n// c\n// d\n" },
        change: { rename: ["a.test.ts", "b.test.ts"] },
        expected: { kind: "coverage", testFiles: ["b.test.ts"] },
      },
      {
        name: "deletes a test only",
        files: { "old.test.ts": "// old\n" },
        change: { remove: ["old.test.ts"] },
        expected: { kind: "none" },
      },
      {
        name: "modifies an e2e spec only",
        files: { "e2e/y.spec.ts": "// 1\n" },
        change: { write: { "e2e/y.spec.ts": "// 1\n// 2\n" } },
        expected: { kind: "none" },
      },
      {
        name: "modifies a test helper only",
        files: { "test/git-repos.ts": "// 1\n" },
        change: { write: { "test/git-repos.ts": "// 1\n// 2\n" } },
        expected: { kind: "none" },
      },
      {
        name: "modifies a markdown file only",
        files: { "docs/notes.md": "one\n" },
        change: { write: { "docs/notes.md": "one\ntwo\n" } },
        expected: { kind: "none" },
      },
    ];
    const actual = rows.map((row) => {
      const root = repos.create({ files: row.files });
      const base = commitChange(root, row.change);
      return [row.name, scopeFor(base, root, [])];
    });
    expect(actual).toEqual(rows.map((row) => [row.name, row.expected]));
  }, 30000);

  it("scopeFor: each scope row", () => {
    const mutable = (name: string) => `export const ${name} = 1 + 2;\n`;
    const rows: Array<{
      name: string;
      files: Record<string, string>;
      change: Record<string, string>;
      expected: ReturnType<typeof scopeFor>;
    }> = [
      {
        name: "S1",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/a.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "server/a.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: ["server/a.test.ts"],
          changedTests: ["server/a.test.ts"],
        },
      },
      {
        name: "S2",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/x.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "server/x.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: [],
          changedTests: ["server/x.test.ts"],
        },
      },
      {
        name: "S3",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/b.ts": "export const b = 1;\n",
          "server/a.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "server/b.ts": mutable("b"),
          "server/a.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1", "server/b.ts:1-1"],
          testFiles: [],
          changedTests: ["server/a.test.ts"],
        },
      },
      {
        name: "S4",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/a.test.ts": "// t\n",
          "e2e/x.spec.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "server/a.test.ts": "// t\n// more\n",
          "e2e/x.spec.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: ["server/a.test.ts"],
          changedTests: ["server/a.test.ts"],
        },
      },
      {
        name: "S5",
        files: {
          "app/i18n/en-US.ts": "export const t = 1;\n",
          "server/a.test.ts": "// t\n",
        },
        change: {
          "app/i18n/en-US.ts": mutable("t"),
          "server/a.test.ts": "// t\n// more\n",
        },
        expected: { kind: "none" },
      },
      {
        name: "S6",
        files: { "server/a.test.ts": "// t\n" },
        change: { "server/a.test.ts": "// t\n// more\n" },
        expected: { kind: "coverage", testFiles: ["server/a.test.ts"] },
      },
      {
        name: "S7",
        files: { "server/a.ts": "export const a = 1;\n" },
        change: { "server/a.ts": mutable("a") },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: [],
          changedTests: [],
        },
      },
      {
        name: "S8",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "app/i18n/en-US.ts": "export const t = 1;\n",
          "server/a.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "app/i18n/en-US.ts": mutable("t"),
          "server/a.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: ["server/a.test.ts"],
          changedTests: ["server/a.test.ts"],
        },
      },
      {
        name: "S9",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "other/a.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "other/a.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: [],
          changedTests: ["other/a.test.ts"],
        },
      },
      {
        name: "S10",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/a.spec.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "server/a.spec.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: ["server/a.spec.ts"],
          changedTests: ["server/a.spec.ts"],
        },
      },
      {
        name: "S11",
        files: {
          "server/foo.bar.ts": "export const a = 1;\n",
          "server/foo.bar.test.ts": "// t\n",
        },
        change: {
          "server/foo.bar.ts": mutable("a"),
          "server/foo.bar.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/foo.bar.ts:1-1"],
          testFiles: ["server/foo.bar.test.ts"],
          changedTests: ["server/foo.bar.test.ts"],
        },
      },
      {
        name: "S12",
        files: {
          "server/a.ts": "export const a = 1 + 2;\n// gone\n",
          "server/a.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": "export const a = 1 + 2;\n",
          "server/a.test.ts": "// t\n// more\n",
        },
        expected: { kind: "coverage", testFiles: ["server/a.test.ts"] },
      },
      {
        name: "S13",
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/a.test.ts": "// t\n",
          "server/x.test.ts": "// t\n",
        },
        change: {
          "server/a.ts": mutable("a"),
          "server/a.test.ts": "// t\n// more\n",
          "server/x.test.ts": "// t\n// more\n",
        },
        expected: {
          kind: "ranges",
          ranges: ["server/a.ts:1-1"],
          testFiles: ["server/a.test.ts", "server/x.test.ts"],
          changedTests: ["server/a.test.ts", "server/x.test.ts"],
        },
      },
    ];
    const actual = rows.map((row) => {
      const root = repos.create({ files: row.files });
      const base = commitChange(root, { write: row.change });
      return [row.name, scopeFor(base, root, [])];
    });
    expect(actual).toEqual(rows.map((row) => [row.name, row.expected]));
  }, 30000);

  it("main: wires testFiles into the Stryker command", () => {
    const stubs = mkdtempSync(path.join(tmpdir(), "mutate-stub-"));
    try {
      const log = path.join(stubs, "argv.log");
      const stub = path.join(stubs, "pnpm");
      writeFileSync(
        stub,
        '#!/bin/sh\nif [ "$1" = exec ] && [ "$2" = stryker ]; then printf \'%s\\n\' "$*" >> "$STUB_LOG"; exit 1; fi\nexit 0\n',
        { mode: 0o755 },
      );
      const env = { PATH: `${stubs}:${process.env.PATH}`, STUB_LOG: log };
      const root = repos.create({
        files: {
          "server/a.ts": "export const a = 1;\n",
          "server/a.test.ts": "// t\n",
        },
      });
      const base = commitChange(root, {
        write: {
          "server/a.ts": "export const a = 1 + 2;\n",
          "server/a.test.ts": "// t\n// more\n",
        },
      });

      const reporting = reporterArguments(root).join(" ");
      const summaryFile = path.join(
        root,
        ".scratch",
        "mutation",
        "summary.json",
      );
      runStubbedCli(["--base", base], root, env);
      const diffCommand = JSON.parse(readFileSync(summaryFile, "utf8")).command;
      const onDiffLog = readFileSync(log, "utf8").trim().split("\n");
      rmSync(log);
      runStubbedCli(["--mutate", "server/a.ts:1-1", "--base", base], root, env);
      const mutateCommand = JSON.parse(
        readFileSync(summaryFile, "utf8"),
      ).command;
      const mutatedLog = readFileSync(log, "utf8").trim().split("\n");

      expect({
        diffArgv: onDiffLog,
        diffCommand,
        mutateArgv: mutatedLog,
        mutateCommand,
      }).toEqual({
        diffArgv: [
          `exec stryker run --mutate server/a.ts:1-1 --testFiles server/a.test.ts ${reporting}`,
        ],
        diffCommand: `pnpm exec stryker run --mutate server/a.ts:1-1 --testFiles server/a.test.ts ${reporting}`,
        mutateArgv: [`exec stryker run --mutate server/a.ts:1-1 ${reporting}`],
        mutateCommand: `pnpm exec stryker run --mutate server/a.ts:1-1 ${reporting}`,
      });
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  }, 30000);

  it("main: a tsx file with a test reaches the Stryker command through the loaded index", () => {
    const stubs = mkdtempSync(path.join(tmpdir(), "mutate-stub-"));
    try {
      const log = path.join(stubs, "argv.log");
      writeFileSync(
        path.join(stubs, "pnpm"),
        '#!/bin/sh\nif [ "$1" = exec ] && [ "$2" = stryker ]; then printf \'%s\\n\' "$*" >> "$STUB_LOG"; exit 1; fi\nexit 0\n',
        { mode: 0o755 },
      );
      const env = { PATH: `${stubs}:${process.env.PATH}`, STUB_LOG: log };
      const root = repos.create({
        files: {
          "app/x/foo.tsx": "export const a = 1;\n",
          "app/x/foo.test.tsx": "// t\n",
        },
      });
      const base = commitChange(root, {
        write: {
          "app/x/foo.tsx": "export const a = 1 + 2;\n",
          "app/x/foo.test.tsx": "// t\n// more\n",
        },
      });

      runStubbedCli(["--base", base], root, env);

      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
        `exec stryker run --mutate app/x/foo.tsx:1-1 --testFiles app/x/foo.test.tsx ${reporterArguments(root).join(" ")}`,
      ]);
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  }, 30000);

  it("main: one budget covers coverage and Stryker", () => {
    const stubs = mkdtempSync(path.join(tmpdir(), "mutate-stub-"));
    try {
      const log = path.join(stubs, "argv.log");
      writeFileSync(
        path.join(stubs, "pnpm"),
        [
          "#!/bin/sh",
          'if [ "$1" = exec ] && [ "$2" = vitest ]; then',
          '  echo vitest >> "$STUB_LOG"',
          '  for a in "$@"; do case "$a" in --coverage.reportsDirectory=*) d="${a#*=}";; esac; done',
          '  mkdir -p "$d"',
          `  printf '{"%s/server/a.ts":{"statementMap":{"0":{"start":{"line":1},"end":{"line":1}}},"s":{"0":1}}}' "$(pwd -P)" > "$d/coverage-final.json"`,
          '  sleep "$STUB_C"; exit 0',
          "fi",
          'if [ "$1" = exec ] && [ "$2" = stryker ]; then echo stryker >> "$STUB_LOG"; sleep "$STUB_S"; exit 0; fi',
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const root = repos.create({
        files: {
          "server/a.ts": "export const a = 1 + 2;\n",
          "server/a.test.ts": "// t\n",
        },
      });
      const base = commitChange(root, {
        write: { "server/a.test.ts": "// t\n// more\n" },
      });
      const heavy = `export const total = ${Array.from({ length: 505 }, () => "a").join(" + ")};`;
      writeFileSync(path.join(root, "server/b.ts"), "// only a comment\n");
      writeFileSync(path.join(root, "f.ts"), `// comment\n${heavy}\n`);

      const onCoverage = ["--base", base];
      const unset = { status: "runner-failed", log: ["vitest", "stryker"] };
      const rows: Array<{
        name: string;
        args: string[];
        budget: string | undefined;
        c: number;
        s: number;
        status: string;
        log: string[];
        maxMs?: number;
        shape?: {
          scope: string[];
          dropped: string[];
          preferNotCovered: string[] | null;
        };
      }> = [
        {
          name: "stryker gets what is left",
          args: onCoverage,
          budget: "15000",
          c: 5,
          s: 60,
          status: "overrun",
          log: ["vitest", "stryker"],
          maxMs: 18500,
        },
        {
          name: "coverage gets the budget",
          args: onCoverage,
          budget: "1500",
          c: 10,
          s: 1,
          status: "overrun",
          log: ["vitest"],
          maxMs: 4500,
        },
        {
          name: "no time for coverage",
          args: onCoverage,
          budget: "1",
          c: 0,
          s: 0,
          status: "overrun",
          log: [],
          shape: { scope: [], dropped: [], preferNotCovered: null },
        },
        {
          name: "no time for stryker",
          args: ["--mutate", "server/a.ts:1-1"],
          budget: "1",
          c: 0,
          s: 0,
          status: "overrun",
          log: [],
          shape: {
            scope: ["server/a.ts:1-1"],
            dropped: [],
            preferNotCovered: [],
          },
        },
        {
          name: "unset",
          args: onCoverage,
          budget: undefined,
          c: 0,
          s: 0,
          ...unset,
        },
        { name: "abc", args: onCoverage, budget: "abc", c: 0, s: 0, ...unset },
        { name: "0", args: onCoverage, budget: "0", c: 0, s: 0, ...unset },
        { name: "-5", args: onCoverage, budget: "-5", c: 0, s: 0, ...unset },
        { name: "1.5", args: onCoverage, budget: "1.5", c: 0, s: 0, ...unset },
        { name: "1ms", args: onCoverage, budget: "1ms", c: 0, s: 0, ...unset },
        {
          name: "99999999999",
          args: onCoverage,
          budget: "99999999999",
          c: 0,
          s: 0,
          ...unset,
        },
        {
          name: "no-scope",
          args: ["--mutate", "server/b.ts:1-1"],
          budget: "1",
          c: 0,
          s: 0,
          status: "no-scope",
          log: [],
        },
        {
          name: "nothing-kept",
          args: ["--mutate", "f.ts:2-2"],
          budget: "1",
          c: 0,
          s: 0,
          status: "truncated",
          log: [],
        },
        {
          name: "565000",
          args: onCoverage,
          budget: "565000",
          c: 0,
          s: 0,
          ...unset,
        },
        {
          name: "570000 falls back",
          args: onCoverage,
          budget: "570000",
          c: 0,
          s: 0,
          ...unset,
        },
      ];

      const actual = rows.map((row) => {
        rmSync(log, { force: true });
        const started = Date.now();
        const result = runStubbedCli(row.args, root, {
          PATH: `${stubs}:${process.env.PATH}`,
          STUB_LOG: log,
          STUB_C: String(row.c),
          STUB_S: String(row.s),
          MUTATE_BUDGET_MS: row.budget,
        });
        const elapsed = Date.now() - started;
        const summary = JSON.parse(result.stdout);
        const skipped = row.shape !== undefined;
        return [
          row.name,
          result.status,
          summary.status,
          skipped
            ? [
                summary.command,
                summary.elapsedMs,
                summary.exitCode,
                summary.stderrTail,
              ]
            : null,
          skipped ? summary.scope : null,
          skipped ? summary.dropped : null,
          skipped ? summary.preferNotCovered : null,
          existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [],
          row.maxMs === undefined || elapsed < row.maxMs,
        ];
      });

      expect(actual).toEqual(
        rows.map((row) => [
          row.name,
          0,
          row.status,
          row.shape ? [null, null, null, null] : null,
          row.shape ? row.shape.scope : null,
          row.shape ? row.shape.dropped : null,
          row.shape ? row.shape.preferNotCovered : null,
          row.log,
          true,
        ]),
      );
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  }, 180000);
  it("main: a failed dry run's cause reaches summary.json, and only from Stryker", () => {
    const stubs = mkdtempSync(path.join(tmpdir(), "mutate-stub-"));
    try {
      writeFileSync(
        path.join(stubs, "pnpm"),
        [
          "#!/bin/sh",
          'if [ "$1" = exec ] && [ "$2" = stryker ]; then',
          '  case "$STUB_MODE" in',
          "    whole) printf 'One or more tests failed in the initial test run:\\n\\tsuite a test b\\n\\t\\texpected true to be false\\n'; exit 1;;",
          "    split) printf 'One or more tests failed in the '; sleep 0.2; printf 'initial test run:\\n\\tt1\\n\\t\\tm1\\n'; exit 1;;",
          "    long) printf 'One or more tests failed in the initial test run:\\n'; head -c 250000 /dev/zero | tr '\\000' x; printf '\\n'; exit 1;;",
          "    tailed) head -c 100000 /dev/zero | tr '\\000' x; printf '\\nOne or more tests failed in the initial test run:\\n\\tt1\\n\\t\\tm1\\n'; head -c 150000 /dev/zero | tr '\\000' x; printf '\\n'; exit 1;;",
          "    stderr) printf 'e1\\ne2\\n' >&2; exit 1;;",
          "    overrun) printf 'One or more tests failed in the initial test run:\\n\\tt1\\n\\t\\tm1\\n'; sleep 60; exit 1;;",
          "  esac",
          "fi",
          'if [ "$1" = exec ] && [ "$2" = vitest ]; then',
          "  printf 'One or more tests failed in the initial test run:\\n\\tt1\\n\\t\\tm1\\n'; exit 1",
          "fi",
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const root = repos.create({
        files: {
          "server/a.ts": "export const a = 1 + 2;\n",
          "server/a.test.ts": "// t\n",
        },
      });
      const base = commitChange(root, {
        write: { "server/a.test.ts": "// t\n// more\n" },
      });
      const onStryker = ["--mutate", "server/a.ts:1-1"];
      const cli = (args: string[], env: NodeJS.ProcessEnv) => {
        const result = runStubbedCli(args, root, {
          PATH: `${stubs}:${process.env.PATH}`,
          ...env,
        });
        return { summary: JSON.parse(result.stdout), stderr: result.stderr };
      };

      const whole = cli(onStryker, { STUB_MODE: "whole" });
      const split = cli(onStryker, { STUB_MODE: "split" });
      const long = cli(onStryker, { STUB_MODE: "long" });
      const tailed = cli(onStryker, { STUB_MODE: "tailed" });
      const stderr = cli(onStryker, { STUB_MODE: "stderr" });
      const coverage = cli(["--base", base], {});
      const overrun = cli(onStryker, {
        STUB_MODE: "overrun",
        MUTATE_BUDGET_MS: "15000",
      });

      expect({
        whole: [whole.summary.status, whole.summary.dryRunFailure],
        forwarded: whole.stderr.includes(
          "One or more tests failed in the initial test run:",
        ),
        split: [split.summary.status, split.summary.dryRunFailure],
        long: [long.summary.status, long.summary.dryRunFailure],
        tailed: [tailed.summary.status, tailed.summary.dryRunFailure],
        stderrTail: [stderr.summary.status, stderr.summary.stderrTail],
        coverage: [
          coverage.summary.status,
          coverage.summary.command?.includes("vitest"),
          coverage.summary.dryRunFailure,
        ],
        overrun: [
          overrun.summary.status,
          overrun.summary.command !== null,
          overrun.summary.dryRunFailure,
        ],
      }).toEqual({
        whole: [
          "runner-failed",
          {
            kind: "failed-tests",
            detail: "suite a test b: expected true to be false",
          },
        ],
        forwarded: true,
        split: ["runner-failed", { kind: "failed-tests", detail: "t1: m1" }],
        long: ["runner-failed", null],
        tailed: ["runner-failed", { kind: "failed-tests", detail: "t1: m1" }],
        stderrTail: ["runner-failed", "e1\ne2"],
        coverage: ["runner-failed", true, null],
        overrun: ["overrun", true, null],
      });
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  }, 90000);
  it("main: a child that ignores SIGTERM is killed after the grace period", () => {
    const stubs = mkdtempSync(path.join(tmpdir(), "mutate-stub-"));
    try {
      writeFileSync(
        path.join(stubs, "pnpm"),
        [
          "#!/bin/sh",
          'if [ "$1" = exec ] && [ "$2" = stryker ]; then',
          '  case "$STUB_MODE" in',
          "    ignore) trap '' TERM; sleep 45; exit 1;;",
          "    honour) sleep 45; exit 1;;",
          "  esac",
          "fi",
          "exit 0",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const root = repos.create({
        files: {
          "server/a.ts": "export const a = 1 + 2;\n",
          "server/a.test.ts": "// t\n",
        },
      });
      commitChange(root, { write: { "server/a.test.ts": "// t\n// more\n" } });
      const onStryker = ["--mutate", "server/a.ts:1-1"];
      const timed = (mode: string) => {
        const started = Date.now();
        const result = runStubbedCli(onStryker, root, {
          PATH: `${stubs}:${process.env.PATH}`,
          STUB_MODE: mode,
          MUTATE_BUDGET_MS: "8000",
        });
        return {
          status: JSON.parse(result.stdout).status,
          elapsed: Date.now() - started,
        };
      };

      const ignore = timed("ignore");
      const honour = timed("honour");

      expect([ignore.status, honour.status]).toEqual(["overrun", "overrun"]);
      expect(ignore.elapsed).toBeLessThan(30000);
      expect(ignore.elapsed - honour.elapsed).toBeGreaterThanOrEqual(3000);
    } finally {
      rmSync(stubs, { recursive: true, force: true });
    }
  }, 120000);
});

function withoutGitVariables(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
    delete env[name];
  return env;
}

const reporterArguments = (cwd: string): string[] => [
  "--appendPlugins",
  path.relative(cwd, path.resolve("scripts/mutation-results-reporter.mjs")),
  "--reporters",
  "clear-text,mutation-results",
];

function runStubbedCli(
  args: string[],
  cwd: string,
  envOverride: NodeJS.ProcessEnv,
) {
  const script = fileURLToPath(new URL("./mutate-diff.ts", import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.MUTATE_BUDGET_MS;
  Object.assign(env, envOverride);
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
    delete env[name];
  return spawnSync(path.resolve("node_modules/.bin/tsx"), [script, ...args], {
    cwd,
    encoding: "utf8",
    env,
  });
}

describe("inMutationScope", () => {
  const foo = "app/components/x/foo.tsx";
  const entry = (testPath: string, text = "// nothing"): TestIndex => [
    { path: testPath, text },
  ];

  it("inMutationScope: each table row", () => {
    const rows: Array<[string, string, TestIndex, boolean]> = [
      ["1", "app/i18n/en-US.ts", [], false],
      ["2 server", "server/a.ts", [], true],
      ["2 route", "app/routes/bar.ts", [], true],
      ["3", foo, entry("app/components/x/foo.test.tsx"), true],
      ["4", foo, entry("app/components/x/foo.test.ts"), true],
      ["5", foo, entry("app/components/x/foo.spec.tsx"), true],
      [
        "6",
        foo,
        entry("app/a.test.tsx", 'import { Foo } from "./components/x/foo";'),
        true,
      ],
      [
        "7",
        foo,
        entry("server/b.test.ts", 'vi.mock("@/components/x/foo.js")'),
        true,
      ],
      ["11", foo, entry("app/a.test.tsx", "from './x/foo'"), true],
      ["12", foo, entry("app/a.test.tsx", '"./foo/index"'), true],
      [
        "13",
        "app/components/x/a+b.tsx",
        entry("app/a.test.tsx", '"./aab"'),
        false,
      ],
      [
        "14",
        "app/components/x/a+b.tsx",
        entry("app/a.test.tsx", '"./x/a+b"'),
        true,
      ],
      ["9", foo, entry("app/components/y/foo.test.tsx"), false],
      ["10", foo, [], false],
    ];
    expect(
      rows.map(([name, file, index]) => [name, inMutationScope(file, index)]),
    ).toEqual(rows.map(([name, , , expected]) => [name, expected]));
  });

  it("inMutationScope: a quote before the name is a reference", () => {
    const texts = ['vi.mock("foo")', "from 'foo'"];
    expect(
      texts.map((text) => inMutationScope(foo, entry("app/a.test.tsx", text))),
    ).toEqual([true, true]);
  });

  it("inMutationScope: the i18n rule wins over a sibling test (1b)", () => {
    expect(
      inMutationScope("app/i18n/picker.tsx", entry("app/i18n/picker.test.tsx")),
    ).toBe(false);
  });

  it("inMutationScope: a text that only contains the name is not a reference (8a-8c)", () => {
    const texts = ["const foobar = 1;", "barfoo.x", "obj.foo.y", '"./foobar"'];
    expect(
      texts.map((text) => inMutationScope(foo, entry("app/a.test.tsx", text))),
    ).toEqual([false, false, false, false]);
  });

  it("inMutationScope: a sibling matches the whole base name, not a prefix (10b)", () => {
    expect(
      inMutationScope(foo, entry("app/components/x/foo-bar.test.tsx")),
    ).toBe(false);
  });

  it("rangesFromDiff: drops out-of-scope files", () => {
    const diff = [
      diffOf("app/i18n/en-US.ts", ["@@ -1,0 +1,2 @@"]),
      diffOf("app/components/x/bare.tsx", ["@@ -1,0 +1,2 @@"]),
      diffOf("server/a.ts", ["@@ -1,0 +1,2 @@"]),
    ].join("\n");
    expect(rangesFromDiff(diff, [])).toEqual(["server/a.ts:1-2"]);
  });

  it("rangesFromCoverage: drops out-of-scope files", () => {
    const hit = {
      statementMap: { "0": { start: { line: 1 }, end: { line: 1 } } },
      s: { "0": 1 },
    };
    const root = "/work/grill-room";
    const coverage = {
      [`${root}/app/i18n/en-US.ts`]: hit,
      [`${root}/app/components/x/bare.tsx`]: hit,
      [`${root}/server/a.ts`]: hit,
    };
    expect(rangesFromCoverage(coverage, root, [])).toEqual(["server/a.ts:1-1"]);
  });
});

describe("loadTestIndex", () => {
  const repos = useTempGitRepos();

  it("loadTestIndex: each table row", () => {
    const paths = (index: TestIndex) => index.map((entry) => entry.path).sort();

    const l1 = repos.create({
      files: {
        "a.test.ts": "// a\n",
        "b.spec.tsx": "// b\n",
        "src/c.ts": "// c\n",
      },
    });
    const l2 = repos.create({ files: { "e2e/x.test.ts": "// x\n" } });
    writeFileSync(path.join(l2, "d.test.ts"), "// d\n");
    const l3 = repos.create({ files: { "f.test.ts": "// f\n" } });
    rmSync(path.join(l3, "f.test.ts"));
    const l4 = repos.create({ files: { "grill-room/a.test.ts": "// a\n" } });
    const other = repos.create({ files: { "z.test.ts": "// z\n" } });

    const otherGit = {
      GIT_DIR: path.join(other, ".git"),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: path.join(other, ".git", "index"),
    };
    const previous = Object.fromEntries(
      Object.keys(otherGit).map((name) => [name, process.env[name]]),
    );
    Object.assign(process.env, otherGit);
    let l5: TestIndex;
    let l5Subfolder: TestIndex;
    try {
      l5 = loadTestIndex(l1);
      l5Subfolder = loadTestIndex(path.join(l4, "grill-room"));
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const longName = `${"d".repeat(120)}/${"e".repeat(120)}/${"f".repeat(60)}.test.ts`;
    const l6 = repos.create({ files: { [longName]: "// long\n" } });

    expect({
      L1: paths(loadTestIndex(l1)),
      L2: paths(loadTestIndex(l2)),
      L3: paths(loadTestIndex(l3)),
      L4: paths(loadTestIndex(path.join(l4, "grill-room"))),
      L5: paths(l5),
      L5Subfolder: paths(l5Subfolder),
      L6: paths(loadTestIndex(l6)),
      text: loadTestIndex(l1).find((entry) => entry.path === "a.test.ts")?.text,
    }).toEqual({
      L1: ["a.test.ts", "b.spec.tsx"],
      L2: [],
      L3: [],
      L4: ["a.test.ts"],
      L5: ["a.test.ts", "b.spec.tsx"],
      L5Subfolder: ["a.test.ts"],
      L6: [longName],
      text: "// a\n",
    });
  }, 30000);
});

describe("loadTestIndex: git and the file system", () => {
  const repos = useTempGitRepos();

  it("loadTestIndex: a tracked symlink to a non-regular file is skipped (L7)", () => {
    const root = repos.create({ files: { "a.test.ts": "// a\n" } });
    symlinkSync("/dev/null", path.join(root, "n.test.ts"));
    execFileSync("git", ["add", "."], { cwd: root });

    expect(loadTestIndex(root).map((entry) => entry.path)).toEqual([
      "a.test.ts",
    ]);
  }, 30000);

  it("loadTestIndex: git runs with the rest of the parent environment, PATH included (L8)", () => {
    const root = repos.create({ files: { "a.test.ts": "// a\n" } });
    writeFileSync(path.join(root, "xyes.test.ts"), "// x\n");
    const stubs = mkdtempSync(path.join(tmpdir(), "mutate-git-stub-"));
    writeFileSync(
      path.join(stubs, "git"),
      '#!/bin/sh\nprintf "x%s.test.ts\\0" "$PROBE_MARKER"\n',
      { mode: 0o755 },
    );
    const previous = {
      PATH: process.env.PATH,
      PROBE_MARKER: process.env.PROBE_MARKER,
    };
    process.env.PATH = `${stubs}:${previous.PATH}`;
    process.env.PROBE_MARKER = "yes";
    try {
      expect(loadTestIndex(root).map((entry) => entry.path)).toEqual([
        "xyes.test.ts",
      ]);
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(stubs, { recursive: true, force: true });
    }
  }, 30000);
});

describe("mutation gate settings", () => {
  it("stryker config ignores static mutants", async () => {
    const specifier = pathToFileURL(
      repoPath("grill-room/stryker.config.mjs"),
    ).href;
    const config = (await import(specifier)) as {
      default: { ignoreStatic?: boolean };
    };
    expect(config.default.ignoreStatic).toBe(true);
  });

  it("CAP is 500", () => {
    expect(CAP).toBe(500);
  });

  it("RUN_BUDGET_MS is 565000", () => {
    expect(RUN_BUDGET_MS).toBe(565000);
  });

  it("KILL_GRACE_MS is 5000 and the run with its grace fits in 570000 ms", () => {
    expect(KILL_GRACE_MS).toBe(5000);
    expect(RUN_BUDGET_MS + KILL_GRACE_MS).toBe(570000);
  });

  it("strykerArgs: with and without test files", () => {
    expect({
      without: strykerArgs(["a.ts:1-2", "b.ts:3-4"], [], path.resolve(".")),
      with: strykerArgs(
        ["a.ts:1-2"],
        ["a.test.ts", "b.test.ts"],
        path.resolve("scripts"),
      ),
    }).toEqual({
      without: [
        "pnpm",
        "exec",
        "stryker",
        "run",
        "--mutate",
        "a.ts:1-2,b.ts:3-4",
        "--appendPlugins",
        "./scripts/mutation-results-reporter.mjs",
        "--reporters",
        "clear-text,mutation-results",
      ],
      with: [
        "pnpm",
        "exec",
        "stryker",
        "run",
        "--mutate",
        "a.ts:1-2",
        "--testFiles",
        "a.test.ts,b.test.ts",
        "--appendPlugins",
        "./mutation-results-reporter.mjs",
        "--reporters",
        "clear-text,mutation-results",
      ],
    });
  });
});

describe("isEntryPoint", () => {
  it("isEntryPoint: both rows", () => {
    const own = fileURLToPath(new URL("./mutate-diff.ts", import.meta.url));
    const vitest = path.resolve("node_modules/vitest/vitest.mjs");
    const moduleUrl = new URL("./mutate-diff.ts", import.meta.url).href;
    expect([
      isEntryPoint(moduleUrl, own),
      isEntryPoint(moduleUrl, vitest),
    ]).toEqual([true, false]);
  });
});

const lineList = (rows: string[]): LineCount[] =>
  rows.map((row) => {
    const [place, count] = row.split("x");
    const [file, line] = place.split(":");
    return { file, line: Number(line), count: Number(count) };
  });

describe("preferred ranges", () => {
  it("planStrykerRun: prefer ranks ahead of the cap", () => {
    const cases: Array<[string, string[], string[], object]> = [
      [
        "no prefer",
        ["a.ts:1x60", "a.ts:2x40", "z.ts:10x5"],
        [],
        { kept: ["a.ts:1-2"], dropped: ["z.ts:10-10"], startable: true },
      ],
      [
        "target after an unrelated file",
        ["a.ts:1x60", "a.ts:2x40", "z.ts:10x5"],
        ["z.ts:10-10"],
        {
          kept: ["a.ts:1-1", "z.ts:10-10"],
          dropped: ["a.ts:2-2"],
          startable: true,
        },
      ],
      [
        "target deeper in the same file",
        ["b.ts:201x60", "b.ts:202x40", "b.ts:601x5", "b.ts:602x5"],
        ["b.ts:601-602"],
        {
          kept: ["b.ts:201-201", "b.ts:601-602"],
          dropped: ["b.ts:202-202"],
          startable: true,
        },
      ],
      [
        "same lines without prefer",
        ["b.ts:201x60", "b.ts:202x40", "b.ts:601x5", "b.ts:602x5"],
        [],
        { kept: ["b.ts:201-202"], dropped: ["b.ts:601-602"], startable: true },
      ],
      [
        "list order differs from scope order",
        ["a.ts:1x50", "c.ts:1x50", "m.ts:1x30"],
        ["m.ts:1-1", "a.ts:1-1", "c.ts:1-1"],
        {
          kept: ["a.ts:1-1", "c.ts:1-1"],
          dropped: ["m.ts:1-1"],
          startable: true,
        },
      ],
      [
        "partly covered range",
        ["a.ts:1x60", "z.ts:10x30", "z.ts:11x30", "z.ts:12x30"],
        ["z.ts:8-11"],
        {
          kept: ["z.ts:10-11"],
          dropped: ["a.ts:1-1", "z.ts:12-12"],
          startable: true,
        },
      ],
      [
        "preferred ranges with no scope line",
        ["a.ts:1x60", "a.ts:2x40", "z.ts:10x5"],
        ["y.ts:1-5", "z.ts:50-60"],
        { kept: ["a.ts:1-2"], dropped: ["z.ts:10-10"], startable: true },
      ],
      [
        "two preferred ranges, only the second holds a scope line",
        ["a.ts:1x60", "a.ts:2x40", "z.ts:10x5"],
        ["y.ts:1-5", "z.ts:10-10"],
        {
          kept: ["a.ts:1-1", "z.ts:10-10"],
          dropped: ["a.ts:2-2"],
          startable: true,
        },
      ],
      [
        "preferred lines are not counted twice against the cap",
        ["a.ts:1x20", "z.ts:10x60", "z.ts:11x20"],
        ["z.ts:10-10"],
        { kept: ["a.ts:1-1", "z.ts:10-11"], dropped: [], startable: true },
      ],
      [
        "preferred line that does not fit",
        ["f.ts:1x0", "f.ts:2x105"],
        ["f.ts:2-2"],
        { kept: [], dropped: ["f.ts:1-2"], startable: false },
      ],
    ];
    expect(
      cases.map(([name, rows, prefer]) => [
        name,
        planStrykerRun(lineList(rows), 100, prefer),
      ]),
    ).toEqual(cases.map(([name, , , expected]) => [name, expected]));
  });

  it("uncoveredPreferred: each table row", () => {
    const cases: Array<[string, string[], string[], string[]]> = [
      [
        "partly, fully and not covered",
        ["z.ts:10x5", "z.ts:11x5"],
        ["z.ts:8-11", "y.ts:1-5", "z.ts:50-60", "z.ts:11-11"],
        ["y.ts:1-5", "z.ts:50-60"],
      ],
      [
        "a zero-mutant line is still a scope line",
        ["f.ts:1x0"],
        ["f.ts:1-1"],
        [],
      ],
      ["empty scope", [], ["g.ts:5-9"], ["g.ts:5-9"]],
      ["nothing preferred", ["z.ts:10x5"], [], []],
    ];
    expect(
      cases.map(([name, rows, prefer]) => [
        name,
        uncoveredPreferred(lineList(rows), prefer),
      ]),
    ).toEqual(cases.map(([name, , , expected]) => [name, expected]));
  });

  it("preferNotCoveredFor: each table row", () => {
    const cases: Array<[string, string[] | null, string[], string[] | null]> = [
      ["unknown scope with prefer", null, ["y.ts:1-5"], null],
      ["unknown scope without prefer", null, [], null],
      ["no prefer", ["z.ts:10x5"], [], []],
      [
        "one of two not covered",
        ["z.ts:10x5"],
        ["z.ts:10-10", "y.ts:1-5"],
        ["y.ts:1-5"],
      ],
      ["empty scope", [], ["g.ts:5-9"], ["g.ts:5-9"]],
    ];
    expect(
      cases.map(([name, rows, prefer]) => [
        name,
        preferNotCoveredFor(rows === null ? null : lineList(rows), prefer),
      ]),
    ).toEqual(cases.map(([name, , , expected]) => [name, expected]));
  });

  it("planStrykerRun: a preferred range deeper than the cap reaches survives it", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "mutate-prefer-"));
    try {
      const sum = (name: string) =>
        `export const ${name} = ${Array.from({ length: 70 }, () => "a").join(" + ")};`;
      writeFileSync(
        path.join(cwd, "a.ts"),
        `${sum("first")}\n${sum("second")}\n`,
      );
      writeFileSync(
        path.join(cwd, "z.ts"),
        "export function small(a: number) {\n  return a > 1;\n}\n",
      );
      const span = (start: number, end: number) => ({
        start: { line: start },
        end: { line: end },
      });
      const coverage: Parameters<typeof rangesFromCoverage>[0] = {
        [path.join(cwd, "a.ts")]: {
          statementMap: { "0": span(1, 1), "1": span(2, 2) },
          s: { "0": 1, "1": 1 },
        },
        [path.join(cwd, "z.ts")]: {
          statementMap: { "0": span(1, 3) },
          s: { "0": 1 },
        },
      };
      const ranges = rangesFromCoverage(coverage, cwd, []);
      expect(ranges).toEqual(["a.ts:1-2", "z.ts:1-3"]);

      const counted = await countMutantLines(ranges, cwd);
      const [first, second] = counted;
      expect(first.count).toBeLessThanOrEqual(100);
      expect(second.count).toBeLessThanOrEqual(100);
      expect(first.count + second.count).toBeGreaterThan(100);

      expect({
        without: planStrykerRun(counted, 100),
        with: planStrykerRun(counted, 100, ["z.ts:1-3"]),
      }).toEqual({
        without: {
          kept: ["a.ts:1-1"],
          dropped: ["a.ts:2-2", "z.ts:1-3"],
          startable: true,
        },
        with: {
          kept: ["a.ts:1-1", "z.ts:1-3"],
          dropped: ["a.ts:2-2"],
          startable: true,
        },
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("test:mutate CLI: --prefer", () => {
  const script = fileURLToPath(new URL("./mutate-diff.ts", import.meta.url));
  const tsx = path.resolve("node_modules/.bin/tsx");
  const usage =
    "\nUsage: pnpm test:mutate [--base <ref>] [--mutate <file:start-end>[,...]] [--prefer <file:start-end>[,...]]\n";
  const heavy = `export const total = ${Array.from({ length: 505 }, () => "a").join(" + ")};`;

  function runCli(
    files: Record<string, string>,
    args: string[],
    existingDirectory?: string,
  ) {
    const cwd =
      existingDirectory ?? mkdtempSync(path.join(tmpdir(), "mutate-cli-"));
    try {
      for (const [name, contents] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
        writeFileSync(path.join(cwd, name), contents);
      }
      const env: NodeJS.ProcessEnv = { ...process.env };
      for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
        delete env[name];
      const result = spawnSync(tsx, [script, ...args], {
        cwd,
        encoding: "utf8",
        env,
      });
      const summaryFile = path.join(
        cwd,
        ".scratch",
        "mutation",
        "summary.json",
      );
      const summary = existsSync(summaryFile)
        ? readFileSync(summaryFile, "utf8")
        : null;
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        summary,
      };
    } finally {
      if (existingDirectory === undefined)
        rmSync(cwd, { recursive: true, force: true });
    }
  }

  const truncated = (preferNotCovered: string[]) => ({
    status: "truncated",
    base: null,
    scope: ["f.ts:1-2"],
    dropped: ["f.ts:1-2"],
    command: null,
    elapsedMs: null,
    mutants: 0,
    score: null,
    survivors: [],
    notJudged: [],
    exitCode: null,
    stderrTail: null,
    preferNotCovered,
    dryRunFailure: null,
  });
  const files = { "f.ts": `// comment\n${heavy}\n` };

  it("test:mutate CLI: --prefer", () => {
    const first = runCli(files, [
      "--mutate",
      "f.ts:1-2",
      "--prefer",
      "f.ts:2-2",
    ]);
    const second = runCli(files, [
      "--mutate",
      "f.ts:1-2",
      "--prefer",
      "f.ts:2-2,g.ts:701-701",
    ]);
    const noScope = runCli({ "f.ts": "// only a comment\n" }, [
      "--mutate",
      "f.ts:1-1",
      "--prefer",
      "f.ts:1-1,g.ts:5-9",
    ]);
    const noPrefer = runCli(files, ["--mutate", "f.ts:1-2"]);
    const mixedPrefer = runCli({}, [
      "--mutate",
      "f.ts:1-2",
      "--prefer",
      "f.ts:2-2,bad",
    ]);
    const badPrefer = runCli({}, ["--prefer", "server/a.ts"]);
    const badBoth = runCli({}, ["--mutate", "x", "--prefer", "y"]);
    const emptyPrefer = runCli({}, ["--prefer", ""]);

    expect({
      first: [first.status, JSON.parse(first.stdout)],
      second: [second.status, JSON.parse(second.stdout)],
      noScope: [noScope.status, JSON.parse(noScope.stdout)],
      noPrefer: [noPrefer.status, JSON.parse(noPrefer.stdout)],
      mixedPrefer: [mixedPrefer.status, mixedPrefer.stdout, mixedPrefer.stderr],
      badPrefer: [badPrefer.status, badPrefer.stdout, badPrefer.stderr],
      badBoth: [badBoth.status, badBoth.stdout, badBoth.stderr],
      emptyPrefer: [emptyPrefer.status, emptyPrefer.stdout, emptyPrefer.stderr],
    }).toEqual({
      first: [0, truncated([])],
      second: [0, truncated(["g.ts:701-701"])],
      noScope: [
        0,
        {
          status: "no-scope",
          base: null,
          scope: ["f.ts:1-1"],
          dropped: [],
          command: null,
          elapsedMs: null,
          mutants: 0,
          score: null,
          survivors: [],
          notJudged: [],
          exitCode: null,
          stderrTail: null,
          preferNotCovered: ["g.ts:5-9"],
          dryRunFailure: null,
        },
      ],
      noPrefer: [0, { ...truncated([]), dropped: ["f.ts:2-2"] }],
      mixedPrefer: [
        1,
        "",
        `--prefer takes comma-separated file:start-end ranges.${usage}`,
      ],
      badPrefer: [
        1,
        "",
        `--prefer takes comma-separated file:start-end ranges.${usage}`,
      ],
      badBoth: [
        1,
        "",
        `--mutate takes comma-separated file:start-end ranges.${usage}`,
      ],
      emptyPrefer: [
        1,
        "",
        `--prefer takes comma-separated file:start-end ranges.${usage}`,
      ],
    });
  }, 80000);

  describe("test:mutate CLI: bad input", () => {
    const repos = useTempGitRepos();
    const stale = {
      ".scratch/mutation/summary.json": '{"status":"ok","stale":true}\n',
    };

    const runnerFailed = (base: string | null) => ({
      status: "runner-failed",
      base,
      scope: [],
      dropped: [],
      command: null,
      elapsedMs: null,
      mutants: null,
      score: null,
      survivors: null,
      notJudged: null,
      exitCode: null,
      preferNotCovered: null,
      dryRunFailure: null,
    });

    function failedSummary(result: ReturnType<typeof runCli>) {
      expect(result.stdout).not.toBe("");
      const { stderrTail, ...rest } = JSON.parse(result.stdout);
      return {
        exit: result.status,
        rest,
        stderrTail,
        file: JSON.parse(result.summary ?? "null"),
      };
    }

    it("nonexistent --mutate file", () => {
      for (const files of [{}, stale]) {
        const result = runCli(files, ["--mutate", "nope.ts:1-2"]);
        const { exit, rest, stderrTail, file } = failedSummary(result);
        expect(exit).toBe(1);
        expect(rest).toEqual(runnerFailed(null));
        expect(stderrTail).toMatch(
          /^ENOENT: no such file or directory, open '.*nope\.ts'$/,
        );
        expect(file).toEqual({ ...rest, stderrTail });
      }
    }, 30000);

    it("unknown --base", () => {
      for (const files of [{}, stale]) {
        const root = repos.create({
          files: { "f.ts": "export const a = 1;\n" },
        });
        const result = runCli(files, ["--base", "no-such-ref"], root);
        const { exit, rest, stderrTail, file } = failedSummary(result);
        expect(exit).toBe(1);
        expect(rest).toEqual(runnerFailed("no-such-ref"));
        expect(stderrTail).toMatch(/no-such-ref\.\.\.HEAD/);
        expect(file).toEqual({ ...rest, stderrTail });
      }
    }, 30000);

    it("a stale summary is deleted when the run emits nothing", () => {
      const badRange = runCli({ ...stale, "f.ts": "// only a comment\n" }, [
        "--mutate",
        "f.ts:1-1",
        "--prefer",
        "bad",
      ]);
      const bogus = runCli(stale, ["--bogus"]);
      expect({
        badRange: [
          badRange.status,
          badRange.stdout,
          badRange.stderr,
          badRange.summary,
        ],
        bogus: [bogus.status === 0, bogus.summary],
      }).toEqual({
        badRange: [
          1,
          "",
          `--prefer takes comma-separated file:start-end ranges.${usage}`,
          null,
        ],
        bogus: [false, null],
      });
    }, 30000);

    it("a valid run after a stale summary", () => {
      const result = runCli({ ...stale, "f.ts": "// only a comment\n" }, [
        "--mutate",
        "f.ts:1-1",
      ]);
      expect(result.status).toBe(0);
      const summary = JSON.parse(result.stdout);
      expect(summary).toEqual({
        status: "no-scope",
        base: null,
        scope: ["f.ts:1-1"],
        dropped: [],
        command: null,
        elapsedMs: null,
        mutants: 0,
        score: null,
        survivors: [],
        notJudged: [],
        exitCode: null,
        stderrTail: null,
        preferNotCovered: [],
        dryRunFailure: null,
      });
      expect(JSON.parse(result.summary ?? "null")).toEqual(summary);
    }, 30000);
  });
});

// The mutants of the fixtures below, written out by hand. Every `true` is one
// BooleanLiteral, and the function body is one BlockStatement.
const fixtureMutant = (
  file: string,
  [startLine, startColumn, endLine, endColumn]: [
    number,
    number,
    number,
    number,
  ],
  mutator = "BooleanLiteral",
  replacement = "false",
): Mutant => ({
  file,
  startLine,
  startColumn,
  endLine,
  endColumn,
  mutator,
  replacement,
});

const A = "server/a.ts";
const B = "server/b.ts";
const C = "server/c.ts";
const D = "server/d.ts";
const heavySum = Array.from({ length: 501 }, () => "a").join(" + ");

const FIXTURES: Record<string, string> = {
  [A]: [
    "export const one = true;",
    "export const two = true;",
    "export function block() {",
    "  return true;",
    "}",
    "export const last = true;",
    "",
  ].join("\n"),
  [B]: Array.from(
    { length: 10 },
    (_, i) => `export const b${String(i + 1).padStart(2, "0")} = true;\n`,
  ).join(""),
  // 500 mutants on one line: with any other mutant before it, over the cap.
  [C]: `export const one = true;\nexport const sum = ${heavySum};\n`,
  [D]: `export function f() {\n  return ${heavySum};\n}\n`,
};

const MUTANTS = {
  one: fixtureMutant(A, [1, 20, 1, 24]),
  two: fixtureMutant(A, [2, 20, 2, 24]),
  block: fixtureMutant(A, [3, 25, 5, 2], "BlockStatement", "{}"),
  inner: fixtureMutant(A, [4, 10, 4, 14]),
  last: fixtureMutant(A, [6, 21, 6, 25]),
  b1: fixtureMutant(B, [1, 20, 1, 24]),
  b2: fixtureMutant(B, [2, 20, 2, 24]),
  b3: fixtureMutant(B, [3, 20, 3, 24]),
  b4: fixtureMutant(B, [4, 20, 4, 24]),
  b5: fixtureMutant(B, [5, 20, 5, 24]),
  b6: fixtureMutant(B, [6, 20, 6, 24]),
  b7: fixtureMutant(B, [7, 20, 7, 24]),
  b8: fixtureMutant(B, [8, 20, 8, 24]),
  b9: fixtureMutant(B, [9, 20, 9, 24]),
  b10: fixtureMutant(B, [10, 20, 10, 24]),
  c1: fixtureMutant(C, [1, 20, 1, 24]),
  overTheCap: fixtureMutant(C, [2, 20, 2, 25], "ArithmeticOperator", "a - a"),
  d1: fixtureMutant(D, [1, 21, 3, 2], "BlockStatement", "{}"),
  unchangedLine: fixtureMutant(A, [90, 20, 90, 24]),
};
type Name = keyof typeof MUTANTS;

const SPANS: Partial<Record<Name, string>> = {
  one: "server/a.ts:1:19-1:23",
  two: "server/a.ts:2:19-2:23",
  block: "server/a.ts:3:24-5:1",
  inner: "server/a.ts:4:9-4:13",
  last: "server/a.ts:6:20-6:24",
  b2: "server/b.ts:2:19-2:23",
  b10: "server/b.ts:10:19-10:23",
  c1: "server/c.ts:1:19-1:23",
};

interface StubStep {
  // false is Stryker's "No tests were executed".
  tests?: boolean;
  coverage?: boolean;
  results?: Array<[Name, string, string?]>;
  exit?: number;
  stdout?: string;
  stderr?: string;
  sleepMs?: number;
}

interface Scenario {
  name: string;
  files?: string[];
  // Which tests the diff changes: a.ts's own, an unrelated one, or none.
  // "test-only" changes no source, and "mutate" passes --mutate.
  diff?: "own" | "other" | "none" | "test-only" | "mutate";
  prefer?: string;
  budgetMs?: number;
  steps: StubStep[];
  // Each command: the spans it names (or the raw --mutate value) and its tests.
  commands: Array<[Name[] | string, "changed" | "related"]>;
  status?: string;
  mutants: number | null;
  score: number | null;
  survivors?: Array<[Name, "Survived" | "NoCoverage", boolean]> | null;
  notJudged?: Array<[boolean, string, Name[]]>;
  // The command that the summary names, counted from 0.
  reported?: number;
  exitCode?: number | null;
  stderrTail?: string | null;
  dryRunFailure?: object | null;
  kept?: number;
}

const ALL: Name[] = ["one", "two", "block", "inner", "last"];
const killed = (...names: Name[]): StubStep => ({
  results: names.map((name) => [name, "Killed"]),
});
const changedTestOf = (diff: Scenario["diff"]) =>
  diff === "other" ? "server/x.test.ts" : "server/a.test.ts";

const FAILED_DRY_RUN =
  "One or more tests failed in the initial test run:\n\tt1\n\t\tm1\n";

const COMMAND_ROWS: Scenario[] = [
  {
    name: "source diff, claimed mutants and changed tests",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
      killed("one"),
      killed("block", "inner", "last"),
    ],
    commands: [
      [["one", "two"], "changed"],
      [["one"], "related"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 5,
    score: 100,
  },
  {
    name: "a changed test that is no file's own test is used too",
    diff: "other",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
      killed("one"),
      killed("block", "inner", "last"),
    ],
    commands: [
      [["one", "two"], "changed"],
      [["one"], "related"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 5,
    score: 100,
  },
  {
    name: "source diff, claimed mutants and no changed test",
    diff: "none",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
      killed("block", "inner", "last"),
    ],
    commands: [
      [["one", "two"], "related"],
      [["block", "inner", "last"], "related"],
    ],
    mutants: 5,
    score: 80,
    survivors: [["one", "Survived", true]],
  },
  {
    name: "source diff, no claimed mutant, its own test changed",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
    ],
    commands: [["server/a.ts:1-6", "changed"]],
    mutants: 2,
    score: 50,
    survivors: [["one", "Survived", false]],
    notJudged: [[false, "no result", ["block", "inner", "last"]]],
  },
  {
    name: "source diff, no claimed mutant, another test changed",
    diff: "other",
    steps: [killed(...ALL)],
    commands: [["server/a.ts:1-6", "related"]],
    mutants: 5,
    score: 100,
  },
  {
    name: "no claimed mutant, and a kept one that ends on a dropped line",
    files: [D],
    steps: [killed("d1")],
    commands: [["server/d.ts:1-1,server/d.ts:1:20-3:1", "related"]],
    status: "truncated",
    mutants: 1,
    score: 100,
    kept: 1,
  },
  {
    name: "test-only diff with claimed mutants",
    diff: "test-only",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Timeout"],
        ],
      },
      killed("block", "inner", "last"),
    ],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 5,
    score: 80,
    survivors: [["one", "Survived", true]],
  },
  {
    name: "test-only diff, nothing claimed",
    diff: "test-only",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
          ["block", "Killed"],
          ["inner", "Killed"],
          ["last", "Killed"],
        ],
      },
    ],
    commands: [["server/a.ts:1-6", "changed"]],
    mutants: 5,
    score: 80,
    survivors: [["one", "Survived", true]],
  },
  {
    name: "--mutate, also with --prefer",
    diff: "mutate",
    prefer: "server/a.ts:1-1",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Timeout"],
          ["block", "Killed"],
          ["inner", "Killed"],
          ["last", "Killed"],
        ],
      },
    ],
    commands: [["server/a.ts:1-6", "related"]],
    mutants: 5,
    score: 80,
    survivors: [["one", "Survived", true]],
  },
  {
    name: "nothing is doubtful",
    prefer: "server/a.ts:1-2",
    steps: [killed("one", "two"), killed("block", "inner", "last")],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 5,
    score: 100,
  },
  {
    name: "every kept mutant is claimed",
    prefer: "server/a.ts:1-6",
    steps: [
      {
        results: [["one", "Survived"], ...killed(...ALL.slice(1)).results!],
      },
      killed("one"),
    ],
    commands: [
      [ALL, "changed"],
      [["one"], "related"],
    ],
    mutants: 5,
    score: 100,
  },
  {
    name: "no unclaimed mutant is left",
    prefer: "server/a.ts:1-3,server/a.ts:6-6",
    steps: [killed(...ALL)],
    commands: [[["one", "two", "block", "last"], "changed"]],
    mutants: 5,
    score: 100,
  },
  {
    name: "command 1 fails",
    prefer: "server/a.ts:1-2",
    steps: [{ results: [["one", "Survived"]], exit: 1, stderr: "boom\n" }],
    commands: [[["one", "two"], "changed"]],
    status: "partial",
    mutants: 1,
    score: 0,
    survivors: [["one", "Survived", false]],
    notJudged: [
      [true, "no result", ["two"]],
      [false, "no result", ["block", "inner", "last"]],
    ],
    exitCode: 1,
    stderrTail: "boom",
  },
  {
    name: "command 1 is stopped",
    prefer: "server/a.ts:1-2",
    budgetMs: 8000,
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Timeout", "slow"],
        ],
        sleepMs: 60000,
      },
    ],
    commands: [[["one", "two"], "changed"]],
    status: "partial",
    mutants: 1,
    score: 0,
    survivors: [["one", "Survived", false]],
    notJudged: [
      [true, "timed out, not repeated", ["two"]],
      [false, "no result", ["block", "inner", "last"]],
    ],
    exitCode: null,
    stderrTail: "",
  },
  {
    name: "command 2 fails",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
      { exit: 1, stdout: FAILED_DRY_RUN },
    ],
    commands: [
      [["one", "two"], "changed"],
      [["one"], "related"],
    ],
    status: "partial",
    mutants: 2,
    score: 50,
    survivors: [["one", "Survived", false]],
    notJudged: [[false, "no result", ["block", "inner", "last"]]],
    reported: 1,
    exitCode: 1,
    stderrTail: "",
    dryRunFailure: { kind: "failed-tests", detail: "t1: m1" },
  },
];

const RESULT_ROWS: Scenario[] = [
  {
    name: "command 2 replaces Survived, NoCoverage and Ignored",
    prefer: "server/a.ts:1-2,server/a.ts:6-6",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "NoCoverage"],
          ["last", "Ignored"],
        ],
      },
      {
        results: [
          ["one", "Killed"],
          ["two", "Survived"],
          ["last", "NoCoverage"],
        ],
      },
      {
        results: [
          ["block", "Killed"],
          ["inner", "Survived"],
        ],
      },
    ],
    commands: [
      [["one", "two", "last"], "changed"],
      [["one", "two", "last"], "related"],
      [["block", "inner"], "changed"],
    ],
    mutants: 5,
    score: 40,
    survivors: [
      ["two", "Survived", true],
      ["inner", "Survived", false],
      ["last", "NoCoverage", true],
    ],
  },
  {
    name: "a Timeout is final at the hit limit, and doubtful otherwise",
    prefer: "server/a.ts:1-3",
    steps: [
      {
        results: [
          ["one", "Timeout", "Hit limit reached (501/500)"],
          ["two", "Timeout"],
          ["block", "Timeout", "slow"],
          ["inner", "Timeout"],
        ],
      },
      {
        results: [
          ["two", "Survived"],
          ["block", "Timeout"],
        ],
      },
      { results: [["last", "Timeout"]] },
    ],
    commands: [
      [["one", "two", "block"], "changed"],
      [["two", "block"], "related"],
      [["last"], "changed"],
    ],
    mutants: 5,
    score: 80,
    survivors: [["two", "Survived", true]],
  },
  {
    name: "a Timeout in command 2 is a kill after a Survived",
    prefer: "server/a.ts:1-6",
    steps: [
      { results: [["one", "Survived"], ...killed(...ALL.slice(1)).results!] },
      { results: [["one", "Timeout", "slow"]] },
    ],
    commands: [
      [ALL, "changed"],
      [["one"], "related"],
    ],
    mutants: 5,
    score: 100,
  },
  {
    name: "a Timeout is a kill in a run without a command 2",
    diff: "none",
    prefer: "server/a.ts:1-6",
    steps: [
      { results: [["one", "Timeout"], ...killed(...ALL.slice(1)).results!] },
    ],
    commands: [[ALL, "related"]],
    mutants: 5,
    score: 100,
  },
  {
    name: "an unclaimed mutant inside a claimed span keeps command 1's result",
    prefer: "server/a.ts:3-3",
    steps: [
      {
        results: [
          ["block", "Survived"],
          ["inner", "Survived"],
        ],
      },
      {
        results: [
          ["block", "Killed"],
          ["inner", "Killed"],
        ],
      },
      {
        results: [
          ["inner", "Killed"],
          ...killed("one", "two", "last").results!,
        ],
      },
    ],
    commands: [
      [["block"], "changed"],
      [["block"], "related"],
      [["one", "two", "last"], "changed"],
    ],
    mutants: 5,
    score: 80,
    survivors: [["inner", "Survived", false]],
  },
  {
    name: "results for mutants that are not kept are discarded",
    files: [C],
    prefer: "server/c.ts:1-1",
    steps: [
      {
        results: [
          ["c1", "Survived"],
          ["overTheCap", "Survived"],
          ["unchangedLine", "Survived"],
        ],
      },
      {
        results: [
          ["c1", "Killed"],
          ["overTheCap", "Survived"],
        ],
      },
    ],
    commands: [
      [["c1"], "changed"],
      [["c1"], "related"],
    ],
    status: "truncated",
    mutants: 1,
    score: 100,
    kept: 1,
  },
  {
    name: "command 3's result for a claimed mutant is discarded",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
      killed("one"),
      {
        results: [
          ["one", "Survived"],
          ["two", "Survived"],
          ...killed("block", "inner", "last").results!,
        ],
      },
    ],
    commands: [
      [["one", "two"], "changed"],
      [["one"], "related"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 5,
    score: 100,
  },
  {
    name: "an unclaimed mutant that contains a claimed one is left out",
    prefer: "server/a.ts:4-4",
    steps: [killed("inner"), killed("one", "two", "last", "block")],
    commands: [
      [["inner"], "changed"],
      [["one", "two", "last"], "changed"],
    ],
    mutants: 4,
    score: 100,
    notJudged: [[false, "contains claimed mutants", ["block"]]],
  },
  {
    name: "command 1 finds no changed test and repeats with the related ones",
    prefer: "server/a.ts:1-2,server/a.ts:6-6",
    steps: [
      { tests: false },
      {
        results: [
          ["one", "Survived"],
          ["two", "Timeout", "slow"],
          ["last", "Ignored"],
        ],
      },
      killed("block", "inner"),
    ],
    commands: [
      [["one", "two", "last"], "changed"],
      [["one", "two", "last"], "related"],
      [["block", "inner"], "changed"],
    ],
    mutants: 4,
    score: 75,
    survivors: [["one", "Survived", true]],
    notJudged: [[true, "static", ["last"]]],
    reported: 1,
  },
  {
    name: "command 1 finds no related test either, next to tested changes",
    prefer: "server/a.ts:3-3",
    steps: [{ tests: false }, { tests: false }, killed("one", "two", "last")],
    commands: [
      [["block"], "changed"],
      [["block"], "related"],
      [["one", "two", "last"], "changed"],
    ],
    mutants: 5,
    score: 60,
    survivors: [
      ["block", "NoCoverage", true],
      ["inner", "NoCoverage", true],
    ],
    reported: 1,
    exitCode: 1,
  },
  {
    name: "neither command 1 nor command 3 finds a test",
    diff: "none",
    prefer: "server/a.ts:1-2",
    steps: [{ tests: false }, { tests: false }],
    commands: [
      [["one", "two"], "related"],
      [["block", "inner", "last"], "related"],
    ],
    mutants: 2,
    score: 0,
    survivors: [
      ["one", "NoCoverage", true],
      ["two", "NoCoverage", true],
    ],
    notJudged: [
      [false, "no loaded test imports it", ["block", "inner", "last"]],
    ],
    exitCode: 1,
  },
  {
    name: "command 1 finds no test and every mutant is claimed",
    diff: "none",
    prefer: "server/a.ts:1-6",
    steps: [{ tests: false }],
    commands: [[ALL, "related"]],
    mutants: 5,
    score: 0,
    survivors: ALL.map((name) => [name, "NoCoverage", true]),
    exitCode: 1,
  },
  {
    name: "--mutate finds no test",
    diff: "mutate",
    steps: [{ tests: false }],
    commands: [["server/a.ts:1-6", "related"]],
    status: "runner-failed",
    mutants: null,
    score: null,
    survivors: null,
    notJudged: [[false, "no result", ALL]],
    exitCode: 1,
    stderrTail: "",
  },
  {
    name: "a run with no claimed mutant finds no test",
    steps: [{ tests: false }],
    commands: [["server/a.ts:1-6", "changed"]],
    status: "runner-failed",
    mutants: null,
    score: null,
    survivors: null,
    notJudged: [[false, "no result", ALL]],
    exitCode: 1,
    stderrTail: "",
  },
  {
    name: "command 2 finds no test",
    prefer: "server/a.ts:1-3",
    steps: [
      {
        results: [
          ["one", "NoCoverage"],
          ["two", "Ignored"],
          ["block", "Killed"],
          ["inner", "Killed"],
        ],
      },
      { tests: false },
      killed("last"),
    ],
    commands: [
      [["one", "two", "block"], "changed"],
      [["one", "two"], "related"],
      [["last"], "changed"],
    ],
    mutants: 4,
    score: 75,
    survivors: [["one", "NoCoverage", true]],
    notJudged: [[true, "static", ["two"]]],
  },
  {
    name: "command 3 finds no test",
    prefer: "server/a.ts:1-2",
    steps: [killed("one", "two"), { tests: false }],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 2,
    score: 100,
    notJudged: [
      [false, "no loaded test imports it", ["block", "inner", "last"]],
    ],
  },
  {
    name: "no coverage data: Survived is no verdict, a kill stands",
    diff: "none",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        coverage: false,
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
        ],
      },
      {
        coverage: false,
        results: [
          ["block", "Survived"],
          ["inner", "Timeout"],
          ["last", "Killed"],
        ],
      },
    ],
    commands: [
      [["one", "two"], "related"],
      [["block", "inner", "last"], "related"],
    ],
    mutants: 3,
    score: 100,
    notJudged: [
      [true, "no coverage data", ["one"]],
      [false, "no coverage data", ["block"]],
    ],
  },
  {
    name: "no coverage data in the single command",
    diff: "mutate",
    steps: [
      {
        coverage: false,
        results: ALL.map((name) => [name, "Survived"]),
      },
    ],
    commands: [["server/a.ts:1-6", "related"]],
    mutants: 0,
    score: null,
    notJudged: [[false, "no coverage data", ALL]],
  },
  {
    name: "no coverage data in command 2: command 1's NoCoverage stands",
    prefer: "server/a.ts:1-3",
    steps: [
      {
        results: [
          ["one", "NoCoverage"],
          ["two", "NoCoverage"],
          ["block", "Ignored"],
          ["inner", "Killed"],
        ],
      },
      {
        coverage: false,
        results: [
          ["one", "Survived"],
          ["two", "Killed"],
          ["block", "Survived"],
        ],
      },
      killed("last"),
    ],
    commands: [
      [["one", "two", "block"], "changed"],
      [["one", "two", "block"], "related"],
      [["last"], "changed"],
    ],
    mutants: 4,
    score: 75,
    survivors: [["one", "NoCoverage", true]],
    notJudged: [[true, "no coverage data", ["block"]]],
  },
  {
    name: "empty coverage is coverage data: NoCoverage stands",
    diff: "none",
    prefer: "server/a.ts:1-6",
    steps: [
      { coverage: true, results: ALL.map((name) => [name, "NoCoverage"]) },
    ],
    commands: [[ALL, "related"]],
    mutants: 5,
    score: 0,
    survivors: ALL.map((name) => [name, "NoCoverage", true]),
  },
];

const ENDING_ROWS: Scenario[] = [
  {
    name: "ok",
    prefer: "server/a.ts:1-6",
    steps: [killed(...ALL)],
    commands: [[ALL, "changed"]],
    mutants: 5,
    score: 100,
  },
  {
    name: "truncated",
    files: [C],
    prefer: "server/c.ts:1-1",
    steps: [killed("c1")],
    commands: [[["c1"], "changed"]],
    status: "truncated",
    mutants: 1,
    score: 100,
    kept: 1,
  },
  {
    name: "partial: command 3 is stopped, with nothing from it",
    prefer: "server/a.ts:1-2",
    budgetMs: 12000,
    steps: [killed("one", "two"), { results: [], sleepMs: 60000 }],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    status: "partial",
    mutants: 2,
    score: 100,
    notJudged: [[false, "no result", ["block", "inner", "last"]]],
    reported: 1,
    exitCode: null,
    stderrTail: "",
  },
  {
    name: "partial: command 3 fails its dry run",
    prefer: "server/a.ts:1-2",
    steps: [
      killed("one", "two"),
      { exit: 1, stdout: FAILED_DRY_RUN, stderr: "boom\n" },
    ],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    status: "partial",
    mutants: 2,
    score: 100,
    notJudged: [[false, "no result", ["block", "inner", "last"]]],
    reported: 1,
    exitCode: 1,
    stderrTail: "boom",
    dryRunFailure: { kind: "failed-tests", detail: "t1: m1" },
  },
  {
    name: "partial wins over truncated",
    files: [C],
    prefer: "server/c.ts:1-1",
    steps: [{ results: [["c1", "Killed"]], exit: 1 }],
    commands: [[["c1"], "changed"]],
    status: "partial",
    mutants: 1,
    score: 100,
    exitCode: 1,
    stderrTail: "",
    kept: 1,
  },
  {
    name: "overrun: stopped, and no mutant has a verdict",
    prefer: "server/a.ts:1-2",
    budgetMs: 8000,
    steps: [{ results: [["one", "Ignored"]], sleepMs: 60000 }],
    commands: [[["one", "two"], "changed"]],
    status: "overrun",
    mutants: null,
    score: null,
    survivors: null,
    notJudged: [
      [true, "ignored with only the changed tests", ["one"]],
      [true, "no result", ["two"]],
      [false, "no result", ["block", "inner", "last"]],
    ],
    exitCode: null,
  },
  {
    name: "runner-failed: failed, and no mutant has a verdict",
    prefer: "server/a.ts:4-4",
    steps: [{ exit: 1, stdout: FAILED_DRY_RUN, stderr: "boom\n" }],
    commands: [[["inner"], "changed"]],
    status: "runner-failed",
    mutants: null,
    score: null,
    survivors: null,
    notJudged: [
      [true, "no result", ["inner"]],
      [false, "no result", ["one", "two", "last"]],
      [false, "contains claimed mutants", ["block"]],
    ],
    exitCode: 1,
    stderrTail: "boom",
    dryRunFailure: { kind: "failed-tests", detail: "t1: m1" },
  },
];

const REASON_ROWS: Scenario[] = [
  {
    name: "static, when the related tests were loaded",
    prefer: "server/a.ts:1-6",
    steps: [
      { results: [["one", "Ignored"], ...killed(...ALL.slice(1)).results!] },
      { results: [["one", "Ignored"]] },
    ],
    commands: [
      [ALL, "changed"],
      [["one"], "related"],
    ],
    mutants: 4,
    score: 100,
    notJudged: [[true, "static", ["one"]]],
  },
  {
    name: "ignored with only the changed tests",
    prefer: "server/a.ts:1-2",
    steps: [
      killed("one", "two"),
      { results: [["last", "Ignored"], ...killed("block", "inner").results!] },
    ],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 4,
    score: 100,
    notJudged: [[false, "ignored with only the changed tests", ["last"]]],
  },
  {
    name: "what a stopped command 2 did not reach",
    prefer: "server/a.ts:1-6",
    budgetMs: 12000,
    steps: [
      {
        results: [
          ["one", "Timeout"],
          ["two", "Ignored"],
          ["block", "Survived"],
          ["inner", "NoCoverage"],
          ["last", "Timeout"],
        ],
      },
      { results: [["last", "Survived"]], sleepMs: 60000 },
    ],
    commands: [
      [ALL, "changed"],
      [ALL, "related"],
    ],
    status: "partial",
    mutants: 3,
    score: 0,
    survivors: [
      ["block", "Survived", false],
      ["inner", "NoCoverage", false],
      ["last", "Survived", true],
    ],
    notJudged: [
      [true, "ignored with only the changed tests", ["two"]],
      [true, "timed out, not repeated", ["one"]],
    ],
    reported: 1,
    exitCode: null,
    stderrTail: "",
  },
  {
    name: "error, which is not repeated",
    prefer: "server/a.ts:1-2",
    steps: [
      {
        results: [
          ["one", "RuntimeError"],
          ["two", "CompileError"],
        ],
      },
      killed("block", "inner", "last"),
    ],
    commands: [
      [["one", "two"], "changed"],
      [["block", "inner", "last"], "changed"],
    ],
    mutants: 3,
    score: 100,
    notJudged: [[true, "error", ["one", "two"]]],
  },
  {
    name: "claimed entries first, in the order of the reasons, lines as numbers",
    files: [A, B],
    diff: "none",
    prefer: "server/a.ts:1-6,server/b.ts:1-5",
    steps: [
      {
        coverage: false,
        results: [
          ["b5", "RuntimeError"],
          ["b4", "Survived"],
          ["b3", "Ignored"],
          ["b2", "Ignored"],
          ["last", "Ignored"],
          ["one", "Ignored"],
          ["two", "Killed"],
          ["block", "Killed"],
          ["inner", "Killed"],
        ],
      },
      {
        results: [
          ["b10", "NoCoverage"],
          ["b9", "Survived"],
          ["b8", "Ignored"],
          ["b7", "CompileError"],
        ],
      },
    ],
    commands: [
      [[...ALL, "b1", "b2", "b3", "b4", "b5"], "related"],
      [["b6", "b7", "b8", "b9", "b10"], "related"],
    ],
    mutants: 5,
    score: 60,
    survivors: [
      ["b9", "Survived", true],
      ["b10", "NoCoverage", true],
    ],
    notJudged: [
      [true, "static", ["one", "last", "b2", "b3"]],
      [true, "no result", ["b1"]],
      [true, "no coverage data", ["b4"]],
      [true, "error", ["b5"]],
      [false, "static", ["b8"]],
      [false, "no result", ["b6"]],
      [false, "error", ["b7"]],
    ],
    kept: 15,
  },
];

const BUDGET_ROW: Scenario = {
  name: "the second command sleeps past the budget",
  prefer: "server/a.ts:1-2",
  budgetMs: 12000,
  steps: [
    {
      results: [
        ["one", "Survived"],
        ["two", "Killed"],
      ],
      sleepMs: 6000,
    },
    { sleepMs: 60000 },
  ],
  commands: [],
  mutants: 2,
  score: 50,
};

const spanArgumentOf = (name: Name): string => {
  const { file, startLine } = MUTANTS[name];
  return SPANS[name] ?? `${file}:${startLine}:19-${startLine}:23`;
};
const rangeOf = (name: Name): string => {
  const { file, startLine, endLine } = MUTANTS[name];
  return `${file}:${startLine}-${endLine}`;
};
const filesOf = (row: Scenario): string[] => row.files ?? [A];
const scopeOf = (row: Scenario): string[] =>
  filesOf(row).map(
    (file) => `${file}:1-${FIXTURES[file].trimEnd().split("\n").length}`,
  );
const droppedOf = (row: Scenario): string[] =>
  filesOf(row)[0] === C
    ? ["server/c.ts:2-2"]
    : filesOf(row)[0] === D
      ? ["server/d.ts:2-3"]
      : [];

const expectedCommands = (row: Scenario): Array<[string, string[]]> =>
  row.commands.map(([mutate, tests]) => [
    typeof mutate === "string" ? mutate : mutate.map(spanArgumentOf).join(","),
    tests === "changed" ? [changedTestOf(row.diff)] : [],
  ]);

const expectedOutcome = (row: Scenario) => ({
  status: row.status ?? "ok",
  mutants: row.mutants,
  score: row.score,
  survivors:
    row.survivors === null
      ? null
      : (row.survivors ?? []).map(([name, status, confirmed]) => ({
          file: MUTANTS[name].file,
          line: MUTANTS[name].startLine,
          endLine: MUTANTS[name].endLine,
          mutator: MUTANTS[name].mutator,
          status,
          confirmed,
        })),
  notJudged: (row.notJudged ?? []).map(([claimed, reason, names]) => ({
    claimed,
    reason,
    count: names.length,
    spans: names.map(rangeOf),
  })),
  exitCode: row.exitCode === undefined ? 0 : row.exitCode,
  stderrTail: row.stderrTail ?? null,
  dryRunFailure: row.dryRunFailure ?? null,
});

const resultLines = (step: StubStep): string[] =>
  (step.results ?? []).map(([name, status, reason]) =>
    JSON.stringify({
      event: "mutant",
      ...MUTANTS[name],
      status,
      reason: reason ?? null,
    }),
  );

// What the real reporter and Stryker leave behind for one step.
const stubStep = (step: StubStep) => ({
  lines: [
    JSON.stringify({ event: "tests", found: step.tests !== false }),
    ...(step.tests === false || (step.exit && !step.results)
      ? []
      : [
          JSON.stringify({
            event: "plan",
            coverageData: step.coverage !== false,
          }),
          ...resultLines(step),
        ]),
  ],
  exit: step.exit ?? (step.tests === false ? 1 : 0),
  stdout: step.stdout ?? "",
  stderr: step.stderr ?? "",
  sleepMs: step.sleepMs ?? 0,
});

const STUB_PNPM = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[1] === "vitest") {
  const directory = args.find((arg) => arg.startsWith("--coverage.reportsDirectory=")).split("=")[1];
  const end = { line: 6 };
  const file = path.join(process.cwd(), "server/a.ts");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "coverage-final.json"),
    JSON.stringify({ [file]: { statementMap: { 0: { start: { line: 1 }, end } }, s: { 0: 1 } } }),
  );
  process.exit(0);
}
const calls = fs.existsSync(process.env.STUB_LOG)
  ? fs.readFileSync(process.env.STUB_LOG, "utf8").trim().split("\\n").length
  : 0;
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify(args) + "\\n");
const step = JSON.parse(fs.readFileSync(process.env.STUB_STEPS, "utf8"))[calls];
if (!step) process.exit(99);
fs.appendFileSync(process.env.MUTATION_RESULTS_FILE, step.lines.map((line) => line + "\\n").join(""));
fs.writeSync(1, step.stdout);
fs.writeSync(2, step.stderr);
setTimeout(() => process.exit(step.exit), step.sleepMs);
`;

describe("main: a run of several Stryker commands", () => {
  const repos = useTempGitRepos();

  interface StubbedRun {
    summary: any;
    log: string[][];
    root: string;
    base: string | null;
    wallMs: number;
  }

  function runScenarioCli(row: Scenario): Promise<StubbedRun> {
    const diff = row.diff ?? "own";
    const fixtures = Object.fromEntries(
      filesOf(row).map((file) => [file, FIXTURES[file]]),
    );
    const sourceStays = diff === "test-only" || diff === "mutate";
    const root = repos.create({
      files: {
        ...Object.fromEntries(
          Object.entries(fixtures).map(([file, text]) => [
            file,
            sourceStays ? text : "// old\n",
          ]),
        ),
        "server/a.test.ts": "// t\n",
        "server/x.test.ts": "// t\n",
      },
    });
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
        { cwd: root, encoding: "utf8", env: withoutGitVariables() },
      ).trim();
    const base = git("rev-parse", "HEAD");
    if (!sourceStays)
      for (const [file, text] of Object.entries(fixtures))
        writeFileSync(path.join(root, file), text);
    if (diff !== "none" && diff !== "mutate")
      writeFileSync(path.join(root, changedTestOf(diff)), "// t\n// more\n");
    git("add", "-A");
    git(
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "c",
      "--allow-empty",
    );

    const stubs = repos.plainFolder({
      "steps.json": JSON.stringify(row.steps.map(stubStep)),
    });
    writeFileSync(path.join(stubs, "pnpm"), STUB_PNPM, { mode: 0o755 });
    const args = [
      ...(diff === "mutate"
        ? ["--mutate", scopeOf(row).join(",")]
        : ["--base", base]),
      ...(row.prefer === undefined ? [] : ["--prefer", row.prefer]),
    ];
    const log = path.join(stubs, "argv.log");
    const env: NodeJS.ProcessEnv = {
      ...withoutGitVariables(),
      PATH: `${stubs}:${process.env.PATH}`,
      STUB_LOG: log,
      STUB_STEPS: path.join(stubs, "steps.json"),
    };
    delete env.MUTATE_BUDGET_MS;
    if (row.budgetMs !== undefined) env.MUTATE_BUDGET_MS = String(row.budgetMs);
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const child = spawn(
        path.resolve("node_modules/.bin/tsx"),
        [fileURLToPath(new URL("./mutate-diff.ts", import.meta.url)), ...args],
        { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (exitCode, signal) => {
        if (stdout === "") {
          reject(
            new Error(
              `${row.name}: no summary (exit ${exitCode}, signal ${signal})\n${stderr}`,
            ),
          );
          return;
        }
        resolve({
          summary: JSON.parse(stdout),
          log: existsSync(log)
            ? readFileSync(log, "utf8")
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line))
            : [],
          root,
          base: diff === "mutate" ? null : base,
          wallMs: Date.now() - started,
        });
      });
    });
  }

  // The first test to ask runs every row, several at a time, because the
  // stopped ones mostly sleep.
  const ran = new Map<Scenario, StubbedRun>();
  let allRan: Promise<unknown> | undefined;
  function runEveryRow(): Promise<unknown> {
    const waiting = [
      BUDGET_ROW,
      ...ENDING_ROWS,
      ...REASON_ROWS,
      ...COMMAND_ROWS,
      ...RESULT_ROWS,
    ];
    const worker = async () => {
      for (let row = waiting.shift(); row; row = waiting.shift())
        ran.set(row, await runScenarioCli(row));
    };
    return Promise.all(Array.from({ length: 6 }, worker));
  }
  async function runRows(rows: Scenario[]): Promise<StubbedRun[]> {
    allRan ??= runEveryRow();
    await allRan;
    return rows.map((row) => ran.get(row)!);
  }

  const argumentsOf = (row: Scenario, root: string): string[][] =>
    expectedCommands(row).map(([mutate, tests]) => [
      "exec",
      "stryker",
      "run",
      "--mutate",
      mutate,
      ...(tests.length > 0 ? ["--testFiles", tests.join(",")] : []),
      ...reporterArguments(root),
    ]);

  async function expectSummaries(rows: Scenario[]) {
    const runs = await runRows(rows);
    expect(
      runs.map(({ summary, log }, i) => [
        rows[i].name,
        log.length,
        { ...summary, elapsedMs: typeof summary.elapsedMs },
      ]),
    ).toEqual(
      rows.map((row, i) => [
        row.name,
        row.commands.length,
        {
          ...expectedOutcome(row),
          base: runs[i].base,
          scope: scopeOf(row),
          dropped: droppedOf(row),
          command: `pnpm ${argumentsOf(row, runs[i].root)[row.reported ?? 0].join(" ")}`,
          elapsedMs: "number",
          preferNotCovered: [],
        },
      ]),
    );
  }

  it("the fixtures hold exactly the mutants written out above", async () => {
    const root = repos.plainFolder(FIXTURES);
    const names = Object.keys(MUTANTS).filter(
      (name) => name !== "overTheCap" && name !== "unchangedLine",
    ) as Name[];
    const listed = await listMutants(
      Object.keys(FIXTURES).map((file) => `${file}:1-10`),
      root,
    );
    const inOrder = (mutants: Mutant[]) =>
      mutants.map((mutant) => JSON.stringify(mutant)).sort();
    expect(
      inOrder(listed.filter(({ mutator }) => mutator !== "ArithmeticOperator")),
    ).toEqual(inOrder(names.map((name) => MUTANTS[name])));
    expect(listed).toContainEqual(MUTANTS.overTheCap);
  });

  it("main: the commands of each case", async () => {
    const runs = await runRows(COMMAND_ROWS);
    expect(runs.map(({ log }, i) => [COMMAND_ROWS[i].name, log])).toEqual(
      COMMAND_ROWS.map((row, i) => [row.name, argumentsOf(row, runs[i].root)]),
    );
  }, 300000);

  it("main: what each result counts for", async () => {
    await expectSummaries(RESULT_ROWS);
  }, 300000);

  it("main: how the run ended", async () => {
    await expectSummaries([...ENDING_ROWS, ...COMMAND_ROWS]);
  }, 300000);

  it("main: why a mutant was not judged", async () => {
    await expectSummaries(REASON_ROWS);
  }, 300000);

  it("no mutant disappears", async () => {
    const rows = [...RESULT_ROWS, ...ENDING_ROWS, ...REASON_ROWS];
    const runs = await runRows(rows);
    expect(
      runs.map(({ summary }, i) => [
        rows[i].name,
        (summary.mutants ?? 0) +
          summary.notJudged.reduce(
            (sum: number, { count }: { count: number }) => sum + count,
            0,
          ),
      ]),
    ).toEqual(rows.map((row) => [row.name, row.kept ?? ALL.length]));
  }, 300000);

  it("one budget covers all commands", async () => {
    const [{ summary, log, wallMs }] = await runRows([BUDGET_ROW]);
    const limit = BUDGET_ROW.budgetMs! + KILL_GRACE_MS;
    expect({
      commands: log.length,
      status: summary.status,
      mutants: summary.mutants,
      survivors: summary.survivors.map((survivor: any) => [
        survivor.line,
        survivor.confirmed,
      ]),
      reported: summary.command.includes("--testFiles"),
    }).toEqual({
      commands: 2,
      status: "partial",
      mutants: 2,
      survivors: [[1, false]],
      reported: false,
    });
    expect(summary.elapsedMs).toBeGreaterThan(6000);
    expect(summary.elapsedMs).toBeLessThan(limit);
    expect(wallMs).toBeLessThan(limit);
  }, 300000);
});

// The same rows without a child process, so that a mutation run sees them.
describe("judgeMutants", () => {
  const repos = useTempGitRepos();
  const ROWS = [
    ...COMMAND_ROWS,
    ...RESULT_ROWS,
    ...ENDING_ROWS,
    ...REASON_ROWS,
  ];

  const commandRun = (step: StubStep): CommandRun => {
    const { lines, exit, stderr, sleepMs } = stubStep(step);
    const { testsFound, coverageData, results } = parseResults(
      lines.join("\n"),
    );
    return {
      outcome:
        sleepMs > 0
          ? "stopped"
          : testsFound === false
            ? "no-test"
            : exit === 0
              ? "finished"
              : "failed",
      command: "a command",
      elapsedMs: 10,
      exitCode: sleepMs > 0 ? null : exit,
      stderrTail: stderr.trim(),
      dryRunFailure: step.stdout ? dryRunFailureFrom(step.stdout) : null,
      coverageData,
      results,
    };
  };

  async function judge(row: Scenario, steps: CommandRun[]) {
    const diff = row.diff ?? "own";
    const root = repos.plainFolder(FIXTURES);
    const scope = scopeOf(row);
    const { kept, dropped } = planStrykerRun(
      await countMutantLines(scope, root),
      CAP,
      row.prefer?.split(",") ?? [],
    );
    const mutants = mutantsStartingIn(await listMutants(scope, root), kept);
    const calls: Array<[string, string[]]> = [];
    const changed = diff === "none" || diff === "mutate";
    const judgement = await judgeMutants(
      {
        mutants,
        claimed:
          diff === "mutate" || row.prefer === undefined
            ? []
            : mutantsStartingIn(mutants, row.prefer.split(",")),
        ranges: kept,
        testFiles:
          (diff === "own" && filesOf(row)[0] === A) || diff === "test-only"
            ? [changedTestOf(diff)]
            : [],
        changedTests: changed ? [] : [changedTestOf(diff)],
        testOnly: diff === "test-only",
      },
      (mutate, tests) => {
        calls.push([mutate.join(","), tests]);
        return Promise.resolve(steps[calls.length - 1]);
      },
    );
    const {
      base: _base,
      scope: _scope,
      ...summary
    } = summarize(judgement, {
      ...judgement.run,
      base: null,
      scope,
      dropped,
      preferNotCovered: [],
    });
    return { calls, summary };
  }

  it("judgeMutants: the same rows, in process", async () => {
    const actual = [];
    for (const row of ROWS) {
      const { calls, summary } = await judge(row, row.steps.map(commandRun));
      actual.push([row.name, calls, summary]);
    }
    expect(actual).toEqual(
      ROWS.map((row) => [
        row.name,
        expectedCommands(row),
        {
          ...expectedOutcome(row),
          dropped: droppedOf(row),
          command: "a command",
          elapsedMs: 10 * row.commands.length,
          preferNotCovered: [],
        },
      ]),
    );
  }, 60000);

  const notStarted: CommandRun = {
    outcome: "stopped",
    command: null,
    elapsedMs: null,
    exitCode: null,
    stderrTail: null,
    dryRunFailure: null,
    coverageData: null,
    results: [],
  };

  it("judgeMutants: no time left for a command", async () => {
    const row: Scenario = { ...COMMAND_ROWS[0], commands: [] };
    const first = await judge(row, [notStarted]);
    const second = await judge(row, [commandRun(row.steps[0]), notStarted]);
    const shape = ({ calls, summary }: typeof first) => [
      calls.length,
      summary.status,
      summary.command,
      summary.elapsedMs,
      summary.mutants,
    ];
    expect([shape(first), shape(second)]).toEqual([
      [1, "overrun", null, null, null],
      [2, "partial", null, 10, 2],
    ]);
  });

  it("judgeMutants: command 2 without coverage data, stopped early", async () => {
    const row: Scenario = {
      name: "",
      prefer: "server/a.ts:1-6",
      steps: [],
      commands: [],
      mutants: null,
      score: null,
    };
    const { summary } = await judge(row, [
      commandRun({
        results: [["one", "NoCoverage"], ...killed(...ALL.slice(1)).results!],
      }),
      commandRun({ coverage: false, results: [], sleepMs: 1 }),
    ]);
    expect([summary.status, summary.survivors]).toEqual([
      "partial",
      [
        {
          file: A,
          line: 1,
          endLine: 1,
          mutator: "BooleanLiteral",
          status: "NoCoverage",
          confirmed: true,
        },
      ],
    ]);
  });

  it("notJudgedEntries: mutants that share a span count each, and list it once", () => {
    const entry = (name: Name, mutator: string) => ({
      mutant: { ...MUTANTS[name], mutator },
      claimed: false,
      fate: { reason: "no result" as const },
    });
    expect(
      notJudgedEntries([
        entry("b10", "x"),
        entry("b9", "x"),
        entry("b9", "y"),
        entry("one", "x"),
      ]),
    ).toEqual([
      {
        claimed: false,
        reason: "no result",
        count: 4,
        spans: ["server/a.ts:1-1", "server/b.ts:9-9", "server/b.ts:10-10"],
      },
    ]);
  });
});

describe("runStryker", () => {
  const repos = useTempGitRepos();

  it("runStryker: what each way to end gives back", async () => {
    const steps: StubStep[] = [
      { results: [["one", "Killed"]] },
      { tests: false },
      { exit: 1, stdout: FAILED_DRY_RUN, stderr: "boom\n" },
      { results: [["one", "Survived"]], sleepMs: 60000 },
    ];
    const stubs = repos.plainFolder({
      "steps.json": JSON.stringify(steps.map(stubStep)),
    });
    writeFileSync(path.join(stubs, "pnpm"), STUB_PNPM, { mode: 0o755 });
    const cwd = repos.plainFolder();
    const names = ["PATH", "STUB_LOG", "STUB_STEPS"] as const;
    const before = names.map((name) => process.env[name]);
    process.env.PATH = `${stubs}:${process.env.PATH}`;
    process.env.STUB_LOG = path.join(stubs, "argv.log");
    process.env.STUB_STEPS = path.join(stubs, "steps.json");
    try {
      const run = (timeLeftMs: number) =>
        runStryker(["server/a.ts:1-1"], ["server/a.test.ts"], {
          cwd,
          resultsFile: ".scratch/mutation/results/1.jsonl",
          timeLeftMs,
        });
      const runs = [
        await run(20000),
        await run(20000),
        await run(20000),
        await run(3000),
        await run(0),
      ];
      const command = `pnpm exec stryker run --mutate server/a.ts:1-1 --testFiles server/a.test.ts ${reporterArguments(cwd).join(" ")}`;
      const result = (status: string) => ({
        ...MUTANTS.one,
        status,
        reason: null,
      });
      const ended = {
        command,
        elapsedMs: "number",
        stderrTail: "",
        dryRunFailure: null,
        coverageData: null,
        results: [],
      };
      expect(
        runs.map((ran) => ({
          ...ran,
          elapsedMs: ran.elapsedMs === null ? null : typeof ran.elapsedMs,
        })),
      ).toEqual([
        {
          ...ended,
          outcome: "finished",
          exitCode: 0,
          coverageData: true,
          results: [result("Killed")],
        },
        { ...ended, outcome: "no-test", exitCode: 1 },
        {
          ...ended,
          outcome: "failed",
          exitCode: 1,
          stderrTail: "boom",
          dryRunFailure: { kind: "failed-tests", detail: "t1: m1" },
        },
        {
          ...ended,
          outcome: "stopped",
          exitCode: null,
          coverageData: true,
          results: [result("Survived")],
        },
        {
          ...ended,
          outcome: "stopped",
          command: null,
          elapsedMs: null,
          exitCode: null,
          stderrTail: null,
        },
      ]);
    } finally {
      names.forEach((name, i) => {
        if (before[i] === undefined) delete process.env[name];
        else process.env[name] = before[i];
      });
    }
  }, 60000);
});

describe("main: every emit takes preferNotCovered from preferNotCoveredFor", () => {
  it("main: every emit takes preferNotCovered from preferNotCoveredFor", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./mutate-diff.ts", import.meta.url)),
      "utf8",
    );
    const main = source.slice(source.indexOf("async function main"));
    const calls: string[] = [];
    for (const match of main.matchAll(/emit\(\s*summarize\(/g)) {
      const open = match.index! + "emit".length;
      let depth = 0;
      let end = open;
      for (let i = open; i < main.length; i++) {
        if (main[i] === "(") depth++;
        if (main[i] === ")" && --depth === 0) {
          end = i;
          break;
        }
      }
      calls.push(main.slice(open, end + 1));
    }
    const withHelper = calls.filter((call) =>
      call.includes("preferNotCovered: preferNotCoveredFor("),
    );
    expect(withHelper).toEqual(calls);
    expect(calls.length).toBe(5);
    expect(
      calls.map(
        (call) =>
          /preferNotCovered: preferNotCoveredFor\(([^)]*)\)/.exec(call)?.[1],
      ),
    ).toEqual([
      "null, prefer",
      "counted, prefer",
      "counted, prefer",
      "counted, prefer",
      "null, prefer",
    ]);
  });
});

describe("main: the Stryker command comes only from strykerArgs", () => {
  it("main: the Stryker command comes only from strykerArgs", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./mutate-diff.ts", import.meta.url)),
      "utf8",
    );
    const main = source.slice(source.indexOf("async function main"));
    const builder = source.slice(
      source.indexOf("export function strykerArgs("),
      source.indexOf("export interface LineCount"),
    );
    expect({
      calls: source.split(" strykerArgs(").length - 1,
      runs: main.split("runStryker(").length - 1,
      literals: source.split('"stryker"').length - 1,
      literalInBuilder: builder.includes('"stryker"'),
    }).toEqual({
      // The declaration, and the one call in runStryker.
      calls: 2,
      runs: 1,
      literals: 1,
      literalInBuilder: true,
    });
  });
});

function readTimeout(blockLines: string[]): number | null {
  const last = blockLines[blockLines.length - 1];
  const inline = last.match(/^\s*\},\s*(\d+)\);$/);
  if (inline) return Number(inline[1]);
  const closing = last.match(/^\s*\)/);
  const before = blockLines[blockLines.length - 2];
  const separate = before?.match(/^\s*(\d+),$/);
  return closing && separate ? Number(separate[1]) : null;
}

describe("mutate-diff.test.ts: timeouts", () => {
  it("mutate-diff.test.ts: the timeout parser reads only a block's end", () => {
    const inline = ['  it("x", () => {', "    work();", "  }, 30000);"];
    const separate = [
      "  it(",
      '    "x",',
      "    () => {",
      "      work();",
      "    },",
      "    180000,",
      "  );",
    ];
    const none = ['  it("x", () => {', "    work();", "  });"];
    const dataLine = [
      '  it("x", () => {',
      "    const rows = [",
      "    ];",
      "    100,",
      "  });",
    ];
    expect([inline, separate, none, dataLine].map(readTimeout)).toEqual([
      30000,
      180000,
      null,
      null,
    ]);
  });

  it("mutate-diff.test.ts: every test that starts the CLI, loads the test index or builds a repository per row has a timeout", () => {
    const lines = readFileSync(fileURLToPath(import.meta.url), "utf8").split(
      "\n",
    );
    const offenders: string[] = [];
    lines.forEach((line, start) => {
      const opening = line.match(/^(\s*)it\(/);
      if (!opening) return;
      let end = start + 1;
      while (
        !(
          lines[end].startsWith(opening[1]) &&
          /^[})]/.test(lines[end].slice(opening[1].length))
        )
      )
        end++;
      const block = lines.slice(start, end + 1);
      const text = block.join("\n");
      const name = (text.match(/"([^"]+)"/) ?? [])[1] ?? "";
      if (
        name ===
        "mutate-diff.test.ts: every test that starts the CLI, loads the test index or builds a repository per row has a timeout"
      )
        return;
      const startsOrLoads = /\b(runCli|runStubbedCli|loadTestIndex)\(/.test(
        text,
      );
      const buildsPerRow =
        /rows\.map\(\(row\) => \{\s*const root = repos\.create/.test(text);
      if (!startsOrLoads && !buildsPerRow) return;
      const runs = text.split(/\b(?:runCli|runStubbedCli)\(/).length - 1;
      const floor = Math.max(30000, 10000 * runs);
      const timeout = readTimeout(block);
      if (timeout === null || timeout < floor)
        offenders.push(`${name}: ${timeout ?? "none"} < ${floor}`);
    });
    expect(offenders).toEqual([]);
  });
});
