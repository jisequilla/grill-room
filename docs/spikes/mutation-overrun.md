# Spike: why mutation runs still exceed the time budget

Bead gr-rib3.3. When `pnpm test:mutate` (`grill-room/scripts/mutate-diff.ts`) hits its 565 s budget, the round gets no score. This spike replays PR #306 (gr-8png.8), which overran in both rounds, finds where the time goes, and measures five options.

**Recommended fix: load only the tests the PR changed, judge the claimed mutants first, and write each result down as it lands.** Then, in the time left, run again the claimed mutants the changed tests did not kill, this time with every related test. On PR #306:
- every claimed mutant had a result after 218 s, against 462 s for the same mutants today;
- with a second test suite running beside it, today's script overran at 565 s, and the fix's first pass finished in 350 s and 360 s;
- the whole fix, second pass included, takes 518 s on a quiet machine.

**This reverses an owner decision.** In gr-4y9 the owner ruled that `--testFiles` applies only when every changed source file has its own changed test (`docs/spikes/mutation-gate.md`). The fix applies it whenever the PR changes a unit test. The changed tests alone get claimed mutants wrong in two ways:
- **False survivors.** On PR #287, 2 mutants that an unchanged test kills came back as survivors.
- **Hidden survivors.** On PR #301, 20 mutants that survive the related tests came back as `Ignored`, because no changed test covers them after import.

The second pass corrected all 22. When it does not fit in the budget, the mutants it did not reach are listed as unconfirmed.

**The prototype puts claimed mutants first only among those that need no reload.** Stryker moves every mutant that needs a fresh test environment to the end, claimed or not. PR #306 has none. On PR #301, 99 claimed mutants ran after 26 unclaimed ones. The later ticket should therefore run the claimed mutants in a step of their own (see "The order Stryker keeps").

**The replay did not overrun.** On a quiet machine today's script finishes PR #306 in 513 s, 52 s under the budget. It is slow enough that other work on the machine pushes it over.

**One of the six runs is not fixed.** gr-ejh overruns for a different reason (see "Which runs the fix helps").

Every number is **measured** unless marked *inferred*. Stryker 10.0.0, vitest 4.1.11, 14 cores. The 1-minute load at rest was 3 to 6. Two of the 90 s stop runs started higher, at 14 (one SIGTERM) and 7 (`event-recorder`); only their counts are used. Unless a row says otherwise, no other work of this session was running. The terms:
- **claimed**: a mutant of the full diff whose start line is in an Evidence range of the PR body;
- **related tests**: every test file that imports a mutated file, directly or not. This is today's selection for PR #306;
- **changed tests**: the unit test files in the PR's diff;
- **a suite loop**: the full vitest suite, run again and again beside the measured run, to stand in for other work.

## Where the time goes (question 1)

| Phase | Today's script | Same command, direct |
|---|---|---|
| Start-up and instrumenting | about 3 s | about 3 s |
| Initial test run: 2,460 tests in 70 files, one thread | 153 s | 149 s |
| Mutants, two workers | 358 s | 313 s |
| **Wall** | **514 s** | **463 s** |
| Load before, after | 3.7, 4.3 | 3.5, 4.0 |

```
$ pnpm test:mutate --base aeaefb1 --prefer <Evidence ranges>        # at 9ed93cd
19:40:05 INFO Instrumenter Instrumented 12 source file(s) with 329 mutant(s)
19:42:39 INFO DryRunExecutor Initial test run succeeded. Ran 2460 tests in 2 minutes and 33 seconds
19:48:37 INFO MutationTestExecutor Done in 8 minutes and 32 seconds.
"status": "ok", "elapsedMs": 513282, "mutants": 286
```

The two runs mutate the same lines with the same tests. The 45 s between their mutant phases is unexplained variation, not a cost of the script.

No single phase explains the time. The initial run takes about a third and the mutants two thirds.

**The initial run is slow because of what it loads.** PR #306 touches `server/turn.ts`, `server/turn-records.ts`, `server/plugins/db.ts` and `actions/get-current-round.ts`, which many test files reach (*inferred* from the counts: the 89 unclaimed mutants, which leave out `turn.ts` and `turn-records.ts`, load only 783 tests). Three of these have no changed test of their own, so today's script falls back to all related tests. The PR's 11 changed test files hold 312 tests and take 19 s.

