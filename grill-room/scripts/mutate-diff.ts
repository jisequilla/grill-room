import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Instrumenter } from "@stryker-mutator/instrumenter";
import { calculateMetrics } from "mutation-testing-metrics";

export const CAP = 500;
export const RUN_BUDGET_MS = 565000;
export const KILL_GRACE_MS = 5000;
const STDERR_TAIL_LINES = 20;
const STDOUT_TAIL_CHARS = 200000;
const DRY_RUN_DETAIL_CHARS = 1000;
const DEFAULT_BASE = "origin/main";
const OUTPUT_DIR = path.join(".scratch", "mutation");
const SUMMARY_FILE = path.join(OUTPUT_DIR, "summary.json");
const RESULTS_DIR = path.join(OUTPUT_DIR, "results");
const COVERAGE_DIR = path.join(OUTPUT_DIR, "coverage");
const REPORTER_FILE = fileURLToPath(
  new URL("./mutation-results-reporter.mjs", import.meta.url),
);

const TEST_SIDE =
  /\.(test|spec)\.[cm]?[jt]sx?$|\.snap$|(^|\/)(e2e|test|__snapshots__)\//;
const SOURCE_EXTENSION = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
// Tooling configuration is read by the tools, not imported by any test, so
// Stryker would find no test to run against its mutants and stop with
// "No tests were executed". Paths are relative to grill-room/.
const TOOLING_CONFIGS = new Set([
  "agent-native.config.ts",
  "playwright.config.ts",
  "react-router.config.ts",
  "stryker.config.mjs",
  "vite.config.ts",
  "vitest.config.ts",
]);
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const RANGE_ARGUMENT = /^(.+):(\d+)-(\d+)$/;

export const isTestSidePath = (file: string): boolean => TEST_SIDE.test(file);
export const isSourcePath = (file: string): boolean =>
  SOURCE_EXTENSION.test(file) &&
  !isTestSidePath(file) &&
  !TOOLING_CONFIGS.has(file);

export function isEntryPoint(
  importMetaUrl: string,
  argv1: string | undefined,
): boolean {
  return argv1 !== undefined && importMetaUrl === pathToFileURL(argv1).href;
}

// `testFiles` is the choice for a run with no claimed mutant; empty means the
// related tests. `changedTests` is every unit test file in the diff.
export type Scope =
  | {
      kind: "ranges";
      ranges: string[];
      testFiles: string[];
      changedTests: string[];
    }
  | { kind: "coverage"; testFiles: string[] }
  | { kind: "none" };

interface DiffFile {
  path: string;
  added: Array<{ start: number; end: number }>;
}

function parseDiff(diffText: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  for (const line of diffText.split("\n")) {
    if (line.startsWith("diff --git ")) {
      current = null;
    } else if (line.startsWith("+++ ")) {
      const target = line.slice(4).split("\t")[0];
      current = target.startsWith("b/")
        ? { path: target.slice(2), added: [] }
        : null;
      if (current) files.push(current);
    } else if (current) {
      const hunk = HUNK_HEADER.exec(line);
      if (hunk) {
        const start = Number(hunk[1]);
        const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
        if (count > 0) current.added.push({ start, end: start + count - 1 });
      }
    }
  }
  return files;
}

export type TestIndex = Array<{ path: string; text: string }>;

function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
    delete env[name];
  return env;
}

const isUnitTestFile = (file: string): boolean =>
  TEST_FILE.test(file) && !/(^|\/)e2e\//.test(file);

export function loadTestIndex(root: string): TestIndex {
  const listing = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    env: gitEnvironment(),
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const index: TestIndex = [];
  for (const file of listing.split("\0").filter(isUnitTestFile)) {
    const absolute = path.join(root, file);
    try {
      if (statSync(absolute).isFile())
        index.push({ path: file, text: readFileSync(absolute, "utf8") });
    } catch {
      continue;
    }
  }
  return index;
}

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A test references `foo.tsx` loosely: "/foo" followed by a quote, dot or slash.
// It errs toward keeping a file; a false keep costs only NoCoverage survivors.
export function inMutationScope(file: string, index: TestIndex): boolean {
  if (file.startsWith("app/i18n/")) return false;
  if (!file.endsWith(".tsx")) return true;
  const slash = file.lastIndexOf("/");
  const directory = file.slice(0, slash + 1);
  const base = file.slice(slash + 1, -".tsx".length);
  const sibling = new RegExp(
    `^${escapeRegExp(directory + base)}\\.(test|spec)\\.[cm]?[jt]sx?$`,
  );
  const reference = new RegExp(`[/'"]${escapeRegExp(base)}['"./]`);
  return index.some(
    (test) => sibling.test(test.path) || reference.test(test.text),
  );
}

export function rangesFromDiff(diffText: string, index: TestIndex): string[] {
  return parseDiff(diffText)
    .filter(
      (file) => isSourcePath(file.path) && inMutationScope(file.path, index),
    )
    .flatMap((file) =>
      file.added.map((range) => `${file.path}:${range.start}-${range.end}`),
    );
}

