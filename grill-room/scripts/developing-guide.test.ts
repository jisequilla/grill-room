import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { repoPath } from "../test/repo-root.js";

const APP = repoPath("grill-room");

const guide = readFileSync(repoPath("grill-room", "DEVELOPING.md"), "utf8");

const FENCED_BLOCK = /^```[^\n]*\n([\s\S]*?)^```$/gm;

const fencedBlocks = [...guide.matchAll(FENCED_BLOCK)].map((block) => block[1]);

/** The texts in single backticks outside code blocks. */
const backticked = [
  ...guide.replace(FENCED_BLOCK, "").matchAll(/`([^`]+)`/g),
].map((span) => span[1]);

const gitEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
    delete env[name];
  return env;
};

/** Every tracked file and folder under `root`, relative to it. */
const trackedUnder = (root: string): Set<string> => {
  const tracked = new Set<string>();
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    env: gitEnv(),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }).split("\0");
  for (const file of files) {
    for (let entry = file; entry !== "" && entry !== "."; ) {
      tracked.add(entry);
      entry = path.posix.dirname(entry);
    }
  }
  return tracked;
};

const inApp = trackedUnder(APP);
const inRepository = trackedUnder(repoPath());

/** The paths the reader of the guide is told to create, each with its reason. */
const TO_BE_CREATED = new Map([
  [
    "server/routes/api/",
    "where a route-only endpoint goes; the app has none yet",
  ],
]);

type Source = "text" | "tree";

const isIgnoredByGit = (file: string): boolean =>
  spawnSync("git", ["check-ignore", "-q", "--", file], {
    cwd: APP,
    env: gitEnv(),
  }).status === 0;

const isTracked = (file: string, source: Source): boolean => {
  const bare = file.replace(/\/$/, "");
  const fromApp = path.posix.join("grill-room", bare);
  return (
    inApp.has(bare) ||
    inRepository.has(fromApp) ||
    (source === "text" && inRepository.has(bare))
  );
};

const judgePath = (file: string, source: Source): "accepted" | "reported" =>
  isTracked(file, source) ||
  isIgnoredByGit(file) ||
  (source === "text" && TO_BE_CREATED.has(file))
    ? "accepted"
    : "reported";

const isPath = (text: string): boolean => {
  const [first] = text.split("/");
  return (
    !/[\s*<$]/.test(text) &&
    (first === ".." || inApp.has(first) || inRepository.has(first))
  );
};

/** The names in the tree of "Directory Structure", each with its parents in front. */
const treePaths = (): string[] => {
  const section = guide.split("\n## Directory Structure\n")[1] ?? "";
  const tree = [...section.matchAll(FENCED_BLOCK)][0]?.[1] ?? "";
  const parents: string[] = [];
  const paths: string[] = [];
  for (const line of tree.split("\n")) {
    const entry = /^( *)([^\s#]+)/.exec(line);
    if (!entry) continue;
    const depth = entry[1].length / 2;
    const name = entry[2];
    parents.length = depth;
    const full = `${parents.join("")}${name}`;
    parents.push(name);
    if (!name.includes("*")) paths.push(full);
  }
  return paths;
};

const codeTexts = [...backticked, ...fencedBlocks];

const namesAfter = (tool: string): string[] =>
  codeTexts.flatMap((text) =>
    [
      ...text.matchAll(new RegExp(`(?<![\\w-])${tool} ([a-z][\\w:-]*)`, "g")),
    ].map((command) => command[1]),
  );

const unknownCommands = (): string[] => {
  const { scripts } = JSON.parse(
    readFileSync(repoPath("grill-room", "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  const pnpmNames = new Set([
    ...Object.keys(scripts),
    ...readdirSync(repoPath("grill-room", "node_modules", ".bin")),
    "install",
    "exec",
    "action",
  ]);
  const recipes = new Set(
    [
      ...readFileSync(repoPath("justfile"), "utf8").matchAll(
        /^([a-z_][\w-]*)(?: [^:=\n]*)?:(?!=)/gm,
      ),
    ].map((recipe) => recipe[1]),
  );
  return [
    ...namesAfter("pnpm")
      .filter((name) => !pnpmNames.has(name))
      .map((name) => `pnpm ${name}`),
    ...namesAfter("just")
      .filter((name) => !recipes.has(name))
      .map((name) => `just ${name}`),
  ];
};

describe("DEVELOPING.md", () => {
  it("every command in the guide exists", () => {
    expect(namesAfter("pnpm")).toContain("test");
    expect(namesAfter("just")).toContain("check");

    expect(unknownCommands()).toEqual([]);
  });

  it("every path in the guide exists", () => {
    const inText = backticked.filter(isPath);
    const inTree = treePaths();
    expect(inText).toContain("server/db/migrations.ts");
    expect(inTree).toContain("app/routes/_index.tsx");

    expect([
      ...inText.filter((file) => judgePath(file, "text") === "reported"),
      ...inTree.filter((file) => judgePath(file, "tree") === "reported"),
    ]).toEqual([]);
    expect(inText).toContain(".github/workflows/checks.yml");
    expect(inText).toContain("../docs/spikes/claude-code-harness.md");
  }, 30_000);

  describe("what a path is judged as", () => {
    const cases: Array<{
      file: string;
      source: Source;
      verdict: "accepted" | "reported";
    }> = [
      {
        file: "server/interviewer/fake.ts",
        source: "text",
        verdict: "accepted",
      },
      {
        file: ".github/workflows/checks.yml",
        source: "text",
        verdict: "accepted",
      },
      { file: ".git-blame-ignore-revs", source: "text", verdict: "accepted" },
      {
        file: "../docs/spikes/claude-code-harness.md",
        source: "text",
        verdict: "accepted",
      },
      { file: "e2e/artifacts/", source: "text", verdict: "accepted" },
      { file: "data/pglite/", source: "tree", verdict: "accepted" },
      { file: "server/routes/api/", source: "text", verdict: "accepted" },
      { file: "server/lib/", source: "tree", verdict: "reported" },
      { file: "server/routes/api/", source: "tree", verdict: "reported" },
      { file: "lib/", source: "tree", verdict: "reported" },
      { file: "docs/", source: "tree", verdict: "reported" },
      {
        file: ".agents/skills/extensions/SKILL.md",
        source: "text",
        verdict: "reported",
      },
    ];

    for (const { file, source, verdict } of cases) {
      it(`${file} in the ${source}: ${verdict}`, () => {
        expect(judgePath(file, source)).toBe(verdict);
      });
    }
  });

  it("the guide describes no chat page", () => {
    expect(
      [
        "AgentKit",
        "sendToAgentChat",
        "agentChat",
        "Chat-First",
        "chat page",
      ].filter((words) => guide.includes(words)),
    ).toEqual([]);
  });

  it("the guide names the checks", () => {
    expect(
      [
        "just check",
        "just e2e",
        "just e2e-demo",
        "pnpm test:mutate",
        ".github/workflows/checks.yml",
      ].filter((text) => !backticked.includes(text)),
    ).toEqual([]);
  });
});