**The mutants are slow in two ways** (direct run, 587 worker-seconds over 284 mutants):
- **A floor of about 1 s each.** The median is 1.03 s, even for a mutant that few tests cover.
- **A few widely covered mutants.** 26 mutants are covered by 12 or more test files. They are 9% of the mutants and take 35% of the time. One survivor, `server/turn-records.ts:353`, runs 857 tests and takes 91 s alone.

Static mutants, the cause in gr-qpo.1, play no part: `ignoreStatic` skips 43 of them.

**Load turns this into an overrun.** Today's script, replayed with one suite loop beside it (load 8 before, 17 after), overran as recorded:

```
Initial test run succeeded. Ran 2460 tests in 3 minutes and 9 seconds
"status": "overrun", "elapsedMs": 564717, "mutants": null        # recorded in round 2: 564472
```

The recorded round 2 ran on this same commit, so it took at least 10% longer than the slower run here. *Inferred*: other work caused it. No record shows what ran beside it: the gr-8png.6 workflow overlapped it by two minutes at most, too little to explain the overrun. Recorded times do vary that much: gr-8png.1 took 494 s in one round and 220 s in the next, with 6 mutants both times.

## How many mutants (question 2)

| | Total | Claimed | Not claimed |
|---|---|---|---|
| Produced by the full diff | **329** | **240** | 89 |
| Static, so ignored | 43 | 14 | 29 |
| Killed | 275 | 216 | 59 |
| Survived | 9 | 8 | 1 |
| No coverage | 2 | 2 | 0 |

The cap of 500 never applies here.

**A run over the claimed ranges alone gets the set wrong.** It produces 241 mutants, close to 240, but 3 claimed ones are missing and 4 unclaimed ones are added. The missing three are blocks that start in a range and end one line after it: `server/exploration.ts:104-178`, `446-458` and `576-583`. Passing each claimed mutant's own span, as `file:line:column-line:column`, produces exactly the 240.

## The options (question 3)

All on PR #306, on a quiet machine. "Claimed done" counts from the start of the initial test run. Every run that finished gave each mutant it ran the same status as the direct run above, compared by file, position, mutator and replacement. The exception is the lower-cap run, whose statuses were not compared.

The first five rows after "Today" are the ticket's options, in its order.

| Option | Commands | Wall | Claimed done | Claimed with a result | Verdict |
|---|---|---|---|---|---|
| Today, no change | 1 | 463 s, 514 s | 462 s | 240 of 240 | Overruns under load |
| Judge the claimed lines first, the rest after (in one run) | 1 | 456 s | 433 s | 240 of 240 | Gains 29 s: 240 of the 329 are claimed, and they hold 87% of the mutant time |
| Lower mutant cap (240) | 1 | 439 s | not recorded | 237 of 240, by count | Loses the 3 blocks above, and still pays the full initial run |
| Several runs: claimed, then the rest | 2 | 436 s + 111 s | 432 s | 240 of 240 | Each fits its own budget. Adds 84 s to a round, because the initial run repeats |
| **Only the changed tests** (claimed first) | 1 | **256 s, 258 s** | **211 s, 215 s** | 240 of 240 | Recommended |
| More than two workers: four (claimed first) | 1 | 388 s | 386 s | 240 of 240 | Mutant phase falls from 305 s to 235 s. The initial run does not change |

The last two were ruled out before. Four workers also doubles what each of three parallel tickets takes from the machine, and load is what causes the overruns, so it is not recommended.

**Under load:**

| Run | Load before, after | Wall | Claimed with a result |
|---|---|---|---|
| Today's script, one suite loop | 8, 17 | stopped at 565 s | none kept |
| Related tests, claimed first, one suite loop | 19, 15 | stopped at 565 s | 239 of 240 |
| Changed tests, claimed first, one suite loop | 8, 25 | 351 s | 240 of 240 |
| **The whole fix, one suite loop** | 8, 14 | first pass 360 s, second pass stopped at 565 s | **240 of 240**, last at 299 s |
| Changed tests, claimed first, two suite loops | 23, 35 | stopped at 565 s | 231 of 240 |

