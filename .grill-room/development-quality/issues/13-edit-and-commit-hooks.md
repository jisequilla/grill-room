# 13: An edit is formatted and linted at once, and a commit that fails either check is refused

Status: draft
Bead: gr-rib3.14
Route: hand loop, on opus, one lens. The hooks act on every worktree of this machine, so the main session watches the first commits after the merge
Blocked by: 11 and 12 merged, so that lint starts at zero

## Intent

CI finds format and lint problems minutes after the push. These two hooks find them while the author still has the context (user stories 11 to 18). `docs/spikes/quality-hooks.md` tested both designs and holds working prototypes. This ticket ships them, with the corrections from the spike's review.

## Behaviour

### Commit: `scripts/check-staged.sh`

`.beads/hooks/pre-commit` calls it with one line, after the guard for `local/` and before the `BEGIN BEADS INTEGRATION` marker: `"$(dirname "$0")/../../scripts/check-staged.sh" || exit 1`. It checks what is staged, not what is on disk. It changes no file, stages nothing, and leaves nothing behind.

| Staged | Result |
|---|---|
| Clean files under `grill-room/` | Accepted |
| A badly formatted file, also when its folder holds an `.oxfmtrc.json` of its own that would accept it | Refused. Names the file and `(cd grill-room && pnpm fmt <file>)` |
| A lint finding | Refused. Shows the finding, with file and line |
| Both problems, in two files | Refused. Both are shown |
| A clean version, with a bad one on disk | Accepted, and the file on disk is unchanged |
| A bad version, with a clean one on disk | Refused |
| A file that is only partly staged, and bad | Refused. The message says to stage the fix with `git add -p` |
| A call whose promise is ignored, where only the staged version of the called file returns a promise | Refused |
| Nothing under `grill-room/`, or only deletions | Accepted, and neither tool is started |
| Files that the tools ignore, such as `grill-room/e2e/fixtures/**` for lint | Checked for format only |
| `.mts` and `.cts` files | Linted, like `.ts` |
| A symbolic link replaced by a badly formatted regular file | Refused, and named |
| A badly formatted `--write.ts` straight under `grill-room/`, and one with a space and a line break in its name | Refused under "not formatted", and named |
| A file that does not parse | Refused with the formatter's own error, once, under "could not be checked". That file is left out of "not formatted" and is not linted |
| Code, and the linter cannot start because `oxlint-tsgolint` is missing | Refused with the linter's own error, under "could not be checked" |
| `grill-room/node_modules` missing | Refused. Names `(cd grill-room && pnpm install --frozen-lockfile)` |
| Code staged, and `.generated/action-types.d.ts` missing | Refused. Names `(cd grill-room && pnpm typecheck)` |
| Code staged, that file present, and `.react-router/` missing | Checked as usual |
| Only CSS or Markdown staged, and the generated types missing | Checked for format |
| A `no-redundant-type-constituents` finding | Refused. Adds that out-of-date generated types can cause it, and names `pnpm typecheck` |
| A path under `local/` | Refused by the guard, as today |

During a merge that stopped for conflicts, only the staged files that differ from **both** parents are checked. The others were checked when they were committed.

| Bad file in the merge commit | Result |
|---|---|
| Comes only from the other branch, committed there with `--no-verify` | Accepted |
| Exists only on this branch, committed with `--no-verify` | Accepted |
| The conflict, resolved into badly formatted code | Refused |
| A new file added while resolving | Refused |

All of this works the same in a linked worktree, where `.git` is a file and `MERGE_HEAD` is elsewhere: ask git for its path. A clean merge runs no commit hook at all. CI covers it.

### Edit: `.claude/hooks/quality-edit.sh`

Registered in `.claude/settings.json` as a `PostToolUse` hook on `Edit|Write`, with a limit of 60 seconds. The `SessionStart` entry stays. It finds the checkout from the path of the edited file, never from `$CLAUDE_PROJECT_DIR`, and uses that checkout's tools and configuration. "Reports" means exit code 2 with the text on stderr.

| Edited file | Result |
|---|---|
| Badly formatted, no findings | Formatted. Exit 0, no output |
| One that the formatter needs three passes for | Stable after the hook: `pnpm fmt:check` passes |
| With a lint finding | Formatted, and the finding is reported |
| With an unused import and `[...[1, 2]]` | Both are reported, and both are still there: nothing is fixed by the linter |
| In a linked worktree whose configuration differs from the main checkout's | The worktree's configuration applies, and no file of the main checkout changes |
| Outside `grill-room/`, or ignored by git (`.generated/`), also when `node_modules` is missing | Unchanged. Exit 0, no output |
| Of a type the tools do not support, such as a PNG | Unchanged. Exit 0, no output. With `node_modules` missing, it reports the install command, as for any other file |
| A `.mts` file with a lint finding | Reported, like `.ts` |
| That does not parse | Unchanged. Reports the formatter's error |
| Any other file, and `node_modules` missing in its checkout | Unchanged. Reports the install command with that checkout's folder |
| `.generated/action-types.d.ts` missing | Formatted, and linted without `no-redundant-type-constituents` |
| `jq` is not installed, whatever the file | Unchanged. Reports that `jq` is missing |

### Setup

`just setup` turns the commit hook on, after the install, by running `scripts/setup-hooks.sh`. The script sets `core.hooksPath` to the absolute path of the **main checkout's** `.beads/hooks`, also when it runs in a linked worktree. Running it twice changes nothing more.

