import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import picomatch from "picomatch";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

import { repoPath } from "../test/repo-root.js";

const readJson = (...segments: string[]) =>
  JSON.parse(readFileSync(repoPath(...segments), "utf8")) as Record<
    string,
    unknown
  >;

const CONFIG = ".oxlintrc.json";

/**
 * Lints one file with the real configuration. The configuration is copied next
 * to it because overrides match paths relative to the configuration.
 */
const lintFixture = (file: string, source: string) => {
  const dir = mkdtempSync(join(tmpdir(), "lint-config-"));
  try {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), source);
    copyFileSync(repoPath("grill-room", CONFIG), join(dir, CONFIG));
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          target: "ES2022",
          module: "ESNext",
          jsx: "react-jsx",
        },
        include: [file],
      }),
    );
    const run = spawnSync(
      "pnpm",
      [
        "exec",
        "oxlint",
        "--type-aware",
        "--format=json",
        "-c",
        join(dir, CONFIG),
        dir,
      ],
      { cwd: repoPath("grill-room"), encoding: "utf8" },
    );
    const report = JSON.parse(run.stdout) as {
      diagnostics: Array<{ code: string }>;
      number_of_files: number;
    };
    return {
      status: run.status,
      files: report.number_of_files,
      rules: report.diagnostics.map(({ code }) => code),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const FLOATING_PROMISE = `async function save(): Promise<void> {}
export function run() {
  save();
}
`;

const HANDLED_PROMISES = `async function save(): Promise<void> {}
export async function run() {
  await save();
  void save();
  return save();
}
`;

const HOOK_IN_IF = `import { useState } from "react";
export function Panel({ open }: { open: boolean }) {
  if (open) {
    const [text] = useState("");
    return <p>{text}</p>;
  }
  return null;
}
`;

const MISSING_DEPENDENCY = `import { useEffect } from "react";
export function Panel({ title }: { title: string }) {
  useEffect(() => {
    document.title = title;
  }, []);
  return null;
}
`;

const STATE_SET_AT_ONCE = `import { useEffect, useState } from "react";
export function Panel({ title }: { title: string }) {
  const [shown, setShown] = useState("");
  useEffect(() => {
    setShown(title);
  }, [title]);
  return <p>{shown}</p>;
}
`;

const UNUSED_IMPORT = `import { join, sep } from "node:path";
export const separator = sep;
`;

const TYPE_PARAMETER_USED_ONCE = `export function first<T>(x: T): number {
  return x ? 1 : 0;
}
`;

const TYPE_PARAMETER_USED_TWICE = `export function same<T>(x: T): T {
  return x;
}
`;

interface LintCase {
  code: string;
  file: string;
  source: string;
  /** The rule that reports it, or null when lint passes. */
  rule: string | null;
}

const LINT_CASES: LintCase[] = [
  {
    code: "a promise that nothing handles",
    file: "server/save.ts",
    source: FLOATING_PROMISE,
    rule: "typescript(no-floating-promises)",
  },
  {
    code: "promises awaited, returned or marked with void",
    file: "server/save.ts",
    source: HANDLED_PROMISES,
    rule: null,
  },
  {
    code: "a hook inside an if, under app/",
    file: "app/components/panel.tsx",
    source: HOOK_IN_IF,
    rule: "react-hooks(rules-of-hooks)",
  },
  {
    code: "a hook inside an if, outside app/",
    file: "server/panel.tsx",
    source: HOOK_IN_IF,
    rule: null,
  },
  {
    code: "an effect that leaves out a dependency, under app/",
    file: "app/components/panel.tsx",
    source: MISSING_DEPENDENCY,
    rule: "react-hooks(exhaustive-deps)",
  },
  {
    code: "an effect that leaves out a dependency, outside app/",
    file: "server/panel.tsx",
    source: MISSING_DEPENDENCY,
    rule: null,
  },
  {
    code: "an effect that sets state at once",
    file: "app/components/panel.tsx",
    source: STATE_SET_AT_ONCE,
    rule: "react(set-state-in-effect)",
  },
  {
    code: "an unused import",
    file: "server/separator.ts",
    source: UNUSED_IMPORT,
    rule: "eslint(no-unused-vars)",
  },
  {
    code: "a type parameter used once",
    file: "server/first.ts",
    source: TYPE_PARAMETER_USED_ONCE,
    rule: "typescript(no-unnecessary-type-parameters)",
  },
  {
    code: "a type parameter used twice",
    file: "server/same.ts",
    source: TYPE_PARAMETER_USED_TWICE,
    rule: null,
  },
];

const isIgnored = picomatch(
  readJson("grill-room", CONFIG).ignorePatterns as string[],
  { dot: true },
);

/** The tracked `.ts` and `.tsx` files that lint reads, relative to `grill-room/`. */
const trackedSources = (): string[] => {
  const env = { ...process.env };
  for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"])
    delete env[name];
  return execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx"], {
    cwd: repoPath("grill-room"),
    env,
    encoding: "utf8",
  })
    .split("\0")
    .filter(
      (file) =>
        file !== "" &&
        !isIgnored(file) &&
        existsSync(repoPath("grill-room", file)),
    );
};

const MENTIONS_DISABLE = /(?:es|ox)lint-disable/;
const EXCEPTION =
  /^ oxlint-disable-next-line [a-z][a-z-]*(?:\/[a-z][a-z-]*)? -- \S/;

