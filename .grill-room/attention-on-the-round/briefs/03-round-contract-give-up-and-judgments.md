# Brief 03: Interviewer reports the give-up line and attention judgments

You are implementing ticket 03 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/03-round-contract-give-up-and-judgments.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 01, 02 (merged before this brief was delegated)

### 03 Interviewer reports the give-up line and attention judgments

## What to build

One change to the interviewer's round contract, with everything that keeps the build green after it.

**Contract.** In `grill-room/server/interviewer/schemas.ts` and `grill-room/server/interviewer/types.ts`, every proposed decision, every placement of an owner-added decision and every stale-review revision gains:

- `giveUp`: what the recommendation gives up, or an explicit statement that it gives up nothing because it beats every alternative.
- `ownerCostly`, `closeCall`, `pureTaste`: the three judgments.
- `levelReason`: one line.

The interviewer does not report a level. In this ticket a missing `giveUp` is accepted and stored as null; refusal and retry are ticket 4.

**Instructions.** In `grill-room/server/interviewer/instructions.ts` and `grill-room/server/interviewer/prompt.ts`, add the rules:

- Name what the recommendation gives up, or say plainly that it dominates. Never invent a weakness.
- Judge owner cost (money, users, trust) separately from costly to reverse.
- The reason says whether stakes or closeness drove the level.
- A low-stakes close call's reason says it was close but cheap to change.
- A high-stakes taste question's reason says it is costly to change.

**Storage.** Persist the five fields on the decision row wherever proposals, placements and stale-review revisions are stored. `adrWorthy` and `consequences` keep their current behaviour.

**Payloads.** `grill-room/actions/get-current-round.ts`, `grill-room/actions/get-tree.ts` and `grill-room/app/lib/decisions.ts` expose, per decision: `giveUp`, `costNotStated`, `attentionLevel` (computed with `deriveAttentionLevel`, never stored) and `levelReason`. A decision with no stored judgments exposes no level and no reason.

**Fixtures.** Update `grill-room/server/interviewer/fake.ts`, `demo-scenario.ts`, `test-fixtures.ts`, the recorded fixture and any scenario so every scripted output carries the new fields.

## How it will be judged

- Schema tests: outputs with the new fields parse; an explicit "gives up nothing" is accepted.
- A proposed round stores the fields, and the round payload returns the give-up line, level and reason.
- An owner-added decision gets a level once placed.
- A decision stored before this change returns no level and no reason.
- The written record of consequences is unchanged for an `adrWorthy` decision.
- Instruction tests assert the new rules are in the prompt.
- Full suite, type check and e2e are green.

## File boundaries

Files to edit:

- `grill-room/server/interviewer/schemas.ts`
- `grill-room/server/interviewer/types.ts`
- `grill-room/server/interviewer/instructions.ts`
- `grill-room/server/interviewer/prompt.ts`
- `grill-room/actions/request-next-round.ts`
- `grill-room/server/stale-review.ts`
- `grill-room/server/tree.ts`
- `grill-room/actions/get-current-round.ts`
- `grill-room/actions/get-tree.ts`
- `grill-room/app/lib/decisions.ts`
- `grill-room/server/interviewer/fake.ts`
- `grill-room/server/interviewer/test-fixtures.ts`
- `grill-room/server/interviewer/schemas.test.ts`
- `grill-room/server/interviewer/instructions.test.ts`
- `grill-room/actions/request-next-round.test.ts`

Existing files it builds on:

- `grill-room/server/interviewer/schemas.ts:95-130`
- `grill-room/server/interviewer/schemas.ts:153-168`
- `grill-room/server/tree.ts:595-668`
- `grill-room/server/interviewer/recording.ts:65-85`
- `grill-room/actions/request-next-round.ts:624-630`

## Codebase facts

