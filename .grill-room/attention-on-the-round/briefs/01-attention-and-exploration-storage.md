# Brief 01: Storage for give-up line, attention judgments and explorations

You are implementing ticket 01 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/01-attention-and-exploration-storage.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: none

### 01 Storage for give-up line, attention judgments and explorations

## What to build

The one shared storage change every later ticket reads or writes, so that no two tickets edit the schema in sequence.

In `grill-room/server/db/schema.ts` and `grill-room/server/db/migrations.ts`, add to the decision row, all nullable:

- `giveUp`: the recommendation's give-up line (text).
- `costNotStated`: flag for a recommendation accepted without that line.
- `ownerCostly`, `closeCall`, `pureTaste`: the three attention judgments.
- `levelReason`: the one-line reason.
- `previousRecommendation` (earlier reasoning, choice and give-up) and `recommendationChangeReason`.
- `levelChangedByExploration`: flag.

Add a way to flag a stored choice as `addedByExploration`, keeping existing choice positions stable.

Add two tables:

- `decision_explorations`: session, decision, state (`open`, `done`, `archived`), summary, a marker for which version of the question it belongs to, timestamps.
- `exploration_messages`: exploration, author (owner or interviewer), text, structured payload, order, timestamps.

Add the exploration state names to `grill-room/shared/session-constants.ts`. Do not add an answer kind: exploring is not an answer.

Existing rows keep nulls in every new column. No backfill. `adrWorthy` and `consequences` are untouched.

## How it will be judged

- `grill-room/server/db/migrations.test.ts` and `grill-room/test/table-names.test.ts` cover the new columns and tables and pass.
- A database created before this change migrates cleanly, with nulls in the new columns.
- The answer-kind list is unchanged.
- Type check, lint and the full test suite are green.

## File boundaries

Files to edit:

- `grill-room/server/db/schema.ts`
- `grill-room/server/db/migrations.ts`
- `grill-room/shared/session-constants.ts`
- `grill-room/server/db/migrations.test.ts`
- `grill-room/test/table-names.test.ts`

Existing files it builds on:

- `grill-room/server/db/schema.ts:298-461`
- `grill-room/server/db/schema.ts:526-555`
- `grill-room/server/db/migrations.ts:725-734`
- `grill-room/shared/session-constants.ts:77-79`
- `grill-room/test/table-names.test.ts:142-157`

## Codebase facts

- The decision row is the Drizzle table `gr_decisions`; it holds `adrWorthy` as a boolean, not null, default false, and `consequences` as nullable text. This ticket adds its new nullable columns beside them and leaves those two untouched. (`grill-room/server/db/schema.ts:298-461`)
- Choices are stored as two parallel JSON string arrays, `offered_choices_json` (labels) and `choice_rationales_json`, both text, not null, default '[]'. A per-choice `addedByExploration` flag therefore fits as a third parallel JSON array column, so existing positions stay stable. (`grill-room/server/db/schema.ts:312-319`)
- A card's draft answer lives on `gr_round_decisions` (`draft_answer`, `draft_answer_kind`), not on the decision row. (`grill-room/server/db/schema.ts:537-544`)
- Migrations are numbered entries appended to `appMigrations`, and the last one is version 86, `sessions-owner-depth`. The new columns and tables need a migration numbered 87 or later, using `ADD COLUMN IF NOT EXISTS` and `CREATE TABLE IF NOT EXISTS` like the earlier ones. (`grill-room/server/db/migrations.ts:725-734`)
- The table-names test asserts that the Drizzle schema declares exactly 20 tables and that every table and migration object starts with `gr_`. The two new tables must therefore be named `gr_decision_explorations` and `gr_exploration_messages`, and the count must become 22. (`grill-room/test/table-names.test.ts:142-157`)
- The migration tests have one describe block per migration, each checking that a database at the previous version gains nullable columns while existing rows stay null. (`grill-room/server/db/migrations.test.ts:102-105`)
- `DECISION_ANSWER_KINDS` lists eight answer kinds, and the ticket must leave it unchanged. `session-constants.ts` is the single client-safe definition of every enum a column is constrained to, so the exploration states belong there, beside `ROUND_SUBMISSION_STATES`. (`grill-room/shared/session-constants.ts:45-79`)
- Decision timestamps are text columns holding ISO strings: proposals are inserted with `createdAt` and `updatedAt` produced by `new Date().toISOString()`. The new tables' timestamps should follow the same encoding. (`grill-room/actions/request-next-round.ts:477-540`)
- vitest has no include globs, so it collects with its default pattern `**/*.{test,spec}.?(c|m)[jt]s?(x)`, excluding `**/e2e/**`. Both `server/db/migrations.test.ts` and `test/table-names.test.ts` are collected. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ in the foreground before reporting. (`.claude/rules/worktrees.md:55`).

## Proved by

Test: `grill-room/server/db/migrations.test.ts`

```bash
cd grill-room && pnpm exec vitest --run server/db/migrations.test.ts test/table-names.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Storage for give-up line, attention judgments and explorations`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
