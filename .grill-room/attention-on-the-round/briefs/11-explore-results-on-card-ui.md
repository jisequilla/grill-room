# Brief 11: Card shows what the exploration found and offered

You are implementing ticket 11 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/11-explore-results-on-card-ui.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 05, 09, 10 (merged before this brief was delegated)

### 11 Card shows what the exploration found and offered

## What to build

In `grill-room/app/components/workspace/round-card.tsx` and `grill-room/app/components/workspace/explore-panel.tsx`, show the results of an exploration on the card. The owner still answers on the card.

- **Summary.** After Done exploring, the card shows the summary: pros and cons per choice and, if the recommendation changed, why. An action reopens the full conversation in the panel.
- **New choice.** A choice added by the exploration is marked as new and is pickable like any other.
- **Recommendation changed.** The card says the recommendation changed and why.
- **Level changed.** The card says the level changed, next to the level badge.
- **Prepared answer.** When the interviewer offers one, the panel shows it and the card shows it as a draft with a confirm action. Confirming is an ordinary answer. The owner can ignore it and answer in any of the usual ways.
- **Push-back suggestion.** Shown the same way, as a draft push-back with its reason, confirmed on the card. Push-back stays directly available on the card without opening the panel.
- **Offered decision.** Shown in the panel with an action that opens `grill-room/app/components/workspace/add-decision-dialog.tsx` prefilled. Nothing is added until the owner confirms there.

## How it will be judged

Component tests:

- The summary is shown after done, and the reopen action opens the panel with the conversation.
- A new choice carries the marker and can be picked.
- Changed recommendation and changed level show their notices.
- A prepared answer does nothing until confirmed; confirming submits an own answer; other answer kinds still work.
- A push-back suggestion does nothing until confirmed; the card's own push-back action is still present.
- An offered decision opens the add-decision dialog prefilled.

Extend `grill-room/e2e/explore.spec.ts` with a scripted reply that revises the recommendation and offers an answer.

## Open questions on this ticket

The consistency check found that this ticket leaves these questions to the owner. Do not choose an answer yourself: if your prompt does not give you the owner's answer to one, stop and report the question instead of building around it.

- Does reopening a finished conversation just to read it set the exploration back to open, blocking submit until "Done exploring" is pressed again, or does it only become open again when the owner sends a new message? ("An action reopens the full conversation in the panel.")

## File boundaries

Files to edit:

- `grill-room/app/components/workspace/round-card.tsx`
- `grill-room/app/components/workspace/explore-panel.tsx` (created by ticket 10)
- `grill-room/app/components/workspace/round-card.test.tsx` (created by ticket 05)
- `grill-room/app/components/workspace/explore-panel.test.tsx` (created by ticket 10)
- `grill-room/app/components/workspace/add-decision-dialog.tsx`
- `grill-room/e2e/explore.spec.ts` (created by ticket 10)
- `grill-room/app/i18n/en-US.ts`
- `grill-room/server/interviewer/fake.ts`

Existing files it builds on:

- `grill-room/actions/save-draft-answer.ts:8-24`
- `grill-room/app/components/workspace/round-card.tsx:89-98`

## Codebase facts

- `AddDecisionDialog` takes only `sessionId`, `open`, `onOpenChange` and `returnFocusTo`, and resets title and body to empty whenever it opens. Opening it prefilled needs new props and a change to that reset. (`grill-room/app/components/workspace/add-decision-dialog.tsx:33-57`)
- Push back is one of the card's steering moves, typed with a required reason, so a push-back suggestion can be offered as a prefilled draft of that move. (`grill-room/app/components/workspace/round-card.tsx:32-98`)
- Choice rows carry `data-recommended` and a 'Recommended' badge. The 'new' marker for an added choice goes on the same row. (`grill-room/app/components/workspace/round-card.tsx:293-345`)
- save-draft-answer accepts `accepted-recommendation`, `own-answer`, `unknown`, `pushed-back`, `deferred` and `prototype-flagged`. Confirming a prepared answer saves an `own-answer`, and a push-back suggestion saves `pushed-back`. (`grill-room/actions/save-draft-answer.ts:8-24`)
- vitest's default discovery (no include globs) collects `app/components/workspace/round-card.test.tsx`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: A UI ticket extends a Playwright scenario under grill-room/e2e/ for the behaviour it built; here that is grill-room/e2e/explore.spec.ts, created by ticket 10 and listed in filesToChange. (`.claude/rules/worktrees.md:64-67`).
- Repository rule: The builder runs pnpm test, pnpm typecheck, pnpm lint and just e2e. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 05: The level badge, give-up row and component test file on the round card — created by ticket 05 at `grill-room/app/components/workspace/round-card.test.tsx` — check: `test -f grill-room/app/components/workspace/round-card.test.tsx`
- Ticket 09: `recommendationChanged`, `recommendationChangeReason`, `levelChanged`, `addedByExploration`, `preparedAnswer`, `pushBackSuggestion` and `offeredDecision` in the round payload — ticket 09 adds `preparedAnswer` to `grill-room/actions/get-current-round.ts` — check: `grep -q preparedAnswer grill-room/actions/get-current-round.ts`
- Ticket 10: The explore panel component and the e2e spec to extend — created by ticket 10 at `grill-room/app/components/workspace/explore-panel.tsx` — check: `test -f grill-room/app/components/workspace/explore-panel.tsx`

## Proved by

Test: `grill-room/app/components/workspace/round-card.test.tsx`

```bash
cd grill-room && pnpm exec vitest --run app/components/workspace/round-card.test.tsx app/components/workspace/explore-panel.test.tsx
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Card shows what the exploration found and offered`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
