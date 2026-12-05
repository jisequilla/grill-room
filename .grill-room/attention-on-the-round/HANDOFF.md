# Handoff: Attention on the round card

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

## Where things are

This is the entry point for the orchestrating session that builds this feature. Everything needed to run the tickets is here or linked from here.

Paths below are relative to the repository root (`/Users/jeremiasdeisequilla/repos/personal/poc-grill-me`). The bundle lives in `.grill-room`, which git tracks.

- Spec: `docs/specs/attention-on-the-round/spec.md`
- Tickets: `.grill-room/attention-on-the-round/issues/`
- Briefs: `.grill-room/attention-on-the-round/briefs/`, one per ticket except the ADR ticket, grounded and ready to paste as a delegation prompt
- Grill Room session: `973f50f4-55cd-474c-942d-ea864df5759c`

## Verify command

```bash
just check
```

Run from the repository root: once by the subagent before it hands the ticket back, and again by you before you merge it in.

## Before delegating the first ticket

Worktree agents start from `origin/main`, so they see the bundle only once it is committed and pushed. Grill Room never commits in this repository; do it yourself, once, before delegating:

```bash
git add docs/specs/attention-on-the-round .grill-room/attention-on-the-round
git commit -m "Add the Attention on the round card handoff bundle"
git push
```

Commit and push again whenever the bundle is re-exported.

## Execution plan

- Longest chain: 9 build tickets, built one after another: 01 → 03 → 04 → 07 → 08 → 09 → 11 → 12 → 14.
- Wave widths, in build tickets: 2, 1, 2, 2, 1, 2, 2, 1, 1 (wave 1 first).
- Run at most 3 tickets at a time, even when a wave is wider. The repository sets this cap: `.claude/rules/worktrees.md:44`. Every ticket in flight draws on the same subscription's rate limit, and a rate-limited failure reads like a failed ticket; each one's reports also need your attention before it can merge.

## Waves

Tickets in one wave do not block each other and may run in parallel, each in its own worktree; start with at most 3 at a time. Start a wave only once every ticket of the previous wave is merged and verified.

- Ticket 06 waits for ticket 05: both change `grill-room/app/i18n/en-US.ts`.
- Ticket 07 waits for ticket 04: both change `grill-room/server/interviewer/fake.ts`.

### Wave 1

- **01 Storage for give-up line, attention judgments and explorations**
  - Ticket: `.grill-room/attention-on-the-round/issues/01-attention-and-exploration-storage.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/01-attention-and-exploration-storage.md`](briefs/01-attention-and-exploration-storage.md)
- **02 Fixed rules that derive the attention level**
  - Ticket: `.grill-room/attention-on-the-round/issues/02-attention-level-rules.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/02-attention-level-rules.md`](briefs/02-attention-level-rules.md)

### Wave 2

- **03 Interviewer reports the give-up line and attention judgments** (blocked by 01, 02)
  - Ticket: `.grill-room/attention-on-the-round/issues/03-round-contract-give-up-and-judgments.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/03-round-contract-give-up-and-judgments.md`](briefs/03-round-contract-give-up-and-judgments.md)

### Wave 3

- **04 Refuse a recommendation with no give-up line, with a bounded retry** (blocked by 03)
  - Ticket: `.grill-room/attention-on-the-round/issues/04-give-up-refusal-and-retry-limit.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/04-give-up-refusal-and-retry-limit.md`](briefs/04-give-up-refusal-and-retry-limit.md)
- **05 Round card shows the level, its reason, the give-up line and the lean** (blocked by 03)
  - Ticket: `.grill-room/attention-on-the-round/issues/05-round-card-level-and-give-up-display.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/05-round-card-level-and-give-up-display.md`](briefs/05-round-card-level-and-give-up-display.md)

### Wave 4

- **06 Round summary line counting cards by level** (blocked by 03)
  - Ticket: `.grill-room/attention-on-the-round/issues/06-round-summary-line.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/06-round-summary-line.md`](briefs/06-round-summary-line.md)
- **07 Interviewer request kind for exploring one decision** (blocked by 03)
  - Ticket: `.grill-room/attention-on-the-round/issues/07-explore-interviewer-request.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/07-explore-interviewer-request.md`](briefs/07-explore-interviewer-request.md)

### Wave 5

- **08 Exploration lifecycle: open, converse, done, and the submit block** (blocked by 01, 07)
  - Ticket: `.grill-room/attention-on-the-round/issues/08-exploration-lifecycle-server.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/08-exploration-lifecycle-server.md`](briefs/08-exploration-lifecycle-server.md)

### Wave 6

- **09 Apply what an exploration reply may change on the card** (blocked by 08)
  - Ticket: `.grill-room/attention-on-the-round/issues/09-exploration-effects-server.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/09-exploration-effects-server.md`](briefs/09-exploration-effects-server.md)
- **10 Explore button, side panel and the open-exploration marker** (blocked by 08)
  - Ticket: `.grill-room/attention-on-the-round/issues/10-explore-side-panel-ui.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/10-explore-side-panel-ui.md`](briefs/10-explore-side-panel-ui.md)

