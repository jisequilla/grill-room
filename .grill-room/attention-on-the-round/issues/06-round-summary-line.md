# 06 Round summary line counting cards by level

Status: ready-for-agent
Blocked by: 03
Implements: user stories 22-24, 27
Implements decisions: `round-overview`, `skim-bulk-accept`, `taste-with-high-stakes`, `cards-without-level`

## What to build

In `grill-room/app/components/workspace/round-panel.tsx`, a summary line above the cards that counts the round's cards by attention level, so the owner sees how many need them and how many are quick. Put the counting in a small pure helper, new file `grill-room/app/lib/round-summary.ts`, with its test.

- Cards are not reordered: they keep the interviewer's order.
- Cards with no level are left out of the counts. A round where no card has a level shows no summary line.
- A high-stakes taste card counts as Your taste. The undercount of high-stakes cards is accepted.
- The line reads its counts from the current payload, so it updates when a card's level changes.
- No bulk-accept action is added.

The exact wording is the builder's call.

## How it will be judged

- Helper tests: counts per level; old cards excluded; empty result when no card has a level.
- Component test in `grill-room/app/components/workspace/round-panel.test.tsx`: the line shows the expected counts and the card order equals the payload order.
- Existing tests stay green.