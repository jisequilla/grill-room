# Brief 12: Archive an exploration when its decision is asked again

You are implementing ticket 12 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/12-exploration-on-reasked-decision.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 08, 11 (merged before this brief was delegated)

### 12 Archive an exploration when its decision is asked again

## What to build

When a decision is asked again because it went out of date (`grill-room/server/stale-review.ts`, and whatever in `grill-room/server/answer-change.ts` reopens a decision), its exploration is archived.

**Server**, in `grill-room/server/exploration.ts`:

- An exploration on a re-asked decision moves to `archived`, with its summary and conversation kept.
- An exploration that was open at that moment is archived too, so it no longer holds the round.
- Starting an exploration on the re-asked decision creates a new conversation, with a new opening comparison. The interviewer is not sent the archived messages.
- The payload exposes the archived exploration separately from the current one.

**Card and panel**:

- The archived summary and conversation are readable, clearly marked as belonging to the earlier version of the question.
- The archived conversation is read-only.

## How it will be judged

Tests with the scripted fake:

- Re-asking an explored decision archives its exploration and keeps summary and messages.
- A new exploration starts with a fresh opening, and the interviewer request contains none of the old messages.
- An exploration open at re-ask time no longer blocks submit.
- The card shows the old exploration marked as earlier, and it cannot be continued.
- `grill-room/e2e/reopen-stale-review.spec.ts` stays green.

## File boundaries

Files to edit:

- `grill-room/server/exploration.ts` (created by ticket 08)
- `grill-room/server/exploration.test.ts` (created by ticket 08)
- `grill-room/server/stale-review.ts`
- `grill-room/server/answer-change.ts`
- `grill-room/server/stale-review.test.ts`
- `grill-room/actions/get-current-round.ts`
- `grill-room/app/components/workspace/round-card.tsx`
- `grill-room/app/components/workspace/explore-panel.tsx` (created by ticket 10)
- `grill-room/app/components/workspace/explore-panel.test.tsx` (created by ticket 10)
- `grill-room/e2e/explore.spec.ts` (created by ticket 10)
- `grill-room/app/i18n/en-US.ts`

Existing files it builds on:

- `grill-room/server/stale-review.ts:279-353`
- `grill-room/server/answer-change.ts:225-245`

## Codebase facts

- A stale `re-ask` calls `unsettle(row.id, { now, reason, db: tx })`, then overwrites the question, choices and recommendation, all inside one transaction per review. Archiving the decision's exploration belongs in that same transaction. (`grill-room/server/stale-review.ts:300-352`)
- `unsettle` clears the answer and stamps `reopenedAt` when the prior kind settled. The owner's own reopen also reaches it, so archiving placed in `unsettle` would fire on more than a stale re-ask. (`grill-room/server/answer-change.ts:225-245`)
- `runDueStaleReviews` runs from `request-next-round` before any proposal, inside its own `runTurn`. (`grill-room/server/stale-review.ts:157-225`)
- The stale-review tests drive reopen, draft, submit and get-current-round through the actions, with a scripted interviewer. (`grill-room/server/stale-review.test.ts:1-15`)
- The `reopen-stale-review` fake scenario backs the existing reopen e2e spec, which must stay green. (`grill-room/server/interviewer/fake.ts:254-282`)
- Repository rule: The archived-exploration view changes what the user sees, so it extends a Playwright scenario under grill-room/e2e/; here that is grill-room/e2e/explore.spec.ts, created by ticket 10 and listed in filesToChange. (`.claude/rules/worktrees.md:64-67`).
- Repository rule: The builder runs pnpm test, pnpm typecheck, pnpm lint and just e2e. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 08: The exploration module, the per-decision exploration row and the submit block an archived exploration must stop holding — created by ticket 08 at `grill-room/server/exploration.ts` — check: `test -f grill-room/server/exploration.ts`
- Ticket 11: The card's exploration summary and the panel's conversation view that the archived view reuses — ticket 11 adds `add-decision-dialog` to `grill-room/app/components/workspace/explore-panel.tsx` — check: `grep -q add-decision-dialog grill-room/app/components/workspace/explore-panel.tsx`

## Proved by

Test: `grill-room/server/exploration.test.ts`

```bash
cd grill-room && pnpm exec vitest --run server/exploration.test.ts server/stale-review.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Archive an exploration when its decision is asked again`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