function testFilesFromDiff(diffText: string): string[] {
  return parseDiff(diffText)
    .map((file) => file.path)
    .filter(isUnitTestFile);
}

function gitDiff(base: string, cwd: string): string {
  const env = gitEnvironment();
  return execFileSync(
    "git",
    ["diff", "--relative", "--no-renames", "--unified=0", `${base}...HEAD`],
    { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
}

function hasOwnTest(file: string, testFiles: string[]): boolean {
  const slash = file.lastIndexOf("/");
  const directory = file.slice(0, slash + 1);
  const name = file.slice(slash + 1);
  const stem = name.slice(0, name.lastIndexOf("."));
  const own = new RegExp(
    `^${escapeRegExp(directory + stem)}\\.(test|spec)\\.[cm]?[jt]sx?$`,
  );
  return testFiles.some((test) => own.test(test));
}

export function scopeFor(base: string, cwd: string, index: TestIndex): Scope {
  const diffText = gitDiff(base, cwd);
  const changedTests = testFilesFromDiff(diffText);
  const hasSourceChange = parseDiff(diffText).some(
    (file) => isSourcePath(file.path) && file.added.length > 0,
  );
  if (hasSourceChange) {
    const ranges = rangesFromDiff(diffText, index);
    if (ranges.length === 0) return { kind: "none" };
    const keptFiles = [
      ...new Set(ranges.map((range) => parseRange(range).file)),
    ];
    const everyFileHasItsTest = keptFiles.every((file) =>
      hasOwnTest(file, changedTests),
    );
    return {
      kind: "ranges",
      ranges,
      testFiles: everyFileHasItsTest ? changedTests : [],
      changedTests,
    };
  }
  if (changedTests.length > 0)
    return { kind: "coverage", testFiles: changedTests };
  return { kind: "none" };
}

interface IstanbulFileCoverage {
  statementMap: Record<
    string,
    { start: { line: number }; end: { line: number } }
  >;
  s: Record<string, number>;
}

export function rangesFromCoverage(
  coverage: Record<string, IstanbulFileCoverage>,
  root: string,
  index: TestIndex,
): string[] {
  const ranges: string[] = [];
  for (const [absolute, file] of Object.entries(coverage)) {
    const relative = path.relative(root, absolute);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    const posix = relative.split(path.sep).join("/");
    if (!isSourcePath(posix) || !inMutationScope(posix, index)) continue;
    const covered = new Set<number>();
    for (const [id, span] of Object.entries(file.statementMap)) {
      if ((file.s[id] ?? 0) <= 0) continue;
      for (let line = span.start.line; line <= span.end.line; line++)
        covered.add(line);
    }
    const lines = [...covered].sort((a, b) => a - b);
    let start = 0;
    for (let i = 0; i < lines.length; i++) {
      start = start || lines[i];
      if (lines[i + 1] !== lines[i] + 1) {
        ranges.push(`${posix}:${start}-${lines[i]}`);
        start = 0;
      }
    }
  }
  return ranges;
}

export function strykerArgs(
  mutate: string[],
  testFiles: string[],
  cwd: string,
): string[] {
  const args = ["pnpm", "exec", "stryker", "run", "--mutate", mutate.join(",")];
  if (testFiles.length > 0) args.push("--testFiles", testFiles.join(","));
  // Stryker reads a plugin without a leading dot as a package name.
  const reporter = path.relative(cwd, REPORTER_FILE).split(path.sep).join("/");
  args.push(
    "--appendPlugins",
    reporter.startsWith(".") ? reporter : `./${reporter}`,
    "--reporters",
    "clear-text,mutation-results",
  );
  return args;
}

export interface LineCount {
  file: string;
  line: number;
  count: number;
}

function mergeLines(lines: LineCount[]): string[] {
  const ranges: string[] = [];
  let open: { file: string; start: number; end: number } | null = null;
  const flush = () => {
    if (open) ranges.push(`${open.file}:${open.start}-${open.end}`);
  };
  for (const { file, line } of lines) {
    if (open && open.file === file && open.end + 1 === line) {
      open.end = line;
    } else {
      flush();
      open = { file, start: line, end: line };
    }
  }
  flush();
  return ranges;
}

export function trimToCap(
  lines: LineCount[],
  cap: number,
): { kept: string[]; dropped: string[] } {
  const { keptLines, droppedLines } = splitAtCap(lines, cap);
  return { kept: mergeLines(keptLines), dropped: mergeLines(droppedLines) };
}

function splitAtCap(
  lines: LineCount[],
  cap: number,
): { keptLines: LineCount[]; droppedLines: LineCount[] } {
  let total = 0;
  let stopAt = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (total + lines[i].count > cap) {
      stopAt = i;
      break;
    }
    total += lines[i].count;
  }
  return {
    keptLines: lines.slice(0, stopAt),
    droppedLines: lines.slice(stopAt),
  };
}

function inAnyRange(
  line: Pick<LineCount, "file" | "line">,
  ranges: Array<{ file: string; start: number; end: number }>,
) {
  return ranges.some(
    (range) =>
      range.file === line.file &&
      line.line >= range.start &&
      line.line <= range.end,
  );
}

export function planStrykerRun(
  lines: LineCount[],
  cap: number,
  prefer: string[] = [],
): { kept: string[]; dropped: string[]; startable: boolean } {
  const preferred = prefer.map(parseRange);
  const isPreferred = (line: LineCount) => inAnyRange(line, preferred);
  const ranked = [
    ...lines.filter(isPreferred),
    ...lines.filter((line) => !isPreferred(line)),
  ];
  const { keptLines } = splitAtCap(ranked, cap);
  const keptSet = new Set(keptLines);
  const inScopeOrder = lines.filter((line) => keptSet.has(line));
  const droppedLines = lines.filter((line) => !keptSet.has(line));
  return {
    kept: mergeLines(inScopeOrder),
    dropped: mergeLines(droppedLines),
    startable: inScopeOrder.some((entry) => entry.count > 0),
  };
}

export function uncoveredPreferred(
  lines: LineCount[],
  prefer: string[],
): string[] {
  return prefer.filter((range) => {
    const parsed = [parseRange(range)];
    return !lines.some((line) => inAnyRange(line, parsed));
  });
}

export function preferNotCoveredFor(
  counted: LineCount[] | null,
  prefer: string[],
): string[] | null {
  return counted === null ? null : uncoveredPreferred(counted, prefer);
}

export interface DryRunFailure {
  kind: "failed-tests" | "timeout" | "error";
  detail: string;
}

// oxlint-disable-next-line no-control-regex -- the pattern has to match the escape character that starts a colour code
const ANSI_ESCAPE = /\x1B\[[0-9;]*m/g;
const STRYKER_LOG_PREFIX = /^\d\d:\d\d:\d\d \(\d+\) /;
const ITEM_LINE = /^\t(?!\t)/;
const DRY_RUN_HEADERS: Array<{ kind: DryRunFailure["kind"]; text: string }> = [
  {
    kind: "failed-tests",
    text: "One or more tests failed in the initial test run:",
  },
  { kind: "timeout", text: "Initial test run timed out!" },
  { kind: "error", text: "One or more tests resulted in an error:" },
];

function blockItems(lines: string[], withMessages: boolean): string[] {
  const items: string[] = [];
  let current: { name: string; message: string | null } | null = null;
  const flush = () => {
    if (current === null || current.name === "") return;
    items.push(
      current.message ? `${current.name}: ${current.message}` : current.name,
    );
  };
  for (const line of lines) {
    if (STRYKER_LOG_PREFIX.test(line)) break;
    if (ITEM_LINE.test(line)) {
      flush();
      current = { name: line.trim(), message: null };
    } else if (
      withMessages &&
      current !== null &&
      current.message === null &&
      line.startsWith("\t\t")
    ) {
      current.message = line.trim();
    }
  }
  flush();
  return items;
}

export function dryRunFailureFrom(stdout: string): DryRunFailure | null {
  const lines = stdout.replace(ANSI_ESCAPE, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const header = DRY_RUN_HEADERS.find((candidate) =>
      lines[i].includes(candidate.text),
    );
    if (header === undefined) continue;
    const detail =
      header.kind === "timeout"
        ? header.text
        : blockItems(lines.slice(i + 1), header.kind === "failed-tests").join(
            "; ",
          );
    return { kind: header.kind, detail: detail.slice(0, DRY_RUN_DETAIL_CHARS) };
  }
  return null;
}

export interface RunRecord {
  outcome:
    | "finished"
    | "overrun"
    | "runner-failed"
    | "nothing-kept"
    | "no-scope";
  base: string | null;
  scope: string[];
  dropped: string[];
  command: string | null;
  elapsedMs: number | null;
  exitCode: number | null;
  stderrTail: string | null;
  preferNotCovered: string[] | null;
  dryRunFailure: DryRunFailure | null;
}

// Lines and columns count from 1, as in Stryker's results.
export interface Mutant {
  file: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
  mutator: string;
  replacement: string;
}

export interface MutantResult extends Mutant {
  status: string;
  reason: string | null;
}

export interface ParsedResults {
  testsFound: boolean | null;
  coverageData: boolean | null;
  results: MutantResult[];
}

// Reads what mutation-results-reporter.mjs wrote. `testsFound` and
// `coverageData` are null when the run ended before Stryker knew them. A line
// cut short by a kill is skipped.
export function parseResults(text: string): ParsedResults {
  const parsed: ParsedResults = {
    testsFound: null,
    coverageData: null,
    results: [],
  };
  for (const line of text.split("\n")) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const { event, ...rest } = entry;
    if (event === "tests") parsed.testsFound = rest.found;
    if (event === "plan") parsed.coverageData = rest.coverageData;
    if (event === "mutant") parsed.results.push(rest);
  }
  return parsed;
}

// Stryker's --mutate counts lines from 1 and columns from 0.
export const spanArgument = (mutant: Mutant): string =>
  `${mutant.file}:${mutant.startLine}:${mutant.startColumn - 1}-${mutant.endLine}:${mutant.endColumn - 1}`;

const spanArguments = (mutants: Mutant[]): string[] => [
  ...new Set(mutants.map(spanArgument)),
];

export function mutantsStartingIn(
  mutants: Mutant[],
  ranges: string[],
): Mutant[] {
  const parsed = ranges.map(parseRange);
  return mutants.filter((mutant) =>
    inAnyRange({ file: mutant.file, line: mutant.startLine }, parsed),
  );
}

function spanContains(outer: Mutant, inner: Mutant): boolean {
  const startsBefore =
    outer.startLine < inner.startLine ||
    (outer.startLine === inner.startLine &&
      outer.startColumn <= inner.startColumn);
  const endsAfter =
    outer.endLine > inner.endLine ||
    (outer.endLine === inner.endLine && outer.endColumn >= inner.endColumn);
  return outer.file === inner.file && startsBefore && endsAfter;
}

export const NOT_JUDGED_REASONS = [
  "static",
  "ignored with only the changed tests",
  "no result",
  "timed out, not repeated",
  "contains claimed mutants",
  "no loaded test imports it",
  "no coverage data",
  "error",
] as const;
export type NotJudgedReason = (typeof NOT_JUDGED_REASONS)[number];

type Verdict = {
  status: "Killed" | "Timeout" | "Survived" | "NoCoverage";
  confirmed: boolean;
};
type Fate = Verdict | { reason: NotJudgedReason };

export interface CommandRun {
  // "no-test" is Stryker's "No tests were executed".
  outcome: "finished" | "no-test" | "stopped" | "failed";
  command: string | null;
  elapsedMs: number | null;
  exitCode: number | null;
  stderrTail: string | null;
  dryRunFailure: DryRunFailure | null;
  coverageData: boolean | null;
  results: MutantResult[];
}

export interface JudgePlan {
  mutants: Mutant[];
  claimed: Mutant[];
  // For a run with no claimed mutant: the kept line ranges and their tests.
  ranges: string[];
  testFiles: string[];
  changedTests: string[];
  testOnly: boolean;
}

export interface NotJudged {
  claimed: boolean;
  reason: NotJudgedReason;
  count: number;
  spans: string[];
}

export interface Judgement {
  judged: Array<Verdict & { mutant: Mutant }>;
  notJudged: NotJudged[];
}

type RunEnd = Pick<
  RunRecord,
  | "outcome"
  | "command"
  | "elapsedMs"
  | "exitCode"
  | "stderrTail"
  | "dryRunFailure"
>;

const mutantKey = (mutant: Mutant): string =>
  [spanArgument(mutant), mutant.mutator, mutant.replacement].join("\0");

const hitTheLimit = (result: MutantResult): boolean =>
  result.reason?.startsWith("Hit limit reached") ?? false;

// A kill by some of the tests is a kill by all of them. Any other result may
// only mean that the killing test was not loaded, or that the clock ran out.
const isDoubtful = (result: MutantResult): boolean =>
  ["Survived", "NoCoverage", "Ignored"].includes(result.status) ||
  (result.status === "Timeout" && !hitTheLimit(result));

function fateOf(
  result: MutantResult,
  coverageData: boolean | null,
  relatedTests: boolean,
  confirmed: boolean,
): Fate {
  switch (result.status) {
    case "Killed":
    case "Timeout":
    case "NoCoverage":
      return { status: result.status, confirmed };
    case "Survived":
      return coverageData === false
        ? { reason: "no coverage data" }
        : { status: "Survived", confirmed };
    case "Ignored":
      return {
        reason: relatedTests ? "static" : "ignored with only the changed tests",
      };
    default:
      return { reason: "error" };
  }
}

function repeatedFate(
  first: MutantResult,
  firstFate: Fate,
  second: CommandRun,
  again: MutantResult | undefined,
): Fate {
  if (second.outcome === "no-test") {
    if (first.status === "Ignored") return { reason: "static" };
    return "status" in firstFate
      ? { ...firstFate, confirmed: true }
      : firstFate;
  }
  const noVerdict = again === undefined || again.status === "Survived";
  if (
    first.status === "NoCoverage" &&
    second.coverageData === false &&
    noVerdict
  )
    return { status: "NoCoverage", confirmed: true };
  return again === undefined
    ? firstFate
    : fateOf(again, second.coverageData, true, true);
}

function endOf(runs: CommandRun[], reported: CommandRun): RunEnd {
  const times = runs.flatMap((run) => run.elapsedMs ?? []);
  const ended = reported.outcome === "stopped" || reported.outcome === "failed";
  return {
    outcome:
      reported.outcome === "stopped"
        ? "overrun"
        : reported.outcome === "failed"
          ? "runner-failed"
          : "finished",
    command: reported.command,
    elapsedMs:
      times.length === 0 ? null : times.reduce((sum, ms) => sum + ms, 0),
    exitCode: reported.exitCode,
    stderrTail: ended ? reported.stderrTail : null,
    dryRunFailure: reported.dryRunFailure,
  };
}

// Runs the claimed mutants first, then the doubtful ones among them with every
// related test, then the rest. `execute` runs one Stryker command; no test
// files means the related tests.
export async function judgeMutants(
  plan: JudgePlan,
  execute: (mutate: string[], testFiles: string[]) => Promise<CommandRun>,
): Promise<Judgement & { run: RunEnd }> {
  const { mutants, changedTests, testOnly } = plan;
  const claimed = new Set(plan.claimed);
  const fates = new Map<Mutant, Fate>();
  const runs: CommandRun[] = [];

  const run = async (mutate: string[], testFiles: string[]) => {
    const command = await execute(mutate, testFiles);
    runs.push(command);
    const byKey = new Map(
      command.results.map((result) => [mutantKey(result), result]),
    );
    return {
      command,
      over: command.outcome === "stopped" || command.outcome === "failed",
      resultFor: (mutant: Mutant) => byKey.get(mutantKey(mutant)),
    };
  };
  const keepResults = (
    { command, resultFor }: Awaited<ReturnType<typeof run>>,
    among: Mutant[],
    testFiles: string[],
  ) => {
    const related = testFiles.length === 0;
    for (const mutant of among) {
      const result = resultFor(mutant);
      if (result)
        fates.set(
          mutant,
          fateOf(result, command.coverageData, related, related || testOnly),
        );
    }
  };
  const end = (reported: CommandRun) => {
    const entries = mutants.map((mutant) => ({
      mutant,
      claimed: claimed.has(mutant),
      fate: fates.get(mutant) ?? { reason: "no result" as const },
    }));
    return {
      judged: entries.flatMap(({ mutant, fate }) =>
        "status" in fate ? [{ mutant, ...fate }] : [],
      ),
      notJudged: notJudgedEntries(entries),
      run: endOf(runs, reported),
    };
  };

  if (claimed.size === 0) {
    const ranges = plan.ranges.map(parseRange);
    const cutShort = mutants.filter(
      (mutant) =>
        !ranges.some(
          ({ file, start, end: last }) =>
            file === mutant.file &&
            start <= mutant.startLine &&
            mutant.endLine <= last,
        ),
    );
    const only = await run(
      [...plan.ranges, ...spanArguments(cutShort)],
      plan.testFiles,
    );
    keepResults(only, mutants, plan.testFiles);
    return end(
      only.command.outcome === "no-test"
        ? { ...only.command, outcome: "failed" }
        : only.command,
    );
  }

  const inFirst = mutants.filter(
    (mutant) =>
      claimed.has(mutant) ||
      plan.claimed.some((outer) => spanContains(outer, mutant)),
  );
  const rest = mutants.filter((mutant) => !inFirst.includes(mutant));
  const enclosing = rest.filter((mutant) =>
    plan.claimed.some((inner) => spanContains(mutant, inner)),
  );
  for (const mutant of enclosing)
    fates.set(mutant, { reason: "contains claimed mutants" });

  let firstTests = changedTests;
  let first = await run(spanArguments(plan.claimed), firstTests);
  if (first.command.outcome === "no-test" && firstTests.length > 0) {
    firstTests = [];
    first = await run(spanArguments(plan.claimed), firstTests);
  }
  keepResults(first, inFirst, firstTests);
  if (first.command.outcome === "no-test")
    for (const mutant of inFirst)
      fates.set(mutant, { status: "NoCoverage", confirmed: true });

  const doubtful =
    testOnly || firstTests.length === 0
      ? []
      : plan.claimed.flatMap((mutant) => {
          const result = first.resultFor(mutant);
          return result && isDoubtful(result) ? [{ mutant, result }] : [];
        });
  for (const { mutant, result } of doubtful)
    if (result.status === "Timeout")
      fates.set(mutant, { reason: "timed out, not repeated" });
  if (first.over) return end(first.command);

  if (doubtful.length > 0) {
    const second = await run(
      spanArguments(doubtful.map(({ mutant }) => mutant)),
      [],
    );
    for (const { mutant, result } of doubtful)
      fates.set(
        mutant,
        repeatedFate(
          result,
          fates.get(mutant)!,
          second.command,
          second.resultFor(mutant),
        ),
      );
    if (second.over) return end(second.command);
  }

  const unclaimed = rest.filter((mutant) => !enclosing.includes(mutant));
  if (unclaimed.length > 0) {
    const third = await run(spanArguments(unclaimed), changedTests);
    keepResults(third, unclaimed, changedTests);
    if (third.command.outcome === "no-test")
      for (const mutant of unclaimed)
        fates.set(mutant, { reason: "no loaded test imports it" });
    if (third.over) return end(third.command);
  }
  return end(first.command);
}

interface Span {
  file: string;
  line: number;
  endLine: number;
}

const inSpanOrder = (a: Span, b: Span): number =>
  a.file === b.file
    ? a.line - b.line || a.endLine - b.endLine
    : a.file < b.file
      ? -1
      : 1;

const spanOf = ({ file, startLine, endLine }: Mutant): Span => ({
  file,
  line: startLine,
  endLine,
});

export function notJudgedEntries(
  entries: Array<{ mutant: Mutant; claimed: boolean; fate: Fate }>,
): NotJudged[] {
  return [true, false].flatMap((claimed) =>
    NOT_JUDGED_REASONS.flatMap((reason) => {
      const group = entries.filter(
        (entry) =>
          entry.claimed === claimed &&
          "reason" in entry.fate &&
          entry.fate.reason === reason,
      );
      if (group.length === 0) return [];
      const spans = group
        .map(({ mutant }) => spanOf(mutant))
        .sort(inSpanOrder)
        .map(({ file, line, endLine }) => `${file}:${line}-${endLine}`);
      return [
        { claimed, reason, count: group.length, spans: [...new Set(spans)] },
      ];
    }),
  );
}

export interface Survivor {
  file: string;
  line: number;
  endLine: number;
  mutator: string;
  status: string;
  confirmed: boolean;
}

export interface Summary {
  status:
    | "ok"
    | "truncated"
    | "partial"
    | "overrun"
    | "runner-failed"
    | "no-scope";
  base: string | null;
  scope: string[];
  dropped: string[];
  command: string | null;
  elapsedMs: number | null;
  mutants: number | null;
  score: number | null;
  survivors: Survivor[] | null;
  notJudged: NotJudged[] | null;
  exitCode: number | null;
  stderrTail: string | null;
  preferNotCovered: string[] | null;
  dryRunFailure: DryRunFailure | null;
}

// `judgement` is null when the mutants were never counted.
export function summarize(
  judgement: Judgement | null,
  run: RunRecord,
): Summary {
  const { outcome, ...shared } = run;
  const judged = judgement?.judged ?? [];
  const notJudged = judgement?.notJudged ?? null;

  if (outcome === "no-scope" || outcome === "nothing-kept") {
    return {
      status: outcome === "no-scope" ? "no-scope" : "truncated",
      ...shared,
      mutants: 0,
      score: null,
      survivors: [],
      notJudged: [],
    };
  }
  if (outcome !== "finished" && judged.length === 0) {
    return {
      status: outcome,
      ...shared,
      stderrTail: outcome === "overrun" ? null : run.stderrTail,
      mutants: null,
      score: null,
      survivors: null,
      notJudged,
    };
  }

  const { mutationScore } = calculateMetrics({
    judged: { language: "typescript", source: "", mutants: judged },
  } as unknown as Parameters<typeof calculateMetrics>[0]).metrics;
  return {
    status:
      outcome !== "finished"
        ? "partial"
        : run.dropped.length > 0
          ? "truncated"
          : "ok",
    ...shared,
    mutants: judged.length,
    score: judged.length === 0 ? null : mutationScore,
    survivors: judged
      .filter(({ status }) => status === "Survived" || status === "NoCoverage")
      .map(({ mutant, status, confirmed }) => ({
        ...spanOf(mutant),
        mutator: mutant.mutator,
        status,
        confirmed,
      }))
      .sort(inSpanOrder),
    notJudged,
  };
}

function parseRange(range: string): {
  file: string;
  start: number;
  end: number;
} {
  const match = RANGE_ARGUMENT.exec(range);
  if (!match) throw new Error(`Invalid range: ${range}`);
  return { file: match[1], start: Number(match[2]), end: Number(match[3]) };
}

const silentLogger = {
  isTraceEnabled: () => false,
  isDebugEnabled: () => false,
  isInfoEnabled: () => false,
  isWarnEnabled: () => false,
  isErrorEnabled: () => false,
  isFatalEnabled: () => false,
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
} as unknown as ConstructorParameters<typeof Instrumenter>[0];

export async function listMutants(
  ranges: string[],
  cwd: string,
): Promise<Mutant[]> {
  const parsed = ranges.map(parseRange);
  const perFile = new Map<string, typeof parsed>();
  for (const range of parsed)
    perFile.set(range.file, [...(perFile.get(range.file) ?? []), range]);

  const files = [...perFile].map(([name, fileRanges]) => ({
    name,
    content: readFileSync(path.join(cwd, name), "utf8"),
    mutate: fileRanges.map((range) => ({
      start: { line: range.start - 1, column: 0 },
      end: { line: range.end - 1, column: Number.MAX_SAFE_INTEGER },
    })),
  }));
  const result = await new Instrumenter(silentLogger).instrument(files, {
    plugins: null,
    excludedMutations: [],
    ignorers: [],
  });

  return result.mutants
    .filter((mutant) => mutant.status !== "Ignored")
    .map(({ fileName, location, mutatorName, replacement }) => ({
      file: fileName,
      startLine: location.start.line + 1,
      startColumn: location.start.column + 1,
      endLine: location.end.line + 1,
      endColumn: location.end.column + 1,
      mutator: mutatorName,
      replacement,
    }));
}

export function countPerLine(ranges: string[], mutants: Mutant[]): LineCount[] {
  const perLine = new Map<string, number>();
  for (const { file, startLine } of mutants) {
    const key = `${file}\0${startLine}`;
    perLine.set(key, (perLine.get(key) ?? 0) + 1);
  }

  const counted: LineCount[] = [];
  const seen = new Set<string>();
  for (const { file, start, end } of ranges.map(parseRange)) {
    for (let line = start; line <= end; line++) {
      const key = `${file}\0${line}`;
      if (!seen.has(key)) {
        seen.add(key);
        counted.push({ file, line, count: perLine.get(key) ?? 0 });
      }
    }
  }
  return counted;
}

export async function countMutantLines(
  ranges: string[],
  cwd: string,
): Promise<LineCount[]> {
  return countPerLine(ranges, await listMutants(ranges, cwd));
}

interface Finished {
  exitCode: number | null;
  timedOut: boolean;
  stderrTail: string;
  stdout: string;
}

function runInGroup(
  args: string[],
  cwd: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Finished> {
  return new Promise((resolve) => {
    const child: ChildProcess = spawn(args[0], args.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      process.stderr.write(chunk);
      stdout += chunk;
      if (stdout.length > STDOUT_TAIL_CHARS)
        stdout = stdout.slice(-STDOUT_TAIL_CHARS);
    });
    const stderrLines: string[] = [];
    child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      stderrLines.push(...chunk.toString().split("\n"));
      if (stderrLines.length > 500)
        stderrLines.splice(0, stderrLines.length - 500);
    });
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
      killTimer = setTimeout(() => {
        try {
          process.kill(-child.pid!, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, KILL_GRACE_MS);
    }, timeoutMs);
    const done = (exitCode: number | null) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      const tail = stderrLines
        .filter((line) => line.length > 0)
        .slice(-STDERR_TAIL_LINES);
      resolve({ exitCode, timedOut, stderrTail: tail.join("\n"), stdout });
    };
    child.on("error", (error) => {
      stderrLines.push(String(error));
      done(1);
    });
    child.on("close", (code) => done(code));
  });
}

