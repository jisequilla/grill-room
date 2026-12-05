# 07 Interviewer request kind for exploring one decision

Status: ready-for-agent
Blocked by: 03
Implements: user stories 31-34, 36
Implements decisions: `explore-request`, `explore-chat-opening`, `explore-open-cards`, `explore-chat-scope`, `explore-changes-choices`, `explore-chat-answering`, `explore-vs-push-back`

## What to build

The interviewer port for exploration: contract, prompt and fake. No storage and no actions in this ticket.

**Request kinds**, added to `grill-room/server/interviewer/schemas.ts`, `types.ts`, `index.ts` and handled in `claude-cli.ts`, `fake.ts` and `recording.ts`:

- `explore-decision`. Input: the decision as it stands (question, choices, recommendation, give-up line, judgments), the tree context and the conversation so far. With an empty conversation it returns the opening comparison; otherwise it replies to the owner's last message.
- `explore-summary`. Input: the decision and the whole conversation. Output: pros and cons per choice and, when the recommendation changed, why.

**Reply shape.** Text, plus any of these optional parts:

- a new choice to add (label and rationale);
- a revised recommendation with its reasoning, its give-up line and why it changed;
- revised owner-cost, closeness or taste judgments with a new reason;
- a prepared answer for the owner to confirm;
- a suggestion to push back, with the reason;
- a decision offered for the owner to add to the tree.

The shape has no way to remove or reword an existing choice.

**Prompt rules** in `grill-room/server/interviewer/prompt.ts`:

- The opening comparison gives pros and cons for every choice, honest about the recommended one.
- For a decision with no choices, name two or three realistic answers, the recommendation among them, and give pros and cons for each.
- Stay on this card's question. Anything about another card, a settled decision or uncovered ground is offered as a decision to add, not resolved.
- Never treat the conversation as the owner's answer.

**Fake.** Scripted exploration outputs covering the opening, a plain reply, each optional part and the summary, selectable like the existing scenarios.

## How it will be judged

- Schema tests: each reply part parses; a reply trying to remove or reword a choice is rejected.
- Prompt tests assert the rules above, and the two-or-three-alternatives rule when the decision has no choices.
- Fake tests return the scripted outputs for both request kinds.
- Existing request kinds and the full suite stay green.