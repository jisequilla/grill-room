# 10 Explore button, side panel and the open-exploration marker

Status: ready-for-agent
Blocked by: 08
Implements: user stories 29-30, 33, 45, 47, 51, 56-57, 69, 71-74
Implements decisions: `explore-request`, `explore-availability`, `explore-chat-ending`, `explore-done-not-pressed`, `explore-several-open`, `explore-waiting`, `explore-failure`, `explore-chat-unsent`

## What to build

A new component, `grill-room/app/components/workspace/explore-panel.tsx`, with its test, and changes to `grill-room/app/components/workspace/round-card.tsx` and `grill-room/app/components/workspace/round-panel.tsx`. Strings go in the `grill-room/app/i18n/` files.

**On the card.**

- An Explore button on every unanswered card.
- While another card's exploration is open, Explore is unavailable and says to finish the open one first.
- A card whose exploration is open while the panel is closed shows an "Exploration open" marker with two actions: Continue (reopens the panel) and Done exploring.

**The panel.** A side panel beside the round, so the cards stay visible and usable.

- It shows the conversation, starting with the interviewer's opening comparison, and a waiting state while a reply is on its way.
- The owner types messages freely.
- A "Done exploring" button ends the exploration.
- Closing the panel does not end it.

**Submit.** While an exploration is open, the round's submit control is disabled and names the card holding the round.

**Failure.** When a reply fails or times out, the panel shows a plain message with a retry. The card is unchanged and can still be answered.

**Coming back.** After a reload, the panel shows the saved conversation, the marker is on the card, and a reply that was cut off can be asked for again.

## How it will be judged

Component tests:

- The button is on every unanswered card.
- Opening shows the comparison; sending a message shows the reply.
- Closing leaves the marker with Continue and Done exploring.
- Explore on a second card is unavailable and says why.
- Submit is disabled and names the card; Done exploring enables it.
- A failed reply shows the message and retry.

An e2e spec, new file `grill-room/e2e/explore.spec.ts`, runs open, message, reload, continue and done with the fake interviewer. Existing e2e stays green.