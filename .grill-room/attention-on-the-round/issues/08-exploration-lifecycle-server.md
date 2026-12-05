# 08 Exploration lifecycle: open, converse, done, and the submit block

Status: ready-for-agent
Blocked by: 01, 07
Implements: user stories 29, 35, 45-47, 51-52, 58, 61-62, 66-74
Implements decisions: `explore-request`, `explore-waiting`, `explore-availability`, `explore-chat-ending`, `explore-done-not-pressed`, `explore-several-open`, `explore-failure`, `explore-chat-unsent`, `explore-chat-kept`, `explore-again`, `explore-reopen`, `explore-record`

## What to build

A new server module, `grill-room/server/exploration.ts`, with its test, and new actions with their tests: `start-exploration`, `send-exploration-message`, `retry-exploration-reply`, `finish-exploration`, `get-exploration`.

**States.** A decision's exploration is never explored, open or done. It becomes open on `start-exploration` and done only on `finish-exploration`. Nothing else changes the state. Exploring is never an answer: no answer is written and no answer kind is added.

**Starting.**

- Allowed on any unanswered decision in the current round, at every level, with or without choices.
- At most one exploration is open per session. Starting a second one is refused with a reason that says to finish the open one, and names it.
- A first start requests the opening comparison and saves it as the first interviewer message.
- Starting on a decision whose exploration is done reopens the same conversation with its history. It does not request a new opening.

**Messages.**

- `send-exploration-message` saves the owner's message at once, requests the reply and saves the reply when it arrives.
- Each exchange runs under the existing one-job-at-a-time rule in `grill-room/server/turn.ts`.
- In this ticket only the reply's text is stored and shown. The structured parts are kept in the message payload and applied by ticket 9.

**Finishing.** `finish-exploration` requests the summary, stores it on the exploration, replacing any earlier summary, and sets the state to done.

**The round.**

- While an exploration is open, draft answers on other cards still save.
- `grill-room/actions/submit-round.ts` refuses with a reason naming the decision that holds the round.
- The round payload gains, per decision, `explorationState` and `explorationSummary`, and for the session `openExplorationDecision`.

**Failure.**

- A reply or summary that fails or times out leaves the decision and the exploration state unchanged and applies nothing partial.
- The owner's message stays saved. `retry-exploration-reply` requests the reply again.
- A failed or abandoned request never leaves the session's one-job lock held.
- After a restart, `get-exploration` returns the conversation as saved, and an open exploration is still open.
- Answering the card as it stands remains possible after a failure.

## How it will be judged

Tests with the scripted fake:

- Start produces the opening message; the decision stays unanswered.
- A second start on another decision is refused and names the open one.
- Draft answers on other cards save while one is open; submit is refused and names the card.
- Finish stores the summary and unblocks submit.
- Starting again continues the same conversation; the next finish replaces the summary.
- A failed reply leaves everything unchanged, the owner message persists and retry succeeds.
- After a simulated abandoned request, a new job can start.
- Exploring a Quick look card and a card with no choices both work.
- Full suite green.