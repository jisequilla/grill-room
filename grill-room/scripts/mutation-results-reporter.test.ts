import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  listMutants,
  parseResults,
  spanArgument,
  strykerArgs,
  type MutantResult,
  type ParsedResults,
} from "./mutate-diff";
// @ts-expect-error -- Stryker loads the plugin as plain JavaScript
import { MutationResultsReporter } from "./mutation-results-reporter.mjs";

const FILES = {
  "package.json": '{ "name": "fixture", "type": "module" }\n',
  // node_modules is a link to this app's, so the cache must not go there.
  "vitest.config.mjs":
    'export default { cacheDir: ".vite-cache", test: { include: ["src/**/*.test.js"] } };\n',
  "stryker.config.mjs": `export default {
  plugins: ["@stryker-mutator/vitest-runner"],
  testRunner: "vitest",
  coverageAnalysis: "perTest",
  ignoreStatic: true,
  concurrency: 1,
  tsconfigFile: "no-tsconfig-rewrite.json",
  jsonReporter: { fileName: "report.json" },
};
`,
  "src/mixed.js": `export const LIMIT = 1 + 2;
export function isBig(n) {
  return n > 10;
}
export function unreached(n) {
  return n * 2;
}
export function countTo(n) {
  let i = 0;
  while (i < n) i++;
  return i;
}
`,
  "src/mixed.test.js": `import { expect, it } from "vitest";
import { countTo, isBig } from "./mixed.js";
it("isBig", () => expect(isBig(20)).toBe(true));
it("countTo", () => expect(countTo(3)).toBe(3));
`,
  "src/slow.js": `export function sum(a, b, c, d) {
  return a + b + c * d;
}
`,
  "src/slow.test.js": `import { it } from "vitest";
import { sum } from "./slow.js";
it("slow", async () => {
  sum(1, 2, 3, 4);
  await new Promise((resolve) => setTimeout(resolve, 2000));
}, 20000);
`,
  "src/unrelated.test.js":
    'import { expect, it } from "vitest";\nit("alone", () => expect(1).toBe(1));\n',
  "src/main.js": `import { total } from "./total.js";
console.log(total(1, 2));
`,
  "src/total.js":
    "export const label = 7;\nexport function total(a, b) {\n  return a + b;\n}\n",
  "src/total.test.js": `import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { label } from "./total.js";
it("total", () => {
  expect(label).toBe(7);
  expect(execFileSync("node", ["src/main.js"], { encoding: "utf8" })).toBe("3\\n");
});
`,
};

interface RealRun {
  exitCode: number | null;
  output: string;
  text: string;
  parsed: ParsedResults;
  report: Record<string, { mutants: any[] }> | null;
}

