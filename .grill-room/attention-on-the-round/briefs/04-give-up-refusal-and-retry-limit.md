# Brief 04: Refuse a recommendation with no give-up line, with a bounded retry

You are implementing ticket 04 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/04-give-up-refusal-and-retry-limit.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 03 (merged before this brief was delegated)

### 04 Refuse a recommendation with no give-up line, with a bounded retry

## What to build

Validation of the give-up line when a round, a placement or a stale-review revision arrives. The two rules below are built together; neither stands alone.

- A recommendation whose `giveUp` is missing or blank is rejected and the interviewer is asked again, through the same path that rejects other rule-breaking proposals today (`grill-room/server/turn.ts` and the round actions). The rejection reason names the decision and the missing line, and is recorded in the attempt log like other rejections.
- The retry is bounded. Pick a small limit and name it as a constant. After the limit, the output is accepted: that decision is stored with `giveUp` null and `costNotStated` true, and every other decision in the round is stored normally. The round does not fail for this reason.

A decision with no recommendation at all is not subject to the rule.

## How it will be judged

Tests with scripted interviewer outputs:

- An output with the line is accepted on the first attempt.
- An output without it is rejected and re-requested, and a corrected second output is accepted with `costNotStated` false.
- Outputs that keep omitting the line on one card reach the limit; the round arrives, that card has `costNotStated` true, and the other cards are intact.
- The attempt log shows the rejections.
- Full suite green.

## Open questions on this ticket

The consistency check found that this ticket leaves these questions to the owner. Do not choose an answer yourself: if your prompt does not give you the owner's answer to one, stop and report the question instead of building around it.

- When an exploration reply revises the recommendation without a give-up line, is the reply refused and asked again while the owner waits, or accepted with the card marked "cost not stated"? ("Validation of the give-up line when a round, a placement or a stale-review revision arrives.")

## File boundaries

Files to edit:

- `grill-room/server/turn.ts`
- `grill-room/actions/request-next-round.ts`
- `grill-room/server/stale-review.ts`
- `grill-room/server/interviewer/fake.ts`
- `grill-room/actions/request-next-round.test.ts`
- `grill-room/server/stale-review.test.ts`

Existing files it builds on:

- `grill-room/server/turn.ts:201-237`
- `grill-room/actions/request-next-round.ts:398-408`
- `grill-room/server/stale-review.ts:109-155`
- `grill-room/server/interviewer/fake.ts:152-208`

## Codebase facts

- `askUntilAccepted` asks up to `MAX_TURN_RETRIES + 1` times and, when every attempt is refused, throws `input.exhausted(...)`, which fails the whole turn. The bounded 'accept with `costNotStated`' path therefore cannot reuse that throw: it needs a way to accept the last attempt when only give-up reasons remain. (`grill-room/server/turn.ts:201-237`)
- Each refused attempt is recorded through `recorder.refused(rejectionReason)`, which is how rejections reach the attempt log. (`grill-room/server/turn.ts:229-233`)
- In request-next-round, `reasonsToRefuse` returns `validateProposal(...).reasons`, and on exhaustion the turn fails with `TurnRejected("invalid-proposal")`. The give-up check joins this path for proposals and placements. (`grill-room/actions/request-next-round.ts:398-408`)
- Stale review results are refused through `reviewRejectionReasons`, which already rejects a bad `recommendedChoice` per review. A missing give-up on a `re-ask` joins it there. (`grill-room/server/stale-review.ts:109-155`)
- A refused stale review ends in `TurnRejected("invalid-review")` after the bound is spent. (`grill-room/server/stale-review.ts:245-276`)
- The fake exports `treeRuleViolation`, round proposals that pass the schema but break one rule. It is the pattern for scripting outputs without a give-up line. (`grill-room/server/interviewer/fake.ts:152-208`)
- The request-next-round tests already script the interviewer with `scriptInterviewer` and `treeRuleViolation`. (`grill-room/actions/request-next-round.test.ts:1-15`)
- vitest's default discovery (no include globs) collects `actions/request-next-round.test.ts`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: This server check enforces the give-up rule that ticket 3 put in the prompt, so the ticket carries a seam test: every give-up shape the prompt describes passes the check, including an explicit 'gives up nothing'. (`.claude/rules/worktrees.md:29`). It requires `grill-room/actions/request-next-round.test.ts`.
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ before reporting. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 03: `giveUp` in the round, placement and stale-review contracts, and its persistence on the decision row — ticket 03 adds `giveUp` to `grill-room/server/interviewer/schemas.ts` — check: `grep -q giveUp grill-room/server/interviewer/schemas.ts`

## Proved by

Test: `grill-room/actions/request-next-round.test.ts`

```bash
cd grill-room && pnpm exec vitest --run actions/request-next-round.test.ts server/stale-review.test.ts
```

## Rules

- Create and edit files only within the file boundaries above. If the ticket cannot be done inside them, stop and report instead of widening them.
- Build test fixtures in the encoding production uses for the same data: when a Codebase fact states how a value is stored or sent, match it, and never encode a value twice (such as JSON.stringify into a JSON column).
- Run git only inside your worktree. Never run git against another checkout, never commit directly on `main`, and never merge anything.
- Commit on your worktree branch as you go.

## Verify

From the repository root in your worktree, this must exit 0:

```bash
just check
```

## Delivery

When verification passes, run `gh auth status`. If the active account is not the one this repository expects, do not switch it: stop after committing and report "push pending: gh account" with your commit hash.

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Refuse a recommendation with no give-up line, with a bounded retry`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
