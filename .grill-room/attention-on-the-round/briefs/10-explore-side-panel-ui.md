# Brief 10: Explore button, side panel and the open-exploration marker

You are implementing ticket 10 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/10-explore-side-panel-ui.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 08 (merged before this brief was delegated)

### 10 Explore button, side panel and the open-exploration marker

## What to build

A new component, `grill-room/app/components/workspace/explore-panel.tsx`, with its test, and changes to `grill-room/app/components/workspace/round-card.tsx` and `grill-room/app/components/workspace/round-panel.tsx`. Strings go in the `grill-room/app/i18n/` files.

**On the card.**

- An Explore button on every unanswered card.
- While another card's exploration is open, Explore is unavailable and says to finish the open one first.
- A card whose exploration is open while the panel is closed shows an "Exploration open" marker with two actions: Continue (reopens the panel) and Done exploring.

**The panel.** A side panel beside the round, so the cards stay visible and usable.

- It shows the conversation, starting with the interviewer's opening comparison, and a waiting state while a reply is on its way.
- The owner types messages freely.
- A "Done exploring" button ends the exploration.
- Closing the panel does not end it.

**Submit.** While an exploration is open, the round's submit control is disabled and names the card holding the round.

**Failure.** When a reply fails or times out, the panel shows a plain message with a retry. The card is unchanged and can still be answered.

**Coming back.** After a reload, the panel shows the saved conversation, the marker is on the card, and a reply that was cut off can be asked for again.

## How it will be judged

Component tests:

- The button is on every unanswered card.
- Opening shows the comparison; sending a message shows the reply.
- Closing leaves the marker with Continue and Done exploring.
- Explore on a second card is unavailable and says why.
- Submit is disabled and names the card; Done exploring enables it.
- A failed reply shows the message and retry.

An e2e spec, new file `grill-room/e2e/explore.spec.ts`, runs open, message, reload, continue and done with the fake interviewer. Existing e2e stays green.

## File boundaries

Files to create:

- `grill-room/app/components/workspace/explore-panel.tsx`
- `grill-room/app/components/workspace/explore-panel.test.tsx`
- `grill-room/e2e/explore.spec.ts`

Files to edit:

- `grill-room/app/components/workspace/round-card.tsx`
- `grill-room/app/components/workspace/round-panel.tsx`
- `grill-room/app/i18n/en-US.ts`
- `grill-room/server/interviewer/fake.ts`

Existing files it builds on:

- `grill-room/app/components/workspace/round-card.tsx:100-116`
- `grill-room/playwright.config.ts:33-90`

## Codebase facts

- The submit button is disabled only by `!complete || isSubmitting` and reads 'Submit round'. The open-exploration block, with the card's name, is added here. (`grill-room/app/components/workspace/round-panel.tsx:271-278`)
- `RoundPanel` renders each `RoundCard` with `card`, `index`, `disabled`, `foldable`, `expanded` and `onExpandedChange`. The Explore state and handlers are new props passed here. (`grill-room/app/components/workspace/round-panel.tsx:228-243`)
- `RoundCard` takes only those six props today. (`grill-room/app/components/workspace/round-card.tsx:100-116`)
- Playwright runs `./e2e` under the chromium project against a dev server started with the fake interviewer and an isolated PGlite. Each spec picks its own fake scenario per session. (`grill-room/playwright.config.ts:28-90`)
- Fake scenarios are a name-to-turns map, so the e2e walk can select an exploration scenario registered there. (`grill-room/server/interviewer/fake.ts:250-282`)
- vitest's default discovery (no include globs) collects `app/components/workspace/explore-panel.test.tsx` and excludes `**/e2e/**`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: A UI ticket is checked with agent-browser and adds a Playwright scenario under grill-room/e2e/; here that is the new grill-room/e2e/explore.spec.ts listed in filesToChange. (`.claude/rules/worktrees.md:64-67`).
- Repository rule: The builder runs pnpm test, pnpm typecheck, pnpm lint and just e2e. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 08: The `start-exploration`, `send-exploration-message`, `retry-exploration-reply`, `finish-exploration` and `get-exploration` actions, and `explorationState` and `openExplorationDecision` in the round payload — created by ticket 08 at `grill-room/actions/start-exploration.ts` — check: `test -f grill-room/actions/start-exploration.ts`

## Proved by

Test: `grill-room/app/components/workspace/explore-panel.test.tsx`

```bash
cd grill-room && pnpm exec vitest --run app/components/workspace/explore-panel.test.tsx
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Explore button, side panel and the open-exploration marker`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