`README.md` and `grill-room/DEVELOPING.md` say that `just setup` is the one step for a fresh clone, what each hook does, that edits made by shell commands are caught only at the commit, and that a branch from before the reformat has to merge `main` first. `.claude/rules/worktrees.md` tells builders to run `pnpm install --frozen-lockfile` and `pnpm typecheck` before their first commit, and that an edit may be reformatted, so the next edit reads the file again when it targets those lines.

## Pattern to copy

- Both prototypes in the appendix of `docs/spikes/quality-hooks.md`, with these corrections:
  - Format repeatedly until nothing changes, at most 10 passes, as `grill-room/scripts/format.ts` does.
  - Put `--` before file names.
  - Tell findings from a tool that failed.
  - `set -o pipefail`.
  - On `TERM`, `INT` and `HUP`, stop the running tool, wait for it, and only then remove the temporary folder.
  - Add `T` to the diff filter.
  - Name the configuration with `-c .oxfmtrc.json`, as `pnpm fmt` does.
  - In the edit hook, skip what `git check-ignore` names.
  - Make the temporary folder with `mktemp -d "${TMPDIR:-/tmp}/check-staged.XXXXXX"`. Without a pattern, macOS ignores `TMPDIR`.
  - Run the tools in the background and `wait` for them. Bash handles a signal only after a foreground command has ended.
- `grill-room/scripts/revert-check.test.ts`, for a script tested from Vitest in a temporary repository. The tests then run in CI.

## Acceptance

The tests make real commits in temporary repositories, with the real tools and the real configuration. They link `node_modules`, and never touch this repository's own hooks or configuration. No test starts `claude`.

1. Every row of the commit and merge tables: `grill-room/scripts/check-staged.test.ts`, one test for each, through `git commit` with the tracked `.beads/hooks/pre-commit`. `bd` is left out of `PATH`. The merge rows, one clean commit and one refusal also run in a linked worktree. Planted bugs, one at a time: read the files from disk instead of the index; drop `T` from the filter; drop `--`; drop `-c`; drop the merge rule; compare with the other branch only; compare with this branch only; look for `MERGE_HEAD` in `.git/`.
2. "nothing is changed or left behind": same file, after an accepted commit and after a refused one. Each has a staged file that also holds a further change that is not staged. The working files, the staged content and `git status --porcelain` are as expected, and the test's own `TMPDIR` is empty. Planted bugs, one at a time: stage the file again after the check; do not remove the temporary folder.
3. "the tools do not start when nothing is to be checked": same file, with stub tools that write a marker file, for a commit outside `grill-room/` and one with only a deletion. Planted bug: drop the early exit.
4. "a stopped check leaves nothing behind": same file, once with a stub formatter and once with a stub linter that would sleep for 60 seconds. `TERM`, `INT` and `HUP` are each sent, in runs of their own, while it sleeps. The script exits within 5 seconds, the stub has ended, and the test's `TMPDIR` is empty. Planted bugs: remove the folder without stopping the tool; handle `TERM` only.
5. "the pre-commit file": same file. Without the new line, the file equals the one from before this ticket, compared by a fixed hash, and the line stands after the `fi` that closes the guard and before the `BEGIN` marker. Planted bugs: move the line inside the block; move it above the guard; change the guard's message.
6. Every row of the edit table: `grill-room/scripts/quality-edit.test.ts`, one test for each, with a `PostToolUse` payload on stdin. Planted bugs, one at a time: format once only; take the checkout from `CLAUDE_PROJECT_DIR`; run the linter with `--fix`; do not skip ignored files; look for `node_modules` before the ignored files are skipped.
7. The registration: same file › "the hook is registered". It reads `.claude/settings.json`, compares both hook entries whole, and checks that the script exists and can be executed. Planted bug: `Edit` alone as the matcher.
8. The setup: `grill-room/scripts/setup-hooks.test.ts` runs `scripts/setup-hooks.sh` twice in a linked worktree of a fresh clone. Afterwards `git config --get-all core.hooksPath` prints one line, the main checkout's `.beads/hooks` as an absolute path, and a commit of a file under `local/` is refused in both checkouts. The test does not need `just`, which CI does not have: it reads the `setup` recipe from the `justfile` and compares its two commands with `pnpm install` and `bash "$(git rev-parse --show-toplevel)/scripts/setup-hooks.sh"`. Planted bugs: set the path from `git rev-parse --show-toplevel`; use `git config --add`; drop `pnpm install` from the recipe.
9. The time for a commit with one staged file, and for one with nothing under `grill-room/`, measured five times each and quoted in the PR body. The spike measured about 0.5 s and under 0.05 s.

The reviewer checks the documents against the tables.

## Files

- `scripts/check-staged.sh` (new), `.beads/hooks/pre-commit` (one line)
- `.claude/hooks/quality-edit.sh` (new), `.claude/settings.json` (one entry)
- `scripts/setup-hooks.sh` (new), `justfile` (the `setup` recipe)
- `grill-room/scripts/check-staged.test.ts`, `quality-edit.test.ts`, `setup-hooks.test.ts` (new)
- `README.md`, `grill-room/DEVELOPING.md`, `.claude/rules/worktrees.md`

The owner allowed the changes to `.claude/settings.json` and `.beads/hooks/pre-commit` in the launch message of 2026-12-31, recorded on bead gr-rib3. If a permission check still blocks one, stop and report it.

## Builds on

`pnpm fmt` from ticket 07, and the lint configuration from tickets 11 and 12.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. No browser tests: nothing on screen changes.

## Out of scope

- Hooks that run tests or the typecheck.
- Updating the block that beads manages to the installed version.

## Merge danger

Two-way door. Both hooks work in every worktree as soon as the main checkout pulls the merge. To turn them off, revert the line in `.beads/hooks/pre-commit` and the entry in `.claude/settings.json`.

## Open questions

None.
