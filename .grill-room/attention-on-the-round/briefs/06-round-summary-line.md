# Brief 06: Round summary line counting cards by level

You are implementing ticket 06 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/06-round-summary-line.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 03 (merged before this brief was delegated)

### 06 Round summary line counting cards by level

## What to build

In `grill-room/app/components/workspace/round-panel.tsx`, a summary line above the cards that counts the round's cards by attention level, so the owner sees how many need them and how many are quick. Put the counting in a small pure helper, new file `grill-room/app/lib/round-summary.ts`, with its test.

- Cards are not reordered: they keep the interviewer's order.
- Cards with no level are left out of the counts. A round where no card has a level shows no summary line.
- A high-stakes taste card counts as Your taste. The undercount of high-stakes cards is accepted.
- The line reads its counts from the current payload, so it updates when a card's level changes.
- No bulk-accept action is added.

The exact wording is the builder's call.

## How it will be judged

- Helper tests: counts per level; old cards excluded; empty result when no card has a level.
- Component test in `grill-room/app/components/workspace/round-panel.test.tsx`: the line shows the expected counts and the card order equals the payload order.
- Existing tests stay green.

## Open questions on this ticket

The consistency check found that this ticket leaves these questions to the owner. Do not choose an answer yourself: if your prompt does not give you the owner's answer to one, stop and report the question instead of building around it.

- Does the summary line show four counts, one per level, or two groups ("need you" and "quick"), and if two, in which group do Confirm and Your taste cards count? ("counts the round's cards by attention level, so the owner sees how many need them and how many are quick")

## File boundaries

Files to create:

- `grill-room/app/lib/round-summary.ts`
- `grill-room/app/lib/round-summary.test.ts`
- `grill-room/e2e/round-summary.spec.ts`

Files to edit:

- `grill-room/app/components/workspace/round-panel.tsx`
- `grill-room/app/components/workspace/round-panel.test.tsx`
- `grill-room/app/i18n/en-US.ts`

Existing files it builds on:

- `grill-room/actions/get-current-round.ts:63-105`
- `grill-room/app/lib/decisions.ts:22-23`

## Codebase facts

- The round panel renders `round.round.decisions` in payload order, then a sticky bar with progress and the submit button. The summary line goes above the card stack without reordering it. (`grill-room/app/components/workspace/round-panel.tsx:218-282`)
- get-current-round orders a round's cards by `gr_round_decisions.sort_order` before building the payload, so the payload order is the interviewer's order. (`grill-room/actions/get-current-round.ts:63-105`)
- The existing round-panel component test renders with `renderToStaticMarkup`. (`grill-room/app/components/workspace/round-panel.test.tsx:1-4`)
- vitest's default discovery (no include globs) collects `app/lib/round-summary.test.ts`. Playwright's testDir is `./e2e`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: A ticket that changes what the user sees adds a Playwright scenario under grill-room/e2e/ for the summary line; here that is the new grill-room/e2e/round-summary.spec.ts listed in filesToChange. (`.claude/rules/worktrees.md:64-67`).
- Repository rule: The builder runs pnpm test, pnpm typecheck, pnpm lint and just e2e, because the ticket touches the UI. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 03: `attentionLevel` on each round card's payload, null for an old card — ticket 03 adds `attentionLevel` to `grill-room/server/tree.ts` — check: `grep -rq attentionLevel grill-room/server/tree.ts grill-room/actions/get-current-round.ts`

## Proved by

Test: `grill-room/app/lib/round-summary.test.ts`

```bash
cd grill-room && pnpm exec vitest --run app/lib/round-summary.test.ts app/components/workspace/round-panel.test.tsx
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Round summary line counting cards by level`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
