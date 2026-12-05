# Brief 08: Exploration lifecycle: open, converse, done, and the submit block

You are implementing ticket 08 of "Attention on the round card". You work only inside the git worktree you were started in.

## Step 0: confirm your base

Your worktree was created from `origin/main`. Before anything else, confirm that the existing files this ticket builds on, named under File boundaries, are present. If any is missing, stop and report; do not recreate them.

The bundle is committed in this repository, so your worktree has it. Read the spec at `docs/specs/attention-on-the-round/spec.md` and your ticket at `.grill-room/attention-on-the-round/issues/08-exploration-lifecycle-server.md`, relative to the repository root in your worktree.

## The ticket

Blocked by: 01, 07 (merged before this brief was delegated)

### 08 Exploration lifecycle: open, converse, done, and the submit block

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

## Open questions on this ticket

The consistency check found that this ticket leaves these questions to the owner. Do not choose an answer yourself: if your prompt does not give you the owner's answer to one, stop and report the question instead of building around it.

- If the summary fails when the owner presses "Done exploring", does the round stay blocked until a retry succeeds, or does the exploration end without a summary so the round can be submitted? ("A reply or summary that fails or times out leaves the decision and the exploration state unchanged and applies nothing partial.")

## File boundaries

Files to create:

- `grill-room/server/exploration.ts`
- `grill-room/server/exploration.test.ts`
- `grill-room/actions/start-exploration.ts`
- `grill-room/actions/start-exploration.test.ts`
- `grill-room/actions/send-exploration-message.ts`
- `grill-room/actions/send-exploration-message.test.ts`
- `grill-room/actions/retry-exploration-reply.ts`
- `grill-room/actions/retry-exploration-reply.test.ts`
- `grill-room/actions/finish-exploration.ts`
- `grill-room/actions/finish-exploration.test.ts`
- `grill-room/actions/get-exploration.ts`
- `grill-room/actions/get-exploration.test.ts`

Files to edit:

- `grill-room/actions/submit-round.ts`
- `grill-room/actions/submit-round.test.ts`
- `grill-room/actions/get-current-round.ts`
- `grill-room/server/turn.ts`

Existing files it builds on:

- `grill-room/server/turn.ts:72-78`
- `grill-room/server/turn.ts:100-186`
- `grill-room/actions/save-draft-answer.ts:25-87`
- `grill-room/actions/get-current-round.ts:13-20`

## Codebase facts

- `runTurn` sets the session's `turnStatus` to `working` with `turnStartedAt` at the start, sets `failed` on a throw, and on success sets `idle` and writes the returned value into `sessions.conversationId`. An exploration run through it overwrites the interview's conversation unless its `take` returns the session's existing id or the exploration keeps its own. (`grill-room/server/turn.ts:100-186`)
- `failIfTurnInProgress` refuses with `turn-in-progress` (409) only while `turnStatus` is `working`. A process that dies mid-`take` leaves that status written, so releasing an abandoned lock needs this ticket to compare `turnStartedAt` or another stamp. (`grill-room/server/turn.ts:61-78`)
- submit-round refuses a round with unanswered cards (`round_incomplete`, 409, naming the titles), then refuses while a turn is working. The open-exploration refusal naming the card belongs beside these. (`grill-room/actions/submit-round.ts:34-73`)
- save-draft-answer writes `draft_answer` and `draft_answer_kind` on the card's `gr_round_decisions` row with no turn-status check, so drafts on other cards keep saving while an exploration is open. (`grill-room/actions/save-draft-answer.ts:25-87`)
- get-current-round returns the session's turn status and error plus each card as a decision view with `sortOrder` and `draft`. `explorationState`, `explorationSummary` and `openExplorationDecision` join this payload. (`grill-room/actions/get-current-round.ts:31-107`)
- An attempt's outcome is one of a closed list of kinds (`tree-rule-refusal`, `schema-invalid`, `resume-fallback`, `rate-limit`, `error`, `success`), shared by every turn kind. (`grill-room/shared/session-constants.ts:133-152`)
- The submit-round tests script the interviewer with `scriptInterviewer` and use the test database harness. (`grill-room/actions/submit-round.test.ts:1-15`)
- vitest's default discovery (no include globs) collects `server/exploration.test.ts` and the new `actions/*.test.ts` files. (`grill-room/vitest.config.ts:32-53`)
- Repository rule: The builder runs pnpm test, pnpm typecheck and pnpm lint from grill-room/ before reporting. (`.claude/rules/worktrees.md:55`).

## Builds on

- Ticket 01: The `decision_explorations` and `exploration_messages` tables (SQL names `gr_`-prefixed) and the exploration state names — ticket 01 adds `decision_explorations` to `grill-room/server/db/migrations.ts` — check: `grep -q decision_explorations grill-room/server/db/migrations.ts`
- Ticket 07: The `explore-decision` and `explore-summary` request kinds, their port methods and the scripted fake outputs — ticket 07 adds `explore-decision` to `grill-room/server/interviewer/schemas.ts` — check: `grep -q '"explore-decision"' grill-room/server/interviewer/schemas.ts`

## Proved by

Test: `grill-room/server/exploration.test.ts`

```bash
cd grill-room && pnpm exec vitest --run server/exploration.test.ts actions/submit-round.test.ts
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

Otherwise run `git push -u origin HEAD`, then `gh pr create --draft` against `main`, titled `<bead id>: Exploration lifecycle: open, converse, done, and the submit block`, with a body giving the ticket path, the files changed, the exact verification output, and anything this brief left ambiguous. Never merge, and never mark it ready — the reviewer does that once it approves.

## Report, then stop

Report:

- worktree path and branch;
- the PR URL, or "push pending: gh account" with your commit hash;
- commits and files changed;
- the exact output of `just check`;
- anything ambiguous, and anything this brief was missing.

A separate reviewer reviews the work before any merge.

Then stop. Do no further work of any kind.
