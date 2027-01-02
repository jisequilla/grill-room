import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { repoPath } from "../test/repo-root.js";

const BUILDER = readFileSync(
  repoPath(".claude/templates/delegation/builder.md"),
  "utf8",
);

const FIX = readFileSync(
  repoPath(".claude/templates/delegation/fix.md"),
  "utf8",
);

const REVIEWER = readFileSync(
  repoPath(".claude/templates/delegation/reviewer.md"),
  "utf8",
);

const readTemplate = (path: string): string[] =>
  readFileSync(repoPath(path), "utf8").split("\n");

const MARKER = "<the Evidence entry test command>";

const REVERT_BLOCK = `scripts/revert-check.sh '(${MARKER})'`;

const REVERT_PARAGRAPH =
  "The script reads commits, not the working tree, so commit the change on the worktree branch before running it. Put your own test command in place of the marker, inside the parentheses, and run the line as one plain command from the worktree root. Keep the parentheses: the worktree guard refuses the script when its argument is a bare `bash <script>` (`docs/spikes/worktree-guard-probe.md`). The script moves to the worktree root, reverts every non-test file the branch changes against `origin/main`, runs your command there with `bash -c`, and re-applies the source even when the test fails or the run is interrupted. If the test command needs `grill-room/`, the line reads `scripts/revert-check.sh '(cd grill-room && <test command>)'`: one pair of parentheses around the whole command, never two, since `((` starts arithmetic in bash. Inside the command, use only double quotes. The red run is the script's output; the green run is a separate run of the same test command afterwards. A planted-bug line is the exception: its red run is the test with the planted edit applied.";

const FAILURE_BULLET =
  "- If the script prints `git apply -R failed` (exit 3) or `git apply failed` (exit 4), stop and report, quoting git's error. Never rebuild the change by hand.";

const REVIEWER_PARAGRAPH =
  "Put the Evidence entry's test command in place of the marker, inside the parentheses, and run the line as one plain Bash call. Run the line from the scratch worktree root. The script moves to the worktree root, and it re-applies the source even when the test fails. Keep the parentheses: the worktree guard refuses the script when its argument is a bare `bash <script>`. A command that needs `grill-room/` reads `(cd grill-room && <test command>)` inside them, one pair in all, never two, since `((` starts arithmetic in bash. Use only double quotes inside it.";

const REVIEWER_RED_RUN_LINE =
  "The red run is the Revert block with that command in place of the marker. The green run is the same command, run as `(<command>)`, after the block finishes. An entry that proves a planted-bug line is the exception: its red run is its quoted edit applied, as the rows below say, and the Revert block does not judge it.";

const REVIEWER_REVERTED_ROW =
  "| The test passes with the source reverted, on an entry that does not prove a planted-bug line | `blocker`. `evidence` is the block with that test command |";

const BUILDER_PLANTED_BULLET =
  "- **Prove a planted-bug line by planting it.** When an acceptance line names a planted bug, do not use the Revert block for it. Commit the change first. Then apply that edit in your working tree without committing it, run the line's test and confirm it fails on its own assertion, then undo the edit with `git checkout -- <file>` and run the test again. The Evidence entry quotes the planted edit as a diff, the red run and the green run.";

const BUILDER_SCREENSHOT_LINE =
  '  - Take "before" by running your screenshot script as the Revert block\'s test command, and "after" by running it again once the block finishes.';

const revertBlockOf = (text: string): string => {
  const lines = text.split("\n");
  const start = lines.indexOf("### Revert");
  const open = lines.indexOf("```bash", start);
  const close = lines.indexOf("```", open + 1);
  return lines.slice(open + 1, close).join("\n");
};

const lineStarting = (text: string, prefix: string): string | undefined =>
  text.split("\n").find((l) => l.startsWith(prefix));

