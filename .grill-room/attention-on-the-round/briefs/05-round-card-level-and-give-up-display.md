# Brief 05: Round card shows the level, its reason, the give-up line and the lean

You are implementing ticket 05 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/05-round-card-level-and-give-up-display.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 03 (merged before this brief was delegated)

### 05 Round card shows the level, its reason, the give-up line and the lean

## What to build

In `grill-room/app/components/workspace/round-card.tsx`, with strings in the `grill-room/app/i18n/` files:

- **Header.** Show the attention level by its display name and, always visible beside it, the one-line reason. No hover or tap is needed to read the reason.
- **Give-up row.** Under the recommendation's reasoning, a labelled row with the give-up line, on every card that has a recommendation, easy cards included.
- **Cost not stated.** When `costNotStated` is true, show a visible "cost not stated" marker in place of the give-up row.
- **Lean.** On a Your taste card, present the recommendation as a lean in both wording and look, so it does not read as advice. One tap still accepts it, and it is recorded as accepting the recommendation, as today.
- **Old cards.** A decision with no level shows no level and no reason, and a round mixing both kinds reads cleanly.
- There is no action that accepts several cards at once.

The wording and look of the lean are the builder's call; follow `grill-room/DESIGN.md`.

## How it will be judged

Component tests, new file `grill-room/app/components/workspace/round-card.test.tsx`:

- Level and reason are rendered for each of the four levels.
- The give-up row is rendered under the reasoning.
- The marker appears when `costNotStated` is true.
- A Your taste card uses the lean presentation and one tap submits an accepted-recommendation answer.
- A card with no level renders neither level nor reason.

An e2e check with the fake interviewer shows a round with levels and give-up rows. Existing e2e stays green.

## File boundaries

Files to create:

- `grill-room/app/components/workspace/round-card.test.tsx`
- `grill-room/e2e/attention-level.spec.ts`

Files to edit:

- `grill-room/app/components/workspace/round-card.tsx`
- `grill-room/app/i18n/en-US.ts`

Existing files it builds on:

- `grill-room/app/lib/decisions.ts:22-23`
- `grill-room/playwright.config.ts:33-90`

## Codebase facts

- The card header renders the card number, the question and `DecisionStateBadge`. This is where the level and its always-visible reason go. (`grill-room/app/components/workspace/round-card.tsx:198-220`)
- On an unanswered card, the recommendation block shows `recommendedAnswer` as Markdown, and its Accept button saves `accepted-recommendation`. The give-up row and the lean presentation go here. (`grill-room/app/components/workspace/round-card.tsx:397-429`)
- On an answered card, the recommendation is one muted line with an 'Accept instead' button that also saves `accepted-recommendation`. (`grill-room/app/components/workspace/round-card.tsx:370-396`)
- Choice rows mark the recommended choice with a 'Recommended' badge, and a click on it saves `accepted-recommendation`. A Your taste card must restyle this badge as a lean while keeping the one-tap accept. (`grill-room/app/components/workspace/round-card.tsx:293-345`)
- The workspace strings for the round card ('Recommended', 'Accept', 'Accept instead' and others) live in en-US.ts under `workspace`. (`grill-room/app/i18n/en-US.ts:503-532`)
- Workspace component tests render with `renderToStaticMarkup` from react-dom/server under vitest. (`grill-room/app/components/workspace/session-depth-level-control.test.tsx:1-5`)
- vitest's default discovery (no include globs) collects `app/components/workspace/round-card.test.tsx`. Playwright collects `./e2e` under the chromium project, against the fake interviewer. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: A ticket that changes what the user sees is checked with agent-browser and adds a Playwright scenario under grill-room/e2e/ for the behaviour it built; here that is the new grill-room/e2e/attention-level.spec.ts listed in filesToChange. (`.claude/rules/worktrees.md:64-67`).
- Repository rule: The builder runs pnpm test, pnpm typecheck, pnpm lint and just e2e, because the ticket touches the UI. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 03: `giveUp`, `costNotStated`, `attentionLevel` and `levelReason` on each round card's payload — ticket 03 adds `attentionLevel` to `grill-room/server/tree.ts` — check: `grep -rq attentionLevel grill-room/server/tree.ts grill-room/actions/get-current-round.ts`

## Proved by

Test: `grill-room/app/components/workspace/round-card.test.tsx`

```bash
cd grill-room && pnpm exec vitest --run app/components/workspace/round-card.test.tsx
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Round card shows the level, its reason, the give-up line and the lean`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
