# Brief 09: Apply what an exploration reply may change on the card

You are implementing ticket 09 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/09-exploration-effects-server.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 08 (merged before this brief was delegated)

### 09 Apply what an exploration reply may change on the card

## What to build

Extend `grill-room/server/exploration.ts` so the structured parts of an interviewer reply take effect when the reply is saved. All parts of one reply are applied together or not at all.

- **Added choice.** Appended after the existing choices and flagged `addedByExploration`. Existing choices are never removed, reworded or moved.
- **Revised recommendation.** Replaces the current reasoning, recommended choice and give-up line. The earlier recommendation is kept in `previousRecommendation`, with `recommendationChangeReason`.
- **Revised judgments.** Stored with the new reason. The level is recomputed by the fixed rules. When the level differs from before, set `levelChangedByExploration`.
- **Picked answer.** If the owner had a draft answer on this card and the recommendation was revised, clear the draft. If the recommendation was not revised, leave it.
- **Prepared answer.** Stored as an offer on the exploration. It is not an answer and not a saved draft until the owner confirms it on the card.
- **Push-back suggestion.** Stored the same way, as an offer.
- **Offered decision.** Stored as an offer the owner can add through the existing owner-added-decision path, `grill-room/actions/add-decision.ts`. The exploration itself adds nothing to the tree.

Expose in the round payload and `grill-room/app/lib/decisions.ts`: `recommendationChanged`, `recommendationChangeReason`, `levelChanged`, the per-choice `addedByExploration` flag, and the current `preparedAnswer`, `pushBackSuggestion` and `offeredDecision`.

## How it will be judged

Tests with scripted replies:

- An added choice appears last, is flagged, and the earlier choices are unchanged.
- A revised recommendation is stored with its history and reason, and clears a draft answer.
- A reply without a revision leaves a draft answer in place.
- Revised judgments change the computed level and set the flag; unchanged level leaves the flag unset.
- A prepared answer and a push-back suggestion leave the decision unanswered.
- An offered decision adds nothing until `add-decision` is called.
- A reply that fails while being applied changes nothing.

## File boundaries

Files to edit:

- `grill-room/server/exploration.ts` (created by ticket 08)
- `grill-room/server/exploration.test.ts` (created by ticket 08)
- `grill-room/actions/get-current-round.ts`
- `grill-room/server/tree.ts`
- `grill-room/app/lib/decisions.ts`

Existing files it builds on:

- `grill-room/server/tree.ts:526-535`
- `grill-room/actions/add-decision.ts:21-40`
- `grill-room/actions/save-draft-answer.ts:57-80`

## Codebase facts

- Choice labels and rationales are stored as parallel JSON arrays, so an added choice is appended to both, and to the per-choice flag array from ticket 1, at the same index. (`grill-room/server/db/schema.ts:312-326`)
- `parseChoices` zips the label and rationale arrays by index, reading a missing rationale as an empty string. The appended choice must keep the arrays aligned. (`grill-room/server/tree.ts:526-535`)
- A saved `accepted-recommendation` draft stores the recommendation text as it was at save time. After a revision the draft holds the old recommendation, which is why it must be cleared on `gr_round_decisions`. (`grill-room/actions/save-draft-answer.ts:57-80`)
- A card's draft is held on `gr_round_decisions.draft_answer` and `draft_answer_kind`, so clearing a picked answer nulls both on the card's open-round row. (`grill-room/server/db/schema.ts:537-544`)
- `addDecisionCore` adds an owner decision awaiting placement and accepts a caller's transaction. It is the existing path an offered decision goes through once the owner confirms. (`grill-room/actions/add-decision.ts:21-40`)
- `describeDecisions` builds each card's view from the row. `recommendationChanged`, `levelChanged` and the per-choice `addedByExploration` are exposed by extending it. (`grill-room/server/tree.ts:595-668`)
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ before reporting. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 08: The exploration module that saves interviewer replies with their structured payload — created by ticket 08 at `grill-room/server/exploration.ts` — check: `test -f grill-room/server/exploration.ts`

## Proved by

Test: `grill-room/server/exploration.test.ts`

```bash
cd grill-room && pnpm exec vitest --run server/exploration.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Apply what an exploration reply may change on the card`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