const EVIDENCE_BULLET =
  '- `## Evidence`: one entry per numbered acceptance line. Each entry gives the acceptance number, the test file and test name, the source ranges the test covers (written as under "Evidence ranges" below), the quoted red run and the quoted green run. For a test-only PR, the entry quotes that line from the Revert block and gives the covered ranges. For a UI change, it also names the absolute folder of the screenshots and the exact command that regenerates them. For a planted-bug line, the red run is the run with the planted edit applied, and the entry quotes that edit as a diff.';

const EXPECTED_ROWS: Array<[string, boolean]> = [
  ["grill-room/server/a.ts:10-20", true],
  ["grill-room/server/a.ts:7-7", true],
  ["grill-room/server/a.ts:10-20,grill-room/server/a.ts:40-52", true],
  [".claude/workflows/ticket-build-review-loop.js:102-107", true],
  ["grill-room/server/a.ts:7", false],
  ["brief-grounding.ts:701-705", false],
  [":663-667", false],
  ["grill-room/x.ts:1-5,9-12", false],
  ["/Users/me/repo/grill-room/x.ts:1-5", false],
];

const RANGE_PIECE = /^(?:[^/\s,:]+\/)+[^/\s,:]+:\d+-\d+$/;
const PREFER_ARGUMENT = /^(.+):(\d+)-(\d+)$/;

const parseRows = (): Array<[string, boolean]> =>
  BUILDER.split("\n").flatMap((line) => {
    const m = /^\| `([^`]+)` \| (yes|no) \|$/.exec(line);
    return m ? [[m[1], m[2] === "yes"] as [string, boolean]] : [];
  });

const accepted = (range: string): boolean =>
  range.split(",").every((piece) => RANGE_PIECE.test(piece));

describe("builder.md", () => {
  it("the Evidence bullet", () => {
    const bullet = BUILDER.split("\n").find((l) =>
      l.startsWith("- `## Evidence`"),
    );
    expect(bullet).toBe(EVIDENCE_BULLET);
  });

  it("the Evidence ranges table", () => {
    expect(BUILDER).toContain("### Evidence ranges");
    expect(parseRows()).toEqual(EXPECTED_ROWS);
  });

  it("each row of the Evidence ranges table agrees with the range check", () => {
    const rows = parseRows();
    expect(rows).toHaveLength(9);
    for (const [range, flag] of rows) {
      expect({ range, accepted: accepted(range) }).toEqual({
        range,
        accepted: flag,
      });
    }
  });

  it("accepted ranges survive the Mutate prompt's prefix strip", () => {
    const rows = parseRows();
    expect(rows).toHaveLength(9);
    const candidates = rows.filter(
      ([range, flag]) => flag && range.startsWith("grill-room/"),
    );
    expect(candidates.length).toBeGreaterThan(0);
    for (const [range] of candidates) {
      for (const piece of range.split(",")) {
        const stripped = piece.replace(/^grill-room\//, "");
        expect(stripped).toMatch(PREFER_ARGUMENT);
        expect(stripped.startsWith("grill-room/")).toBe(false);
      }
    }
  });

  it("the planted-bug bullet", () => {
    const lines = BUILDER.split("\n");
    const prove = lines.findIndex((l) =>
      l.startsWith("- **Prove each acceptance line.**"),
    );
    expect(prove).toBeGreaterThan(-1);
    expect(lines[prove + 1]).toBe(BUILDER_PLANTED_BULLET);
  });

  it("the screenshot before line", () => {
    expect(lineStarting(BUILDER, '  - Take "before"')).toBe(
      BUILDER_SCREENSHOT_LINE,
    );
  });

  it("the pnpm rules", () => {
    const lines = BUILDER.split("\n");
    expect(
      lines.find((l) => l.startsWith("- If `node_modules` is missing")),
    ).toBe(
      "- If `node_modules` is missing, run `(cd grill-room && pnpm install --frozen-lockfile)` first.",
    );
    expect(lines.find((l) => l.startsWith("- Never pass `--pm-on-fail`"))).toBe(
      "- Never pass `--pm-on-fail` to pnpm. If pnpm says the project is configured to use a different pnpm version, stop and report the message: another pnpm version rewrites `grill-room/pnpm-workspace.yaml`.",
    );
  });

  it("placeholders", () => {
    const found = new Set(BUILDER.match(/\{\{\s*\w+\s*\}\}/g) ?? []);
    for (const p of found) {
      expect(["{{bead}}", "{{title}}", "{{ticket}}"]).toContain(
        p.replace(/\s/g, ""),
      );
    }
  });
});

