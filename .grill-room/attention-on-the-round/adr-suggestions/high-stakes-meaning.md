# What counts as high stakes

Suggested by Grill Room from the session "Attention on the round card". Copy it into the repo's own ADR folder, in its own convention and numbering, then set its status there. This file is a working file: it is deleted with the rest of this folder.

- **Status:** Proposed
- **Decision key:** `high-stakes-meaning`

## Context

Grill Room already marks a decision as costly to reverse. That mark is deliberately narrow: it covers how the product is built (what is stored, how parts talk to each other, rules that apply everywhere) and excludes things like a price, a promise to users or what a user sees first.

Some of those excluded decisions are expensive to get wrong for the owner even though the builder can change them in an afternoon. Is the existing mark enough to say a card is high stakes?

## Decision

Costly to reverse, or costly for the owner if wrong

## Alternatives

- Reuse the costly-to-reverse mark alone: One measure, already there, already consistent across the product. A decision that is costly for the business but cheap to rebuild (a price, a promise to users) would be shown as Skim.
- A new stakes measure that replaces the old mark: One measure designed for attention from the start. The existing mark also decides which decisions get a written record of their consequences, so replacing it changes that too.

## Consequences

The product keeps two separate judgments per decision: costly to reverse (which still drives the written record of consequences) and costly for the owner if wrong. Attention levels read both, so the two can no longer be collapsed into one without redefining the levels.

## Tickets

- [02 Fixed rules that derive the attention level](../issues/02-attention-level-rules.md)
- [03 Interviewer reports the give-up line and attention judgments](../issues/03-round-contract-give-up-and-judgments.md)
