# Intent: Attention on the round card

## Problem Statement

When a round arrives, every card looks equally important. The owner cannot tell which decisions deserve real thought and which can be cleared in seconds, so they either read everything with the same care or rubber-stamp everything.

The recommendation on each card explains why it was picked but not what it costs. Each choice says what it buys and what it costs; the recommendation has no such duty, so the owner accepts advice without seeing its weak side.

On taste questions (naming, wording, look) the interviewer's recommendation looks like advice, although it is only the interviewer's taste. The owner ends up rubber-stamping it.

When the owner is unsure about a card, they have no way to look deeper before answering. The only conversation a card offers is push-back, which is itself an answer and says the question is wrong. There is no way to say "help me answer this".

## Solution

Three changes to the round card.

**The recommendation names what it gives up.** Under each recommendation's reasoning sits a labelled line saying what the recommendation gives up, or that it gives up nothing because it beats every alternative. The app refuses a recommendation without that line and asks the interviewer again. If it still fails after a few attempts, the card arrives marked "cost not stated" and the round is not held back.

**Every card carries an attention level.** Four levels tell the owner how to spend their attention:

| Level | When | What the owner does |
|---|---|---|
| Quick look | Low stakes | Glances and accepts |
| Confirm | High stakes, clear answer | Reads the reasoning and confirms |
| Think it through | High stakes, close call | Reads every choice; may explore |
| Your taste | Pure taste | Decides; the recommendation is only a lean |

A one-line reason is always visible next to the level. A low-stakes close call stays Quick look, and its reason says it was close but cheap to change. A taste question that is also high stakes stays Your taste, and its reason says it is costly to change. The round shows a summary line of how many cards need the owner, and the cards keep the interviewer's order.

**The owner can explore a card without answering it.** An Explore button on every unanswered card opens a side panel. The interviewer opens with pros and cons for each choice, honest about the recommended one, and the owner then debates freely. The exploration may add a choice and may change the recommendation and the level, and the card says so. The owner ends it with "Done exploring". The card then shows a summary of what was found, and the owner answers on the card as usual.

## The original idea, before the interview

Help the owner spend attention where it matters on each round card. Three ideas, harvested from Jason Ku's grill-with-ui (MIT, github.com/jasonku09/grill-with-ui, docs/importance-and-ratings-design.md), to adapt to Grill Room, not copy. Agreed terms in the bundle are a separate, later idea.

1. Weakest-axis rule. Today each choice's `rationale` says what it buys and what it costs (server/interviewer/instructions.ts:60), but `recommendedAnswer` has no such rule. The recommendation must name what it gives up, or say plainly that it dominates every alternative instead of inventing a weakness.

2. Attention level per decision. Every card carries a level and a one-line reason saying which of stakes or closeness drove it. We already measure stakes with `adrWorthy` ("costly to reverse", server/interviewer/prompt.ts:413) but not how close the call is. The donor's levels, as a starting point:
   - Skim: low stakes. The owner glances and accepts the recommendation.
   - Check: high stakes, clear answer. The owner reads the recommendation's reasoning and confirms it.
   - Decide carefully: high stakes, close call. Where the owner's time goes: reads every choice's rationale, may explore it (idea 3) before answering.
   - Your call: pure taste (naming, wording, look). The recommendation is shown as a lean, not advice, so the owner does not rubber-stamp the model's taste.
   What the owner gets: in a round, they can see at once which cards need them and which they can clear quickly.

3. Explore a decision without answering it. On a card, the owner asks for a deeper look before answering. End state: the card shows, for each choice, its specific pros and cons, honest about the recommended one too; the card stays unanswered; the interviewer may revise its recommendation when the exploration changes its mind, and the card says so. The owner then answers as usual. Our only per-card conversation today is push-back, which is an answer kind; exploring is not an answer.

Out of scope: drawing prototypes or diagrams (a separate session), agreed terms (a separate session), multi-select choices.

## Readiness before the interview

