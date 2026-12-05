# Brief 02: Fixed rules that derive the attention level

You are implementing ticket 02 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/02-attention-level-rules.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: none

### 02 Fixed rules that derive the attention level

## What to build

A pure module, new file `grill-room/shared/attention-level.ts`, with its test file beside it. It has no database or interviewer dependency.

`deriveAttentionLevel` takes four inputs: costly to reverse (`adrWorthy`), costly for the owner if wrong, close call, pure taste. It returns one of four levels or no level.

Rules, in this order:

1. Pure taste: Your taste, whatever the stakes.
2. High stakes and a close call: Think it through.
3. High stakes and a clear answer: Confirm.
4. Otherwise: Quick look.

High stakes means costly to reverse or costly for the owner.

When the three new judgments are all absent (a decision created before this change), return no level, even if `adrWorthy` is set.

Export the four level identifiers and their display names: Quick look, Confirm, Think it through, Your taste.

## How it will be judged

- A table-driven test covers every combination of the four inputs.
- A high-stakes decision is never Quick look.
- Pure taste always gives Your taste, including when high stakes.
- A low-stakes close call gives Quick look.
- Absent judgments give no level.
- The same inputs always give the same level.

## File boundaries

Files to create:

- `grill-room/shared/attention-level.ts`
- `grill-room/shared/attention-level.test.ts`

Existing files it builds on:

- `grill-room/server/db/schema.ts:425-428`
- `grill-room/shared/session-constants.ts:1-10`

## Codebase facts

- `adrWorthy` is a boolean column, not null with default false, so a decision created before this change carries true or false there, never null. The no-level case must therefore key on the three new judgments all being null, not on `adrWorthy`. (`grill-room/server/db/schema.ts:425-428`)
- The `shared/` folder holds code the client bundle imports without Drizzle or the framework, which suits a pure level-derivation module that both the server payload and the UI read. (`grill-room/shared/session-constants.ts:1-10`)
- vitest resolves the `@shared` alias to `./shared` and has no include globs, so `shared/attention-level.test.ts` is collected by the default pattern `**/*.{test,spec}.?(c|m)[jt]s?(x)`. (`grill-room/vitest.config.ts:26-53`)
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ before reporting. (`.claude/rules/worktrees.md:55`).

## Proved by

Test: `grill-room/shared/attention-level.test.ts`

```bash
cd grill-room && pnpm exec vitest --run shared/attention-level.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Fixed rules that derive the attention level`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
