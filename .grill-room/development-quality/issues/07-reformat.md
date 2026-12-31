# 07: One-time reformat, and a format check that keeps it

Status: draft
Route: hand loop, no mutation run
Blocked by: 08 and 09 merged, and no other pull request open that touches `grill-room/`

## Intent

The formatter is installed and configured but never run: 365 of 580 files differ from its output on `main` at 380aa20. One pass is not always enough: with oxfmt 0.56.0, `server/export-bundle.ts`, `server/answer-change.test.ts` and `server/turn-records.test.ts` need two, and `server/interviewer/scenarios.test.ts` needs five, which join and reorder its comments (found in the review of PR #314). This ticket formats everything once, then adds the check to every place we verify work, so that it cannot drift again.

## Behaviour

| Command or place | Expected |
|---|---|
| `pnpm fmt` | Formats every supported file in `grill-room/`, and repeats until a pass changes nothing, at most 10 times. Then it exits 0 |
| `pnpm fmt` when the tenth pass still changes a file | Non-zero exit, and the output names the file |
| `pnpm fmt:check` on a formatted tree | Exit 0 |
| `pnpm fmt:check` with one badly formatted file | Non-zero exit, and the output names the file |
| Files covered | Everything the formatter supports, including `.agents/` skill files and `e2e/fixtures/` |
| `just check` | Runs the format check first |
| `scripts/verify-wave.sh` | Runs the format check after install, and reports it as its own line, `format: exit <n>` |
| The CI `checks` job | Runs the format check before typecheck |
| `ticket.md`, and the subagent section of `.claude/rules/worktrees.md` | Name `pnpm fmt:check` with the other verify commands |
| `git blame` after the documented setup step | Skips the reformat commit |

## Pattern to copy

The `lint` step: its `package.json` script, its `justfile` recipe, `run_step lint` in `scripts/verify-wave.sh`, and its rows in `scripts/test-verify-wave.sh`.

## Order of commits

1. The scripts, checks, templates and their tests, and `scenarios.test.ts` rewritten by hand so that one pass leaves its comments in place and in order.
2. The output of `pnpm fmt`, and nothing else.
3. `.git-blame-ignore-revs`, naming commit 2. The pull request is merged with a merge commit, as the rule on `main` requires, so that hash survives.

## Acceptance

1. `fmt` and `fmt:check` behave as in the table, on small good and bad files: proved by `grill-room/scripts/format-config.test.ts`. One case needs two passes. Planted bug: a limit of one pass.
2. The wave script runs and reports the format step, and fails when it fails: proved by `scripts/test-verify-wave.sh`.
3. The reviewer checks out commit 1, runs `pnpm fmt`, and gets a tree identical to commit 2 (`git diff --exit-code`).
4. The full checks pass on the final commit, including `just e2e` and `just e2e-demo`. The demo matters because its fixture files are reformatted.
5. `docs/adr/0004-formatter-and-wider-lint.md` records the owner's decision, against the lint spike's recommendation, and the reason.

## Files

- `grill-room/package.json`, `justfile`, `scripts/verify-wave.sh`, `scripts/test-verify-wave.sh`, `.github/workflows/checks.yml`
- `.claude/templates/delegation/ticket.md`, `.claude/rules/worktrees.md`
- `grill-room/scripts/format.ts` (new, if `pnpm fmt` needs a script), `grill-room/server/interviewer/scenarios.test.ts` (comments only), `grill-room/scripts/format-config.test.ts` (new), `docs/adr/0004-formatter-and-wider-lint.md` (new), `.git-blame-ignore-revs` (new)
- `grill-room/DEVELOPING.md`: the commands, and the `git blame` setup step
- Commit 2 only: every file `pnpm fmt` changes

## Builds on

`grill-room/.oxfmtrc.json`, `oxfmt` 0.56.0 in `grill-room/package.json`, `docs/spikes/lint-format.md`, ticket 02's workflow

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`. From the root: `bash scripts/test-verify-wave.sh`, `just e2e`, `just e2e-demo`. Each exits 0.

## After the merge

Drafted tickets that cite line numbers, gr-8png.11 to gr-8png.14 among them, go through pre-flight again.

## Open questions

None.
