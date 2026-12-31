# 07: One-time reformat, and a format check that keeps it

Status: draft
Route: hand loop, on opus, no mutation run
Blocked by: 08 and 09 merged, and no other pull request open that touches `grill-room/`

## Intent

The formatter is installed and configured but never run: 365 of 580 files differ from its output on `main` at 380aa20. One pass is not always enough: with oxfmt 0.56.0, `server/export-bundle.ts`, `server/answer-change.test.ts` and `server/turn-records.test.ts` need two, and `server/interviewer/scenarios.test.ts` needs five, which join and reorder its comments. This ticket formats everything once, then adds the check to every place we verify work, so that it cannot drift again.

The formatted tree was tried on a copy of that commit: 4850 tests, typecheck and lint all pass. One thing does break without a test noticing. The demo recording cites line ranges in the fixture files (`e2e/fixtures/demo-recording.jsonl`), and formatting moves those lines. The demo still passes, but 12 of its 36 distinct citations then point at other code. So this ticket renumbers them.

## Behaviour

`<dir>` is optional everywhere below. Without it, the command covers `grill-room/`. With it, only that folder, still with `grill-room/.oxfmtrc.json`.

| Command or place | Expected |
|---|---|
| `pnpm fmt <dir>` | Formats every supported file, and repeats until `oxfmt --list-different` names none, at most 10 passes. Then it exits 0 |
| `pnpm fmt` when a file would still change after the tenth pass | Exit 1, and the output names the file |
| `pnpm fmt` when a file needs exactly ten passes | Exit 0 |
| `pnpm fmt` when oxfmt fails, for example on a file that does not parse | Stops at that pass with a non-zero exit, and the output names the file |
| `pnpm fmt:check <dir>` on a formatted folder | Exit 0 |
| `pnpm fmt:check <dir>` with one badly formatted file | Non-zero exit, and the output names the file |
| Files covered | Everything the formatter supports, including `.agents/` skill files and `e2e/fixtures/`, except what `.gitignore` excludes. `.oxfmtrc.json` stays as it is, with no ignore list |
| `just check` | Runs `fmt-check` first, a recipe that calls `pnpm fmt:check` |
| `scripts/verify-wave.sh` | Runs the format check straight after install and before vitest. It prints `format: exit <n>` between the `install:` and `vitest:` lines. When install fails, it prints `format: skipped`. A failed format check does not stop the later steps, and the result is `fail` |
| The CI `checks` job | Runs `pnpm fmt:check` before `pnpm typecheck`. The comment about typecheck says why it comes before lint |
| `ticket.md`, and the subagent section of `.claude/rules/worktrees.md` | Name `pnpm fmt:check` first among the verify commands |
| `README.md` and `grill-room/DEVELOPING.md` | `just check` is described with the format check. `DEVELOPING.md` lists both commands and the `git blame` step |
| `git blame`, after `git config blame.ignoreRevsFile .git-blame-ignore-revs` | Skips the reformat commit for every line that git can match to an earlier one |
| Every `path:line` and `path:start-end` in `demo-recording.jsonl` | Points at the same code in the formatted fixture as it did before. Where a boundary now falls inside a re-wrapped line, the range is the smallest one of whole lines that holds that code. A citation whose file is not among the fixtures, as `grill-room/.scratch/project-scout/spec.md:140-145` today, stays as it is. Nothing else in the recording changes |

The comment in `e2e/demo.spec.ts` that calls the fixture files verbatim copies says instead that they were copied at recording time and formatted since, with the citations renumbered.

## Pattern to copy

- The `lint` step: its `package.json` script, its `justfile` recipe, `run_step lint` in `scripts/verify-wave.sh`, and its rows in `scripts/test-verify-wave.sh`.
- `grill-room/scripts/lint-config.test.ts`, for running the real tool on small files in a temporary folder, and for pinning the configuration.
- `"test:mutate": "tsx scripts/mutate-diff.ts"`, for a script behind a `package.json` command.

`grill-room/scripts/format.ts` exports its main function, which takes the two steps as arguments, "format" and "list the files that would change", and returns the exit code, so that the limit can be tested without a real file that never settles. The last lines of the script only pass that code to the process.

## Order of commits

1. The scripts, checks, templates, documents and their tests, and `scenarios.test.ts` rewritten by hand so that one pass leaves its comments in place and in order. Every file that commit 1 adds or edits by hand is already formatted, except files that commit 2 would change anyway.
2. The output of `pnpm fmt`, and nothing else.
3. The renumbered recording and the comment in `e2e/demo.spec.ts`.
4. `.git-blame-ignore-revs`, naming commit 2. The pull request is merged with a merge commit, as the rule on `main` requires, so that hash survives. A fix round adds commits after these and never rewrites them. If commit 2 itself has to change, stop and report.

## Acceptance

Lines 1 to 7 name tests. The Evidence for lines 8 to 11 is the command and its output, quoted in the PR body, because no lasting test can show a one-time change.

