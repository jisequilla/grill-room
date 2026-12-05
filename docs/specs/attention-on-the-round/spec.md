# Attention on the round card

Status: ready-for-agent

## Summary

- This spec is for a first working version: it covers the flows an owner meets on a round card, including the awkward cases, and leaves scale and operations to the builder.
- It changes the round cards in Grill Room, where the owner answers the interviewer's questions. There is no payment or money model involved.
- Every recommendation gets its own line saying what it gives up, or that it gives up nothing because it beats every alternative.
- Every card shows one of four attention levels (Quick look, Confirm, Think it through, Your taste) with an always-visible one-line reason, and the round shows a summary line of how many cards need the owner.
- On a taste card the recommendation is shown as a lean, not advice, though one tap still accepts it.
- The owner can press Explore on any unanswered card to debate that question with the interviewer in a side panel, without answering the card.
- An exploration can add a choice and can change the recommendation and the level; the card says so each time, and the owner still answers on the card.
- One exploration is open at a time, it ends only when the owner presses "Done exploring", and the round cannot be submitted until then.
- A summary of each exploration stays on the card and goes into the final record; the full conversation is stored and can be reopened.
- Out of scope: prototypes and diagrams, agreed terms, multi-select choices, and accepting all Quick look cards in one action.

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

## User Stories

**The give-up line**

1. As an owner, I want every recommendation to show what it gives up on its own labelled line, so that I can find the cost of the advice in the same place on every card.
2. As an owner, I want a recommendation that beats every alternative to say so plainly, so that the interviewer does not invent a weakness to fill the line.
3. As an owner, I want the app to refuse a recommendation that names no cost and ask the interviewer again, so that the rule is not skipped on the cards where the cost is inconvenient to state.
4. As an owner, I want the round to still arrive when the interviewer fails several times to name a cost on one card, so that I do not lose a whole round over one line.
5. As an owner, I want such a card clearly marked "cost not stated", so that I know the gap is there and can weigh the recommendation accordingly.
6. As an owner, I want the give-up line on easy cards too, so that the rule means the same thing everywhere.

**Attention levels**

7. As an owner, I want every card to show an attention level, so that I can see at once how much thought it deserves.
8. As an owner, I want the level names to be instructions (Quick look, Confirm, Think it through, Your taste), so that each one tells me what to do.
9. As an owner, I want a low-stakes card marked Quick look, so that I can glance and accept.
10. As an owner, I want a high-stakes card with a clear answer marked Confirm, so that I read the reasoning before confirming.
11. As an owner, I want a high-stakes close call marked Think it through, so that I know where my time should go.
12. As an owner, I want a pure-taste card marked Your taste, so that I know the interviewer has no real basis for its pick.
13. As an owner, I want a one-line reason always visible next to the level, so that I know whether stakes or closeness drove it without having to ask.
14. As an owner, I want a low-stakes close call to stay Quick look with a reason saying it was close but cheap to change, so that I am told the truth without a fifth level to learn.
15. As an owner, I want high stakes to include decisions that are costly for me if wrong (money, users, trust), so that a price or a promise to users is not shown as a quick look just because it is easy to rebuild.
16. As an owner, I want decisions that are costly to reverse to count as high stakes too, so that both kinds of cost reach my attention.
17. As an owner, I want the same inputs to always give the same level, so that I can learn to trust what a level means.
18. As an owner, I want a high-stakes card never to be shown as Quick look, so that the level cannot hide a decision that matters.
19. As an owner, I want a taste question that is also expensive to get wrong to stay Your taste with a reason saying it is costly to change, so that I do not rubber-stamp the interviewer's taste on something that matters.
20. As an owner, I want the recommendation on a Your taste card shown as a lean in both wording and look, so that I do not mistake taste for advice.
21. As an owner, I want to still accept a lean in one tap, so that a taste card I have no opinion on does not slow me down.
22. As an owner, I want a summary line on the round saying how many cards need me and how many are quick, so that I know how much real work the round holds before I start.
23. As an owner, I want the cards to keep the order the interviewer chose, so that questions placed deliberately are not reshuffled by level.
24. As an owner, I want to accept each Quick look card on its own, so that a wrongly levelled card still gets a glance.
25. As an owner, I want decisions I add myself to get a level like any other card, so that every card in the round reads the same way.
26. As an owner, I want cards created before this change to show no level, so that nothing is invented about them.
27. As an owner, I want a round that mixes cards with and without a level to still read cleanly, so that a session already under way is not disturbed.
28. As a builder reading the record, I want the existing costly-to-reverse mark to keep its current job, so that the written record of consequences does not change because attention levels were added.

