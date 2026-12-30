# 04: Spike: Effect v4 against plain typed results

Status: draft
Route: hand loop, on `opus`
Blocked by: none

## Intent

A function that throws does not say so in its type. Server and action code throws in 54 places, and other code returns `{ ok: false, … }`. Effect v4 puts success, failure and requirements in one type. A plain typed result covers success and failure with no library. This spike builds the same path both ways, so the owner can choose from evidence.

## What to build

The consistency check, from the Claude command to the accepted result. Today that path crosses `runCli` and `classifyFailure` in `claude-cli.ts`, `askUntilAccepted` in `turn.ts`, and `consistency.ts`.

- **Version A:** Effect v4.
- **Version B:** plain TypeScript, with a discriminated union for the result and no new dependency.

Both keep today's behaviour and add one thing: a time limit on the Claude command, which today has none. Both expose the same function, so one set of tests covers them. A runs its Effect inside that function:

```ts
(runCli: CliRunner, request, facts, limitMs: number) =>
  Promise<{ ok: true; result } | { ok: false; code: InterviewerErrorCode | "timed-out" }>
```

| `runCli` gives, in order | Expected | Calls |
|---|---|---|
| Valid, supported findings | Success | 1 |
| A 429 on stderr, exit 1 | `rate-limited` | 1 |
| Spawn error `ENOENT` | `cli-missing` | 1 |
| Output that is not JSON | `malformed-output`, not retried | 1 |
| A finding with an unsupported quote, then a valid reply | Success | 2 |
| An unsupported quote three times | Success, with the invalid findings dropped | 3 |
| No reply within `limitMs` | `timed-out`, and the command is told to stop | 1 |

`CliRunner` has no way to stop a command today. Each version may extend it, and the report compares how.

After the shared tests pass, wire each version into `consistency.ts` in place of today's path, each on its own commit.

## Questions

1. Which failures must a caller handle before the code compiles? Write A and B so that the compiler requires every code to be handled. Then add a new code, and count the compile errors in today's code, in A and in B.
2. How much code is each, and how much changes at the boundary with agent-native's promise-based actions, Zod and the database work around the check?
3. With each version wired in, how many existing tests pass without edits, and what do the others need?
4. How would each spread through the app gradually? The Effect pages read so far do not cover this. Check the migration guide and the official documentation, and cite the URL for each claim.
5. What happens to typecheck time and installed size with Effect, and what lint or editor tooling does it need?
6. How well does an agent write each? Give the same prompt to two fresh `sonnet` agents, one per version: "show the owner a separate message for `timed-out`". Compare whether tests and typecheck pass on the first attempt, and the size of the diff.

## Acceptance

1. `docs/spikes/effect-v4.md` answers each question with commands, output or URLs.
2. A and B both pass every row of the table, from one shared test file.
3. The report has one table comparing today's code, A and B, and one recommendation: adopt Effect (and where), adopt plain typed results, or change nothing.
4. It says what Effect does not solve. Names are one such thing.
5. The PR contains the report only.

## Branches

The code goes on a second branch, `spike/effect-v4`, pushed so that the report can link to it. This ticket permits that branch, an exception to the rule of committing only on the worktree branch. It gets no PR and is never merged.

## Files

- In the PR: `docs/spikes/effect-v4.md`
- On `spike/effect-v4` only: `grill-room/package.json`, `grill-room/pnpm-lock.yaml`, new files under `grill-room/server/`, and any existing file under `grill-room/server/` that wiring needs

## Builds on

`grill-room/server/interviewer/claude-cli.ts` (`CliRunner`, `classifyFailure`), `grill-room/server/interviewer/errors.ts` (`InterviewerErrorCode`), `grill-room/server/turn.ts` (`askUntilAccepted`, `MAX_TURN_RETRIES`), `grill-room/server/consistency.ts`, `grill-room/actions/check-consistency.test.ts`

## Verify

On `spike/effect-v4`, from `grill-room/`: the shared tests and `pnpm typecheck` exit 0. No test calls the real Claude command.

## Open questions

None.
