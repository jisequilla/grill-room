# 03 Interviewer reports the give-up line and attention judgments

Status: ready-for-agent
Blocked by: 01, 02
Implements: user stories 2, 6, 13-15, 19, 25-26, 28
Implements decisions: `give-up-line`, `high-stakes-meaning`, `level-setting`, `owner-added-level`, `cards-without-level`, `attention-levels`, `taste-with-high-stakes`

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