describe("Revert block", () => {
  it.each([
    ["builder.md", BUILDER],
    ["fix.md", FIX],
    ["reviewer.md", REVIEWER],
  ])("is identical in %s", (_name, text) => {
    expect(revertBlockOf(text)).toBe(REVERT_BLOCK);
  });

  it("is a single call to scripts/revert-check.sh", () => {
    for (const text of [BUILDER, FIX, REVIEWER]) {
      const block = revertBlockOf(text);
      expect(block.split("\n")).toEqual([
        "scripts/revert-check.sh '(<the Evidence entry test command>)'",
      ]);
    }
  });
});

describe("Revert paragraph", () => {
  it("builder.md and fix.md end with the separate green run", () => {
    for (const text of [BUILDER, FIX]) {
      const line = lineStarting(
        text,
        "The script reads commits, not the working tree",
      );
      expect(line).toBe(REVERT_PARAGRAPH);
    }
  });
});

describe("Revert failure bullet", () => {
  it("builder.md and fix.md name the printed line", () => {
    for (const text of [BUILDER, FIX]) {
      const line = lineStarting(
        text,
        "- If the script prints `git apply -R failed`",
      );
      expect(line).toBe(FAILURE_BULLET);
    }
  });
});

const REVERT_TEST_FILES_BULLET =
  "- Test files, snapshots, shell tests named `test-*.sh` and anything under an `e2e/` or `test/` folder stay in place while the source is reverted, so the new test runs against the old source.";

describe("Revert test-files bullet", () => {
  it("builder.md and fix.md name test-*.sh", () => {
    for (const text of [BUILDER, FIX]) {
      const line = lineStarting(text, "- Test files, snapshots");
      expect(line).toBe(REVERT_TEST_FILES_BULLET);
    }
  });
});

describe("fix.md", () => {
  it("the Verify, push and report heading", () => {
    const lines = FIX.split("\n");
    const h = lines.indexOf("## Verify, push and report");
    expect(h).toBeGreaterThan(-1);
    expect(
      lines.filter((l) => l === "## Verify, push and report"),
    ).toHaveLength(1);
    expect(lines.slice(h, h + 3)).toEqual([
      "## Verify, push and report",
      "",
      "Run the ticket's Verify commands in the foreground, and let each one finish before you report. A result that says verification is still running is not a result.",
    ]);
    expect(lines.indexOf("## Evidence and the PR body")).toBeLessThan(h);
    expect(
      lines.findIndex((l) => l.startsWith("- Update the PR body with")),
    ).toBeLessThan(h);
  });
});