/** The comments that switch lint off, in any form. */
const lintComments = (file: string, source: string) => {
  const { comments, errors } = parseSync(file, source);
  if (errors.length > 0) throw new Error(`${file} does not parse`);
  return comments.filter(({ value }) => MENTIONS_DISABLE.test(value));
};

/** The comments that switch lint off in any form but the allowed one, as `file:line`. */
const badExceptions = (file: string, source: string): string[] =>
  lintComments(file, source)
    .filter(({ type, value, start }) => {
      const lineStart = source.lastIndexOf("\n", start - 1) + 1;
      const onItsOwnLine = source.slice(lineStart, start).trim() === "";
      return !(type === "Line" && onItsOwnLine && EXCEPTION.test(value));
    })
    .map(({ start }) => `${file}:${source.slice(0, start).split("\n").length}`);

const COMMENT_CASES: Array<{ form: string; source: string; allowed: boolean }> =
  [
    {
      form: "a next-line comment with a rule and a reason",
      source: "// oxlint-disable-next-line no-eval -- the reason\nrun();\n",
      allowed: true,
    },
    {
      form: "the same, indented, with a plugin's rule",
      source:
        "{\n  // oxlint-disable-next-line react/exhaustive-deps -- the reason\n  run();\n}\n",
      allowed: true,
    },
    {
      form: "a next-line comment without a reason",
      source: "// oxlint-disable-next-line no-eval\nrun();\n",
      allowed: false,
    },
    {
      form: "a next-line comment with an empty reason",
      source: "// oxlint-disable-next-line no-eval -- \nrun();\n",
      allowed: false,
    },
    {
      form: "a next-line comment without a rule",
      source: "// oxlint-disable-next-line -- the reason\nrun();\n",
      allowed: false,
    },
    {
      form: "a next-line comment after code",
      source: "run(); // oxlint-disable-next-line no-eval -- the reason\n",
      allowed: false,
    },
    {
      form: "a same-line comment",
      source: "run(); // oxlint-disable-line no-eval -- the reason\n",
      allowed: false,
    },
    {
      form: "a block comment",
      source: "/* oxlint-disable no-eval -- the reason */\nrun();\n",
      allowed: false,
    },
    {
      form: "an eslint next-line comment with a rule and a reason",
      source: "// eslint-disable-next-line no-eval -- the reason\nrun();\n",
      allowed: false,
    },
    {
      form: "an eslint block comment",
      source: "/* eslint-disable */\nrun();\n",
      allowed: false,
    },
    {
      form: "the same words inside a string",
      source:
        'run("// eslint-disable-next-line no-eval", `\n/* oxlint-disable */`);\n',
      allowed: true,
    },
  ];

describe("oxlint adoption", () => {
  it("the configuration", () => {
    expect(readJson("grill-room", CONFIG)).toEqual({
      plugins: ["typescript", "unicorn", "oxc", "react"],
      categories: { correctness: "error" },
      rules: {
        "typescript/no-unnecessary-type-parameters": "error",
        "typescript/no-floating-promises": "error",
        "react/exhaustive-deps": "off",
      },
      overrides: [
        {
          files: ["app/**"],
          rules: {
            "react/rules-of-hooks": "error",
            "react/exhaustive-deps": "error",
          },
        },
      ],
      ignorePatterns: ["e2e/fixtures/**", ".agents/**"],
    });
  });

  it("package.json pins oxlint and runs it type-aware", () => {
    const pkg = readJson("grill-room", "package.json") as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts.lint).toBe("oxlint --type-aware");
    expect(pkg.devDependencies.oxlint).toBe("1.87.0");
    expect(pkg.devDependencies["oxlint-tsgolint"]).toBe("7.0.2004");
  });

  describe("what lint reports", () => {
    for (const { code, file, source, rule } of LINT_CASES) {
      it(`${code}: ${rule ?? "passes"}`, () => {
        expect(lintFixture(file, source)).toEqual({
          status: rule === null ? 0 : 1,
          files: 1,
          rules: rule === null ? [] : [rule],
        });
      }, 30_000);
    }
  });

  describe("every exception says why", () => {
    for (const { form, source, allowed } of COMMENT_CASES) {
      it(`${form}: ${allowed ? "allowed" : "not allowed"}`, () => {
        expect(badExceptions("sample.ts", source)).toEqual(
          allowed ? [] : ["sample.ts:1"],
        );
      });
    }

    it("in every tracked file", () => {
      const files = trackedSources();
      expect(files).toContain("scripts/lint-config.test.ts");
      expect(
        files.flatMap((file) =>
          badExceptions(
            file,
            readFileSync(repoPath("grill-room", file), "utf8"),
          ),
        ),
      ).toEqual([]);
    }, 30_000);
  });

  it("no file turns off set-state-in-effect", () => {
    const files = trackedSources();
    expect(files).toContain("app/components/output/build-record-form.tsx");
    expect(
      files.filter((file) =>
        lintComments(
          file,
          readFileSync(repoPath("grill-room", file), "utf8"),
        ).some(({ value }) => value.includes("set-state-in-effect")),
      ),
    ).toEqual([]);
  }, 30_000);

  it("no file is hidden from the typecheck", () => {
    const files = new Set(trackedSources());
    const hidden = [...files].filter(
      (file) => file.endsWith(".tsx") && files.has(file.slice(0, -1)),
    );
    expect(files.size).toBeGreaterThan(0);
    expect(hidden).toEqual([]);
  });
});
