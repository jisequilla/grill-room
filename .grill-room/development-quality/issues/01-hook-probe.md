# 01: Spike: how commit and edit hooks behave across worktrees

Status: draft
Route: hand loop, on `opus`, with an agent that has no worktree of its own (see Method)
Blocked by: none

## Intent

The spec adds a commit hook and an edit hook. Some behaviours they rely on are unproven, and each one could change the design. This spike answers them. It ships no hook.

## The rule set under test

Placed at `grill-room/.oxlintrc.json` in the scratch clone, so that its ignore patterns apply:

```json
{
  "plugins": ["typescript", "react", "unicorn", "oxc"],
  "categories": { "correctness": "error" },
  "rules": {
    "typescript/no-unnecessary-type-parameters": "error",
    "typescript/no-floating-promises": "error",
    "react/rules-of-hooks": "off",
    "react/exhaustive-deps": "off"
  },
  "overrides": [
    {
      "files": ["**/app/**/*.ts", "**/app/**/*.tsx"],
      "rules": { "react/rules-of-hooks": "error", "react/exhaustive-deps": "error" }
    }
  ],
  "ignorePatterns": ["e2e/fixtures/**", ".agents/**"]
}
```

With the generated types present, `7a5d40c` gives 44 findings, 21 of them outside test files.

## Questions

1. **Which commit hook runs?** `core.hooksPath` in the shared `.git/config` is an absolute path to the main checkout's `.beads/hooks`.
   - Which copy does a commit in an Agent-tool worktree run, when that worktree's branch has a different copy? Observe it with `GIT_TRACE=1` in the clone, in the worktree of the subagent from question 2.
   - Which hook does a fresh clone run?
   - In the scratch clone, with the installed `bd`: does `bd hooks install --beads` rewrite the hook file outside its `BEGIN/END BEADS INTEGRATION` markers? Put a sentinel line before `BEGIN` and one after `END`, and record the diff, and `core.hooksPath` before and after. Do not upgrade `bd` on this machine. Behaviour of other versions is an inference.
2. **Does formatting right after an edit break the next edit?** A PostToolUse hook on Edit and Write runs `oxfmt`, then `oxlint`, on the edited file.

   | Step in a session | Record |
   |---|---|
   | The agent writes `const  a = 'x'`; the hook turns it into `const a = "x";`. The next Edit uses the text as first written | Does it succeed? |
   | The same, but the next Edit uses the formatted text, with no new Read | Does it succeed? |
   | The next Edit targets another line of the same file, which was unformatted before the first edit | Does it succeed? |
   | The edit leaves an unused variable. The hook reports it in three ways, one at a time: exit code 2 with stderr, JSON `decision: "block"` with `reason`, and JSON `additionalContext` | Which text reaches the agent, for each? |
   | A subagent started with `isolation: "worktree"` edits a file in its worktree | Does the hook run? Record its working folder, `$CLAUDE_PROJECT_DIR`, the payload's `cwd` and `file_path`, and which checkout's configuration and `node_modules` it used |

3. **What does lint report in a fresh worktree?** "Before" is `pnpm install --frozen-lockfile` done and no typecheck. "After" is the same tree after `pnpm typecheck`. Name every rule whose count changes. Time a run on one file and on the whole app.
4. **Can lint check staged content?** For a partly staged file, find a way to format-check and lint the staged version, not the working copy, with type-aware rules on. If there is none, say what the commit hook should do instead.

## Method

- **Setup.** Under the scratchpad, make a bare copy of this repository and clone from it. The bare copy is the clone's `origin`, so nothing reaches GitHub. Set the clone's `core.hooksPath` to its own `.beads/hooks`, by absolute path. Commit the trial hook and lint configuration in the clone and push them to the bare copy's `main`, because Agent-tool worktrees start from `origin/main`.
- **Who runs it.** The builder is launched without `isolation: "worktree"`, because a worktree agent's git commands must target its own worktree. It runs git only inside the clone and the bare copy, and changes nothing in this repository. It writes the report to the scratchpad. The main session commits the report and opens the PR.
- Make every `bd`, hook and configuration change in the clone only. The hooks path is shared by every worktree, so the same command in a worktree could change the main checkout's hooks.
- For question 2, start separate `claude -p` sessions with the clone as their working folder, on `sonnet`: at most 6, one of which starts a subagent. The owner approved this use of the subscription. Workflow agents are not tested, and the report says so.
- Quote the command and output behind every answer, and include the hook configuration and scripts in the report. Mark anything not reproduced as an inference.

## Acceptance

1. `docs/spikes/quality-hooks.md` answers each question, and every row of the table, with its evidence.
2. It recommends one design for the commit hook and one for the edit hook, including what each does when the generated types or `node_modules` are missing.
3. It names the setup step a fresh clone needs.
4. The PR changes no file other than the report.

## Files

`docs/spikes/quality-hooks.md`

## Builds on

`.beads/hooks/pre-commit`, `.claude/settings.json`, `grill-room/.oxlintrc.json`, `grill-room/.oxfmtrc.json`, `docs/spikes/lint-format.md`, `docs/spikes/worktree-guard-probe.md`

## Verify

Rerun the commands for questions 1, 3 and 4. For question 2, the report quotes each session's command and the relevant part of its transcript. No app code changes, so the app suites are not needed.

## Open questions

None.
