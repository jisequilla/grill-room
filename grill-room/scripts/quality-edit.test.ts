import { spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  type HookCheckout,
  type RunResult,
  createHookCheckouts,
} from "../test/hook-checkouts.js";
import { repoPath } from "../test/repo-root.js";

vi.setConfig({ testTimeout: 120_000 });

const HOOK = ".claude/hooks/quality-edit.sh";

const UNFORMATTED = "export const  a = 'x'\n";
const FORMATTED = 'export const a = "x";\n';
const FINDING = "export function run() {\n  const unused = 1;\n}\n";
const STABLE_ON_THIRD_PASS = `export async function loadRuleConflictLists(
  sessionId: string,
): Promise<{ ruleConflicts: PreviewRuleConflict[]; acceptedRuleConflicts: PreviewAcceptedRuleConflict[] }> {
  return load(sessionId);
}
`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const SILENT: RunResult = { code: 0, output: "" };

const checkouts = createHookCheckouts();

/** Runs the hook as Claude Code does after an edit of `name` in `checkout`. */
const runHook = (
  checkout: HookCheckout,
  name: string,
  env: NodeJS.ProcessEnv = {},
): RunResult & { stdout: string } => {
  const run = spawnSync(repoPath(HOOK), {
    cwd: checkout.root,
    env: { ...checkout.env, CLAUDE_PROJECT_DIR: checkout.root, ...env },
    input: JSON.stringify({
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: checkout.path(name) },
    }),
    encoding: "utf8",
  });
  return { code: run.status, output: run.stderr, stdout: run.stdout };
};

