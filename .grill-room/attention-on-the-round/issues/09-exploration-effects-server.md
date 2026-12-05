# 09 Apply what an exploration reply may change on the card

Status: ready-for-agent
Blocked by: 08
Implements: user stories 37-44, 48-49, 53-54, 59-60
Implements decisions: `explore-changes-choices`, `explore-changes-level`, `explore-after-draft`, `explore-chat-answering`, `explore-vs-push-back`, `explore-chat-scope`, `explore-record`

## What to build

Extend `grill-room/server/exploration.ts` so the structured parts of an interviewer reply take effect when the reply is saved. All parts of one reply are applied together or not at all.

- **Added choice.** Appended after the existing choices and flagged `addedByExploration`. Existing choices are never removed, reworded or moved.
- **Revised recommendation.** Replaces the current reasoning, recommended choice and give-up line. The earlier recommendation is kept in `previousRecommendation`, with `recommendationChangeReason`.
- **Revised judgments.** Stored with the new reason. The level is recomputed by the fixed rules. When the level differs from before, set `levelChangedByExploration`.
- **Picked answer.** If the owner had a draft answer on this card and the recommendation was revised, clear the draft. If the recommendation was not revised, leave it.
- **Prepared answer.** Stored as an offer on the exploration. It is not an answer and not a saved draft until the owner confirms it on the card.
- **Push-back suggestion.** Stored the same way, as an offer.
- **Offered decision.** Stored as an offer the owner can add through the existing owner-added-decision path, `grill-room/actions/add-decision.ts`. The exploration itself adds nothing to the tree.

Expose in the round payload and `grill-room/app/lib/decisions.ts`: `recommendationChanged`, `recommendationChangeReason`, `levelChanged`, the per-choice `addedByExploration` flag, and the current `preparedAnswer`, `pushBackSuggestion` and `offeredDecision`.

## How it will be judged

Tests with scripted replies:

- An added choice appears last, is flagged, and the earlier choices are unchanged.
- A revised recommendation is stored with its history and reason, and clears a draft answer.
- A reply without a revision leaves a draft answer in place.
- Revised judgments change the computed level and set the flag; unchanged level leaves the flag unset.
- A prepared answer and a push-back suggestion leave the decision unanswered.
- An offered decision adds nothing until `add-decision` is called.
- A reply that fails while being applied changes nothing.