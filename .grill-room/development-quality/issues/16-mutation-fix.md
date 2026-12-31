# 16: A mutation run judges the claimed lines first, and keeps what it finished

Status: draft
Bead: gr-rib3.17
Route: hand loop, on opus, two lenses (correctness, tests), because it changes a reviewer prompt and a result schema
Blocked by: 03 merged

## Intent

When a mutation run hits its 565 s budget, the round loses every result. `docs/spikes/mutation-overrun.md` found that a busy machine causes most of this, and measured a fix: load only the changed tests, judge the claimed mutants first, repeat the doubtful ones with every related test, and keep each result as it lands (user stories 30 and 31).

This reverses the ruling of gr-4y9, that `--testFiles` applies only when every changed source file has its own changed test.

## Terms

- **Claimed mutant:** the diff produces it, its start line is in a `--prefer` range, and the cap keeps it.
- **Changed tests:** the unit test files in the diff. **Related tests:** what Stryker picks without `--testFiles`.

## Behaviour

### Which commands run

All inside the one budget of `runBudget()`. Each command gets the time the earlier ones left.

| Case | Commands |
|---|---|
| Source diff, with claimed mutants and changed tests | 1: the claimed mutants, changed tests. 2: the doubtful claimed ones, related tests. 3: the unclaimed ones, changed tests |
| Source diff, with claimed mutants and no changed test | 1 and 3, both with the related tests. No 2 |
| Source diff, no claimed mutant | One command, with today's choice of tests |
| Test-only diff | 1 and 3 with the changed tests, or one command when nothing is claimed. No 2 |
| `--mutate` | One command with the related tests, as today |
| Nothing is doubtful, or no unclaimed mutant is left | That command is skipped |
| Every kept mutant is claimed | No 3 |
| Command 1 or 2 is stopped, or fails | No later command starts. The rows below say when finding no test is not a failure |

Commands 1 to 3 name each mutant by its own span, `file:line:column-line:column`, so a mutant that ends after its range is not lost.

### What counts

| Result | Then |
|---|---|
| Command 1: claimed, Killed | Final |
| Command 1: claimed, Survived, NoCoverage or Ignored | Doubtful. Command 2's result replaces it |
| Command 1: claimed, Timeout with the reason `Hit limit reached` | Final, a kill |
| Command 1: claimed, any other Timeout | Doubtful. A Timeout in command 2 is a kill, whatever command 1 said |
| Any Timeout in a run that has no command 2 by the table above | A kill, as today |
| Command 1: an unclaimed, kept mutant inside a claimed span | Its result is kept, and command 3 leaves it out |
| Any command: a mutant that is not kept (on an unchanged line, or dropped by the cap) | Discarded |
| Command 3: a claimed mutant | Discarded |
| An unclaimed mutant whose span contains a claimed one | Left out of command 3, and listed as not judged |
| Command 1 finds no test to run, with the changed tests | It runs again with the related tests. No 2. Not a failure |
| Command 1 finds no test to run, with the related tests | Not a failure. Each of its mutants is a NoCoverage survivor with `confirmed` true, and command 3 runs. They stand also when command 3 finds no test, and when there is no command 3. Examples: a claimed new file that no test imports, next to unclaimed changes in tested files; the same file as the whole diff, every mutant claimed |
| The single command of `--mutate`, or of a run with no claimed mutant, finds no test to run | A failure: `runner-failed`, as today |
| Command 2 finds no test to run | Not a failure. Command 1's NoCoverage stands, with `confirmed` true. Its Ignored stands, with the reason `static` |
| Command 3 finds no test to run | Its mutants are listed as not judged. Not a failure |
| `coveredBy` is undefined for every mutant that the plan would run (gr-ejh in the spike) | No coverage data: that command's Survived results are no verdict. Its kills stand |
| The same in command 2, for a mutant that command 1 called NoCoverage | NoCoverage stands, with `confirmed` true. Example: a claimed new function without a test, next to tested ones, is a survivor |
| `coveredBy` is an empty list for every mutant that the plan would run | Coverage data exists: NoCoverage stands |

"Finds no test to run" is Stryker's `No tests were executed`. The mutants that Stryker ignores at once are not part of "would run".

Stryker creates its coverage data when the first mutated line runs. So missing data means one of two things: no test reaches the lines, or tests reach them only in a child process. The script cannot tell which, so the reviewer decides (see "What the reviewer sees").

### The summary

| How the run ended | `status` |
|---|---|
| Every command finished, nothing dropped by the cap | `ok` |
| Every command finished, something dropped | `truncated` |
| A command was stopped or failed, and at least one mutant has a verdict | `partial`. `dryRunFailure` holds the cause of a failed one |
| Stopped, and no mutant has a verdict | `overrun` |
| Failed, and no mutant has a verdict | `runner-failed` |