describe("reviewer.md", () => {
  const lines = REVIEWER.split("\n");

  it("reviewer.md: the mutation step runs in the foreground", () => {
    expect(
      lines.find((l) => l.startsWith("2. `(cd grill-room && pnpm test:mutate")),
    ).toBe(
      "2. `(cd grill-room && pnpm test:mutate --base origin/main)`, adding `--prefer` with the PR body's Evidence ranges (written as in the Mutate prompt of the workflow) when there are any, in the foreground with the Bash tool's timeout of 600000. The run stops itself within 9.5 minutes, so it always finishes inside that call.",
    );
  });

  it("reviewer.md: Re-running Evidence yields commands without outer parentheses", () => {
    const start = lines.indexOf("## Re-running Evidence");
    const afterHeading = lines.slice(start + 1);
    const firstBullet = afterHeading.findIndex((l) => l.startsWith("- "));
    const fromFirstBullet = afterHeading.slice(firstBullet);
    const listEnd = fromFirstBullet.findIndex((l) => !l.startsWith("- "));
    const bullets =
      listEnd === -1 ? fromFirstBullet : fromFirstBullet.slice(0, listEnd);
    expect(bullets).toEqual([
      "- A quoted command wrapped in its own parentheses, such as `(cd grill-room && pnpm exec vitest --run scripts/x.test.ts)`, is used without them: `cd grill-room && pnpm exec vitest --run scripts/x.test.ts`.",
      "- A quoted command that already contains `cd grill-room &&` with no parentheses around it is used as quoted.",
      "- A quoted command whose paths start with `grill-room/`, such as `pnpm exec vitest --run grill-room/scripts/x.test.ts`, becomes `cd grill-room && pnpm exec vitest --run scripts/x.test.ts`, with the prefix stripped.",
      "- A quoted command that runs a script at the repository root, such as `bash scripts/test-gen-wave.sh` or `python3 scripts/gen-wave.py`, is used as quoted (it runs from the worktree root, where `scripts/` is).",
      "- Any other quoted command whose paths have no `grill-room/` prefix, such as `pnpm exec vitest --run scripts/x.test.ts`, becomes `cd grill-room && <command>`.",
      '- When the entry quotes no command, use `cd grill-room && pnpm exec vitest --run <test file without a leading grill-room/> -t "<test name>"`.',
    ]);
  });

  it("no template line contains '((", () => {
    for (const text of [BUILDER, FIX, REVIEWER]) {
      expect(text.split("\n").filter((l) => l.includes("'(("))).toEqual([]);
    }
  });

  it("the git apply failure bullets", () => {
    const branch = "origin/{" + "{branch}}";
    expect(
      lines.find((l) =>
        l.startsWith(
          "- If the block prints `git apply -R failed`, stop the re-run",
        ),
      ),
    ).toBe(
      "- If the block prints `git apply -R failed`, stop the re-run: remove the scratch worktree with `git worktree remove --force <folder>` (the tree may be left modified, and then a plain remove exits 128), create a fresh one in a new folder that keeps the `rv<pr>-r<round>-<lens>` naming with a `-2` suffix, detached at `" +
        branch +
        "`, and run the block once more. If it fails again, record a `blocker` whose `claim` quotes the error and whose `evidence` is the block with that command. Never rebuild the change by hand.",
    );
    expect(
      lines.find((l) =>
        l.startsWith("- If the block prints `git apply failed`, do the same"),
      ),
    ).toBe(
      "- If the block prints `git apply failed`, do the same: a fresh worktree, one more try, then a `blocker` whose `claim` quotes the error and whose `evidence` is the block with that command.",
    );
  });

  it("the Revert paragraph", () => {
    expect(
      lineStarting(
        REVIEWER,
        "Put the Evidence entry's test command in place of the marker",
      ),
    ).toBe(REVIEWER_PARAGRAPH);
  });

  it("the red run line", () => {
    expect(lineStarting(REVIEWER, "The red run is the Revert block")).toBe(
      REVIEWER_RED_RUN_LINE,
    );
  });

  it("the reverted-source row", () => {
    expect(
      lineStarting(REVIEWER, "| The test passes with the source reverted"),
    ).toBe(REVIEWER_REVERTED_ROW);
  });

  it("the planted-bug rows", () => {
    const anchor = lines.findIndex((l) =>
      l.startsWith("| An acceptance line has no Evidence entry"),
    );
    expect(anchor).toBeGreaterThan(-1);
    const heading = lines
      .slice(0, anchor)
      .reverse()
      .find((l) => l.startsWith("#"));
    expect(heading).toBe("## Re-running Evidence");
    expect(lines.slice(anchor + 1, anchor + 4)).toEqual([
      "| An entry proves a planted-bug line: apply its quoted edit in your scratch worktree and run the command; it fails on the line's assertion, and passes again after `git checkout -- <file>` | none |",
      "| The planted edit applied, the test still passes | `blocker`: the test does not guard the line. `evidence` is the edit and the command |",
      "| An acceptance line the ticket marks with a planted bug, proved instead by the Revert block | `blocker` when its red run passes; otherwise `should-fix`, asking for the planted-bug entry |",
    ]);
  });

  it("the no-scope pointer", () => {
    expect(lines.find((l) => l.startsWith("   A `status` of `no-scope`"))).toBe(
      "   A `status` of `no-scope` means nothing was mutated (the no-scope row above).",
    );
  });
});