### Wave 7

- **11 Card shows what the exploration found and offered** (blocked by 05, 09, 10)
  - Ticket: `.grill-room/attention-on-the-round/issues/11-explore-results-on-card-ui.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/11-explore-results-on-card-ui.md`](briefs/11-explore-results-on-card-ui.md)
- **13 Final record carries the exploration summary** (blocked by 09)
  - Ticket: `.grill-room/attention-on-the-round/issues/13-exploration-in-final-record.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/13-exploration-in-final-record.md`](briefs/13-exploration-in-final-record.md)

### Wave 8

- **12 Archive an exploration when its decision is asked again** (blocked by 08, 11)
  - Ticket: `.grill-room/attention-on-the-round/issues/12-exploration-on-reasked-decision.md`
  - Brief: [`.grill-room/attention-on-the-round/briefs/12-exploration-on-reasked-decision.md`](briefs/12-exploration-on-reasked-decision.md)

### Wave 9

- **14 Record ADRs from suggestions** (blocked by 01, 02, 03, 04, 05, 06, 07, 08, 09, 10, 11, 12, 13; self-contained: delegate it from its ticket file; it has no brief)
  - Ticket: `.grill-room/attention-on-the-round/issues/14-record-adrs-from-suggestions.md`

## Recording the repo's ADRs

Grill Room wrote one suggestion per ADR-worthy decision in `.grill-room/attention-on-the-round/adr-suggestions/`. Ticket 14 records them as the repo's own ADRs, last, once every other ticket has merged.

Detected convention, a hint to check against the folder: ADRs live in `docs/adr/`, named like `0002-mutation-run-as-a-workflow-step.md`; the next free number looks like `0003`. The newest ADR's sections are Context, Decision, Alternatives, Consequences, Tickets (from `docs/adr/0002-mutation-run-as-a-workflow-step.md`).

Close ticket 14 before the working folder is deleted: the suggestions are deleted with it.

## Questions the spec and tickets leave open

The consistency check found these statements, which leave a builder to decide something the owner never decided. Before delegating a ticket a question quotes, get the owner's answer and put it in the delegation prompt; the question is also in that ticket's brief. Answer the rest before calling the feature done.

- How many times is the interviewer asked again for a missing give-up line before the card arrives marked "cost not stated"? (spec, Implementation Decisions: "After a few attempts the card is accepted without the line")
- When an exploration reply revises the recommendation without a give-up line, is the reply refused and asked again while the owner waits, or accepted with the card marked "cost not stated"? (ticket 04: "Validation of the give-up line when a round, a placement or a stale-review revision arrives.")
- Does the summary line show four counts, one per level, or two groups ("need you" and "quick"), and if two, in which group do Confirm and Your taste cards count? (ticket 06: "counts the round's cards by attention level, so the owner sees how many need them and how many are quick")
- While a card's exploration is still open, can the owner pick an answer or confirm a prepared answer on that same card, or only after pressing "Done exploring"? (spec, Implementation Decisions: "While an exploration is open, the owner can still pick answers on other cards.")
- If the summary fails when the owner presses "Done exploring", does the round stay blocked until a retry succeeds, or does the exploration end without a summary so the round can be submitted? (ticket 08: "A reply or summary that fails or times out leaves the decision and the exploration state unchanged and applies nothing partial.")
- Does reopening a finished conversation just to read it set the exploration back to open, blocking submit until "Done exploring" is pressed again, or does it only become open again when the owner sends a new message? (ticket 11: "An action reopens the full conversation in the panel.")
- On a card with no listed choices, do the alternatives the exploration names become pickable choices on the card, or do they stay as text the owner must type as their own answer? (spec, Implementation Decisions: "For a decision with no choices, the interviewer names two or three realistic answers, the recommendation among them, and gives pros and cons for each.")
- For a decision that was asked again, does the final record include the archived summary from the earlier version of the question, or only the summary of the current exploration? (ticket 13: "add to each explored decision its exploration summary")

## Delegation lifecycle

Every ticket runs in its own worktree (Agent tool, `isolation: "worktree"`) and reaches `main` only through a pull request you have reviewed and verified. Worktrees are created from `origin/main`, not from local `main`, so work merged only locally is invisible to the next worktree.

Where this lifecycle differs from the repository's own rules, the repository's rule wins: `.claude/rules/worktrees.md`.

### Before launching a ticket

- Local `main` holds nothing unpushed (`git status`, `git log origin/main..main`). Push it first if it does, so the worktree's base includes it.
- The briefs are grounded and current: **File boundaries** and **Codebase facts** are already filled in from the code. Check them against the ticket before delegating, rather than filling them by hand. Then paste the whole brief as the delegation prompt.
- Pre-flight the ticket before launching it, following the repository's own procedure at `.claude/rules/worktrees.md:43`. Launch the ticket only when that procedure clears it.

### The subagent

