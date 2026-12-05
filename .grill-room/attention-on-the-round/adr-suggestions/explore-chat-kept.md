# What is kept from the conversation

Suggested by Grill Room from the session "Attention on the round card". Copy it into the repo's own ADR folder, in its own convention and numbering, then set its status there. This file is a working file: it is deleted with the rest of this folder.

- **Status:** Proposed
- **Decision key:** `explore-chat-kept`

## Context

You decided exploration findings stay on the card and go into the final record. Now that exploring is a conversation, what exactly is kept: the whole conversation, or a short summary of what it found (pros and cons per choice, and why the recommendation changed if it did)?

## Decision

Summary on the card and in the record; full conversation can be reopened

## Alternatives

- The whole conversation on the card and in the record: Nothing is filtered: whoever builds from the record sees every argument. The record becomes long and hard to read on exactly the decisions that matter most.
- Summary only; the conversation is discarded once the card is answered: The least to keep and nothing to tidy later. If the summary missed a point, it is gone, and a card that is asked again later starts the debate from zero.

## Consequences

Each decision can carry a stored conversation plus a summary of its findings, and the final record shows only the summary. Every later feature that copies, re-asks or exports a decision has to decide what to do with both.

## Tickets

- [01 Storage for give-up line, attention judgments and explorations](../issues/01-attention-and-exploration-storage.md)
- [08 Exploration lifecycle: open, converse, done, and the submit block](../issues/08-exploration-lifecycle-server.md)
- [11 Card shows what the exploration found and offered](../issues/11-explore-results-on-card-ui.md)
- [13 Final record carries the exploration summary](../issues/13-exploration-in-final-record.md)