So the fix has a limit too. At a load of about 35 on 14 cores it does not finish, but it keeps 231 claimed results and names the 9 it lacks.

## Keeping results when a run is stopped (question 4)

Each run was stopped at 90 s. "On disk" counts mutants with a result.

| Method | How it was stopped | On disk |
|---|---|---|
| A reporter plugin that appends one line per mutant | the script's group kill | all finished mutants: 137, 142 and 136 in three runs |
| Stryker's built-in `event-recorder` reporter | the script's group kill | 136 of 136 |
| `--incremental` | the script's group kill | **nothing** |
| `--incremental` | one SIGTERM to Stryker's own process | 142 of 142 |

`--incremental` fails today because the script signals the whole process group. Stryker receives the signal twice, prints `Forced exit. Received signal again while shutting down.` and exits before it saves.

A stopped run also leaves its `.stryker-tmp/sandbox-*` folder behind.

## The recommended fix (acceptance 5)

1. **Tests.** Pass `--testFiles` with the PR's changed unit tests. With no changed test, keep the related tests.
2. **Mutants.** Pass the kept ranges, plus each claimed mutant's own span.
3. **Order and results.** A small reporter plugin moves the claimed mutants to the front of the plan and appends each result to a file. Stryker then moves the mutants that need a reload to the end, so this order is only partly kept (next section).
4. **Second pass.** A test that kills a mutant is also among the related tests, so kills stand. Every other claimed result may only mean that the killing test was not loaded. Those mutants run again with the related tests, inside the same 565 s. `Timeout` counts as a kill here, with a limit described under the costs.
5. **Report.** At the budget, stop and report what finished. List every mutant without a verdict, each marked claimed or not, with the reason: `static, ignored` or `no result`. List every claimed result the second pass did not reach as unconfirmed.

The prototype, run twice in full on PR #306. The verify run was started as one foreground command. The tool moved it to the background after 180 s, and it ended on its own after 519 s.

| | First run | Verify run |
|---|---|---|
| Load before, after | 3.8, 3.2 | 3.0, 3.2 |
| Claimed mutants with a result | 240 of 240 | 240 of 240 |
| Last claimed result, first pass | 223 s | 218 s |
| First pass ends | 262 s | 258 s |
| Second pass: 24 claimed mutants, changed statuses | 261 s, none | 260 s, none |
| Total | 523 s | 518 s |
| Without a verdict, all listed | 43, all static (14 claimed) | the same |

The 14 claimed static mutants have the result `Ignored`, not a verdict, as they do today. An example of the list:

```
actions/get-exploration.ts:8-8 StringLiteral [claimed]: static, ignored
actions/finish-exploration.ts:8-8 StringLiteral: static, ignored
```

**With the second pass cut short** (one suite loop, load 8 to 14), it reached 18 of the 24 mutants and changed none. Those 18 are the 14 static ones, the 2 without coverage and only 2 of the 8 survivors. The report listed the other 6 survivors as unconfirmed. The static ones did not take the survivors' time: Stryker ignores them as soon as the initial run ends, without running a test.

**ADR 0001 is unchanged.** A survivor blocks only on lines the evidence claims. For the new cases that means:
- a mutant without a verdict is not a survivor and blocks nothing;
- an unconfirmed survivor on a claimed line blocks, like any other survivor there, unless the reviewer confirms that a related test kills it (command below);
- an unconfirmed `Ignored` mutant has no verdict, so it blocks nothing. The list must call it unconfirmed, not static, because it may hide a survivor as on PR #301.

