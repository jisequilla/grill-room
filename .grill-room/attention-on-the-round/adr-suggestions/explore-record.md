# What is kept of an exploration

Suggested by Grill Room from the session "Attention on the round card". Copy it into the repo's own ADR folder, in its own convention and numbering, then set its status there. This file is a working file: it is deleted with the rest of this folder.

- **Status:** Proposed
- **Decision key:** `explore-record`

## Context

After the owner answers the card, what happens to the exploration's findings (the pros and cons, and the note that the recommendation changed)?

## Decision

Kept on the card and in the final record

## Alternatives

- Kept on the card only: The owner can reopen the card and see the findings, and the final record stays short. Whoever builds from the record does not see the reasoning behind the hardest decisions.
- Shown until answered, then discarded: Nothing new to keep and the least to build. The reasoning behind the decisions that needed the most thought is lost, and a card re-asked later starts from nothing.

## Consequences

Each decision can carry stored exploration findings and a history of how its recommendation changed, and the final record includes them. Every later feature that copies, re-asks or exports a decision has to handle that extra material.

## Tickets

- [01 Storage for give-up line, attention judgments and explorations](../issues/01-attention-and-exploration-storage.md)
- [08 Exploration lifecycle: open, converse, done, and the submit block](../issues/08-exploration-lifecycle-server.md)
- [09 Apply what an exploration reply may change on the card](../issues/09-exploration-effects-server.md)
- [11 Card shows what the exploration found and offered](../issues/11-explore-results-on-card-ui.md)
- [13 Final record carries the exploration summary](../issues/13-exploration-in-final-record.md)