Judged at 2026-12-05T07:33:43.746Z, on the idea as first written, before any question was asked.

- **Objective:** A round card that shows the owner where to spend attention: a recommendation that names what it gives up, an attention level with a one-line reason on every decision, and an explore action that deepens a card's pros and cons without answering it.
- **Expected outcome:** In a round, the owner sees at once which cards need them and which they can clear quickly; each recommendation names what it gives up or says it dominates; and on any card they can ask for a deeper look that shows each choice's specific pros and cons, leaves the card unanswered, and says so when the interviewer revised its recommendation.
- **Verdict:** ready

**Evidence**

- Today each choice's `rationale` says what it buys and what it costs (server/interviewer/instructions.ts:60), but `recommendedAnswer` has no such rule. · the user said
- We already measure stakes with `adrWorthy` ("costly to reverse", server/interviewer/prompt.ts:413) but not how close the call is. · the user said
- Our only per-card conversation today is push-back, which is an answer kind; exploring is not an answer. · the user said
- Each choice's rationale must say what it buys and what it costs, with equal weight for options not recommended, but recommendedAnswer only has to give the reasoning for the pick: nothing makes it name what it gives up or say that it dominates the alternatives. · the repo shows (grill-room/server/interviewer/instructions.ts:59-68)
- adrWorthy and consequences are stored per decision row, but there is no column for an attention level, its reason or how close the call is. · the repo shows (grill-room/server/db/schema.ts:425-428)
- The round card's header shows the index, title, body and decision-state badge but no attention level, so the owner cannot see at a glance which cards need them. · the repo shows (grill-room/app/components/workspace/round-card.tsx:198-220)
- Answer kinds are a fixed enum (accepted-recommendation, own-answer, unknown, pushed-back, deferred, prototype-flagged, dispositioned, repo-established); nothing records an exploration that is not an answer. · the repo shows (grill-room/shared/session-constants.ts:45-55)
- The interviewer has request kinds for propose-round, review-stale, sharpening and others, but none that explores one decision and returns per-choice pros and cons and a possibly revised recommendation. · the repo shows (grill-room/server/interviewer/schemas.ts:765-777)
- A decision row stores recommendedAnswer and recommendedChoice, so an exploration could overwrite them, but there is nowhere to record that the recommendation changed or what the exploration found. · the repo shows (grill-room/server/db/schema.ts:312-326)
- Only one turn may run per session at a time (409 turn-in-progress), so an explore call on one card would block or be blocked by round submission and other turns. · the repo shows (grill-room/server/turn.ts:67-78)
- The skill copy must stay byte-identical to the repository's own; anything the app needs beyond it belongs in the addendum, never in the skill text. · the repo shows (grill-room/server/interviewer/instructions.ts:4-9)
- Interviewer output objects are strict and every property is required; absence is spelled as null or an empty array. · the repo shows (grill-room/server/interviewer/schemas.ts:27-30)
- On the round card, clicking the recommended choice saves accepted-recommendation, while other chips save own-answer with the label, so the record of accepting versus diverging is kept. · the repo shows (grill-room/app/components/workspace/round-card.tsx:313-323)
- Keep actions deterministic and focused. Research, analysis, generation, recommendation, and synthesis start in the AgentSidebar and let the agent orchestrate its tools. · the repo shows (grill-room/AGENTS.md:34-37)
- Wording, recommendation in consequences not technologies, and 'Leave it to the builder' recommended for pure technology choices. · the repo shows (docs/specs/depth-and-technical-level/decisions.md:271)

**Unknowns**

- How closeness is measured and how the level is set: does the interviewer output the level directly or is it derived from adrWorthy plus a new closeness signal, and how does 'Your call' (pure taste) fit beside the stakes/closeness pair?
- What accepting means on a 'Your call' card: how the lean is shown, and whether clicking the leaned choice still records accepted-recommendation or something else.
- Where an exploration runs: as a new interviewer request kind under the one-turn-per-session lock (blocking round submission meanwhile) or through the agent, given the rule that actions stay deterministic.
- How an exploration is stored and shown: where the per-choice pros and cons and the record of a revised recommendation live, whether the old recommendation is kept, and whether a card can be explored more than once.
- How attention levels fit the existing rules and exports: agreement with the technical-level recommendation rules ('Leave it to the builder' as a Skim case) and whether the level and its reason appear in decisions.md.