describe("reviewer.md: judging survivors", () => {
  const section = REVIEWER.slice(
    REVIEWER.indexOf("## Judging survivors"),
    REVIEWER.indexOf("## Findings"),
  );
  const lines = section.split("\n");

  it("the rows for a run that did not judge everything", () => {
    const at = lines.findIndex((l) =>
      l.startsWith("| An unconfirmed survivor"),
    );
    expect(lines.slice(at, at + 6)).toEqual([
      "| An unconfirmed survivor inside an Evidence range, such as `- server/ordering.ts:24 ConditionalExpression (Survived, unconfirmed: 24-26)` | Run `(cd grill-room && pnpm test:mutate --mutate <file>:<start>-<end>)`, with the two lines after `unconfirmed:`. `blocker` when it survives again, none when it is killed. When that run gives no verdict: `blocker`, as for any survivor there |",
      "| An unconfirmed survivor outside every Evidence range | `nit`, without a run |",
      "| A `Not judged, claimed, no coverage data` line, for spans inside an Evidence range | `blocker`, because no test may reach the lines. No finding only when you name the test that runs them in a child process, and it fails with the Revert block |",
      "| Any other `Not judged, claimed` line | No finding. The verdict comment names the spans and the reason as unjudged |",
      "| A `Not judged, not claimed` line | No finding, and no mention needed |",
      "| `Mutation run (round R): partial, …`, and `The run did not finish` on the next line | The listed survivors are judged as usual. The verdict comment says that the run did not finish |",
    ]);
  });

  it("every line form the workflow writes", () => {
    const workflow = readFileSync(
      repoPath(".claude/workflows/ticket-build-review-loop.js"),
      "utf8",
    );
    const forms: Array<[string, string]> = [
      ["(${x.status}${unconfirmed})", "`file:line mutator (status)`"],
      [
        ", unconfirmed: ${x.line}-${x.endLine}",
        "`file:line mutator (status, unconfirmed: start-end)`",
      ],
      [
        "Not judged, ${x.claimed ? 'claimed' : 'not claimed'}, ${x.reason} (${x.count}): ",
        "`Not judged, claimed, <reason> (<count>): <file>:<start>-<end>, …` or `Not judged, not claimed, …`",
      ],
      ["`The run did not finish$", "`The run did not finish`"],
      ["`Dropped over the cap: ", "`Dropped over the cap:`"],
      [
        "`Preferred ranges not covered by the scope: ",
        "`Preferred ranges not covered by the scope:`",
      ],
      ["`Mutation run (round $", "`Mutation run (round R): partial, …`"],
      ["no-scope, nothing to mutate.", "no-scope, nothing to mutate.`"],
      ["The gate is skipped for this round", "the gate is skipped"],
    ];
    expect(
      forms.map(([written, named]) => [
        written,
        workflow.includes(written),
        section.includes(named),
      ]),
    ).toEqual(forms.map(([written]) => [written, true, true]));
  });

  it("the hand loop reads the same fields", () => {
    expect(lines.find((l) => l.startsWith("   A `status` of `partial`"))).toBe(
      "   A `status` of `partial` means the run did not finish: judge its `survivors` by the rows above. A survivor whose `confirmed` is false is unconfirmed, and its span is `line` to `endLine`. Each `notJudged` entry, whatever the status, is one `Not judged` line: `claimed` says which kind, next to its `reason`, `count` and `spans`.",
    );
  });
});