describe.concurrent("a real Stryker run writes its results as they land", () => {
  const folders: string[] = [];
  let root = "";

  const project = (): string => {
    const folder = realpathSync(
      mkdtempSync(path.join(tmpdir(), "mutation-reporter-")),
    );
    folders.push(folder);
    for (const [name, contents] of Object.entries(FILES)) {
      mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      writeFileSync(path.join(folder, name), contents);
    }
    symlinkSync(
      realpathSync("node_modules"),
      path.join(folder, "node_modules"),
      "dir",
    );
    return folder;
  };

  beforeAll(() => {
    root = project();
  });
  afterAll(() => {
    for (const folder of folders)
      rmSync(folder, { recursive: true, force: true });
  });

  // The arguments are the script's own, with Stryker's JSON report added.
  function runReal(
    mutate: string[],
    testFiles: string[] = [],
    stopAfterFirstResult = false,
  ): Promise<RealRun> {
    const cwd = project();
    const resultsFile = path.join(cwd, "results.jsonl");
    writeFileSync(resultsFile, "");
    const [, , , ...args] = strykerArgs(mutate, testFiles, cwd);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      MUTATION_RESULTS_FILE: resultsFile,
    };
    for (const name of Object.keys(env))
      if (/^(VITEST|STRYKER|NODE_ENV|NODE_OPTIONS)/.test(name))
        delete env[name];
    return new Promise((resolve) => {
      const child = spawn(
        path.join(cwd, "node_modules/.bin/stryker"),
        args.map((arg) =>
          arg === "clear-text,mutation-results" ? "json,mutation-results" : arg,
        ),
        { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      child.stdout.on("data", (chunk) => (output += chunk));
      child.stderr.on("data", (chunk) => (output += chunk));
      const read = () => readFileSync(resultsFile, "utf8");
      const watch = setInterval(() => {
        if (stopAfterFirstResult && parseResults(read()).results.length > 0) {
          clearInterval(watch);
          process.kill(-child.pid!, "SIGTERM");
        }
      }, 50);
      child.on("close", (exitCode) => {
        clearInterval(watch);
        const reportFile = path.join(cwd, "report.json");
        resolve({
          exitCode,
          output,
          text: read(),
          parsed: parseResults(read()),
          report: existsSync(reportFile)
            ? JSON.parse(readFileSync(reportFile, "utf8")).files
            : null,
        });
      });
    });
  }

  const inOrder = (results: MutantResult[]) =>
    results.map((result) => JSON.stringify(result)).sort();

  it("a finished run's lines equal Stryker's JSON report", async () => {
    const run = await runReal(["src/mixed.js:1-12"]);
    const reported = Object.entries(run.report ?? {}).flatMap(
      ([file, { mutants }]) =>
        mutants.map(({ location, mutatorName, ...mutant }) => ({
          file,
          startLine: location.start.line,
          startColumn: location.start.column,
          endLine: location.end.line,
          endColumn: location.end.column,
          mutator: mutatorName,
          replacement: mutant.replacement,
          status: mutant.status,
          reason:
            mutant.status === "Timeout" ? (mutant.statusReason ?? null) : null,
        })),
    );
    expect(run.exitCode, run.output).toBe(0);
    expect(inOrder(run.parsed.results)).toEqual(inOrder(reported));
    expect(
      [...new Set(reported.map(({ status }) => String(status)))].sort(),
    ).toEqual(["Ignored", "Killed", "NoCoverage", "Survived", "Timeout"]);
    expect(reported.find(({ status }) => status === "Timeout")?.reason).toMatch(
      /^Hit limit reached/,
    );
  }, 120000);

  it("a run stopped with a group SIGTERM keeps its first result", async () => {
    const run = await runReal(["src/slow.js:2-2"], [], true);
    expect(run.report, run.output).toBeNull();
    expect(run.parsed).toMatchObject({ testsFound: true, coverageData: true });
    expect(run.parsed.results.length).toBeGreaterThan(0);
    expect(run.parsed.results[0]).toMatchObject({
      file: "src/slow.js",
      startLine: 2,
      status: "Survived",
    });
  }, 120000);

  it("a test that imports nothing mutated: no test ran", async () => {
    const run = await runReal(["src/mixed.js:3-3"], ["src/unrelated.test.js"]);
    expect(run.output).toContain("No tests were executed");
    expect(run.exitCode).not.toBe(0);
    expect(run.parsed).toEqual({
      testsFound: false,
      coverageData: null,
      results: [],
    });
  }, 120000);

  it("code that runs only in a child process: no coverage data", async () => {
    const run = await runReal(["src/total.js:3-3"]);
    expect(run.exitCode, run.output).toBe(0);
    expect(run.parsed).toMatchObject({ testsFound: true, coverageData: false });
    expect(run.parsed.results.length).toBeGreaterThan(0);
  }, 120000);

  it("an unreached line next to covered ones: coverage data", async () => {
    const run = await runReal(["src/mixed.js:3-3", "src/mixed.js:6-6"]);
    expect(run.exitCode, run.output).toBe(0);
    expect(run.parsed).toMatchObject({ testsFound: true, coverageData: true });
    expect(
      run.parsed.results
        .filter(({ startLine }) => startLine === 6)
        .map(({ status }) => status),
    ).toEqual(["NoCoverage"]);
  }, 120000);

  it("a mutant's own span brings back that mutant, also when it ends after its range", async () => {
    const mutants = await listMutants(["src/mixed.js:1-12"], root);
    const block = mutants.find(
      ({ startLine, mutator }) =>
        startLine === 5 && mutator === "BlockStatement",
    )!;
    const sum = mutants.find(({ startLine }) => startLine === 1)!;
    const run = await runReal([spanArgument(block), spanArgument(sum)]);
    expect([block.startLine, block.endLine]).toEqual([5, 7]);
    expect(
      run.parsed.results
        .map(({ status: _status, reason: _reason, ...mutant }) => mutant)
        .sort((a, b) => a.startLine - b.startLine),
    ).toEqual([sum, block, mutants.find(({ startLine }) => startLine === 6)]);
  }, 120000);
});

describe("MutationResultsReporter", () => {
  const plan = (kind: string, coveredBy: string[] | undefined) => ({
    plan: kind,
    mutant: { coveredBy },
  });

  type Reporter = Record<
    "onDryRunCompleted" | "onMutationTestingPlanReady" | "onMutantTested",
    (event: object) => void
  >;

  function linesFrom(use: (reporter: Reporter) => void) {
    const folder = mkdtempSync(path.join(tmpdir(), "mutation-lines-"));
    const before = process.env.MUTATION_RESULTS_FILE;
    try {
      const file = path.join(folder, "results.jsonl");
      process.env.MUTATION_RESULTS_FILE = file;
      use(new MutationResultsReporter());
      return readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    } finally {
      if (before === undefined) delete process.env.MUTATION_RESULTS_FILE;
      else process.env.MUTATION_RESULTS_FILE = before;
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it("whether the initial run held a test", () => {
    expect(
      linesFrom((reporter) => {
        reporter.onDryRunCompleted({ result: { tests: [] } });
        reporter.onDryRunCompleted({ result: { tests: [{}] } });
      }),
    ).toEqual([
      { event: "tests", found: false },
      { event: "tests", found: true },
    ]);
  });

  it("whether the plan has coverage data, without the mutants ignored at once", () => {
    const plans = [
      [plan("Run", undefined), plan("Run", undefined)],
      [plan("Run", []), plan("Run", [])],
      [plan("Run", undefined), plan("Run", ["t"])],
      [plan("EarlyResult", []), plan("Run", undefined)],
      [plan("EarlyResult", undefined)],
    ];
    expect(
      linesFrom((reporter) => {
        for (const mutantPlans of plans)
          reporter.onMutationTestingPlanReady({ mutantPlans });
      }).map(({ event, coverageData }) => [event, coverageData]),
    ).toEqual([
      ["plan", false],
      ["plan", true],
      ["plan", true],
      ["plan", false],
      ["plan", true],
    ]);
  });

  it("one line per mutant, with a timeout's reason only", () => {
    const tested = (status: string, statusReason?: string) => ({
      fileName: path.resolve("server/a.ts"),
      location: { start: { line: 3, column: 5 }, end: { line: 4, column: 2 } },
      mutatorName: "BlockStatement",
      replacement: "{}",
      status,
      statusReason,
    });
    const line = {
      event: "mutant",
      file: "server/a.ts",
      startLine: 3,
      startColumn: 5,
      endLine: 4,
      endColumn: 2,
      mutator: "BlockStatement",
      replacement: "{}",
    };
    expect(
      linesFrom((reporter) => {
        reporter.onMutantTested(tested("Killed", "expected 1 to be 2"));
        reporter.onMutantTested(tested("Timeout", "Hit limit reached (5/4)"));
        reporter.onMutantTested(tested("Timeout"));
      }),
    ).toEqual([
      { ...line, status: "Killed", reason: null },
      { ...line, status: "Timeout", reason: "Hit limit reached (5/4)" },
      { ...line, status: "Timeout", reason: null },
    ]);
  });

  it("needs a results file", () => {
    const before = process.env.MUTATION_RESULTS_FILE;
    delete process.env.MUTATION_RESULTS_FILE;
    try {
      expect(() => new MutationResultsReporter()).toThrow(
        "MUTATION_RESULTS_FILE is not set.",
      );
    } finally {
      if (before !== undefined) process.env.MUTATION_RESULTS_FILE = before;
    }
  });
});
