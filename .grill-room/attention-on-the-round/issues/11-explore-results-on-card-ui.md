# 11 Card shows what the exploration found and offered

Status: ready-for-agent
Blocked by: 05, 09, 10
Implements: user stories 37, 39, 42, 44, 48-50, 53-55, 61-63
Implements decisions: `explore-changes-choices`, `explore-changes-level`, `explore-chat-answering`, `explore-vs-push-back`, `explore-chat-scope`, `explore-chat-kept`, `explore-record`

## What to build

In `grill-room/app/components/workspace/round-card.tsx` and `grill-room/app/components/workspace/explore-panel.tsx`, show the results of an exploration on the card. The owner still answers on the card.

- **Summary.** After Done exploring, the card shows the summary: pros and cons per choice and, if the recommendation changed, why. An action reopens the full conversation in the panel.
- **New choice.** A choice added by the exploration is marked as new and is pickable like any other.
- **Recommendation changed.** The card says the recommendation changed and why.
- **Level changed.** The card says the level changed, next to the level badge.
- **Prepared answer.** When the interviewer offers one, the panel shows it and the card shows it as a draft with a confirm action. Confirming is an ordinary answer. The owner can ignore it and answer in any of the usual ways.
- **Push-back suggestion.** Shown the same way, as a draft push-back with its reason, confirmed on the card. Push-back stays directly available on the card without opening the panel.
- **Offered decision.** Shown in the panel with an action that opens `grill-room/app/components/workspace/add-decision-dialog.tsx` prefilled. Nothing is added until the owner confirms there.

## How it will be judged

Component tests:

- The summary is shown after done, and the reopen action opens the panel with the conversation.
- A new choice carries the marker and can be picked.
- Changed recommendation and changed level show their notices.
- A prepared answer does nothing until confirmed; confirming submits an own answer; other answer kinds still work.
- A push-back suggestion does nothing until confirmed; the card's own push-back action is still present.
- An offered decision opens the add-decision dialog prefilled.

Extend `grill-room/e2e/explore.spec.ts` with a scripted reply that revises the recommendation and offers an answer.