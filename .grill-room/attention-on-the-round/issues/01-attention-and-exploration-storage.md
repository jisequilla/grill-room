# 01 Storage for give-up line, attention judgments and explorations

Status: ready-for-agent
Blocked by: none
Implements decisions: `explore-record`, `explore-chat-kept`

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