# 10: A claude command that hangs is stopped, and its turn fails with a reason

Status: draft
Bead: gr-fmj3
Route: workflow, two lenses (it changes the interviewer's error codes)
Blocked by: 08 merged

## Intent

`defaultRunner` in `grill-room/server/interviewer/claude-cli.ts` starts the `claude` command and waits for it with no limit. If the command hangs, its turn stays `working`, and other actions on the session are refused with `turn-in-progress`. Found by reading the code. The process tests below reproduce it.

The limits come from the owner's own records, 202 recorded model calls. The longest successful ordinary call took 280 s. The longest handoff scout took 860 s. Each limit is about twice the longest seen.

## Behaviour

Every `CliInvocation` carries `limitMs`:

| Request kind | `limitMs` |
|---|---|
| `handoff-scout` | 1,800,000 (30 minutes) |
| every other key of `resultSchemas` | 600,000 (10 minutes) |

`ClaudeCliOptions` gains `callLimitMs`, one number that replaces the limit for every kind. Only tests use it. The limit is per call of the command, not per turn: a turn that is refused and asked again starts a new limit.

`defaultRunner` applies the limit and reports it in its outcome as `timedOut: true`, the way it reports `spawnError` today. It does not throw. This follows `docs/agents/typed-results.md`.

| The command | What happens |
|---|---|
| Finishes before the limit | The same as today. Both timers are cleared, and no signal is sent |
| Fails to start | The same as today, and the timer is cleared |
| Is still running at the limit | `SIGTERM` is sent and the outcome is returned at once, without waiting for the process to end |
| Ignores `SIGTERM` | `SIGKILL` is sent 5 seconds after the `SIGTERM` |
| Ends within those 5 seconds | The `SIGKILL` timer is cleared, and no second signal is sent |
| Has exited at the limit, but a process it started still holds its output open | `timedOut: true`: the limit runs until `close`, as the outcome does today |
| Printed a complete result, and is still running at the limit | `timedOut: true`: a result is read only after `close` |

`classifyFailure` checks `timedOut` before anything else, so text on stderr cannot change the code:

| Outcome | Error code |
|---|---|
| `timedOut`, stderr empty | `timed-out` |
| `timedOut`, stderr `Claude usage limit reached` | `timed-out`, not `rate-limited` |
| `timedOut`, stderr `Please run /login` | `timed-out`, not `not-logged-in` |

The error's other fields:

| Field | Value |
|---|---|
| `message`, limit 600,000 | `The interviewer did not answer within 10 minutes, so the call was stopped.` |
| `message`, limit 1,800,000 | `The interviewer did not answer within 30 minutes, so the call was stopped.` |
| `message`, limit 300 | `The interviewer did not answer within 0.3 seconds, so the call was stopped.` Under a minute reads in seconds |
| `detail` | stderr, a line break, stdout, trimmed, as for every other failure |
| `rawOutput`, `metrics` | null |

What follows in the app. The first two rows need no change outside the adapter:

| Place | Behaviour |
|---|---|
| A turn that runs through `runTurn` | It fails as any other interviewer error does, with the code `timed-out`, and the next turn can start |
| Resuming a conversation | Not asked again in a new conversation, unlike a lost one (`failed`) |
| The failed-turn panel | Headline `The interviewer took too long to answer.` Hint `Nothing was lost. Try again, and if it keeps happening, check that the claude command works in a terminal.` |
| The five `SILENT_ERROR_CODES` sets | Each holds `timed-out`, so no second notice appears |
| Explorations | They keep their own 5-minute limit and `exploration-timeout`. Nothing in `server/exploration.ts` changes |

The five sets move, unchanged but for the new code, to one new module, `grill-room/app/lib/silent-error-codes.ts`. It holds the six codes of the interviewer once, as `INTERVIEWER_ERROR_CODES`, and one exported set per screen that adds that screen's own codes. If a code is added to `InterviewerErrorCode` and not to that list, the module does not compile. It imports the type only.

## Pattern to copy

- `spawnError` in `CliOutcome`, and its branch in `classifyFailure` (`server/interviewer/claude-cli.ts`).
- The `rate-limited` entries in `HEADLINE_KEY_BY_CODE` and `HINT_KEY_BY_CODE` (`app/components/workspace/turn-panels.tsx`), and their texts in `app/i18n/en-US.ts`, the only locale with these keys.
- `rateLimitedTurn` and the `rate-limit-then-retry` scenario in `server/interviewer/fake.ts`, and `e2e/rate-limit-then-retry.spec.ts`.
- `recordingRunner` in `server/interviewer/claude-cli.test.ts`.

## Acceptance

"Process test" means a real child process: a small script in a temporary folder, passed as the adapter's `command`, with a `callLimitMs` of 2,000, so a loaded machine has time to start the script. No test runs `claude`. Tests 1 to 7 are in `grill-room/server/interviewer/claude-cli.test.ts`.

1. "a command still running at its limit is stopped": a process test. The script writes to stdout and to stderr, then never exits. The call rejects with `timed-out` and every field of the error table, and the child process ends.
2. "a command that ignores SIGTERM is killed": a process test with its own test limit of 15 seconds. The call has rejected while the child is still alive, and the child ends about 5 seconds later. Planted bugs, each on its own: wait for `close` before returning the outcome; remove the `SIGKILL`.
3. "a complete result from a command that never exits is not used": a process test whose script prints a valid envelope. Planted bug: return the outcome when stdout parses as JSON.
4. "timers and signals after the command ends": with fake timers and a mocked `spawn`, for a command that finishes in time, one that fails to start, and one that ends 1 second after `SIGTERM`. `spawn` is a file-wide mock that calls the real one, and only this test replaces it. Afterwards `vi.getTimerCount()` is 0 and `kill` was called 0, 0 and 1 times. Planted bugs, each on its own: do not clear the limit timer; do not clear the `SIGKILL` timer. The same test covers a child that emits `exit` but never `close`: it is reported as `timedOut` at the limit. Planted bug: clear the limit timer on `exit`.
5. "a time limit wins over what stderr says": the three rows of the code table, and the messages for 300, 600,000 and 1,800,000, with an injected runner that reports `timedOut`. One more case has a complete envelope with usage figures on stdout: `rawOutput` and `metrics` are null. Planted bugs, each on its own: check `timedOut` last in `classifyFailure`; measure a timed-out outcome's stdout.
6. "a timed-out resume does not start a new conversation": one invocation only. Planted bug: treat `timed-out` as a lost conversation.
7. "each request kind has its limit": `limitMs` of the recorded invocation, for every key of `resultSchemas`, and with `callLimitMs` set.
8. Each of the five sets equals its full expected list: `grill-room/app/lib/silent-error-codes.test.ts` › "the codes each screen shows in place". It compares whole sets with `toEqual`. Planted bugs: remove `timed-out` from `INTERVIEWER_ERROR_CODES`; remove `invalid-review` from the session page's set. A third planted bug is proved by `pnpm typecheck`, not by the test: add a code to `InterviewerErrorCode` only, and the module fails to compile.
9. Each screen uses its own set: same file › "each screen imports its own set". It reads the five screen files as text, and expects each to import its own set from the module and to declare none itself. Planted bug: the spec screen imports the tickets screen's set.
10. In the browser, a first round that times out shows the headline and the hint with `data-error-code` `timed-out` and no notice, and a retry succeeds: `grill-room/e2e/timed-out-then-retry.spec.ts`, with a new scenario `timed-out-then-retry` in the fake interviewer. The scripted retry has no delay. The test clicks `Try again` once it is enabled, waits for the round card, and only then checks that there is no `[data-sonner-toast]`. Planted bug: remove `timed-out` from the session page's set.

## Files

- `grill-room/server/interviewer/claude-cli.ts`, `errors.ts`, `types.ts` (comments), `fake.ts`, `claude-cli.test.ts`, `fake.test.ts`, `scenarios.test.ts`
- `grill-room/app/components/workspace/turn-panels.tsx`, `grill-room/app/i18n/en-US.ts`
- `grill-room/app/lib/silent-error-codes.ts` and `silent-error-codes.test.ts` (new)
- `grill-room/app/components/output/ground-briefs-control.tsx`, `tickets-section.tsx`, `generate-all-action.tsx`, `spec-section.tsx`, `grill-room/app/routes/sessions.$sessionId.tsx`
- `grill-room/e2e/timed-out-then-retry.spec.ts` (new)

## Builds on

- `docs/agents/typed-results.md` from ticket 08.
- `CliRunner`, `CliOutcome`, `InterviewerErrorCode`, `isLostConversation`, `resultSchemas`.

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint`, each exit 0 with no findings. If `pnpm fmt:check` exists by then, it passes too. From the repository root: `just e2e`.

## Out of scope

- A limit on a whole turn, and a button to stop a turn.
- The screens' own 10-minute request timeouts.

## Merge danger

Two-way door. No stored data changes shape: `turn_error_code` and `outcome` are open text.

## Open questions

None.