**What the fix costs:**
- **Unconfirmed results when the second pass does not fit.** It takes 83 to 278 s on the four PRs measured, most of it a second initial test run. A reviewer can check one by hand with `pnpm test:mutate --mutate <file>:<start line>-<end line>`, which already uses the related tests. The range must reach the mutant's last line, or Stryker leaves the mutant out.
- **Unclaimed mutants are not run again.** An unclaimed survivor may be false, and an unclaimed `Ignored` mutant may hide a survivor. On #287, #301, #306 and #309 no unclaimed status differed from the related tests. The earlier spike did measure the second effect: on gr-qpo.1 `--testFiles` hid 7 survivors (`mutation-gate.md`). The prototype labels such a mutant `static, ignored`, which is too strong. The label should say that only the changed tests were consulted. Unclaimed survivors are only nits, so this costs information, not a wrong block.
- **A kill caused by load would stand.** The second pass repeats neither `Killed` nor `Timeout`. With two suite loops, `server/exploration.ts:499 LogicalOperator` went from Killed to `Timeout` by the clock alone. It is a real kill, so no verdict was wrong, but a true survivor could time out the same way. The later ticket should repeat a claimed `Timeout`, unless its reason is `Hit limit reached`, which counts loop iterations and not time. The only other timeout in these runs, on #287, has that reason. A test that fails only because of load cannot be told from a kill. Today's script has the same two limits.

## The order Stryker keeps

The plugin edits the plan array it receives in `onMutationTestingPlanReady`. Before running it, Stryker 10.0.0 sorts it again (`4-mutation-test-executor.js`):

```js
mergeMap((plans) => plans.sort(reloadEnvironmentLast))
```

A mutant needs a reload when code that runs at import reaches it. With `ignoreStatic`, those that no test covers are ignored. Those that a test also covers, the hybrid ones, run last. The sort is stable, so the real order is:
1. claimed, no reload
2. unclaimed, no reload
3. claimed, reload
4. unclaimed, reload

Mutants that run, in the first pass with the changed tests:

| PR | Claimed, no reload | Unclaimed, no reload | Claimed, reload | Unclaimed, reload | Claimed that run after unclaimed ones |
|---|---|---|---|---|---|
| #306 | 224 | 60 | 0 | 0 | 0 |
| #309 | 193 | 19 | 0 | 0 | 0 |
| #287 | 54 | 16 | 0 | 0 | 0 |
| #301 | 171 | 26 | **99** | 23 | **99** (119 with the related tests) |
| #249 | 0 | 0 | 68 | 3 | 0 |

On #249 every mutant reloads, because Stryker has no coverage data there. gr-qpo.1 was not replayed. It has 36 hybrid mutants in its kept set (`mutation-gate.md`), so the same gap is likely there (*inferred*).

**What this means for a stopped run.** The results it kept stay right, and the missing ones are still listed. But the time may have gone to unclaimed mutants. On #301 all 26 finished before the first of the 99 did. That took 4 s of a 39 s pass on a quiet machine, so #301 still finished. A stop at that point would have left 99 claimed mutants without a result (*inferred*: no run was stopped there). On #306 the stopped runs are not affected.

**What the later ticket should do:** run the claimed mutants in their own Stryker command.
1. The claimed mutants' own spans, with the changed tests.
2. The second pass, with the related tests.
3. The unclaimed mutants, with the changed tests, in the time left.

**Rules it needs:**
- **Take claimed results only from commands 1 and 2, and discard any that command 3 returns.** Stryker mutates everything inside a span, so an unclaimed block brings the claimed mutants inside it along. On #287 the block at `actions/synthesize-spec.ts:84-99` contains 49 of the 65 claimed mutants, and on #309 the block at `server/exploration-effects.ts:102-136` contains 23. The 49 include the two at line 95 that the second pass corrects to Killed. Command 3 would report them as Survived again, which would make two false blockers.
- **Leave an unclaimed mutant that contains claimed ones out of command 3, and list it as not judged.** That is one mutant on #287 and one on #309. Including it repeats all the claimed mutants inside it.
- **Fall back to the related tests when command 1 finds no test.** With `--testFiles`, Vitest still keeps only the tests that import a mutated file. If no changed test imports any claimed file, Stryker stops with `No tests were executed`, and every claimed mutant loses its result. Splitting the run makes this more likely, because each command mutates fewer files. This is read from the source (`3-dry-run-executor.js`, `vitest-test-runner.js`, and `filterTestsBySource` in Vitest), not run.
  - **How to recognise it:** Stryker fails with that message in its log. The plugin can tell without reading the log: `onDryRunCompleted` arrives with an empty test list just before the failure. Today's `dryRunFailureFrom` does not know this message.
  - **What to do:** run command 1 again with the related tests. Its results then need no second pass.
  - **For command 3,** the same failure costs only unclaimed mutants. List them as not judged. An initial run of the related tests takes 140 to 165 s on these PRs, too long for the time left on most of them.