**Opening an exploration**

29. As an owner, I want an Explore button on every unanswered card, so that I decide what deserves a deeper look, whatever its level.
30. As an owner, I want Explore to open a side panel beside the round, so that I can debate one question while still seeing my cards.
31. As an owner, I want the interviewer to open with pros and cons for each choice, so that I get the full comparison without having to think of a question.
32. As an owner, I want those pros and cons to be honest about the recommended choice too, so that I see the downsides of the advice I was given.
33. As an owner, I want to ask questions freely in the panel, so that my specific doubt gets addressed.
34. As an owner, I want exploring a card with no listed choices to weigh the recommendation against the main alternatives the interviewer finds, so that I get a deeper look where the card gives the least structure.
35. As an owner, I want to be able to explore a Quick look card, so that a card levelled too low is not locked out.

**During an exploration**

36. As an owner, I want the debate to stay on this card's question, so that the conversation keeps its focus.
37. As an owner, I want anything I raise that belongs elsewhere to be offered as a decision I can add to the tree, so that a real issue is not lost in a side remark.
38. As an owner, I want the interviewer to be able to add a choice it found during the debate, so that a better option becomes pickable in one tap.
39. As an owner, I want an added choice marked as new, so that I know I have not weighed it before.
40. As an owner, I want the existing choices never removed or reworded by an exploration, so that the card I was thinking about stays the same card.
41. As an owner, I want the interviewer to change its recommendation when the debate changes its mind, so that the card shows its best current view.
42. As an owner, I want the card to say that the recommendation changed, so that I do not accept something different from what I first read.
43. As an owner, I want the card's level to change when the debate shows the call is closer or clearer than first thought, so that the level never contradicts the card's own findings.
44. As an owner, I want the card to say that the level changed, so that a shift in the round's summary does not surprise me.
45. As an owner, I want to keep marking other cards as answered while an exploration is open, so that I am not frozen out of the rest of the round.
46. As an owner, I want only one exploration open at a time, so that my focus stays on a single question.
47. As an owner, I want to be told to finish the open exploration when I try to explore a second card, so that I understand why Explore is not available there.
48. As an owner, I want the interviewer to tell me when the debate shows the question itself is wrong, so that I can push back.
49. As an owner, I want push-back offered as a prepared answer I confirm on the card, so that the panel hands over to push-back without doing it for me.
50. As an owner, I want push-back to remain available on the card without opening the panel, so that rejecting a question still takes one action.

**Ending an exploration and answering**

51. As an owner, I want an explicit "Done exploring" button, so that I state clearly when the debate is over.
52. As an owner, I want the card to stay unanswered after exploring, so that exploring is never taken as an answer.
53. As an owner, I want the interviewer to offer the debate's conclusion as a prepared answer, so that I do not retype what I just worked out.
54. As an owner, I want to confirm that prepared answer on the card myself, so that a remark made mid-debate never settles a decision.
55. As an owner, I want to answer in any of the usual ways after exploring, so that the prepared answer is an offer and not a constraint.
56. As an owner, I want a card to show "Exploration open" with Continue and Done exploring when I close the panel without finishing, so that nothing is ended behind my back.
57. As an owner, I want the submit button to name the card that is holding the round, so that the round is never blocked for a reason I cannot see.
58. As an owner, I want the round's submit to wait until the exploration is done, so that I never submit with a debate half-finished.
59. As an owner, I want an answer I had already picked to be cleared when the exploration changes the recommendation, so that "accept the recommendation" always refers to the one I actually read.
60. As an owner, I want an answer I had already picked to stay when the recommendation did not change, so that I do not repeat myself for nothing.

