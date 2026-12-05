# Who sets a card's level

Suggested by Grill Room from the session "Attention on the round card". Copy it into the repo's own ADR folder, in its own convention and numbering, then set its status there. This file is a working file: it is deleted with the rest of this folder.

- **Status:** Proposed
- **Decision key:** `level-setting`

## Context

Does the interviewer pick the level directly, or does it report stakes, closeness and whether the question is pure taste, with the app working out the level from those by fixed rules?

## Decision

The app works it out from fixed rules

## Alternatives

- The interviewer picks the level: The level can reflect anything the interviewer notices about the card. Levels may be inconsistent between cards and rounds, and a high-stakes card could be marked Skim.

## Consequences

Each decision stores its stakes, its closeness and whether it is pure taste, and the level is always computed from them. Changing what a level means later is a change to the rules, not to each card.

## Tickets

- [02 Fixed rules that derive the attention level](../issues/02-attention-level-rules.md)
- [03 Interviewer reports the give-up line and attention judgments](../issues/03-round-contract-give-up-and-judgments.md)
