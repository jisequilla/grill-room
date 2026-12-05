# 14 Record ADRs from suggestions

Status: ready-for-agent
Blocked by: 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13

Record the repo's ADRs from the suggestions Grill Room wrote for this build.

The suggestions are in `.grill-room/attention-on-the-round/adr-suggestions/`, one per decision:
- `explore-chat-kept.md`: What is kept from the conversation
- `explore-record.md`: What is kept of an exploration
- `explore-waiting.md`: What the owner can do while an exploration runs
- `high-stakes-meaning.md`: What counts as high stakes
- `level-setting.md`: Who sets a card's level

If that folder is not in your worktree, read it from the main checkout at the same path. Never write to it.

For each suggestion, write an ADR in the repo's own ADR folder, in its own convention and numbering, from the suggestion's sections. Where a suggestion has an Amends section, the new ADR amends that existing ADR: link them the way the repo does, and never delete or rewrite the old one. Set each ADR's status the way the repo marks an accepted decision once the tickets that build it have landed.

Detected convention, a hint to check against the folder: ADRs live in `docs/adr/`, named like `0002-mutation-run-as-a-workflow-step.md`; the next free number looks like `0003`. The newest ADR's sections are Context, Decision, Alternatives, Consequences, Tickets (from `docs/adr/0002-mutation-run-as-a-workflow-step.md`).

Done when every suggestion listed above has a committed ADR in the repo. Close this ticket before the working folder is deleted: the suggestions are deleted with it.