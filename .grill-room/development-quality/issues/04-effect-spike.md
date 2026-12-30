# 04: Spike: Effect v4 against plain typed results

Status: draft
Route: hand loop, on `opus`
Blocked by: none

## Intent

A function that throws does not say so in its type. Server and action code throws in 54 places, and other code returns `{ ok: false, … }`. Effect v4 puts success, failure and requirements in one type. A plain typed result covers success and failure with no library. This spike builds the same path both ways so the owner can choose from evidence.

## What to build

One interviewer request, end to end below the action: call the Claude command, parse and validate the reply, retry within the existing bound, and return or fail with one of the existing `InterviewerErrorCode` values. Use the consistency request, whose retry loop is in `grill-room/server/consistency.ts`, unless reading the code shows a better example. Say why if you change it.

- **Version A:** Effect v4.
- **Version B:** plain TypeScript, with a discriminated union for the result and no new dependency.

Both stay on a throwaway branch. Neither is merged.

## Questions

1. Which failures does the compiler force a caller to handle in today's code, in A and in B? Show it by adding a new error code and counting the places that stop compiling.
2. How much code is each, and how much changes at the boundary with agent-native's promise-based actions and with Zod?
3. What do the tests look like in each? How many existing tests pass unchanged?
4. How would each spread through the app gradually? The Effect pages read so far do not cover this: check the migration guide and the official documentation, and cite the URL for each claim.
5. What do type checking time, the installed size and the lint tooling look like with Effect?
6. How well does an agent write each? Give one fresh `sonnet` agent the same small follow-up change in A and in B, and compare the first attempts.

## Acceptance

1. `docs/spikes/effect-v4.md` answers each question with commands, output or URLs.
2. A and B pass one shared set of behaviour tests: success, rate limit, missing command, malformed output that recovers on retry, and malformed output that exhausts the retries.
3. The report has one table comparing today's code, A and B, and one recommendation: adopt Effect (and where), adopt plain typed results, or change nothing.
4. It says what Effect does not solve. Names are one such thing.
5. The PR contains the report only. The branch with both versions is named in it.

## Files

`docs/spikes/effect-v4.md`

## Builds on

`grill-room/server/interviewer/errors.ts` (`InterviewerError`, `InterviewerErrorCode`), `grill-room/server/interviewer/claude-cli.ts`, `grill-room/server/consistency.ts`, `grill-room/server/turn.ts` (`MAX_TURN_RETRIES`)

## Verify

On the throwaway branch, from `grill-room/`: the shared tests and `pnpm typecheck` exit 0. No test calls the real Claude command.

## Open questions

None.