**What is kept**

61. As an owner, I want a summary of the exploration's findings on the card, so that I can answer from one short current view.
62. As an owner, I want the summary to cover pros and cons per choice and why the recommendation changed if it did, so that the conclusion stands on its own.
63. As an owner, I want to reopen the full conversation from the card, so that a point the summary left out is not lost.
64. As a builder reading the final record, I want the exploration summary included with the decision, so that I see what was weighed on the hardest decisions.
65. As a builder reading the final record, I want the summary and not the whole conversation, so that the record stays readable.
66. As an owner, I want exploring again to continue the same conversation, so that the interviewer remembers what we already debated.
67. As an owner, I want the summary rewritten to cover the whole conversation when I explore again, so that the card never shows two views that contradict each other.
68. As an owner, I want to explore a card as many times as I need before answering, so that a doubt left unaddressed gets a second try.

**Failures and interruptions**

69. As an owner, I want a clear message and a retry when a reply fails or takes too long, so that I am not left guessing.
70. As an owner, I want the card unchanged when an exploration fails, so that a failure never alters or blocks my decision.
71. As an owner, I want to simply answer the card after a failure, so that a broken exploration does not stop the round.
72. As an owner, I want to find the conversation so far when I come back after closing the app, losing connection or reloading, so that my debate survives like my answers do.
73. As an owner, I want to ask again for a reply that was cut off, so that an interruption costs me one message and not the whole debate.
74. As an owner, I want the round ready to continue when I come back, so that an exploration nobody is looking at does not leave it stuck.

**A card that is asked again**

75. As an owner, I want the old exploration kept as readable history when a card is asked again because something upstream changed, so that my earlier work is not thrown away.
76. As an owner, I want a new exploration on a re-asked card to start fresh, so that it is about the question as it stands now.
77. As an owner, I want the old exploration clearly marked as belonging to the earlier version of the question, so that arguments about changed choices do not mislead me.

## Implementation Decisions

**The give-up line**

- The recommendation gains a separate piece of content beside its reasoning: what it gives up, or an explicit statement that it gives up nothing because it beats every alternative. The interviewer's output contract carries it for every proposed decision, every placement of an owner-added decision, and every revised recommendation.
- The interviewer's instructions gain the rule: name what the recommendation gives up, or say plainly that it dominates; never invent a weakness.
- The app validates the line when a round arrives. A recommendation without it is rejected and the interviewer is asked again, in the same way other rule-breaking proposals are rejected today.
- The retry is bounded. After a few attempts the card is accepted without the line and shown with a visible "cost not stated" marker. The round does not fail for this reason. This limit narrows the "refuse and ask again" rule; a builder must implement both together.
- The card renders the line as its own labelled row under the recommendation's reasoning, on every unanswered card that has a recommendation. Once the card is answered, its recommendation collapses to one line and the row and the "cost not stated" marker are no longer shown.

**Attention levels**

- Per decision, the interviewer reports three judgments: whether the decision is costly for the owner if wrong (money, users, trust), whether the call is close, and whether the question is pure taste. It also writes the one-line reason. It does not pick the level.
- The existing costly-to-reverse mark is unchanged and keeps driving the written record of consequences. Owner-cost is a second, separate judgment stored beside it.
- A decision is high stakes when it is costly to reverse or costly for the owner if wrong.
- The app derives the level by fixed rules, in this order:
  1. Pure taste: Your taste, whatever the stakes.
  2. High stakes and a close call: Think it through.
  3. High stakes and a clear answer: Confirm.
  4. Otherwise: Quick look.