- `mutants`, `score` and `survivors` cover the mutants with a verdict, by today's formula. They are filled in for `partial` too. For `overrun` and `runner-failed` they stay null, as today.
- `elapsedMs` is the time of all commands together. `command`, `exitCode` and `stderrTail` come from the command that was stopped or failed, and from command 1 when none was.
- Each survivor gains `endLine` and `confirmed`. `confirmed` is false when only the changed tests judged it and the related tests did not. In a test-only diff it is always true.
- New field `notJudged`: one entry for each pair of `claimed` and `reason`, as `{claimed, reason, count, spans}`. `spans` holds each `file:start-end` once. It is `[]` when there is none, and null when the mutants were never counted. After an `overrun` or `runner-failed` that did count them, it lists them all.
- Order: `survivors` and `spans` by file, then by start line as a number (9 before 10), then by end line. `notJudged` has the claimed entries first, each group in the order of the reason table.
- Every kept mutant is either in `mutants` (null counts as 0) or in `notJudged`. RuntimeError and CompileError results are in `notJudged`.

| `reason` | When |
|---|---|
| `static` | Ignored, and the related tests were loaded |
| `ignored with only the changed tests` | Ignored, and they were not |
| `no result` | The run ended before it was judged |
| `timed out, not repeated` | A doubtful Timeout that command 2 did not reach |
| `contains claimed mutants` | Left out of command 3 |
| `no loaded test imports it` | Command 3 found no test |
| `no coverage data` | See above |
| `error` | RuntimeError or CompileError |

### What the reviewer sees

`mutationResultText` in the workflow. The mutation agent's prompt (`MUTATE`, step 4) and the `MUTATION` schema name the new fields, so the agent returns them. The schema requires `notJudged`, and `endLine` and `confirmed` on each survivor.

For `ok`, `truncated` and `partial` the lines come in this order: the first line, the second line of `partial`, the survivors, `Dropped over the cap`, `Preferred ranges not covered by the scope`, then the `Not judged` lines. An `ok` run with only confirmed survivors and an empty `notJudged` reads exactly as today. New:

| Summary | Text |
|---|---|
| `partial` | First line: `Mutation run (round 1): partial, 231 mutants, score 96.5, 565 s, 8 survivors.` Second line: `The run did not finish. The gate applies to the results below; say so in the verdict.` |
| `partial` with a `dryRunFailure` | The second line reads `The run did not finish: <today's cause text>. The gate applies …` |
| A survivor with `confirmed` false, whatever the status | `- server/a.ts:24 ConditionalExpression (Survived, unconfirmed: 24-26)`, with its start and end lines |
| Each `notJudged` entry, also when the status is `ok` or `truncated` | `Not judged, claimed, no result (9): server/a.ts:3-3, server/b.ts:7-9`, or `not claimed` |
| `overrun`, `runner-failed` | As today: the gate is skipped |

`reviewer.md`, "Judging survivors", gains these rows. ADR 0001's rule does not change.

| What the section says | Finding |
|---|---|
| An unconfirmed survivor inside an Evidence range | Run `(cd grill-room && pnpm test:mutate --mutate <file>:<start>-<end>)`. `blocker` when it survives again, none when it is killed. When that run gives no verdict: `blocker`, as for any survivor there |
| An unconfirmed survivor outside every Evidence range | `nit`, without a run |
| A `Not judged, claimed, no coverage data` line, for spans inside an Evidence range | `blocker`, because no test may reach the lines. No finding only when the reviewer names the test that runs them in a child process, and it fails with the Revert block |
| Any other `Not judged, claimed` line | No finding. The verdict comment names the spans and the reason as unjudged |
| A `Not judged, not claimed` line | No finding, and no mention needed |
| `partial` | The listed survivors are judged as usual. The verdict comment says that the run did not finish |

The step that a hand-loop reviewer runs from the template reads the same fields.

## Pattern to copy

- The scratch prototype, in the main checkout's `.scratch/evidence/gr-rib3.3/`: `proto2.ts` (spans, second pass, lists) and `claimed-first.mjs` (the reporter). Do not copy its reordering of the plan: Stryker sorts the plan again, and separate commands replace it.
- The reporter appends one line per mutant with `appendFileSync`, so the script's group kill loses nothing. It also writes whether the initial run held any test, and whether the plan has coverage data. The results count lines from 1, as Evidence ranges do.
- The stub `pnpm` in `main: one budget covers coverage and Stryker` (`mutate-diff.test.ts`), for tests that run the real script without Stryker.

## Acceptance