// One Stryker command, in the time left. `resultsFile` is where its reporter
// appends, relative to `cwd`.
export async function runStryker(
  mutate: string[],
  testFiles: string[],
  options: { cwd: string; resultsFile: string; timeLeftMs: number },
): Promise<CommandRun> {
  const args = strykerArgs(mutate, testFiles, options.cwd);
  if (options.timeLeftMs <= 0) {
    return {
      outcome: "stopped",
      command: null,
      elapsedMs: null,
      exitCode: null,
      stderrTail: null,
      dryRunFailure: null,
      coverageData: null,
      results: [],
    };
  }
  const resultsFile = path.join(options.cwd, options.resultsFile);
  mkdirSync(path.dirname(resultsFile), { recursive: true });
  writeFileSync(resultsFile, "");
  const started = Date.now();
  const finished = await runInGroup(args, options.cwd, options.timeLeftMs, {
    ...process.env,
    MUTATION_RESULTS_FILE: resultsFile,
  });
  const { testsFound, coverageData, results } = parseResults(
    readFileSync(resultsFile, "utf8"),
  );
  const outcome = finished.timedOut
    ? "stopped"
    : testsFound === false
      ? "no-test"
      : finished.exitCode === 0 && coverageData !== null
        ? "finished"
        : "failed";
  return {
    outcome,
    command: args.join(" "),
    elapsedMs: Date.now() - started,
    exitCode: finished.exitCode,
    stderrTail: finished.stderrTail,
    dryRunFailure:
      outcome === "failed" ? dryRunFailureFrom(finished.stdout) : null,
    coverageData,
    results,
  };
}