describe("ticket.md", () => {
  it("the planted-bug paragraph", () => {
    const lines = readTemplate(".claude/templates/delegation/ticket.md");
    const at = lines.findIndex((l) =>
      l.startsWith("An acceptance line that says something never happens"),
    );
    expect(at).toBeGreaterThan(0);
    expect(lines[at]).toBe(
      'An acceptance line that says something never happens, such as a value that never enters a hash, cannot fail when the change is reverted, because the old code never did it either. Such a line names its planted bug: the smallest edit that makes the forbidden thing happen, for example "planted bug: hash `source.unresolvedInputs` in `handoffFingerprint`". Its test must fail with that edit applied.',
    );
    const heading = lines
      .slice(0, at)
      .reverse()
      .find((l) => l.startsWith("#"));
    expect(heading).toBe("## Acceptance");
    expect(lines[at - 2]).toBe(
      "Numbered. Each line names the test that proves it. That test must fail when the change is reverted.",
    );
  });

  it("the new-file and rewritten-line paragraph", () => {
    const lines = readTemplate(".claude/templates/delegation/ticket.md");
    const at = lines.findIndex((l) =>
      l.startsWith("An acceptance line that says something never happens"),
    );
    expect(at).toBeGreaterThan(0);
    expect(lines.slice(at + 1, at + 4)).toEqual([
      "",
      "An acceptance line about behaviour in a new source file also names its planted bug, because reverting a new file gives an import error and proves nothing. When the change re-wraps or moves existing lines, one acceptance line covers what those lines already do. It names its planted bug too, because its test passes with the change reverted. A format-only commit is exempt.",
      "",
    ]);
  });
});

describe("ticket.md and worktrees.md", () => {
  it("the verify commands start with the format check", () => {
    const ticket = readTemplate(".claude/templates/delegation/ticket.md");
    expect(ticket[ticket.indexOf("## Verify") + 2]).toBe(
      "The exact commands, run from `grill-room/`, and what passing looks like. Name `pnpm fmt:check`, `pnpm test`, `pnpm typecheck` and `pnpm lint` (exit 0, no findings). Include `just e2e` when the ticket changes what the user sees.",
    );

    const rules = readTemplate(".claude/rules/worktrees.md");
    const subagent = rules.slice(
      rules.indexOf("## The subagent"),
      rules.indexOf("## Browser checks"),
    );
    expect(subagent).toContain(
      "- Runs the verification the prompt names in the foreground, and reports only once every command has finished. For grill-room that is `pnpm fmt:check`, `pnpm test`, `pnpm typecheck` and `pnpm lint` from `grill-room/`, plus `just e2e` when the ticket touches the UI.",
    );
  });
});

describe("worktrees.md and preflight.md", () => {
  it("the planted-bug rule", () => {
    expect(readTemplate(".claude/rules/worktrees.md")).toContain(
      "- Each acceptance line names the test that proves it, and that test must fail with the change reverted. A line that says something never happens names a planted bug instead, and its test must fail with that bug applied. The same holds for a line about behaviour in a new source file, or about what re-wrapped or moved lines already do. A format-only commit is exempt.",
    );
    expect(readTemplate(".claude/templates/delegation/preflight.md")).toContain(
      "3. **Contradictions.** The ticket conflicts with itself, with an existing rule in the code, or with a check that enforces it. For example, a prompt rule whose compliant answer the server check refuses. Run each acceptance check against the Behaviour table: it must fail for some input a row forbids and pass for every input a row allows. A check that cannot tell two rows apart, such as a grep that matches both a real citation and a kept example, is a contradiction. So is a table that leaves out a sentence or case the change must also cover. So is an acceptance line that says something never happens but names no planted bug. So is an acceptance line about behaviour in a new source file, or about what re-wrapped or moved lines already do, that names no planted bug; a format-only commit is exempt. So is a row that cannot fail on its own rule:",
    );
    expect(readTemplate(".claude/templates/delegation/preflight.md")).toContain(
      "4. **Boundary gaps.** The acceptance lines need a file outside the ticket's file list. Or the change re-wraps or moves existing lines, and no acceptance line covers what those lines already do; a format-only commit is exempt.",
    );
  });
});

