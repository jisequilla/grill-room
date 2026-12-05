# 05 Round card shows the level, its reason, the give-up line and the lean

Status: ready-for-agent
Blocked by: 03
Implements: user stories 1, 5-8, 13, 20-21, 24, 26-27
Implements decisions: `give-up-line`, `level-reason-display`, `your-call-display`, `level-name-set`, `cards-without-level`, `skim-bulk-accept`, `give-up-retry-limit`

## What to build

In `grill-room/app/components/workspace/round-card.tsx`, with strings in the `grill-room/app/i18n/` files:

- **Header.** Show the attention level by its display name and, always visible beside it, the one-line reason. No hover or tap is needed to read the reason.
- **Give-up row.** Under the recommendation's reasoning, a labelled row with the give-up line, on every card that has a recommendation, easy cards included.
- **Cost not stated.** When `costNotStated` is true, show a visible "cost not stated" marker in place of the give-up row.
- **Lean.** On a Your taste card, present the recommendation as a lean in both wording and look, so it does not read as advice. One tap still accepts it, and it is recorded as accepting the recommendation, as today.
- **Old cards.** A decision with no level shows no level and no reason, and a round mixing both kinds reads cleanly.
- There is no action that accepts several cards at once.

The wording and look of the lean are the builder's call; follow `grill-room/DESIGN.md`.

## How it will be judged

Component tests, new file `grill-room/app/components/workspace/round-card.test.tsx`:

- Level and reason are rendered for each of the four levels.
- The give-up row is rendered under the reasoning.
- The marker appears when `costNotStated` is true.
- A Your taste card uses the lean presentation and one tap submits an accepted-recommendation answer.
- A card with no level renders neither level nor reason.

An e2e check with the fake interviewer shows a round with levels and give-up rows. Existing e2e stays green.