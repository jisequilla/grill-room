import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import { repoPath } from "../test/repo-root.js";

const readJson = (...segments: string[]) =>
  JSON.parse(readFileSync(repoPath(...segments), "utf8")) as Record<
    string,
    unknown
  >;

const GOOD = "export const a = 1;\n";
const BAD = "export const a=1\n";
const UNPARSEABLE = "export const = {\n";
const STABLE_ON_THIRD_PASS = `export async function loadRuleConflictLists(
  sessionId: string,
): Promise<{ ruleConflicts: PreviewRuleConflict[]; acceptedRuleConflicts: PreviewAcceptedRuleConflict[] }> {
  return load(sessionId);
}
`;

const TOOL_TIMEOUT_MS = 120_000;

describe("fmt and fmt:check", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "format-config-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (name: string, source: string) =>
    writeFileSync(join(dir, name), source);
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  const run = (script: "fmt" | "fmt:check") => {
    const result = spawnSync("pnpm", [script, dir], {
      cwd: repoPath("grill-room"),
      encoding: "utf8",
    });
    return { code: result.status, output: result.stdout + result.stderr };
  };

  it(
    "a good file passes the check and is left alone",
    () => {
      write("good.ts", GOOD);

      expect(run("fmt:check").code).toBe(0);
      expect(run("fmt").code).toBe(0);
      expect(read("good.ts")).toBe(GOOD);
    },
    TOOL_TIMEOUT_MS,
  );

  it(
    "a bad file fails the check by name, and fmt fixes it",
    () => {
      write("good.ts", GOOD);
      write("bad.ts", BAD);

      const before = run("fmt:check");
      expect(before.code).not.toBe(0);
      expect(before.output).toContain("bad.ts");
      expect(before.output).not.toContain("good.ts");
      expect(read("bad.ts")).toBe(BAD);

      expect(run("fmt").code).toBe(0);
      expect(read("bad.ts")).toBe(GOOD);
      expect(run("fmt:check").code).toBe(0);
    },
    TOOL_TIMEOUT_MS,
  );

  it(
    "a file that does not parse fails both by name",
    () => {
      write("broken.ts", UNPARSEABLE);

      for (const script of ["fmt", "fmt:check"] as const) {
        const result = run(script);
        expect(result.code).not.toBe(0);
        expect(result.output).toContain("broken.ts");
      }
      expect(read("broken.ts")).toBe(UNPARSEABLE);
    },
    TOOL_TIMEOUT_MS,
  );

  it(
    "a file that needs more than one pass is stable after one fmt",
    () => {
      write("slow.ts", STABLE_ON_THIRD_PASS);

      expect(run("fmt")).toMatchObject({ code: 0 });
      expect(run("fmt:check").code).toBe(0);
    },
    TOOL_TIMEOUT_MS,
  );

  it(
    "a folder's own configuration does not replace grill-room's",
    () => {
      mkdirSync(join(dir, "nested"));
      write(join("nested", ".oxfmtrc.json"), '{ "semi": false }\n');
      write(join("nested", "good.ts"), GOOD);

      expect(run("fmt:check").code).toBe(0);
      expect(run("fmt").code).toBe(0);
      expect(read(join("nested", "good.ts"))).toBe(GOOD);
    },
    TOOL_TIMEOUT_MS,
  );
});

describe("the pass limit", () => {
  const formatUntilStable = async (
    ...steps: Parameters<(typeof import("./format.js"))["formatUntilStable"]>
  ) => (await import("./format.js")).formatUntilStable(...steps);

  let errors: string[];
  beforeEach(() => {
    errors = [];
    vi.spyOn(console, "error").mockImplementation((message: string) => {
      errors.push(message);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a file that settles on pass 10 passes after exactly 10 format calls", async () => {
    const format = vi.fn(() => 0);
    const code = await formatUntilStable(format, () => ({
      ok: true,
      files: format.mock.calls.length < 10 ? ["slow.ts"] : [],
    }));

    expect(code).toBe(0);
    expect(format).toHaveBeenCalledTimes(10);
    expect(errors).toEqual([]);
  });

  it("a file that never settles fails by name after exactly 10 format calls", async () => {
    const format = vi.fn(() => 0);
    const code = await formatUntilStable(format, () => ({
      ok: true,
      files: ["restless.ts"],
    }));

    expect(code).toBe(1);
    expect(format).toHaveBeenCalledTimes(10);
    expect(errors.join("\n")).toContain("restless.ts");
  });

  it("a format step that fails stops at once with its code", async () => {
    const format = vi.fn(() => 2);
    const listUnformatted = vi.fn(() => ({ ok: true as const, files: [] }));
    const code = await formatUntilStable(format, listUnformatted);

    expect(code).toBe(2);
    expect(format).toHaveBeenCalledTimes(1);
    expect(listUnformatted).not.toHaveBeenCalled();
  });

  it("a list step that fails stops at once with its code", async () => {
    const format = vi.fn(() => 0);
    const code = await formatUntilStable(format, () => ({
      ok: false,
      exitCode: 2,
    }));

    expect(code).toBe(2);
    expect(format).toHaveBeenCalledTimes(1);
  });
});

describe("the formatter covers everything", () => {
  it("the configuration has today's settings and no ignore list", () => {
    expect(readJson("grill-room", ".oxfmtrc.json")).toEqual({
      tabWidth: 2,
      useTabs: false,
      printWidth: 80,
      trailingComma: "all",
      proseWrap: "preserve",
      sortImports: true,
    });
    expect(existsSync(repoPath("grill-room", ".prettierignore"))).toBe(false);
  });

  it("package.json pins oxfmt and holds both commands", () => {
    const pkg = readJson("grill-room", "package.json") as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts.fmt).toBe("tsx scripts/format.ts");
    expect(pkg.scripts["fmt:check"]).toBe("oxfmt -c .oxfmtrc.json --check");
    expect(pkg.devDependencies.oxfmt).toBe("0.56.0");
  });
});

describe("just check and CI run the format check", () => {
  it("just check starts with a recipe that runs pnpm fmt:check", () => {
    const justfile = readFileSync(repoPath("justfile"), "utf8");
    const steps = /^check: (.+)$/m.exec(justfile)?.[1].split(" ");
    expect(steps).toEqual(["fmt-check", "typecheck", "lint", "test", "e2e"]);
    expect(justfile).toMatch(/^fmt-check:\n {4}pnpm fmt:check\n\n/m);
  });

  it("the CI checks job runs it before the typecheck", () => {
    const workflow = parse(
      readFileSync(repoPath(".github", "workflows", "checks.yml"), "utf8"),
    ) as { jobs: { checks: { steps: Array<{ run?: string }> } } };
    const commands = workflow.jobs.checks.steps.map((step) => step.run);
    expect(commands.filter((c) => /^pnpm (?!install)/.test(c ?? ""))).toEqual([
      "pnpm fmt:check",
      "pnpm typecheck",
      "pnpm lint",
      "pnpm test",
    ]);
  });
});