const NAMES_BULLET =
  "- **Names.** Check new functions, and existing ones whose name, return type or side effects change, against docs/agents/naming.md. A name that misleads about what the function returns, changes or can fail with is a should-fix. A name that is only unattractive is a nit.";

const TYPED_RESULTS_BULLET =
  "- **Typed results.** `docs/agents/typed-results.md` applies to new and rewritten code. A result whose failure is dropped is a `blocker`: a bare `await` or call of a function that returns `{ ok: false, … }`, or a result that is read without checking `ok`. New code that throws a failure its caller must tell apart is a `should-fix`, unless nobody uses the function's success value.";

const whatToCheckBullets = (): string[] => {
  const lines = REVIEWER.split("\n");
  const afterHeading = lines.slice(lines.indexOf("## What to check") + 1);
  const fromFirstBullet = afterHeading.slice(
    afterHeading.findIndex((l) => l.startsWith("- ")),
  );
  return fromFirstBullet.slice(
    0,
    fromFirstBullet.findIndex((l) => !l.startsWith("- ")),
  );
};

const NAMING_RULES = [
  "`is…`, `has…`, `can…`",
  "`find…`",
  "`get…`",
  "`load…`",
  "`parse…`",
  "`build…`, `format…`",
  "`create…`",
  "`update…`, `delete…`, `save…`",
  "`assert…`",
  "`use…`",
];

const namingRows = (naming: string): string[][] => {
  const lines = naming.split("\n");
  const header = lines.findIndex((l) => l.startsWith("| Rule |"));
  const body = lines.slice(header + 2);
  return body
    .slice(
      0,
      body.findIndex((l) => !l.startsWith("|")),
    )
    .map((l) =>
      l
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
};

describe("naming convention", () => {
  it("reviewer.md: the names bullet", () => {
    const bullets = whatToCheckBullets();
    expect(bullets[bullets.length - 2]).toBe(NAMES_BULLET);
  });

  it("naming.md: every rule is present", () => {
    const naming = readFileSync(repoPath("docs/agents/naming.md"), "utf8");
    expect(namingRows(naming).map(([rule]) => rule)).toEqual(NAMING_RULES);
  });

  it("naming.md: every example exists", () => {
    const naming = readFileSync(repoPath("docs/agents/naming.md"), "utf8");
    const examples = namingRows(naming).flatMap((row) => {
      const m = /^`(\w+)` in `([^`]+)`$/.exec(row[2] ?? "");
      return m ? [{ name: m[1], path: m[2] }] : [];
    });
    expect(examples).toHaveLength(10);
    const missing = examples.filter(
      ({ name, path }) =>
        !new RegExp(`\\b(function ${name}\\b|const ${name}\\s*=)`).test(
          readFileSync(repoPath(path), "utf8"),
        ),
    );
    expect(missing).toEqual([]);
  });

  it("CLAUDE.md points at the naming convention", () => {
    const lines = readFileSync(repoPath("CLAUDE.md"), "utf8").split("\n");
    const paragraph = lines[lines.indexOf("### Domain docs") + 2];
    expect(paragraph).toMatch(/^Single-context: /);
    expect(
      paragraph.endsWith(" Function names follow `docs/agents/naming.md`."),
    ).toBe(true);
  });
});

describe("reviewer.md", () => {
  it("the typed results bullet closes the What to check list", () => {
    const bullets = whatToCheckBullets();
    expect(bullets[bullets.length - 1]).toBe(TYPED_RESULTS_BULLET);
  });
});
