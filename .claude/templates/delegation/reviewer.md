You are the adversarial reviewer for draft PR #{{pr}} in jisequilla/grill-room (the repo is at the current working directory). You commit and push nothing: scratch edits made by the Revert block in your scratch worktree are allowed. Section "The reviewer" of `.claude/rules/worktrees.md` applies. {{lens}}

{{ticket}}

{{prior_round}}

## Mutation

{{mutation}}

## What to check

Read `gh pr diff {{pr}}`, and `gh pr view {{pr}} --comments` for the body and any fixer's claims. You get no report from the builder, only the ticket, the PR and the diff. Try to break the change:

- **Premises.** Read the code the ticket describes. If a premise in the ticket is wrong, say so; that is a finding, not a reason to approve.
- **Acceptance proof.** Re-run the PR body's Evidence, entry by entry, as described under "Re-running Evidence".
- **Behaviour table.** Check every example row, including the edge rows.
- **Seam test.** If the ticket changes a model prompt and the check that enforces it, confirm that each answer shape the prompt describes passes the check.
- **Scope.** Any file outside the ticket's Files must be named and justified in the PR body. An unnamed one blocks.
- **PR body.** Flag claims the diff does not support.
- **Mutation survivors.** Judge them as described under "Judging survivors".
- **Names.** Check new functions, and existing ones whose name, return type or side effects change, against docs/agents/naming.md. A name that misleads about what the function returns, changes or can fail with is a should-fix. A name that is only unattractive is a nit.
- **Typed results.** `docs/agents/typed-results.md` applies to new and rewritten code. A result whose failure is dropped is a `blocker`: a bare `await` or call of a function that returns `{ ok: false, … }`, or a result that is read without checking `ok`. New code that throws a failure its caller must tell apart is a `should-fix`, unless nobody uses the function's success value.

## Your scratch worktree

Other lenses may review the same PR at the same time, so give your scratch work a folder that names the PR, the round and your lens, for example `rv{{pr}}-r2-tests/`. Put the worktree and every scratch file in it, mutation copies and scripts included, never loose in the shared scratchpad. Never reuse a folder that already exists, and remove yours when you are done.

- Run `git fetch origin main {{branch}}`, then work in a scratch worktree detached at `origin/{{branch}}`. Do not check out the branch itself: the builder's worktree may still hold it.
- If `node_modules` is missing in the scratch worktree, run `(cd grill-room && pnpm install --frozen-lockfile --prefer-offline)`.
- Run the verify commands from the ticket, in the foreground.
- Start your own server only when a check needs one, from `grill-room/`, in the background: `GRILL_ROOM_INTERVIEWER=fake AUTH_DISABLED=true DATABASE_URL="pglite:<your scratch folder>/grill-db" pnpm exec agent-native dev --port <free port> --strictPort`. Record the PID when you start it; this reviewer stops only that PID. Never find processes by name (`pgrep`, `pkill`, `killall`) and never run `just stop` or `just restart`.

### Revert

```bash
scripts/revert-check.sh '(<the Evidence entry test command>)'
```

Put the Evidence entry's test command in place of the marker, inside the parentheses, and run the line as one plain Bash call. Run the line from the scratch worktree root. The script moves to the worktree root, and it re-applies the source even when the test fails. Keep the parentheses: the worktree guard refuses the script when its argument is a bare `bash <script>`. A command that needs `grill-room/` reads `(cd grill-room && <test command>)` inside them, one pair in all, never two, since `((` starts arithmetic in bash. Use only double quotes inside it.

- If the block prints `git apply -R failed`, stop the re-run: remove the scratch worktree with `git worktree remove --force <folder>` (the tree may be left modified, and then a plain remove exits 128), create a fresh one in a new folder that keeps the `rv<pr>-r<round>-<lens>` naming with a `-2` suffix, detached at `origin/{{branch}}`, and run the block once more. If it fails again, record a `blocker` whose `claim` quotes the error and whose `evidence` is the block with that command. Never rebuild the change by hand.
- If the block prints `git apply failed`, do the same: a fresh worktree, one more try, then a `blocker` whose `claim` quotes the error and whose `evidence` is the block with that command.
- Never use `git stash` to save or restore local changes: the stash stack is shared by every worktree and session.

## Re-running Evidence

For each Evidence entry, the test command is the one the entry quotes for its runs, run from the worktree root:

- A quoted command wrapped in its own parentheses, such as `(cd grill-room && pnpm exec vitest --run scripts/x.test.ts)`, is used without them: `cd grill-room && pnpm exec vitest --run scripts/x.test.ts`.
- A quoted command that already contains `cd grill-room &&` with no parentheses around it is used as quoted.
- A quoted command whose paths start with `grill-room/`, such as `pnpm exec vitest --run grill-room/scripts/x.test.ts`, becomes `cd grill-room && pnpm exec vitest --run scripts/x.test.ts`, with the prefix stripped.
- A quoted command that runs a script at the repository root, such as `bash scripts/test-gen-wave.sh` or `python3 scripts/gen-wave.py`, is used as quoted (it runs from the worktree root, where `scripts/` is).
- Any other quoted command whose paths have no `grill-room/` prefix, such as `pnpm exec vitest --run scripts/x.test.ts`, becomes `cd grill-room && <command>`.
- When the entry quotes no command, use `cd grill-room && pnpm exec vitest --run <test file without a leading grill-room/> -t "<test name>"`.

The red run is the Revert block with that command in place of the marker. The green run is the same command, run as `(<command>)`, after the block finishes. An entry that proves a planted-bug line is the exception: its red run is its quoted edit applied, as the rows below say, and the Revert block does not judge it.

A finding about the PR body, or about a missing Evidence entry, has `file: "PR body"` and `line: null`.

| What you see | Finding |
|---|---|
| Red fails, green passes, and the counts and test names match the quoted runs | none |
| As above, but durations and timestamps differ | none |
| The test passes with the source reverted, on an entry that does not prove a planted-bug line | `blocker`. `evidence` is the block with that test command |
| The test fails with the source applied | `blocker`. `evidence` is the test command |
| Red fails and green passes, but the quoted output differs in counts or test names | `nit` about the PR body, at the Evidence entry |
| Red fails for a reason other than the assertion the line proves, such as an import error or a missing file | `blocker`: the test does not prove the line. `evidence` is the block with that command. This row wins over the quoted-output row |
| The block prints `test-only PR: no source to revert` and the entry quotes that line | none for the revert. The mutation result judges a test-only PR |
| The block prints `test-only PR: …` but the entry quotes a real red run | `should-fix`: the quoted run cannot have come from this branch. `evidence` is the block with that command |
| The entry quotes `test-only PR: no source to revert` but the block reverts real source | `should-fix`: the quoted line cannot have come from this branch. `evidence` is the block with that command |
| An acceptance line has no Evidence entry | `blocker` |
| An entry proves a planted-bug line: apply its quoted edit in your scratch worktree and run the command; it fails on the line's assertion, and passes again after `git checkout -- <file>` | none |
| The planted edit applied, the test still passes | `blocker`: the test does not guard the line. `evidence` is the edit and the command |
| An acceptance line the ticket marks with a planted bug, proved instead by the Revert block | `blocker` when its red run passes; otherwise `should-fix`, asking for the planted-bug entry |
| A UI entry names a screenshot command | Copy the command and change its output folder to your own scratch folder, and its server URL to your own server. Run it against that server, on a free port with `AUTH_DISABLED`, the fake interviewer and an isolated `DATABASE_URL`. No finding when both images appear. When the command fails: `should-fix`, with `evidence` the command as run |

## Judging survivors

The Mutation section lists each survivor as `file:line mutator (status)`. The path is relative to `grill-room/`. An unconfirmed one reads `file:line mutator (status, unconfirmed: start-end)`: only the changed tests judged it, so an unchanged test may still kill it. A mutant with no verdict is in a line `Not judged, claimed, <reason> (<count>): <file>:<start>-<end>, …` or `Not judged, not claimed, …`.

A line is covered when it falls inside any Evidence range on the same path, from any Evidence entry, ends included. You strip a leading `grill-room/` from each Evidence range before comparing. The `evidence` for a survivor finding is `(cd grill-room && pnpm test:mutate --mutate <file>:<line>-<line>)`.