- Commits only on its worktree branch; runs no git command outside its worktree and never touches `main`.
- Runs `just check`; it must pass.
- Checks `gh auth status`. If the active account is not the one this repository expects, it stops before pushing and reports "push pending: gh account" with its commit hash.
- Otherwise pushes its branch (`git push -u origin HEAD`) and opens a **draft** pull request against `main` with `gh pr create --draft`. The title names the ticket; the body carries the ticket path, files changed, the exact verification output, and anything the brief left ambiguous.
- Reports the PR, then stops. It never merges, and a draft is never merged by anyone.

### You, the main session

1. Read the PR diff (`gh pr diff <n>`) against the brief's file boundaries.
2. Send the ticket to a second, fresh-context reviewer (see "Reviewing a ticket" below) and wait for its verdict comment on the pull request.
3. Once the reviewer approves and marks the pull request ready, re-run `just check` yourself in the worktree, plus any browser check the ticket calls for. A subagent's report is a claim, not evidence.
4. If it fails, run `gh pr ready --undo <n>` to put the pull request back in draft, then send the failure back to the same agent on its branch; the fix lands as a new commit on the same PR, and goes back to the reviewer.
5. Merge only a ready, approved pull request whose re-verification in step 3 has passed: `gh pr merge <n> --merge --delete-branch`. Never merge a draft.
6. `git pull` on local `main` and re-run `just check` on the merged result.
7. Close the ticket's bead with a comment naming the PR.
8. Prune merged worktrees with the repository's command: `just prune-worktrees` (`.claude/rules/worktrees.md:86`).

## Reviewing a ticket

Every ticket is reviewed by a second, fresh-context agent before it can be merged.

**The repository's review rule.** `.claude/rules/worktrees.md:75` sets how this repository reviews tickets; where it differs from this section, it wins.

**Two lenses.** These tickets get two reviewers instead of one, each with fresh context and its own lens, because the repository's review rule says so for them:

- **01 Storage for give-up line, attention judgments and explorations** (`.claude/rules/worktrees.md:81`)
- **03 Interviewer reports the give-up line and attention judgments** (`.claude/rules/worktrees.md:81`)
- **04 Refuse a recommendation with no give-up line, with a bounded retry** (`.claude/rules/worktrees.md:81`)
- **07 Interviewer request kind for exploring one decision** (`.claude/rules/worktrees.md:81`)
- **08 Exploration lifecycle: open, converse, done, and the submit block** (`.claude/rules/worktrees.md:81`)
- **09 Apply what an exploration reply may change on the card** (`.claude/rules/worktrees.md:81`)
- **12 Archive an exploration when its decision is asked again** (`.claude/rules/worktrees.md:81`)
- **13 Final record carries the exploration summary** (`.claude/rules/worktrees.md:81`)

Each of the two reviewers takes one lens:

- **Correctness lens.** Tries to break the change against the spec and the ticket: every example the ticket gives, the seams with the tickets it builds on, files changed outside its boundaries, and claims the diff does not support.
- **Tests lens.** Checks that every acceptance criterion has a test that fails with its change reverted, that every example the ticket gives is tested, and, when the change touches both a model prompt and the check that enforces it, that a seam test shows every answer the prompt describes passes the check.

For these tickets, neither reviewer runs `gh pr ready`: you mark the pull request ready once both approve, and merge only then.

**Inputs.** The reviewer gets the spec, the ticket, its delegation brief and the diff — never the builder's report.

**What to try to break.** Unmet acceptance criteria, changes outside the file boundaries, untested edge cases, seams with the tickets this one builds on, and claims the diff does not support.

**Verdict.** It posts its verdict as a pull request comment, starting "Review verdict: approved" or "Review verdict: changes requested" with each finding, then runs `gh pr ready <n>` on approval.

**Changes requested.** They go back to the builder on the same branch, and the same reviewer reviews again. After two rejected rounds, the operator decides.

The reviewer changes no code and never merges.

## What to record per ticket

When a ticket closes, record:

- the model the subagent ran on;
- whether its first attempt passed verification;
- whether it escalated to a stronger model;
- what the delegation prompt was missing, when an attempt failed.

An escalation is the most useful data point: it shows where the brief, not the model, was the weak link.

## Tracking with beads

Create one bead per ticket. Claim a bead before delegating its ticket, and close it only after you have verified and merged the change, naming the merge in the close comment. Recover state with `bd ready` and `git log`, never from memory. Ticket 14, Record ADRs from suggestions, gets a bead like every other ticket.

The repository's declared tracker commands:

- `ready`: `bd ready`
- `claim`: `bd update {id} --claim`
- `close`: `bd close {id}`

## Build records

Log each ticket's outcome in Grill Room once it closes. Run this command from the Grill Room app folder (it reaches its running dev server), once per ticket: set `<ticket-number>` to the ticket's number and fill in the other placeholders.

```bash
pnpm action set-build-record --sessionId 973f50f4-55cd-474c-942d-ea864df5759c --ticketNumber <ticket-number> --model <model> --firstAttemptPassed <true|false> --escalated <true|false> --promptMissing "<what the brief was missing>" --ticketStatus done
```

Ticket 14 records the repo's ADRs and gets no build record: it is not stored in Grill Room, so `set-build-record` refuses its number.