## Project state

- **Partial:** Each choice's rationale must say what it buys and what it costs, with equal weight for options not recommended, but recommendedAnswer only has to give the reasoning for the pick: nothing makes it name what it gives up or say that it dominates the alternatives. (grill-room/server/interviewer/instructions.ts:59-68)
- **Partial:** The schema documents a choice rationale as 'what this option buys, and what it costs' and recommendedAnswer as reasoning that explains the pick, with no field or rule for its weakest axis. (grill-room/server/interviewer/schemas.ts:95-100, grill-room/server/interviewer/schemas.ts:120-121)
- **Partial:** Stakes are already measured: adrWorthy marks a decision as architecturally significant and costly to reverse, and is required on every proposed decision and user-decision placement, with consequences when true. (grill-room/server/interviewer/prompt.ts:412-422, grill-room/server/interviewer/schemas.ts:126-129)
- **Partial:** adrWorthy and consequences are stored per decision row, but there is no column for an attention level, its reason or how close the call is. (grill-room/server/db/schema.ts:425-428)
- **Gap:** The proposed-decision output has no attention level (Skim / Check / Decide carefully / Your call), no closeness measure and no one-line reason for the level. (grill-room/server/interviewer/schemas.ts:106-130)
- **Gap:** The round card's header shows the index, title, body and decision-state badge but no attention level, so the owner cannot see at a glance which cards need them. (grill-room/app/components/workspace/round-card.tsx:198-220)
- **Partial:** The card already gives each choice its rationale row and marks the recommended one, but every recommendation looks the same: none is shown as a 'lean' for pure-taste questions. (grill-room/app/components/workspace/round-card.tsx:287-345, grill-room/app/components/workspace/round-card.tsx:397-428)
- **Partial:** The technical-level sections already change how recommendations are pitched (consequences, 'Leave it to the builder'); this is the existing hook where level-dependent recommendation rules live in the prompt. (grill-room/server/interviewer/prompt.ts:89-109, grill-room/server/interviewer/prompt.ts:436-441)
- **Gap:** The only per-card conversation is push-back, which is saved as an answer kind; the card has no explore action that asks for deeper pros and cons while leaving the card unanswered. (grill-room/app/components/workspace/round-card.tsx:89-98, grill-room/app/lib/decisions.ts:29-39)
- **Gap:** Answer kinds are a fixed enum (accepted-recommendation, own-answer, unknown, pushed-back, deferred, prototype-flagged, dispositioned, repo-established); nothing records an exploration that is not an answer. (grill-room/shared/session-constants.ts:45-55)
- **Gap:** The interviewer has request kinds for propose-round, review-stale, sharpening and others, but none that explores one decision and returns per-choice pros and cons and a possibly revised recommendation. (grill-room/server/interviewer/schemas.ts:765-777)
- **Partial:** A decision row stores recommendedAnswer and recommendedChoice, so an exploration could overwrite them, but there is nowhere to record that the recommendation changed or what the exploration found. (grill-room/server/db/schema.ts:312-326)
- **Built:** Review-stale already re-asks a decision with updated choices and recommendation and gives a reason, which is a precedent for revising a card's recommendation with an explanation. (grill-room/server/interviewer/schemas.ts:153-168, grill-room/server/interviewer/prompt.ts:445-459)
- **Partial:** Only one turn may run per session at a time (409 turn-in-progress), so an explore call on one card would block or be blocked by round submission and other turns. (grill-room/server/turn.ts:67-78)

- **Commit read:** e7dc3fd4c71e0c148174b22c3f73fb67a67dda31