1. Every row of "Which commands run": `grill-room/scripts/mutate-diff.test.ts` › "main: the commands of each case", through the script with a stub `pnpm` that records its arguments. It compares the whole argument list of every command. Planted bugs, one at a time: pass the ranges instead of the spans; give command 2 the changed tests; swap 1 and 3; start command 3 after a failed command 1.
2. Every row of "What counts": same file › "main: what each result counts for", with a stub that writes reporter lines. It compares the whole summary. Planted bugs, one at a time: let command 3's results overwrite; count every Timeout as final; keep a result for a mutant that is not kept; skip the repeat with the related tests; let command 2 without coverage data turn NoCoverage into no verdict; end as `runner-failed` when command 1 finds no test with the related tests; report survivors without coverage data.
3. Every row of both summary tables: same file › "main: how the run ended" and "main: why a mutant was not judged". Planted bugs, one at a time: drop `notJudged` when the status is `ok`; mark every survivor as confirmed.
4. "no mutant disappears": same file. In each case of 2 and 3, `mutants` plus the `count` values equals the number of kept mutants. Planted bug: leave out the mutants that contain claimed ones.
5. "one budget covers all commands": same file. The stub's second command sleeps past the budget. The summary holds the first command's results, and the script ends within the budget plus the grace. Planted bug: give each command the full budget.
6. "a real Stryker run writes its results as they land": `grill-room/scripts/mutation-results-reporter.test.ts`, with real Stryker on a small project in a temporary folder that links `node_modules`. One run finishes, and its lines equal Stryker's own JSON report. One is stopped with a group `SIGTERM` after its first result, and that result is on disk. One has `--testFiles` naming a test that imports nothing mutated, and the reporter records that no test ran. One mutates code that the test starts only in a child process, and the reporter records no coverage data. One has a mutated line that no test reaches, next to covered ones, and it records coverage data. Each file is read by the parser that `mutate-diff.ts` uses, and the test compares the parsed values. Planted bugs, one at a time: write the results at the end; always record that coverage data exists.
7. Every row of "What the reviewer sees": `grill-room/scripts/review-loop.test.ts` › "mutation text: …", and "mutation text: summarize's output is accepted" for the seam: every summary the script can write passes the workflow's `MUTATION` schema. The existing rows for `ok`, `truncated`, `overrun` and `runner-failed` keep their texts. It also checks the schema's own properties and `required` lists, and that `MUTATE` names every required field. Planted bugs, one at a time: leave `partial` out of the schema; leave `notJudged` out of `MUTATE`; leave `notJudged` out of the schema; leave `confirmed` out of a survivor's fields.
8. The reviewer's new rows, and every line form the workflow writes, appear in `reviewer.md`: `grill-room/scripts/delegation-templates.test.ts`.
9. Real replays on a quiet machine, quoted in the PR body with the load before and after:
   - PR #306 (`9ed93cd`, base `aeaefb1`) finishes inside the budget. All 240 claimed mutants have a result, and the statuses equal the spike's.
   - PR #287 (`4007a000`, base `d4b8b524`) returns all 65 claimed results. The two at `actions/synthesize-spec.ts:95` are Killed. `partial` is accepted.
   - PR #306 again, with the full test suite running in a loop beside it: `ok` or `partial`, and all 240 have a result.

   For a replay, check out the commit in a scratch worktree, copy this ticket's `mutate-diff.ts` and reporter into it (and `stryker.config.mjs` if it changed), and run the script there. Those copies must not add to the diff that is mutated: do not commit them. The main session tells the builder when the machine is quiet.

## Files

- `grill-room/scripts/mutate-diff.ts`, `mutate-diff.test.ts`
- `grill-room/scripts/mutation-results-reporter.mjs`, `mutation-results-reporter.test.ts` (new)
- `grill-room/stryker.config.mjs` only if the reporter cannot be passed on the command line
- `.claude/workflows/ticket-build-review-loop.js`, `grill-room/scripts/review-loop.test.ts`
- `.claude/templates/delegation/reviewer.md`, `grill-room/scripts/delegation-templates.test.ts`
- `docs/spikes/mutation-gate.md`: one sentence next to the gr-4y9 ruling that names this bead as its replacement

## Builds on

`scopeFor`, `planStrykerRun`, `countMutantLines`, `summarize`, `runInGroup`, `dryRunFailureFrom` in `mutate-diff.ts`; `MUTATION`, `MUTATE` and `mutationResultText` in the workflow; "Judging survivors" in `reviewer.md`; `docs/spikes/mutation-overrun.md`.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. No browser tests: nothing on screen changes. The replays of line 9 are the rest.

## Out of scope

- The cap of 500, the budget of 565 s and two workers. They stay.
- Mutating code that tests start only in a child process (gr-ejh). It gets no verdict, and says so.
- The `.stryker-tmp` folder that a stopped run leaves behind.

## Merge danger

Two-way door. The next wave's mutation step uses it. Reverting the PR restores today's behaviour.

## Open questions

- The owner has to approve the reversal of the gr-4y9 ruling before this launches.