**What command 3 would finish.** *Inferred* from the saved times on a quiet machine; the three-command version was not run. The extra start and initial run take about 4 to 23 s.

| PR | Total for all three commands | Command 3 finishes |
|---|---|---|
| #301 | about 198 s | all 49 unclaimed mutants |
| #309 | about 310 s, or 323 s with the enclosing block | all 25, or 24 with the block left out |
| #306 | about 541 s | all 89, with about 24 s to spare |
| #287 | about 560 s without the enclosing block | 15 of 16, with only about 5 s to spare, so probably not all |
| #287 | **about 730 s with it**, over the budget | only part: about 70 s are left for 234 s of work |
| #249 | does not apply | nothing, because command 1 already overruns |

- **Why it works.** Command 3 starts only after the claimed mutants have been judged, whatever Stryker sorts. One exception is possible: an unclaimed mutant inside a claimed block that ends after its Evidence range runs in command 1. None of the four PRs with a completed first pass has one.
- **What a stopped run lacks.** If command 1 finishes, only confirmations and unclaimed mutants are missing. Under enough load command 1 itself can be stopped, and then claimed results are missing too. At a load of about 35 the prototype's first pass lacked 9.
- **What a test can pin.** The first command's `--mutate` holds only claimed spans, the unclaimed ones come in the last command, and a claimed result from the last command is never used. That needs no knowledge of Stryker's internals. The plugin then only writes results.

If the ticket keeps one command instead, a test can pin only the four-group order above, and the ticket must accept the gap for hybrid mutants.

The core of the prototype's plugin:

```js
onMutationTestingPlanReady({ mutantPlans }) {
  const first = mutantPlans.filter((p) => isClaimed(p.mutant));
  const rest = mutantPlans.filter((p) => !isClaimed(p.mutant));
  mutantPlans.splice(0, mutantPlans.length, ...first, ...rest);
}
onMutantTested(mutant) {
  appendFileSync(resultsFile, `${JSON.stringify(mutant)}\n`);
}
```

## Which runs the fix helps (acceptance 6)

One commit per run was replayed on a quiet machine, with the Evidence ranges of the PR's final body. On #249, #287 and #301 later commits moved lines in some claimed files, so their claimed counts are approximate. The timings do not depend on them, except which mutants the second pass repeats. "Today" is today's test selection. For #287, #301 and #309 it was run through the prototype with related tests and the budget raised to 2,400 s.