- The `proposedDecision` schema carries `recommendedAnswer` (string), `adrWorthy` (`.default(false)`) and `consequences` (nullable, default null). The same object is reused for `userDecisionPlacements`, so the five new fields added there reach both proposals and placements. (`grill-room/server/interviewer/schemas.ts:105-151`)
- A stale review entry carries nullable title, body and `recommendedAnswer` and no `adrWorthy`, and the prompt tells the interviewer to leave the question fields null on `reconfirm`. The new fields on a review entry must therefore be nullable so a reconfirm still parses. (`grill-room/server/interviewer/schemas.ts:153-168`)
- Proposed decisions are inserted into `gr_decisions` with `recommendedAnswer`, `adrWorthy` and `consequences` here. This is one of the write sites that must also persist `giveUp`, `ownerCostly`, `closeCall`, `pureTaste` and `levelReason`. (`grill-room/actions/request-next-round.ts:509-540`)
- An owner-added decision's placement is written by updating its existing row with the recommendation, choices and `adrWorthy`. This is the second write site for the new fields. (`grill-room/actions/request-next-round.ts:563-591`)
- A stale re-ask unsettles the row, then overwrites title, body, choices, `recommendedChoice` and `recommendedAnswer`. This is the third write site for the new fields. (`grill-room/server/stale-review.ts:328-350`)
- `describeDecisions` builds each `DecisionView` from a row. `get-current-round` spreads each view into a round card, and `get-tree` spreads them into the tree, so giving `DecisionView` `giveUp`, `costNotStated`, `attentionLevel` and `levelReason` in tree.ts is what exposes them in both payloads. (`grill-room/server/tree.ts:595-668`)
- get-current-round spreads each `describeDecisions` view into a card next to its sort order and draft. (`grill-room/actions/get-current-round.ts:77-105`)
- The client types `RoundCard` and `TreeDecision` are taken from the generated action registry for `get-current-round` and `get-tree`, not written by hand, so new payload fields appear there without being restated. (`grill-room/app/lib/decisions.ts:1-23`)
- The app addendum's point 5 requires each choice's rationale to say what it buys and what it costs, and makes `recommendedAnswer` only the reasoning for the pick. This is where the give-up rule for the recommendation goes. (`grill-room/server/interviewer/instructions.ts:59-68`)
- The propose-round task defines `adrWorthy` as costly to reverse and describes `consequences`. The owner-cost judgment and the level-reason rules go beside this text. (`grill-room/server/interviewer/prompt.ts:412-422`)
- Each recorded line of a recording is validated with `resultSchemas[kind]` when loaded. Unless the recorded demo fixture is regenerated, the new fields need schema defaults for it to keep parsing. (`grill-room/server/interviewer/recording.ts:65-85`)
- The fake's `aProposedDecision` and the test fixture `aProposeRoundResult` both build complete `ProposedDecision` literals, so they must gain the new fields. (`grill-room/server/interviewer/fake.ts:118-137`)
- `storedConsequences` keeps `consequences` only on an `adrWorthy` decision, which is the written-record behaviour that must not change. (`grill-room/actions/request-next-round.ts:624-630`)
- vitest has no include globs, so `actions/request-next-round.test.ts` is collected by the default pattern `**/*.{test,spec}.?(c|m)[jt]s?(x)`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/, and just e2e because the fixtures feed the browser tests. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 01: The nullable `giveUp`, `costNotStated`, `ownerCostly`, `closeCall`, `pureTaste` and `levelReason` columns on `gr_decisions` — ticket 01 adds `giveUp` to `grill-room/server/db/schema.ts` — check: `grep -q giveUp grill-room/server/db/schema.ts`
- Ticket 02: `deriveAttentionLevel` to compute `attentionLevel` in the payload — created by ticket 02 at `grill-room/shared/attention-level.ts` — check: `grep -q deriveAttentionLevel grill-room/shared/attention-level.ts`

## Proved by

Test: `grill-room/actions/request-next-round.test.ts`

```bash
cd grill-room && pnpm exec vitest --run actions/request-next-round.test.ts server/interviewer/schemas.test.ts server/interviewer/instructions.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Interviewer reports the give-up line and attention judgments`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
