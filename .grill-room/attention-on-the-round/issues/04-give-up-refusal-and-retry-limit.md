# 04 Refuse a recommendation with no give-up line, with a bounded retry

Status: ready-for-agent
Blocked by: 03
Implements: user stories 3-5
Implements decisions: `give-up-enforcement`, `give-up-retry-limit`

## What to build

Validation of the give-up line when a round, a placement or a stale-review revision arrives. The two rules below are built together; neither stands alone.

- A recommendation whose `giveUp` is missing or blank is rejected and the interviewer is asked again, through the same path that rejects other rule-breaking proposals today (`grill-room/server/turn.ts` and the round actions). The rejection reason names the decision and the missing line, and is recorded in the attempt log like other rejections.
- The retry is bounded. Pick a small limit and name it as a constant. After the limit, the output is accepted: that decision is stored with `giveUp` null and `costNotStated` true, and every other decision in the round is stored normally. The round does not fail for this reason.

A decision with no recommendation at all is not subject to the rule.

## How it will be judged

Tests with scripted interviewer outputs:

- An output with the line is accepted on the first attempt.
- An output without it is rejected and re-requested, and a corrected second output is accepted with `costNotStated` false.
- Outputs that keep omitting the line on one card reach the limit; the round arrives, that card has `costNotStated` true, and the other cards are intact.
- The attempt log shows the rejections.
- Full suite green.