| Run | Commit replayed | Mutants, claimed | Today | Fix: first pass, with second pass | A result in every round? |
|---|---|---|---|---|---|
| gr-qpo.1 (#206) | none here | 446, not counted | 439 s | 261 s, not run | Yes, *inferred* from `mutation-gate.md`, if the run is not stopped |
| gr-ejh (#249) | `79f58694`, round 1 | 71, 68 | overran | **stopped at 565 s, 34 of 68 claimed** | **No** |
| gr-8png.7 (#301) | `f61d4c04`, round 2 | 351, 302 | 404 s | 39 s, 194 s | Yes |
| gr-v7ac (#287) | `4007a000`, round 1 | 81, 65 | 454 s | 233 s and 254 s, 532 s | Yes |
| gr-8png.8 (#306) | `9ed93cd`, round 2 | 329, 240 | 463 s, 514 s | 255 to 262 s, 518 s and 523 s | Yes |
| gr-8png.9 (#309) | `ea210efb`, round 2 | 218, 193 | 496 s | 213 s, 297 s | Yes |

**Estimate: five of the six would have had a result in every round.** The recorded script gave none of the six a result in every round. On a quiet machine today's script would also finish those five, but with 51 to 161 s to spare. The first pass leaves 303 s or more. The rounds not replayed are *inferred* from the other round of the same PR.

"A result" means every claimed mutant has one after the first pass. The second pass leaves only 33 s on #287, so expect unconfirmed survivors there under load.

**What changed tests alone get wrong, and the second pass repairs:**

| PR | Claimed statuses that differ from the related tests | After the second pass |
|---|---|---|
| #306, #309 | none | none |
| #287 | 2 at `actions/synthesize-spec.ts:95`, Killed → Survived | both Killed |
| #301 | 20 in `server/interviewer/schemas.ts:786-838`, Survived → Ignored | all 20 Survived |

**Why gr-ejh stays broken.** The mutants are in `runBudget()` and `main()`, which the tests only run in child processes. Stryker's test process sees no coverage at all, so it runs all 41 tests, 30 s, for every mutant. All 34 finished mutants survived. *Inferred*: the mutation is not active in the child process, so these are false survivors, and the full run needs about 1,100 s. Round 2's commit has 101 mutants (`stryker-dry-run.md`), so it would be slower still.

## For the later ticket

- **Run the claimed mutants in their own command**, as described under "The order Stryker keeps". Discard the last command's results for claimed mutants, and fall back to the related tests when the first command finds none.
- **Do not report survivors without coverage data.** On gr-ejh, keeping partial results would hand the reviewer 34 false blockers. In that case Stryker's plan has no `coveredBy` for any mutant. Treat those mutants as having no verdict.
- **The workflow must show a stopped run's results.** `ticket-build-review-loop.js` treats `overrun` as a skipped gate, and its result schema has no field for the mutants without a verdict or the unconfirmed ones.
- **Keep the cap at 500.** With results kept, the clock is the real limit.

## Not measured

- The load during the recorded overruns. No run recorded it.
- Round 1 of #306 and #309, round 2 of #287, round 1 of #301, and gr-qpo.1.
- Changed tests together with four workers.
- The second pass under load on any PR but #306.
- Claimed mutants in their own command with the changed tests, then the second pass, then the rest.
- A command that finds no test to run.
- A run stopped while hybrid mutants are waiting.
- Three Stryker runs at once. The load here was the vitest suite in a loop.

## Reproducing the numbers

From `grill-room/`, at the commit named, after `pnpm install --frozen-lockfile`. The script at `9ed93cd` and today's differ only in formatting and one lint comment: both files, formatted with today's configuration, differ in that one line. `stryker.config.mjs` is identical.

```bash
# the replay; EVIDENCE is every range in PR #306's body, without the grill-room/ prefix
git checkout --detach 9ed93cd
pnpm test:mutate --base aeaefb1 --prefer "$EVIDENCE"

# the direct run; FULL is the --mutate value that the replay's summary.json prints
pnpm exec stryker run --mutate "$FULL" --reporters json,event-recorder

# changed tests only; CHANGED is the diff's *.test.ts and *.test.tsx files, comma-separated
pnpm exec stryker run --mutate "$FULL" --testFiles "$CHANGED"

# four workers
pnpm exec stryker run --mutate "$FULL" --concurrency 4

# two runs; the spans come from Stryker's instrumenter, as file:line:column-line:column
pnpm exec stryker run --mutate "$CLAIMED_SPANS"
pnpm exec stryker run --mutate "$OTHER_SPANS"

# the lower cap: the replay, with CAP set to 240 in a copy of the script
```

- **Claimed first** and **results on disk** add `--appendPlugins <plugin> --reporters json,claimed-first`, where the plugin holds the two methods shown above. On PR #306 this puts every claimed mutant first. It also needs a check of a mutant's start line against the Evidence ranges. Positions count from 0 in the plan and from 1 in the results. The prototype is not committed.
- **Phase times** come from Stryker's log, and per-mutant times from the time each result was written. On PR #306 no mutant needs a reload, so the two workers take mutants in plan order, which gives each mutant's start.
- **Load** is the 1-minute figure from `uptime`.
- **Bases for the other PRs**: #249 `3f49df25`, #287 `d4b8b524`, #301 `b5edfb89`, #309 `7a5d40ca`.
