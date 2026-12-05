# Brief 13: Final record carries the exploration summary

You are implementing ticket 13 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/13-exploration-in-final-record.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 09 (merged before this brief was delegated)

### 13 Final record carries the exploration summary

## What to build

An explored decision's record includes what the exploration found, and not the conversation.

- In `grill-room/server/decisions-file.ts`, and where `grill-room/server/export-bundle.ts` assembles decisions, add to each explored decision its exploration summary and, when the recommendation changed, a note that it changed and why.
- The full conversation is never written to the record or the export.
- Where the settled decisions are given to the interviewer for the spec and the tickets, in `grill-room/server/interviewer/prompt.ts`, include the summary for explored decisions.
- A decision that was never explored is rendered exactly as before.
- A choice added by an exploration appears among the decision's choices like any other.

## How it will be judged

- `grill-room/server/decisions-file.test.ts` and `grill-room/server/export.test.ts`: an explored decision carries its summary and the changed-recommendation note; no message text from the conversation appears.
- An unexplored decision's output is byte-for-byte unchanged, and existing snapshots hold.
- The spec prompt contains the summary for an explored decision.

## Open questions on this ticket

The consistency check found that this ticket leaves these questions to the owner. Do not choose an answer yourself: if your prompt does not give you the owner's answer to one, stop and report the question instead of building around it.

- For a decision that was asked again, does the final record include the archived summary from the earlier version of the question, or only the summary of the current exploration? ("add to each explored decision its exploration summary")

## File boundaries

Files to edit:

- `grill-room/server/export.ts`
- `grill-room/server/export-bundle.ts`
- `grill-room/server/tree.ts`
- `grill-room/server/interviewer/prompt.ts`
- `grill-room/server/interviewer/types.ts`
- `grill-room/server/turn.ts`
- `grill-room/server/export.test.ts`
- `grill-room/server/interviewer/prompt-explore.test.ts` (created by ticket 07)

Existing files it builds on:

- `grill-room/server/export.ts:690-757`
- `grill-room/server/turn.ts:260-341`
- `grill-room/server/interviewer/types.ts:57-75`

## Codebase facts

- `server/decisions-file.ts` is a pure parser over an already-rendered decisions.md and never changes the renderer's output. The rendering this ticket changes is `renderDecisionsFile` in `server/export.ts`. (`grill-room/server/decisions-file.ts:1-9`)
- `renderEntry` writes each decision's Decision, Why, Recommendation note, Origin, Depends on and ADR fields from a `DecisionView`. The exploration summary and the changed-recommendation note are added here, only when present, so an unexplored entry stays byte-identical. (`grill-room/server/export.ts:690-757`)
- `renderDecisionsFile` renders only settled entries, out-of-scope items and built-under repo decisions from the `DecisionView` list it is given. (`grill-room/server/export.ts:759-832`)
- The export bundle loads the session's decision rows, turns them into views with `describeDecisions` and passes them to `planExport`. The exploration summaries must be loaded here or carried on `DecisionView`. (`grill-room/server/export-bundle.ts:987-1029`)
- Every interview prompt renders each decision snapshot through `renderDecision` (choices, recommendation, answer, previous answers). The summary line for an explored decision goes here. (`grill-room/server/interviewer/prompt.ts:167-204`)
- Snapshots are built by `decisionSnapshots` from rows and history, into a `DecisionSnapshot` with no exploration field. Both must gain one for the spec prompt to see the summary. (`grill-room/server/turn.ts:254-341`)
- The export tests import `planExport` and the manifest helpers and run against the test database. (`grill-room/server/export.test.ts:1-15`)
- vitest's default discovery (no include globs) collects `server/export.test.ts`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ before reporting. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 09: The stored exploration summary and the changed-recommendation history (`recommendationChanged`, `recommendationChangeReason`) on an explored decision — ticket 09 adds `recommendationChanged` to `grill-room/actions/get-current-round.ts` — check: `grep -q recommendationChanged grill-room/actions/get-current-round.ts`

## Proved by

Test: `grill-room/server/export.test.ts`

```bash
cd grill-room && pnpm exec vitest --run server/export.test.ts server/interviewer/prompt-explore.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Final record carries the exploration summary`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
