# 13 Final record carries the exploration summary

Status: ready-for-agent
Blocked by: 09
Implements: user stories 64-65
Implements decisions: `explore-record`, `explore-chat-kept`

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