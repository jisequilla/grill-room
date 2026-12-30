# 02: CI runs the checks on every pull request, without blocking merges yet

Status: draft
Route: hand loop, on `opus`: what a hosted runner needs is only known by running it
Blocked by: none

## Intent

There is no CI: the repository has no workflows, so nothing outside the agents' own runs shows that a pull request passes. This ticket adds the checks. Ticket 12 makes them required after 10 clean runs in a row.

## Behaviour

| Situation | Expected |
|---|---|
| A pull request against `main` is opened or updated, draft or not | Two jobs run: `checks` and `browser` |
| `checks` | Runs `pnpm typecheck`, then `pnpm lint`, then `pnpm test`. Typecheck is first because it writes `.generated/` |
| `browser` | Installs Chromium and runs the Playwright `chromium` project. The `demo` project does not run |
| A type error | `checks` fails at typecheck |
| A lint finding | `checks` fails at lint |
| A failing unit test | `checks` fails at test |
| A failing browser test | `browser` fails, and the run offers the Playwright report, screenshot and trace for download |
| A passing browser run | No trace is kept |
| A new push while a run is in progress on the same pull request | The older run is cancelled |
| Any job | Has read-only repository permission, no secrets, and the fake interviewer for browser tests |
| Any failing job | Does not block the merge: this ticket changes no GitHub rule |

## Pattern to copy

- The step order and commands in `scripts/verify-wave.sh`.
- The `e2e` recipe in the `justfile`, for the project name.
- pnpm comes from the `packageManager` field (10.29.1), and Node must satisfy `engines` (22.22.0 or later). Never pass `--pm-on-fail`.

## Acceptance

1. The workflow runs both jobs on this ticket's own pull request, and both pass. Proof: the run's URL.
2. Each failure row is shown once with a deliberate failure, on a throwaway draft pull request that is closed afterwards. Proof: one run URL per failure (type, lint, unit, browser).
3. The browser failure's artifact contains a trace that opens. Playwright is set to keep traces on failure: today it uses `on-first-retry` with retries off, so it never records one.
4. The PR body gives the duration of each job, and the number of Vitest workers the runner used.
5. A test that fails only on the runner is reported with its cause. It is not skipped or given a longer timeout without the owner's agreement.

## Files

- `.github/workflows/checks.yml` (new)
- `grill-room/playwright.config.ts` (the `trace` line only)

## Builds on

`justfile` (`e2e`), `scripts/verify-wave.sh`, `grill-room/vitest.config.ts`, `grill-room/playwright.config.ts`, `grill-room/e2e/global-setup.ts`

## Verify

From `grill-room/`: `pnpm typecheck`, `pnpm lint`, `pnpm test`, then `just e2e`. Each exits 0. Then both CI jobs are green on the pull request.

## Open questions

None.
