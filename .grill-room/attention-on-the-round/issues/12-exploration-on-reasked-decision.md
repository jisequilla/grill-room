# 12 Archive an exploration when its decision is asked again

Status: ready-for-agent
Blocked by: 08, 11
Implements: user stories 75-77
Implements decisions: `explore-on-reasked-card`

## What to build

When a decision is asked again because it went out of date (`grill-room/server/stale-review.ts`, and whatever in `grill-room/server/answer-change.ts` reopens a decision), its exploration is archived.

**Server**, in `grill-room/server/exploration.ts`:

- An exploration on a re-asked decision moves to `archived`, with its summary and conversation kept.
- An exploration that was open at that moment is archived too, so it no longer holds the round.
- Starting an exploration on the re-asked decision creates a new conversation, with a new opening comparison. The interviewer is not sent the archived messages.
- The payload exposes the archived exploration separately from the current one.

**Card and panel**:

- The archived summary and conversation are readable, clearly marked as belonging to the earlier version of the question.
- The archived conversation is read-only.

## How it will be judged

Tests with the scripted fake:

- Re-asking an explored decision archives its exploration and keeps summary and messages.
- A new exploration starts with a fresh opening, and the interviewer request contains none of the old messages.
- An exploration open at re-ask time no longer blocks submit.
- The card shows the old exploration marked as earlier, and it cannot be continued.
- `grill-room/e2e/reopen-stale-review.spec.ts` stays green.