- The reason line must say whether stakes or closeness drove the level. It must say "close, but cheap to change" on a low-stakes close call, and that the decision is costly to change on a high-stakes taste card.
- Stored per decision: the owner-cost judgment, the closeness judgment, the pure-taste judgment and the reason. The level is always computed from them, so changing what a level means is a change to the rules and not to each card.
- Decisions with none of these stored (created before this change) show no level and no reason, and are not counted in the round's summary line. No backfill.
- Decisions the owner adds are judged and levelled when the interviewer places them in the tree.
- The card header shows the level and, always visible beside it, the reason.
- On a Your taste card the recommendation is presented as a lean, in wording and in look. Accepting it in one tap still works and is recorded as accepting the recommendation.
- The round shows a summary line counting cards by level. Cards are not reordered. A high-stakes taste card counts as Your taste, so the summary undercounts high-stakes cards; this was accepted.
- There is no bulk-accept action for Quick look cards.

**Exploring: the conversation**

- A new kind of interviewer request serves one decision's exploration. It is conversational: the first request produces the opening comparison, and each owner message produces a reply.
- The opening comparison gives pros and cons for each choice, the recommended one included. For a decision with no choices, the interviewer names two or three realistic answers, the recommendation among them, and gives pros and cons for each.
- Exploring is a state of the decision, not an answer kind. The set of answer kinds does not change, and an exploration never settles a decision.
- A decision's exploration is one of: never explored, open, or done. It becomes open when the owner presses Explore and done only when the owner presses "Done exploring". Closing the panel does not change the state.
- At most one exploration is open per session. While one is open, Explore on other cards is unavailable and says to finish the open one first.
- Each exchange runs under the existing rule that the interviewer does one job at a time in a session. While an exploration is open, the owner can still pick answers on other cards. Submitting the round is refused until the exploration is done, and the submit control names the card holding it.
- A card with an open exploration and a closed panel shows an "Exploration open" marker with Continue and Done exploring.
- Explore is offered on every unanswered card, at every level, with or without choices.

**Exploring: what it may change**

- Each interviewer reply may carry, beside its text: a new choice to add; a revised recommendation with its reasoning, its give-up line and why it changed; revised stakes, closeness or taste judgments with a new reason; a prepared answer for the owner to confirm; a suggestion to push back; and a decision offered for the owner to add to the tree.
- Choices are append-only during an exploration. Existing choices are never removed or reworded, so their positions stay stable. An added choice is flagged as added by the exploration and shown as new.
- A revised recommendation replaces the current one on the card. The card shows that it changed and why. The earlier recommendation is retained so the change can be explained in the record.
- Revised judgments are run through the same fixed rules. When the resulting level differs, the card shows that the level changed, and the round's summary line updates.
- If the owner had already picked an answer on the card and the recommendation is revised, the picked answer is cleared.
- A prepared answer is placed on the card as a draft the owner confirms there. Confirming it is an ordinary answer. Nothing said in the conversation answers the card.
- A push-back suggestion is likewise a draft push-back the owner confirms on the card. Push-back stays an answer kind and stays directly available on the card.
- The interviewer keeps the conversation on the card's question. Anything about another card, a settled decision or uncovered ground is offered as a decision to add through the existing owner-added-decision path; the panel does not resolve it.

**Exploring: what is stored**

- Every message is saved as it is sent or received, not only at the end.
- On "Done exploring", the interviewer writes a summary: pros and cons per choice and, if the recommendation changed, why. The summary is stored on the decision, shown on the card and included in the final record. The full conversation is not in the record but stays stored and can be reopened from the card.
- Exploring again after "Done exploring" reopens the same conversation with its history. On the next "Done exploring" the summary is rewritten to cover the whole conversation and replaces the previous one.
- When a decision is asked again because it went out of date, its exploration is archived: summary and conversation remain readable, marked as belonging to the earlier version of the question. A new exploration on the re-asked card starts a new conversation that does not carry the old arguments.
- Every feature that copies, re-asks or exports a decision must carry or deliberately handle the summary, the conversation and the recommendation's history.

**Failures and interruptions**

