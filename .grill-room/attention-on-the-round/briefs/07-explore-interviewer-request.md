# Brief 07: Interviewer request kind for exploring one decision

You are implementing ticket 07 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/07-explore-interviewer-request.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 03 (merged before this brief was delegated)

### 07 Interviewer request kind for exploring one decision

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

## File boundaries

Files to create:

- `grill-room/server/interviewer/prompt-explore.test.ts`

Files to edit:

- `grill-room/server/interviewer/schemas.ts`
- `grill-room/server/interviewer/types.ts`
- `grill-room/server/interviewer/index.ts`
- `grill-room/server/interviewer/claude-cli.ts`
- `grill-room/server/interviewer/fake.ts`
- `grill-room/server/interviewer/recording.ts`
- `grill-room/server/interviewer/prompt.ts`
- `grill-room/server/interviewer/schemas.test.ts`
- `grill-room/server/interviewer/fake.test.ts`

Existing files it builds on:

- `grill-room/server/interviewer/schemas.ts:95-100`
- `grill-room/server/interviewer/types.ts:168-176`
- `grill-room/server/interviewer/fake.ts:254-282`
- `grill-room/server/interviewer/prompt.ts:167-204`

## Codebase facts

- `RequestKind` is `keyof typeof resultSchemas`, so adding `explore-decision` and `explore-summary` entries to that map is what creates the request kinds. `jsonSchemaFor` builds the CLI's JSON schema from the same map. (`grill-room/server/interviewer/schemas.ts:765-818`)
- `InterviewerRequest` is a closed union of the request interfaces, so the two new request types must join it. (`grill-room/server/interviewer/types.ts:509-520`)
- The `Interviewer` port declares one method per request kind, so it needs the two new methods. (`grill-room/server/interviewer/types.ts:645-674`)
- The real adapter implements every port method through one generic `turn(request, observer)`, so the new methods follow that same one-line pattern. (`grill-room/server/interviewer/claude-cli.ts:598-661`)
- The scripted fake implements every port method through the same generic `turn`. (`grill-room/server/interviewer/fake.ts:577-640`)
- `recording.ts` derives the valid request kinds from `resultSchemas` keys and validates each line against `resultSchemas[kind]`, so new kinds are accepted there once they are in the map. (`grill-room/server/interviewer/recording.ts:8-14`)
- `buildPrompt` sends special request kinds to their own builders before the shared interview preamble. This is where the explore kinds get their prompt builders. (`grill-room/server/interviewer/prompt.ts:1817-1834`)
- `offeredChoice` is a strictObject of `label` and `rationale`. An added choice can reuse it, and a strict reply shape with no remove or reword keys rejects any attempt to change existing choices. (`grill-room/server/interviewer/schemas.ts:89-100`)
- Every request carries the session `context` (including `conversationId` and the decision snapshots) and a `rejectionReason`. (`grill-room/server/interviewer/types.ts:111-176`)
- The fake's scenarios are a plain name-to-turns map. An exploration scenario becomes selectable by adding an entry. (`grill-room/server/interviewer/fake.ts:250-282`)
- index.ts re-exports the fake's named turn helpers. New exploration helpers that tests import go in this list. (`grill-room/server/interviewer/index.ts:28-47`)
- vitest's default discovery (no include globs) collects `server/interviewer/prompt-explore.test.ts`. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: The ticket changes a model prompt and the schema that checks its output, so it carries a seam test: every reply shape the prompt describes parses. (`.claude/rules/worktrees.md:29`). It requires `grill-room/server/interviewer/schemas.test.ts`.
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ before reporting. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 03: `giveUp` and the `ownerCostly`, `closeCall`, `pureTaste` and `levelReason` judgments in the decision contract, so the explore request can carry them and revisions can reuse their shape — ticket 03 adds `levelReason` to `grill-room/server/interviewer/schemas.ts` — check: `grep -q levelReason grill-room/server/interviewer/schemas.ts`

## Proved by

Test: `grill-room/server/interviewer/prompt-explore.test.ts`

```bash
cd grill-room && pnpm exec vitest --run server/interviewer/prompt-explore.test.ts server/interviewer/schemas.test.ts server/interviewer/fake.test.ts
```

## Rules

- Create and edit files only within the file boundaries above. If the ticket cannot be done inside them, stop and report instead of widening them.
- Build test fixtures in the encoding production uses for the same data: when a Codebase fact states how a value is stored or sent, match it, and never encode a value twice (such as JSON.stringify into a JSON column).
- Run git only inside your worktree. Never run git against another checkout, never commit directly on `main`, and never merge anything.
- Commit on your worktree branch as you go.

## Verify

From the repository root in your worktree, this must exit 0:

```bash
just check
```

## Delivery

When verification passes, run `gh auth status`. If the active account is not the one this repository expects, do not switch it: stop after committing and report "push pending: gh account" with your commit hash.

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Interviewer request kind for exploring one decision`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
