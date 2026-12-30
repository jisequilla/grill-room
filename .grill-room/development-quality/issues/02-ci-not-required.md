# 02: CI runs the checks on every pull request, without blocking merges yet

Status: draft
Route: hand loop, on `opus`: what a hosted runner needs is only known by running it
Blocked by: none

## Intent

There is no CI: the repository has no workflows, so nothing outside the agents' own runs shows that a pull request passes. This ticket adds the checks. A later ticket makes them required after 10 clean runs in a row (the spec's CI section).

## Behaviour

| Situation | Expected |
|---|---|
| A pull request against `main` is opened or updated, draft or not | Two jobs run: `checks` and `browser` |
| Both jobs | Run on `ubuntu-24.04` with Node 24 and the pnpm version from `packageManager` |
| `checks` | Runs `pnpm typecheck`, then `pnpm lint`, then `pnpm test`. Typecheck is first because it writes `.generated/` |
| `browser` | Installs Chromium with its system libraries, and runs the Playwright `chromium` project. The `demo` project does not run |
| A type error in `server/` | `checks` fails at typecheck |
| A lint finding that typechecks: `export function first<T>(x: T): number { return 1; }`, the example in `lint-config.test.ts` | `checks` fails at lint |
| A failing unit test | `checks` fails at test |
| A failing browser test | `browser` fails, and the run offers the Playwright report, screenshot and trace for download |
| A passing browser run | No artifact is uploaded |
| A new push while a run is in progress on the same pull request | The older run is cancelled |
| Any job | Has read-only repository permission and uses no secret |
| Any failing job | Does not block the merge: this ticket leaves the GitHub ruleset untouched |

## Pattern to copy

- The step order of `check` in the `justfile`, with plain `pnpm test`. Not `scripts/verify-wave.sh`, which orders the steps differently and sets its own worker count.
- The `e2e` recipe in the `justfile`, for the Playwright command. Call that command directly: `just` is not on the runner.
- `playwright.config.ts` sets the fake interviewer, `AUTH_DISABLED` and an isolated database for the browser tests. `test/setup.ts` sets the last two for the unit tests, which put in their own fake where they need one. So the workflow sets none of them, in either job.
- The browser job adds `--reporter=list,html` to the Playwright command, so that the log names each test. `html` stays in the list, because the option replaces the configured reporters. Set `PLAYWRIGHT_HTML_OPEN=never`.
- Never pass `--pm-on-fail` to pnpm.

## Known risks on a Linux runner

- `node-pty` ships no Linux prebuild, so the install compiles it.
- The dev server binds `127.0.0.1`, while Playwright opens `localhost`, which may resolve to `::1` first.
- The Vitest worker formula gives 2 on a runner with 2 to 4 cores. Tests without their own limit get 5 seconds, and `scripts/mutate-diff.test.ts` has time ceilings of its own.

## Acceptance

Each line is proved by a run URL or a quoted log, because a workflow can only be tested by running it.

1. Both jobs pass on this ticket's own pull request, while it is still a draft.
2. Each failure row is shown once, on a throwaway draft pull request that starts from this ticket's branch and is closed afterwards. Type, lint and unit failures are separate pushes, each made after the previous run ended, because `checks` stops at its first failure. Proof: one run URL per failure.
3. The artifact from the browser failure holds a trace, and `pnpm exec playwright show-trace <trace.zip>` shows the failing step. The setting is `retain-on-failure` everywhere: today's `on-first-retry` never records one, because retries are off.
4. The passing browser run has no artifact, and its log names the tests that ran, none from `demo.spec.ts`. Planted bug, shown once on the throwaway pull request: drop `--project=chromium`, and `demo.spec.ts` appears in the log.
5. A second push during a run cancels the older one. Proof: the cancelled run's URL.
6. The "Set up job" log shows read-only permissions, and the workflow file contains no `secrets.`.
7. A step in `checks` prints `os.cpus().length` and the `test.maxWorkers` value loaded from `vitest.config.ts`, which is not edited. The PR body quotes both, with each job's duration.

## When something fails only on the runner

Find the cause. A minimal fix in another file is allowed when the PR body names the file and the reason. A skipped test, a longer timeout or a looser time ceiling needs the owner's agreement first: stop and report.

## Files

- `.github/workflows/checks.yml` (new)
- `grill-room/playwright.config.ts` (the `trace` line only)

## Builds on

`justfile` (`check`, `e2e`), `grill-room/vitest.config.ts`, `grill-room/playwright.config.ts`, `grill-room/e2e/global-setup.ts`, `grill-room/test/setup.ts`, `grill-room/scripts/lint-config.test.ts`

## Verify

From `grill-room/`: `pnpm typecheck`, `pnpm lint`, `pnpm test`, then `just e2e`. Each exits 0. Then both CI jobs are green on the pull request.

## Open questions

None.