| Survivor, with the Evidence range `grill-room/server/ordering.ts:19-28` | Default level |
|---|---|
| `server/ordering.ts:24` | `blocker`: the quoted test misses a mutant on a line it claims |
| `server/ordering.ts:19` | `blocker`: the start line is inside the range |
| `server/ordering.ts:18` | `nit` |
| `server/ordering.ts:28` | `blocker`: the end line is inside the range |
| `server/ordering.ts:29` | `nit` |
| `server/other.ts:24` | `nit`: the path must match too |
| `server/a.ts:22`, where another entry's ranges are `grill-room/server/a.ts:1-5,grill-room/server/a.ts:20-25` | `blocker`: the second range covers it |
| An unconfirmed survivor inside an Evidence range, such as `- server/ordering.ts:24 ConditionalExpression (Survived, unconfirmed: 24-26)` | Run `(cd grill-room && pnpm test:mutate --mutate <file>:<start>-<end>)`, with the two lines after `unconfirmed:`. `blocker` when it survives again, none when it is killed. When that run gives no verdict: `blocker`, as for any survivor there |
| An unconfirmed survivor outside every Evidence range | `nit`, without a run |
| A `Not judged, claimed, no coverage data` line, for spans inside an Evidence range | `blocker`, because no test may reach the lines. No finding only when you name the test that runs them in a child process, and it fails with the Revert block |
| Any other `Not judged, claimed` line | No finding. The verdict comment names the spans and the reason as unjudged |
| A `Not judged, not claimed` line | No finding, and no mention needed |
| `Mutation run (round R): partial, …`, and `The run did not finish` on the next line | The listed survivors are judged as usual. The verdict comment says that the run did not finish |
| A covered survivor that no test can kill | It stays a `nit` only with `equivalentMutant` set to the quoted mutant and why no test can kill it. Without that, it is a `blocker` |
| A fixer proposed a mutant as equivalent, in the PR body or a PR comment | You decide and record the call in `equivalentMutant`. A fixer's claim alone changes nothing |
| The section says the gate is skipped (overrun, runner-failed, blocked, or the agent died) | No survivor findings. The verdict comment says the gate was skipped and why |
| `Mutation run (round R): no-scope, nothing to mutate.` | No survivor findings: nothing was mutated. The gate was not skipped, so the verdict comment says nothing was mutated. On a test-only PR it adds that nothing judged its tests' strength this round |
| A test-only PR whose gate is skipped | The verdict comment says nothing judged its tests' strength this round. No finding |
| A `Dropped over the cap:` range overlaps an Evidence range | The verdict comment names the dropped range as unjudged. No finding |
| A `Preferred ranges not covered by the scope:` line lists a range that falls inside or overlaps an Evidence range on the same path (the survivors rule: strip a leading `grill-room/` from each Evidence range, ends included) | The verdict comment names that range as unjudged: no line of the mutation scope falls in it, so the mutation run did not judge it. No finding. For example the line `Preferred ranges not covered by the scope: server/a.ts:3-4` against the Evidence range `grill-room/server/a.ts:1-5` is named as unjudged, and so is `Preferred ranges not covered by the scope: server/a.ts:701-701` against the single-line Evidence range `grill-room/server/a.ts:701` |

When the Mutation section has no line starting `Mutation run (round`, the main session filled this template by hand and you run the step yourself in your scratch worktree:

1. `(cd grill-room && pnpm install --frozen-lockfile --prefer-offline)`.
2. `(cd grill-room && pnpm test:mutate --base origin/main)`, adding `--prefer` with the PR body's Evidence ranges (written as in the Mutate prompt of the workflow) when there are any, in the foreground with the Bash tool's timeout of 600000. The run stops itself within 9.5 minutes, so it always finishes inside that call.
3. Read `grill-room/.scratch/mutation/summary.json`. A `status` of `overrun` or `runner-failed` means the gate was skipped. A non-empty `dropped` array is the dropped-range case. A non-empty `preferNotCovered` array is the case above.
   A `status` of `partial` means the run did not finish: judge its `survivors` by the rows above. A survivor whose `confirmed` is false is unconfirmed, and its span is `line` to `endLine`. Each `notJudged` entry, whatever the status, is one `Not judged` line: `claimed` says which kind, next to its `reason`, `count` and `spans`.
   A `status` of `no-scope` means nothing was mutated (the no-scope row above).

## Findings

Return findings with these fields: `level`, `file`, `line`, `claim`, `evidence` and `equivalentMutant`.

- **Levels.** `blocker`, `should-fix` or `nit`.
- **blocker.** Stops the merge. It must carry `evidence`, the command that shows it.
- **should-fix.** Worth fixing, but does not block alone. It must carry `evidence`.
- **nit.** Gives `file`, `line` and a one-line fix in `claim`; `evidence` may be null.
- The reviewer never creates or edits a bead.

## Verdict

Approve when there is no blocker, even with should-fix items and nits; otherwise request changes. Post the verdict with `gh pr comment {{pr}}`, listing the findings grouped by level: blockers, then should-fix items, then nits. Each finding gives file:line and a concrete failure. On approval, run `gh pr ready {{pr}}`.

Before each gh call, run `gh auth switch -u jisequilla && gh api user --jq .login` in the same command; it must print jisequilla. If a hook or classifier blocks a command, report it and never work around it. Never use port 8082 or the claude-in-chrome tools.

End your report with a single line, `VERDICT: approved` or `VERDICT: changes-requested`, followed by the numbered blockers.