1. `fmt` and `fmt:check` on real files in a temporary folder: proved by `grill-room/scripts/format-config.test.ts` › "fmt and fmt:check". Cases: a good file, a bad file, a file that does not parse, and this one, which changes on passes 1 and 2 and is stable on the third. Planted bug: a limit of one pass.

   ```ts
   export async function loadRuleConflictLists(
     sessionId: string,
   ): Promise<{ ruleConflicts: PreviewRuleConflict[]; acceptedRuleConflicts: PreviewAcceptedRuleConflict[] }> {
     return load(sessionId);
   }
   ```

2. The limit, with fake steps: same file › "the pass limit". A file that settles on pass 10 gives exit code 0 after exactly 10 format calls. One that never settles gives exit code 1 and output that names it, after exactly 10. A format step that fails on the first pass gives its non-zero code after exactly 1 call. Planted bugs, one at a time: a limit of nine, exit code 0 when the limit is reached, and going on after a failed step.
3. The configuration is today's five settings and `sortImports`, with no ignore list, and both `package.json` scripts are as written: same file › "the formatter covers everything". Planted bug: `"ignorePatterns": ["e2e/fixtures/**", ".agents/**"]`, the list that `.oxlintrc.json` has.
4. `just check` runs `fmt-check` first, and the CI `checks` job runs `pnpm fmt:check` before `pnpm typecheck`: same file › "just check and CI run the format check". It reads the two files.
5. The wave script's format line, its place, its failure and its `skipped`: proved by `scripts/test-verify-wave.sh`, in its whole-output rows and its call-sequence rows, plus a new row "format fails".
6. `ticket.md` and `worktrees.md` name `pnpm fmt:check`: proved by `grill-room/scripts/delegation-templates.test.ts` › "the verify commands start with the format check".
7. `scenarios.test.ts` keeps every test: `pnpm exec vitest --run server/interviewer/scenarios.test.ts` prints the same number of passed tests before and after commit 1.
8. `scenarios.test.ts` keeps every comment, in order. A script removes `//`, `/*`, `*/`, leading `*` and all white space from the file's comments, before commit 1 and after commit 2, and the two results are equal. Quote the script. Planted bug: drop one comment line.
9. Commit 2 is only the formatter's output: check out commit 1, run `pnpm fmt`, and `git diff --exit-code <commit 2>` exits 0.
10. Every citation still points at the same code. A script reads each citation from the recording before commit 3 with the fixtures before commit 2, and from the recording after commit 3 with the fixtures after commit 2, pair by pair in file order. It removes white space, quotes, commas, semicolons and parentheses from both texts, and shortens every run of `-` to one, because the formatter widens the lines of a Markdown table. The new text equals the old one, or contains it when a boundary fell inside a re-wrapped line; then shrinking the range by one line at either end must lose some of the old text. It prints each distinct pair, and lists the wider ones and the ones whose file does not exist, which must be unchanged. It also checks that the two recordings are equal once every citation is replaced by its path. Quote the script and its output. Planted bug: the old recording with the new fixtures.
11. In a clone with the documented setup step, `git blame` on a line that commit 2 only re-wrapped names an older commit, and names commit 2 without the step.

`docs/adr/0004-formatter-and-wider-lint.md` follows the sections of ADR 0001. It records the owner's decision against the lint spike's recommendation, and the reason given in the spec: a standard minimum, enforced on every change, is worth a one-time cost. The spike's own evidence, that no formatting difference had cost anything so far, is stated as the price of that decision. The reviewer checks it against `docs/spikes/lint-format.md` and the spec, and checks the `README.md` and `DEVELOPING.md` text against the Behaviour table.

## Files

- `grill-room/package.json`, `justfile`, `scripts/verify-wave.sh`, `scripts/test-verify-wave.sh`, `.github/workflows/checks.yml`
- `.claude/templates/delegation/ticket.md`, `.claude/rules/worktrees.md`, `README.md`, `grill-room/DEVELOPING.md`
- `grill-room/scripts/format.ts` (new), `grill-room/scripts/format-config.test.ts` (new), `grill-room/scripts/delegation-templates.test.ts`
- `grill-room/server/interviewer/scenarios.test.ts` (comments only)
- `grill-room/e2e/fixtures/demo-recording.jsonl` (citations only), `grill-room/e2e/demo.spec.ts` (one comment)
- `docs/adr/0004-formatter-and-wider-lint.md` (new), `.git-blame-ignore-revs` (new)
- Commit 2 only: every file `pnpm fmt` changes

## Builds on

`grill-room/.oxfmtrc.json`, `oxfmt` 0.56.0 in `grill-room/package.json`, `docs/spikes/lint-format.md`, the `checks` job in `.github/workflows/checks.yml`

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`. From the root: `bash scripts/test-verify-wave.sh`, `just e2e`, `just e2e-demo`. Each exits 0 on the final commit.

## Out of scope

- The hooks that format on edit and check on commit, and wider lint rules: later tickets.
- Recording the demo or its video again.

## Merge danger

Two-way door: reverting the pull request restores the old layout. Open branches will conflict, so none may be open when it merges.

## After the merge

Drafted tickets that cite line numbers, gr-8png.11 to gr-8png.14 among them, go through pre-flight again.

## Open questions

None.
