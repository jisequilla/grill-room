# 09: Browser tests in CI finish in about 5 minutes

Status: draft
Route: hand loop, on opus (the proof is real CI runs, not unit tests)
Blocked by: none

## Intent

The browser job takes 11.5 to 14.5 minutes on one machine. That is too slow for a check that every merge will wait for. In run 52804762443 the 78 tests took 622 s of the job's 11 min 45 s, and setup about 60 s. Split over four machines in file order, the test times are about 180, 170, 131 and 140 s.

## Behaviour

`.github/workflows/checks.yml`:

| Part | Today | After |
|---|---|---|
| `browser` job | One machine, all tests | A matrix of 4 machines, each running `--shard=<n>/4`. `fail-fast` is off, so one failure does not hide another |
| Which tests run | The `chromium` project | The same tests, each exactly once over the 4 shards |
| Workers in a shard | 1 | 1. The Playwright config does not change |
| A failing shard | Artifact `playwright-failure` | Artifact `playwright-failure-<n>`, with the HTML report, the screenshot and the trace |
| A shard that hangs | The job is cancelled at 30 minutes and uploads nothing | Playwright stops itself with `--global-timeout` after 10 minutes, the step fails, and the HTML report is uploaded. The hung test may have no trace. The step limit is 12 minutes and the job limit 20, as a backstop |
| `checks` job | Typecheck, lint, tests | Unchanged |
| New job `all-checks` | None | Runs with `if: always()`, after `checks` and every shard |

`all-checks` is the only check a ruleset will need to name. It must never pass, and never be skipped, unless everything passed: GitHub counts a skipped required check as passing.

It does not rely on the combined `needs.browser.result` alone. GitHub does not document how it combines the legs of a matrix, and there are reports of a cancelled leg that counted as a success. So the last step of each shard, with no `if:`, sets a job output of its own, `shard_1` to `shard_4`, to `passed`. It runs only when every earlier step succeeded, and no step in the job has `continue-on-error`.

`all-checks` reads `needs.checks.result`, `needs.browser.result` and the four outputs through `env`, prints all six, and then compares them. It compares for the good value, never against a list of bad ones:

| `checks` result | `browser` result | Shard outputs | `all-checks` |
|---|---|---|---|
| success | success | all four `passed` | success |
| success | success | one empty | failure |
| failure | success | all four `passed` | failure |
| cancelled | success | all four `passed` | failure |
| skipped | success | all four `passed` | failure |
| success | failure | all four `passed` | failure |
| success | cancelled | all four `passed` | failure |
| success | skipped | all four `passed` | failure |

When a newer push cancels a run, its `all-checks` still runs and ends as failure, never skipped or passed.

`all-checks` has no checkout, so it sets its own working directory: the workflow's default, `grill-room`, does not exist there. It needs no permissions beyond what the workflow has.

The rest of the workflow keeps what it has: `contents: read`, no secrets, actions pinned to a commit, the concurrency group, and `--output=test-results` with its comment.

## Pattern to copy

The existing `browser` job in `.github/workflows/checks.yml`. The deliberate-failure runs of ticket 02, described in PR #312.

## Acceptance

Proved by real runs, linked in the PR body with their job results. Deliberate failures go on one throwaway draft PR from a branch named `ci-shard-rows`, which the builder closes and whose branch it deletes. That PR is based on `main`, and it carries this change and one planted failure at a time.

1. On this PR's head every job succeeds, and the browser part, from the first shard's start to the last shard's end, takes 6 minutes or less. Give the time of each shard. If a shard's Playwright step is slower than twice the fastest, say so and why.
2. On that same run, each shard's log ends with its number of passed tests. The four numbers add up to the number that `playwright test --project=chromium --list` prints, no test name appears in two shards, and none is from the `demo` project.
3. Planted failure, a failing assertion in the first test of shard 3: that shard fails, the other three still report all their tests as passed, `all-checks` fails, and the downloaded artifact `playwright-failure-3` holds the HTML report, a screenshot and a `trace.zip`. At least one other shard ends after shard 3 does: give the four end times. If none does, move the planted failure to a shard that ends first.
4. Planted failure, a unit test that fails: `checks` fails, the shards succeed, and `all-checks` fails.
5. Planted hang, a test with `test.setTimeout(0)` that waits for ever, in shard 4, with `--global-timeout` lowered to 5 minutes on the throwaway branch only: shard 4 fails at that limit, its artifact holds the HTML report, the other three pass, and `all-checks` fails.
6. Planted cancel, a job limit of 1 minute on one leg only: GitHub cancels that leg, and `all-checks` fails. Quote what `needs.browser.result` was, printed by `all-checks`.
7. In the runs of 3, 5 and 6, `all-checks` prints the failed or cancelled shard's output as empty and the other three as `passed`. Planted bug, run once with the failure of 3: `if: always()` on the step that sets the output prints `passed` for the failed shard.
8. Planted newer push: push again to the throwaway PR while its four shards are still running. The older run's `all-checks` still runs its step and ends as failure: quote the values it printed. Planted bug, run once: with `if: ${{ !cancelled() }}` the step does not run. Quote the job's conclusion, skipped or cancelled.
9. Each row of the `all-checks` table: run the job's own shell line locally with the eight sets of values, and quote the exit codes. Planted bug: drop the check of the shard outputs, and the second row passes.

## Files

- `.github/workflows/checks.yml`

## Builds on

- `.github/workflows/checks.yml` and `grill-room/playwright.config.ts` as merged in PR #312.

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint`, each exit 0. If `pnpm fmt:check` exists by then, it passes too. The CI runs above are the rest.

## Out of scope

- Making the check required, and the `edited` event: that is gr-rib3.10.
- More than one worker per machine, and changing what any test does.

## Merge danger

Two-way door. Nothing is required yet, so reverting the file restores today's behaviour.

## Open questions

None.
