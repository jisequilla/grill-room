# 03: Spike: why large mutation runs exceed the time budget

Status: draft
Route: hand loop, on `opus`
Blocked by: none

## Intent

Five saved workflow runs hit the mutation budget in at least one round, so those rounds had no score: `wf_88e920b5-c63` (PR #306, both rounds), `wf_c31895bc-380`, `wf_cb30c94b-471`, `wf_e9cc186e-87d` and `wf_fde6bf10-8ed`. The first and the last three ended after about 565 to 570 seconds. The second ended after about 600, so it probably used an older budget. The summaries record no mutant count on an overrun, so the cause is unknown. This spike finds it. The fix is a later ticket.

## Questions

1. Where does the time go: Stryker's initial test run, the number of mutants, slow tests per mutant, or a loaded machine?
2. How many mutants does PR #306 produce, and how many are on lines its Evidence section claims?
3. Would each of these have finished inside the budget with a result for the claimed lines?
   - judging only the claimed lines
   - a lower mutant cap
   - more than one run, each with its own budget
   - limiting the tests Stryker loads when some changed files have no test of their own
   - more workers than the current two
4. What would let an overrun still report the mutants it finished?

## Method

- Replay PR #306 (branch point and head) in a scratch worktree with `pnpm test:mutate`, then change one thing at a time.
- Record machine load with every timing. Repeat a timing that decides the recommendation.
- Do not run it while a wave's own mutation step is running: each would distort the other.
- Keep the 600-second limit on one foreground command as a fixed constraint. It is why the budget is 565 seconds.

## Acceptance

1. `docs/spikes/mutation-overrun.md` splits PR #306's run time by phase, with the commands and output.
2. It gives a measured result for every option in question 3.
3. It recommends one fix that judges the claimed lines first and lists the lines not judged. It estimates how many of the five runs the fix would have rescued.
4. ADR 0001's rule is unchanged: a survivor blocks only on lines the evidence claims.
5. The PR changes no file other than the report.

## Files

`docs/spikes/mutation-overrun.md`

## Builds on

`grill-room/scripts/mutate-diff.ts` (`planStrykerRun`, `scopeFor`, `CAP`, `RUN_BUDGET_MS`), `grill-room/stryker.config.mjs`, `docs/adr/0001-mutation-gate-on-evidence-covered-lines.md`, `docs/adr/0002-mutation-run-as-a-workflow-step.md`

## Verify

Rerun the recommended option once. It returns a result inside the budget.

## Open questions

None.