function usageError(message: string): never {
  process.stderr.write(
    `${message}\nUsage: pnpm test:mutate [--base <ref>] [--mutate <file:start-end>[,...]] [--prefer <file:start-end>[,...]]\n`,
  );
  process.exit(1);
}

function emit(summary: Summary, cwd: string): void {
  const json = JSON.stringify(summary, null, 2);
  mkdirSync(path.join(cwd, OUTPUT_DIR), { recursive: true });
  writeFileSync(path.join(cwd, SUMMARY_FILE), `${json}\n`);
  process.stdout.write(`${json}\n`);
}

function runBudget(): number {
  const override = process.env.MUTATE_BUDGET_MS;
  if (
    override !== undefined &&
    /^[1-9][0-9]*$/.test(override) &&
    Number(override) <= RUN_BUDGET_MS
  ) {
    return Number(override);
  }
  return RUN_BUDGET_MS;
}

async function main(): Promise<void> {
  const budgetStart = Date.now();
  const budget = runBudget();
  const timeLeft = () => budget - (Date.now() - budgetStart);
  const cwd = process.cwd();
  rmSync(path.join(cwd, SUMMARY_FILE), { force: true });
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      mutate: { type: "string" },
      prefer: { type: "string" },
    },
    strict: true,
  });

  const validRanges = (list: string[]) =>
    list.every((range) => RANGE_ARGUMENT.test(range));
  if (values.mutate !== undefined && !validRanges(values.mutate.split(","))) {
    usageError("--mutate takes comma-separated file:start-end ranges.");
  }
  if (values.prefer !== undefined && !validRanges(values.prefer.split(","))) {
    usageError("--prefer takes comma-separated file:start-end ranges.");
  }
  const prefer = values.prefer === undefined ? [] : values.prefer.split(",");

  const base =
    values.mutate !== undefined ? null : (values.base ?? DEFAULT_BASE);
  const empty: RunRecord = {
    outcome: "no-scope",
    base,
    scope: [],
    dropped: [],
    command: null,
    elapsedMs: null,
    exitCode: null,
    stderrTail: null,
    preferNotCovered: [],
    dryRunFailure: null,
  };

  let unjudged: NotJudged[] | null = null;
  try {
    const index = values.mutate === undefined ? loadTestIndex(cwd) : [];
    const scope: Scope =
      values.mutate !== undefined
        ? {
            kind: "ranges",
            ranges: values.mutate.split(","),
            testFiles: [],
            changedTests: [],
          }
        : scopeFor(base ?? DEFAULT_BASE, cwd, index);

    let ranges: string[] = [];
    let testFiles: string[] = [];
    let changedTests: string[] = [];
    if (scope.kind === "ranges") {
      ranges = scope.ranges;
      testFiles = scope.testFiles;
      changedTests = scope.changedTests;
    } else if (scope.kind === "coverage") {
      testFiles = scope.testFiles;
      changedTests = scope.testFiles;
      rmSync(path.join(cwd, COVERAGE_DIR), { recursive: true, force: true });
      const args = [
        "pnpm",
        "exec",
        "vitest",
        "--run",
        "--coverage.enabled",
        "--coverage.provider=v8",
        "--coverage.reporter=json",
        `--coverage.reportsDirectory=${COVERAGE_DIR}`,
        ...scope.testFiles,
      ];
      const coverageTimeLeft = timeLeft();
      const started = Date.now();
      const finished =
        coverageTimeLeft > 0
          ? await runInGroup(args, cwd, coverageTimeLeft)
          : null;
      const coverageFile = path.join(cwd, COVERAGE_DIR, "coverage-final.json");
      if (
        finished === null ||
        finished.exitCode !== 0 ||
        !existsSync(coverageFile)
      ) {
        emit(
          summarize(null, {
            ...empty,
            outcome:
              finished === null || finished.timedOut
                ? "overrun"
                : "runner-failed",
            command: finished === null ? null : args.join(" "),
            elapsedMs: finished === null ? null : Date.now() - started,
            exitCode: finished === null ? null : finished.exitCode,
            stderrTail: finished === null ? null : finished.stderrTail,
            preferNotCovered: preferNotCoveredFor(null, prefer),
            dryRunFailure: null,
          }),
          cwd,
        );
        return;
      }
      ranges = rangesFromCoverage(
        JSON.parse(readFileSync(coverageFile, "utf8")),
        cwd,
        index,
      );
    }

    const mutants = ranges.length > 0 ? await listMutants(ranges, cwd) : [];
    const counted = countPerLine(ranges, mutants);
    if (!counted.some((entry) => entry.count > 0)) {
      emit(
        summarize(null, {
          ...empty,
          scope: ranges,
          preferNotCovered: preferNotCoveredFor(counted, prefer),
        }),
        cwd,
      );
      return;
    }

    const { kept, dropped, startable } = planStrykerRun(counted, CAP, prefer);
    if (!startable) {
      emit(
        summarize(null, {
          ...empty,
          outcome: "nothing-kept",
          scope: ranges,
          dropped,
          preferNotCovered: preferNotCoveredFor(counted, prefer),
        }),
        cwd,
      );
      return;
    }

    const keptMutants = mutantsStartingIn(mutants, kept);
    const claimed =
      values.mutate === undefined ? mutantsStartingIn(keptMutants, prefer) : [];
    unjudged = notJudgedEntries(
      keptMutants.map((mutant) => ({
        mutant,
        claimed: claimed.includes(mutant),
        fate: { reason: "no result" },
      })),
    );
    rmSync(path.join(cwd, RESULTS_DIR), { recursive: true, force: true });
    let commands = 0;
    const judgement = await judgeMutants(
      {
        mutants: keptMutants,
        claimed,
        ranges: kept,
        testFiles,
        changedTests,
        testOnly: scope.kind === "coverage",
      },
      (mutate, tests) =>
        runStryker(mutate, tests, {
          cwd,
          resultsFile: path.join(RESULTS_DIR, `${++commands}.jsonl`),
          timeLeftMs: timeLeft(),
        }),
    );
    emit(
      summarize(judgement, {
        ...judgement.run,
        base,
        scope: ranges,
        dropped,
        preferNotCovered: preferNotCoveredFor(counted, prefer),
      }),
      cwd,
    );
  } catch (error) {
    emit(
      summarize(unjudged && { judged: [], notJudged: unjudged }, {
        ...empty,
        outcome: "runner-failed",
        stderrTail: error instanceof Error ? error.message : String(error),
        preferNotCovered: preferNotCoveredFor(null, prefer),
        dryRunFailure: null,
      }),
      cwd,
    );
    process.exitCode = 1;
  }
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  void main();
}