describe("an edited file", () => {
  it("is formatted in silence when it has no findings", () => {
    const checkout = checkouts.create();
    checkout.write("grill-room/server/$id.ts", UNFORMATTED);

    expect(runHook(checkout, "grill-room/server/$id.ts")).toEqual({
      ...SILENT,
      stdout: "",
    });
    expect(checkout.read("grill-room/server/$id.ts")).toBe(FORMATTED);
  });

  it("is formatted by the app's configuration, not by its folder's own", () => {
    const checkout = checkouts.create();
    checkout.write("grill-room/sub/.oxfmtrc.json", '{ "singleQuote": true }\n');
    checkout.write("grill-room/sub/a.ts", UNFORMATTED);

    expect(runHook(checkout, "grill-room/sub/a.ts")).toMatchObject(SILENT);
    expect(checkout.read("grill-room/sub/a.ts")).toBe(FORMATTED);
  });

  it.each(["--write.ts", "!a.ts"])("%s is read as a file name", (file) => {
    const checkout = checkouts.create();
    checkout.write(`grill-room/${file}`, UNFORMATTED + FINDING);

    const { code, output } = runHook(checkout, `grill-room/${file}`);

    expect(checkout.read(`grill-room/${file}`)).toBe(FORMATTED + FINDING);
    expect(code).toBe(2);
    expect(output).toContain(`${file}:3:9: Variable 'unused'`);
  });

  it.skipIf(!existsSync(repoPath("GRILL-ROOM")))(
    "is formatted when its path has other capitals than the disk",
    () => {
      const checkout = checkouts.create();
      checkout.write("grill-room/server/a.ts", UNFORMATTED);

      expect(runHook(checkout, "GRILL-ROOM/Server/a.ts")).toMatchObject(SILENT);
      expect(checkout.read("grill-room/server/a.ts")).toBe(FORMATTED);
    },
  );

  it("is stable afterwards when the formatter needs three passes", () => {
    const checkout = checkouts.create();
    checkout.write("grill-room/slow.ts", STABLE_ON_THIRD_PASS);

    runHook(checkout, "grill-room/slow.ts");

    const check = spawnSync(
      "pnpm",
      ["fmt:check", checkout.path("grill-room/slow.ts")],
      { cwd: repoPath("grill-room"), encoding: "utf8" },
    );
    expect(check.stdout).toContain("on 1 files");
    expect(check.status).toBe(0);
  });

  it("is formatted, and its lint finding is reported", () => {
    const checkout = checkouts.create();
    checkout.write("grill-room/a.ts", UNFORMATTED + FINDING);

    const { code, output } = runHook(checkout, "grill-room/a.ts");

    expect(code).toBe(2);
    expect(output).toContain("a.ts:3:9: Variable 'unused'");
    expect(checkout.read("grill-room/a.ts")).toBe(FORMATTED + FINDING);
  });

  it("keeps an unused import and a useless spread, and both are reported", () => {
    const checkout = checkouts.create();
    const source =
      'import { join } from "node:path";\n\nexport const a = [...[1, 2]];\n';
    checkout.write("grill-room/a.ts", source);

    const { code, output } = runHook(checkout, "grill-room/a.ts");

    expect(code).toBe(2);
    expect(output).toContain("a.ts:1:10: Identifier 'join'");
    expect(output).toContain("(no-useless-spread)");
    expect(checkout.read("grill-room/a.ts")).toBe(source);
  });

  it("in a linked worktree gets the worktree's configuration", () => {
    const main = checkouts.create();
    const worktree = main.addWorktree();
    main.write("grill-room/.oxfmtrc.json", '{ "singleQuote": true }\n');
    main.write(
      "grill-room/.oxlintrc.json",
      '{ "rules": { "no-unused-vars": "off" } }\n',
    );
    main.write("grill-room/a.ts", UNFORMATTED);
    worktree.write("grill-room/a.ts", UNFORMATTED + FINDING);
    const statusOfMain = main.git("status", "--porcelain");

    const { code, output } = runHook(worktree, "grill-room/a.ts", {
      CLAUDE_PROJECT_DIR: main.root,
    });

    expect(worktree.read("grill-room/a.ts")).toBe(FORMATTED + FINDING);
    expect(code).toBe(2);
    expect(output).toContain("a.ts:3:9: Variable 'unused'");
    expect(main.read("grill-room/a.ts")).toBe(UNFORMATTED);
    expect(main.git("status", "--porcelain")).toBe(statusOfMain);
  });

  describe.each(["installed", "missing"])("with node_modules %s", (tools) => {
    it.each([
      ["outside grill-room/", "docs/a.ts"],
      ["ignored by git", "grill-room/.generated/a.ts"],
    ])("is left alone when it is %s", (_, name) => {
      const checkout = checkouts.create();
      if (tools === "missing") checkout.remove("grill-room/node_modules");
      checkout.write(name, UNFORMATTED + FINDING);

      expect(runHook(checkout, name)).toMatchObject(SILENT);
      expect(checkout.read(name)).toBe(UNFORMATTED + FINDING);
    });
  });

  it("is left alone when the tools do not support its type", () => {
    const checkout = checkouts.create();
    const image = checkout.path("grill-room/public/a.png");
    mkdirSync(dirname(image), { recursive: true });
    writeFileSync(image, PNG);

    expect(runHook(checkout, "grill-room/public/a.png")).toMatchObject(SILENT);
    expect(readFileSync(image).equals(PNG)).toBe(true);
  });

  it("is linted when it is a .mts file", () => {
    const checkout = checkouts.create();
    checkout.write("grill-room/a.mts", FINDING);

    const { code, output } = runHook(checkout, "grill-room/a.mts");

    expect(code).toBe(2);
    expect(output).toContain("a.mts:2:9: Variable 'unused'");
  });

  it("that does not parse is left alone, with the formatter's error", () => {
    const checkout = checkouts.create();
    const source = "export const  = ;\n";
    checkout.write("grill-room/a.ts", source);

    const { code, output } = runHook(checkout, "grill-room/a.ts");

    expect(code).toBe(2);
    expect(output).toContain("oxfmt could not format a.ts");
    expect(output).toContain("Unexpected token");
    expect(checkout.read("grill-room/a.ts")).toBe(source);
  });

  it.each(["a.ts", "a.png"])(
    "%s gets the install command when node_modules is missing",
    (file) => {
      const main = checkouts.create();
      const worktree = main.addWorktree();
      worktree.remove("grill-room/node_modules");
      worktree.write(`grill-room/${file}`, UNFORMATTED);

      const { code, output } = runHook(worktree, `grill-room/${file}`, {
        CLAUDE_PROJECT_DIR: main.root,
      });

      expect(code).toBe(2);
      expect(output).toContain(
        `(cd ${worktree.path("grill-room")} && pnpm install --frozen-lockfile)`,
      );
      expect(worktree.read(`grill-room/${file}`)).toBe(UNFORMATTED);
    },
  );

  it("is linted without no-redundant-type-constituents when the generated types are missing", () => {
    const checkout = checkouts.create();
    const name = "grill-room/server/a.ts";
    const redundant = "export type T = unknown | string;\n";
    checkout.write(name, UNFORMATTED + redundant);
    expect(runHook(checkout, name).output).toContain(
      "no-redundant-type-constituents",
    );

    checkout.remove("grill-room/.generated");
    checkout.write(name, UNFORMATTED + redundant);
    expect(runHook(checkout, name)).toMatchObject(SILENT);
    expect(checkout.read(name)).toBe(FORMATTED + redundant);

    checkout.write(name, redundant + FINDING);
    const { code, output } = runHook(checkout, name);
    expect(code).toBe(2);
    expect(output).toContain("Variable 'unused'");
  });

  it.each(["grill-room/a.ts", "docs/a.ts"])(
    "%s gets a message when jq is not installed",
    (name) => {
      const checkout = checkouts.create();
      checkout.write(name, UNFORMATTED);
      mkdirSync(checkout.path("empty"));

      const { code, output } = runHook(checkout, name, {
        PATH: checkout.path("empty"),
      });

      expect(code).toBe(2);
      expect(output).toContain("jq is missing");
      expect(checkout.read(name)).toBe(UNFORMATTED);
    },
  );
});

describe("the hook is registered", () => {
  it("for Edit and Write, next to the session hook", () => {
    const settings = JSON.parse(
      readFileSync(repoPath(".claude/settings.json"), "utf8"),
    ) as { hooks: unknown };

    expect(settings.hooks).toEqual({
      SessionStart: [
        {
          matcher: "",
          hooks: [{ type: "command", command: "bd prime --hook-json" }],
        },
      ],
      PostToolUse: [
        {
          matcher: "Edit|Write",
          hooks: [
            {
              type: "command",
              command: `"$CLAUDE_PROJECT_DIR"/${HOOK}`,
              timeout: 60,
            },
          ],
        },
      ],
    });
    expect(() => accessSync(repoPath(HOOK), constants.X_OK)).not.toThrow();
  });
});
