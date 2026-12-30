# 01: Spike: how commit and edit hooks behave across worktrees

Status: draft
Route: hand loop, on `opus`
Blocked by: none

## Intent

The spec adds a commit hook and an edit hook. Three behaviours are unproven, and each one could change the design. This spike answers them. It ships no hook.

## Questions

1. **Which commit hook does a worktree run?** `core.hooksPath` is set in `.git/config` to the main checkout's `.beads/hooks`, by absolute path.
   - Does a commit in an Agent-tool worktree run the main checkout's copy, even when the worktree's branch changed its own copy?
   - What does a fresh clone run?
   - Does a `bd` command or a beads upgrade rewrite the file outside its `BEGIN/END BEADS INTEGRATION` markers?
2. **Does formatting right after an edit break the next edit?** With a PostToolUse hook on Edit and Write that runs `oxfmt` on the edited file:
   - does a second Edit to the same file succeed when its `old_string` uses the text as the agent wrote it, before formatting?
   - does it succeed with the formatted text and no new Read?
   - does the hook's output reach the agent when it reports a lint finding?
   - does the hook run for subagents and workflow agents, in their own worktree?
3. **What does lint report in a fresh worktree?** With the spec's rule set, compare the findings before `pnpm typecheck` has written `.generated/`, and after. Name every rule whose count changes. Time a run on one file and on the whole app.

## Method

- Work in a scratch worktree and a scratch clone. Never change the main checkout, its `.git/config` or its hooks.
- Put any hook configuration used for question 2 in the scratch copy only.
- Quote the command and the output behind every answer. Mark anything not reproduced as an inference.

## Acceptance

1. `docs/spikes/quality-hooks.md` answers each question with its evidence.
2. It recommends one design for the commit hook and one for the edit hook, including what each does when the generated types or `node_modules` are missing.
3. It names the setup step a fresh clone needs.
4. The PR changes no file other than the report.

## Files

`docs/spikes/quality-hooks.md`

## Builds on

`.beads/hooks/pre-commit`, `.claude/settings.json`, `grill-room/.oxlintrc.json`, `grill-room/.oxfmtrc.json`, `docs/spikes/lint-format.md`, `docs/spikes/worktree-guard-probe.md`

## Verify

Rerun the commands the report quotes. No app code changes, so the app suites are not needed.

## Open questions

None.
