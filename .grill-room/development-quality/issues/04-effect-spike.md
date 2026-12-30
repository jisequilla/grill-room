# 04: Spike: Effect v4 against plain typed results

Status: draft
Route: hand loop, on `opus`
Blocked by: none

## Intent

A function that throws does not say so in its type. Server and action code throws in 54 places, and other code returns `{ ok: false, … }`. Effect v4 puts success, failure and requirements in one type. A plain typed result covers success and failure with no library. This spike builds the same path both ways, so the owner can choose from evidence.

## What to build

The consistency check, from the Claude command to the accepted result, built twice:

- **Version A:** Effect v4.
- **Version B:** plain TypeScript, with a discriminated union for the result and no new dependency.

Both keep today's behaviour and add one thing: a time limit on each call of the Claude command, which today has none. Each version has the two parts below, with the same signatures, so one set of tests covers both. A runs its Effects inside them.

```ts
type Failure = {
  code: InterviewerErrorCode; // on the spike branch, this union gains "timed-out"
  message: string;            // what the owner reads today
  detail: string;
  rawOutput: string | null;
  reason: string;
  metrics: CliMetrics | null;
};

// Replaces what `attempt` does for a check-consistency request in claude-cli.ts.
askOnce(runCli: CliRunner, request: CheckConsistencyRequest, limitMs: number):
  Promise<
    | { ok: true; turn: InterviewerTurn<CheckConsistencyResult>; rawOutput: string; metrics: CliMetrics | null }
    | { ok: false; failure: Failure }
  >

// Replaces askUntilAccepted and keepValidFindings in `scan`, in consistency.ts.
acceptFindings(ask, facts: ConsistencyFacts, recorder: AttemptRecorder | null):
  Promise<{ ok: true; result: CheckConsistencyResult; dropped: string | null } | { ok: false; failure: Failure }>
```

`ask` takes what `askUntilAccepted` passes today, and returns `{ ok: true; turn }` or a failure. The builder may add a parameter that today's code needs, such as the environment, to both versions alike.

`CliInvocation` gains an optional `signal: AbortSignal`. That is how a runner is told to stop, in both versions.

### Shared tests

They join the two parts over a fake `runCli`, with a real recorder replaced by a stub that logs its calls.

| `runCli` gives, in order | Expected | Calls |
|---|---|---|
| Exit 0, valid and supported findings | Success, `dropped` null | 1 |
| Exit 1, a 429 on stderr | `rate-limited` | 1 |
| Exit 1, "not logged in" on stderr | `not-logged-in` | 1 |
| Exit 1, text that matches no pattern | `failed` | 1 |
| Spawn error `ENOENT` | `cli-missing` | 1 |
| Exit 0, output that is not JSON | `malformed-output`, not retried | 1 |
| Exit 0, JSON that does not fit the result schema | `malformed-output`, not retried | 1 |
| An unsupported quote, then a valid reply | Success, with one `refused` call on the recorder | 2 |
| An unsupported quote three times | Success, with the invalid findings left out and named in `dropped` | 3 |
| No reply within `limitMs` | `timed-out`, and `signal` is aborted | 1 |
| An unsupported quote after 0.6 × `limitMs`, then a valid reply after another 0.6 × `limitMs` | Success: the limit is per call | 2 |

Each failure row compares `code` and `message`.

### Wiring

After the shared tests pass, wire each version in on its own branch, both starting from the commit that holds the shared tests:

- The real adapter's `checkConsistency` calls `askOnce` through `observeCall`, as `attempt` is called today, so each call's raw output and metrics are still recorded. It throws an `InterviewerError` built from the failure. One test per version passes an observer and checks what it receives on success. The `Interviewer` port keeps its signature, so the fake interviewer and the tests that script it stay as they are.
- `scan` calls `acceptFindings`. Its `ask` calls the port and turns a thrown `InterviewerError` back into a failure. A failure leaves `scan` as the same thrown error as today, so the turn bookkeeping does not change.

## Questions

1. Which failures must a caller handle before the code compiles? Write A and B so that the compiler requires every code to be handled. Then add a code named `overloaded`, and count the compile errors in today's code, in A and in B.
2. How much code is each, and how much of it only converts at a boundary: the port, agent-native's promise-based actions, Zod and the database work?
3. With each version wired in, how many existing tests pass without edits, and what do the others need?
4. How would each spread through the app gradually? The Effect pages read so far do not cover this. Check the migration guide and the official documentation, and cite the URL for each claim.
5. What happens to typecheck time and installed size with Effect, and what lint or editor tooling does it need?
6. How well does an agent write each? Give the same prompt to two fresh `sonnet` agents, one per wired version, each in its own copy: "show the owner a separate message for `timed-out`". They may edit `grill-room/app/` as well as `grill-room/server/`. Compare whether tests and typecheck pass on the first attempt, and the size of the diff. The report includes both diffs.

## Acceptance

1. `docs/spikes/effect-v4.md` answers each question with commands, output or URLs.
2. A and B both pass every row of the table, from one shared test file.
3. The report has one table comparing today's code, A and B, and one recommendation: adopt Effect (and where), adopt plain typed results, or change nothing.
4. It says what Effect does not solve. Names are one such thing.
5. The PR contains the report only.

## Branches

The code goes on three pushed branches, so that the report can link to them. This ticket permits them, an exception to the rule of committing only on the worktree branch. They get no PR and are never merged.

- `spike/effect-v4`: both versions and the shared tests, not wired in
- `spike/effect-v4-a` and `spike/effect-v4-b`: one wired version each, both starting from the tip of `spike/effect-v4`

## Files

- In the PR: `docs/spikes/effect-v4.md`
- On the spike branches only: `grill-room/package.json`, `grill-room/pnpm-lock.yaml`, new files under `grill-room/server/`, and any existing file under `grill-room/server/` or `grill-room/app/` that the wiring or the new code needs to compile

## Builds on

`grill-room/server/interviewer/claude-cli.ts` (`CliRunner`, `CliInvocation`, `classifyFailure`, `attempt`), `grill-room/server/interviewer/observe.ts` (`observeCall`), `grill-room/server/interviewer/errors.ts` (`InterviewerErrorCode`), `grill-room/server/turn.ts` (`askUntilAccepted`, `MAX_TURN_RETRIES`), `grill-room/server/turn-recorder.ts` (`AttemptRecorder`), `grill-room/server/consistency.ts` (`scan`, `keepValidFindings`), `grill-room/actions/check-consistency.test.ts`

## Verify

On each spike branch, from `grill-room/`: the shared tests and `pnpm typecheck` exit 0. On the two wired branches, `pnpm test` runs too, and the report lists any failure as an answer to question 3. No test calls the real Claude command.

## Open questions

None.
