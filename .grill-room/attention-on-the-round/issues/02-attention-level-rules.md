# 02 Fixed rules that derive the attention level

Status: ready-for-agent
Blocked by: none
Implements: user stories 8-12, 14, 16-19
Implements decisions: `attention-levels`, `high-stakes-meaning`, `level-setting`, `level-names`, `level-name-set`, `taste-with-high-stakes`, `cards-without-level`

## What to build

A pure module, new file `grill-room/shared/attention-level.ts`, with its test file beside it. It has no database or interviewer dependency.

`deriveAttentionLevel` takes four inputs: costly to reverse (`adrWorthy`), costly for the owner if wrong, close call, pure taste. It returns one of four levels or no level.

Rules, in this order:

1. Pure taste: Your taste, whatever the stakes.
2. High stakes and a close call: Think it through.
3. High stakes and a clear answer: Confirm.
4. Otherwise: Quick look.

High stakes means costly to reverse or costly for the owner.

When the three new judgments are all absent (a decision created before this change), return no level, even if `adrWorthy` is set.

Export the four level identifiers and their display names: Quick look, Confirm, Think it through, Your taste.

## How it will be judged

- A table-driven test covers every combination of the four inputs.
- A high-stakes decision is never Quick look.
- Pure taste always gives Your taste, including when high stakes.
- A low-stakes close call gives Quick look.
- Absent judgments give no level.
- The same inputs always give the same level.