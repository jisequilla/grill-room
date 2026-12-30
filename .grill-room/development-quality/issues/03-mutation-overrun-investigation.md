# 03: Spike: why mutation runs still exceed the time budget

Status: draft
Route: hand loop, on `opus`
Blocked by: 01, 02 and 04 finished. It runs alone, because other work on the machine distorts its timings. The main session starts it, and confirms first that no wave is in its mutation step.

## Intent

When a mutation run hits its budget, the round gets no score. Six saved runs did so in at least one round:

| Run | Ticket | What is known |
|---|---|---|
| `wf_c31895bc-380` | gr-qpo.1 (PR #206) | Caused by static mutants. Fixed since (`docs/spikes/mutation-gate.md`) |
| `wf_cb30c94b-471` | gr-ejh | 101 mutants and a 33 s initial test run. Slow runs per mutant are inferred (`docs/spikes/stryker-dry-run.md`) |
| `wf_e9cc186e-87d` | gr-8png.7 (PR #301) | Round 1 finished with 350 mutants in 487 s. Round 2 overran |
| `wf_fde6bf10-8ed` | gr-v7ac (PR #287) | One round finished and one overran |
| `wf_88e920b5-c63` | gr-8png.8 (PR #306) | Both rounds overran |
| `wf_a02ec247-8e9` | gr-8png.9 (PR #309) | Both rounds overran |

An overrun records no mutant count, so the cause of the last four is open. This spike finds it. The fix is a later ticket.

## Questions

1. Where does PR #306's time go: Stryker's initial test run, the number of mutants, or slow tests per mutant?
2. How many mutants does it produce in total, and how many are claimed? A mutant is claimed when the full diff produces it and its start line is in an Evidence range. Stryker leaves out a mutant that ends outside the range it is given (`docs/spikes/mutation-gate.md`), so a run over the claimed ranges alone can miss some.
3. Which option returns a result for every claimed mutant inside the budget?
   - judging the claimed lines in a first run of their own, and the rest with the time left
   - a lower mutant cap
   - several runs, each with its own budget
   - loading only the changed tests, even when some changed files have no test of their own
   - more than two workers
4. What would let an overrun still report the mutants it finished?

The last two options in question 3 were ruled out earlier (`docs/spikes/mutation-gate.md`). The owner allows measuring and recommending them. A recommendation must say that it reverses that decision, and what it costs.

## Method

- **The replay.** In the builder's own worktree, check out `9ed93cd` detached and run `pnpm test:mutate --base aeaefb1`, with `--prefer` set to the Evidence ranges in PR #306's body, without their `grill-room/` prefix. The PR is merged, so the default base would give an empty diff. Return to the branch to write the report.
- **One change at a time.** Direct `pnpm exec stryker run` calls and uncommitted edits to the script are allowed for measuring.
- **Time limits.** A measuring run may go past 600 seconds in the background. In the recommended option, each run must fit in one 600-second foreground command, which is why the budget is 565 seconds. An option with several runs says how many commands it needs and the total time it adds to a round.
- Record the machine's load with every timing, and repeat any timing that decides the recommendation.

## Acceptance

1. `docs/spikes/mutation-overrun.md` splits PR #306's run time by phase, with the commands and output.
2. It gives the total and claimed mutant counts.
3. It has a table with one row per option in question 3, measured on PR #306.
4. It shows at least one tested way to keep the results of finished mutants when a run is stopped, or shows why none works.
5. It recommends one fix. A scratch prototype of that fix judges the claimed mutants first, gives each of them a result inside the budget, and lists every mutant not judged, claimed ones included. If no option achieves this, the report shows that, with the closest measured result.
6. It estimates which of the six runs the fix would have given a result in every round, against today's script.
7. ADR 0001's rule is unchanged: a survivor blocks only on lines the evidence claims.
8. The PR changes no file other than the report.

## Files

`docs/spikes/mutation-overrun.md`

## Builds on

`grill-room/scripts/mutate-diff.ts` (`planStrykerRun`, `scopeFor`, `CAP`, `RUN_BUDGET_MS`), `grill-room/stryker.config.mjs`, `docs/spikes/mutation-gate.md`, `docs/spikes/stryker-dry-run.md`, `docs/adr/0001-mutation-gate-on-evidence-covered-lines.md`, `docs/adr/0002-mutation-run-as-a-workflow-step.md`

The saved runs are in the main checkout's `.scratch/results/`, which a worktree does not have. Read them there by absolute path.

## Verify

Run the recommended prototype once more. Every claimed mutant has a result inside the budget, and the rest are listed. If the report concludes that no option achieves this, rerun the closest one and compare it with the reported result.

## Open questions

None.