- When a reply fails or times out, the card is unchanged, no partial change is applied, and the panel shows a plain message with a retry. The owner may also answer the card as it stands.
- After a reload, a lost connection or a closed app, the owner finds the conversation as saved. A reply that was cut off can be requested again. A request that was abandoned mid-flight must not keep the session's one-job-at-a-time lock held. An exploration that was open is still open, with its marker on the card.

## Testing Decisions

A good test here checks what the owner or the record's reader can observe: what a card shows, what the round allows, what the record contains. It does not check how the level rules are coded, how messages are stored or how the interviewer is prompted. The interviewer is replaced by scripted outputs, so each test is deterministic.

- **Level rules.** Every combination of costly to reverse, costly for the owner, close call and pure taste gives the expected level. A high-stakes decision is never Quick look, pure taste always wins, and a decision with no judgments gives no level.
- **Give-up validation.** A recommendation with the line is accepted, as is an explicit "gives up nothing". One without it is rejected and re-requested. After the retry limit the card arrives marked "cost not stated" and the rest of the round is intact.
- **Round card display.** The card shows the level and its reason, the give-up line, lean styling on a Your taste card with one-tap accept still working, the "cost not stated" marker, and no level on an old card. The summary line counts by level and leaves old cards out.
- **Exploration lifecycle.** Explore opens with a comparison. Closing the panel leaves the exploration open with its marker. Submit is refused and names the card. A second Explore is refused while one is open. Answers on other cards remain possible. "Done exploring" produces the summary and unblocks submit.
- **Exploration effects.** An added choice appears as new and existing choices are unchanged. A revised recommendation is flagged and clears a picked answer; an unrevised one leaves it. Revised judgments change the level and the summary line. A prepared answer and a push-back suggestion appear as drafts and settle nothing until confirmed.
- **Persistence and failure.** A failed reply leaves the card unchanged and offers a retry. After a simulated reload the conversation is intact and the exploration is still open. An abandoned request does not leave the session locked.
- **Re-exploring and re-asking.** Exploring again continues the same conversation and replaces the summary. A re-asked decision keeps its old exploration as marked history and starts a new conversation.
- **Final record.** An explored decision carries its summary and the note that the recommendation changed, and not the full conversation.

Prior art to follow: the existing tests for rejecting an interviewer proposal that breaks a rule, for re-asking an out-of-date decision with a revised recommendation and a reason, and for refusing a second interviewer job while one is running in a session.

## Out of Scope

- Drawing prototypes or diagrams on a card: a separate session.
- Agreed terms in the bundle: a separate session.
- Multi-select choices.
- Accepting all Quick look cards in one action.
- A fifth level for low-stakes close calls.
- Reordering cards by level.
- Assigning levels to cards created before this change.
- Several explorations open at once, or submitting a round while one is open.
- Removing or rewording existing choices during an exploration.
- Answering a card from inside the conversation.
- Resolving other cards or settled decisions inside one card's exploration.
- Moving push-back into the panel.
- Hosting, monitoring, backups and other operations: the builder's call.

## Further Notes

- The three ideas are adapted from Jason Ku's grill-with-ui (MIT licensed), from its importance-and-ratings design. They are adapted, not copied: the level names are Grill Room's own, the close low-stakes case is carried by the reason line, and stakes also include cost to the owner.
- Accepted trade-offs:
  - Every card grows by two lines, the give-up line and the level reason.
  - A low-stakes close call does not stand out in the round.
  - The round summary undercounts high-stakes taste cards.
  - The final record relies on the interviewer's summary being faithful.
  - A fresh exploration on a re-asked card does not carry the earlier arguments.
- The interview did not fix the following, and the builder decides them:
  - How many attempts "a few" is before a card arrives marked "cost not stated".
  - The exact wording of the round's summary line.
  - The exact wording and look of a lean.
  - Whether closeness is recorded as a simple close-or-clear judgment or something finer. The level rules need only close or clear.
- "Done exploring" always rewrites the summary, so an owner who wants to explore another card must finish the first. This was chosen deliberately to keep focus on a single question.

This spec was grilled as a first working version: scale and operations were left to the builder.
