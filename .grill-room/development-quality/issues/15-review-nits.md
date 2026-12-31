# 15: The review nits worth fixing are fixed

Status: draft
Bead: gr-rib3.16
Route: workflow, on sonnet, one lens
Blocked by: 14 merged

## Intent

The 37 open nit beads held 356 findings. A check of each one against `main` at 2462edb left 18 worth fixing. Those about explorations are in gr-8png.15, because other open tickets change the same files. This ticket has the rest. Spec user story 39.

## Behaviour

### The setup step's buttons

In the second step of the "New session" dialog (`app/components/sessions/create-session-dialog.tsx`):

| Action, while its answer is pending | Skip button | Create button |
|---|---|---|
| Click "Skip" | spinner, text "Skip", disabled | no spinner, text "Create", disabled |
| Click "Create" | no spinner, text "Skip", disabled | spinner, text "Creating…", disabled |
| "Create" fails, so the dialog goes back to the form; go to the second step again | no spinner, enabled | no spinner, text "Create", enabled |

"Create" stands for the text of `sessions.create`. No text is added or changed.

### Tests that miss the bug they name

| Test | Bug it misses today | After |
|---|---|---|
| `server/interviewer/claude-cli.test.ts` › "A1: …" | explorations always use `sonnet`, which is the fixture's own model | the session's model is `opus`, and `--model` is `opus` |
| `actions/set-owner-technical-level.test.ts` › "L3: …" | the input schema lets the value through and the database refuses it | each refusal is the schema's: the message names `technicalLevel`, and the action's code never ran |
| `scripts/mutate-diff.test.ts` › "rangesFromCoverage: each table row" | the covered lines are not sorted | a new row: statements on lines 11, 9 and 10, in that order, give `server/a.ts:9-11` |

### One helper instead of three copies

`anAnswerChangeFixture`, `readSpec` and `expectTurnLockRefusal` are the same in `actions/accept-deferral.test.ts`, `accept-restatement.test.ts` and `accept-supersession.test.ts`. They move to `test/answer-change.ts`, with `NOW_STAMP`. The three test files import them, and no test case changes.

### The pre-flight template

List 3 of `.claude/templates/delegation/preflight.md` asks for a planted bug for moved lines, without the exemption that list 4 and `ticket.md` have. The sentence "So is an acceptance line about behaviour in a new source file, or about what re-wrapped or moved lines already do, that names no planted bug." gets a second one after it: "A format-only commit is exempt."

## Pattern to copy

- `e2e/depth-and-level.spec.ts` › "skip keeps the defaults and the profile", for the way to the second step, and any `page.route` that holds a request in `e2e/explore.spec.ts`.
- `test/exploration.ts`, for a shared test helper.
- The pinned sentences in `scripts/delegation-templates.test.ts`.

## Acceptance

1. The buttons: `grill-room/e2e/depth-and-level.spec.ts` › "the spinner is on the button that was clicked", with `create-session` held by a route until the buttons are checked. One case for each of the first two rows. The "Skip" case fails with the source reverted. The "Create" case passes on the old code too; planted bug: show the spinner on Skip whenever something is sent. The third row is its own case, with a refused `create-session`; planted bug: do not clear the action after a failure.
2. A1: planted bug, `"sonnet"` as the model of both exploration calls in `server/interviewer/claude-cli.ts`. The test fails on the `--model` line.
3. L3: planted bug, the action's input schema replaced with one that takes any value. The test fails on its own assertion.
4. The sort: planted bug, remove `.sort((a, b) => a - b)` in `scripts/mutate-diff.ts`. Only the new row fails.
5. The helper: the three test files still pass, with the same test names and count as on `main`; the PR body quotes both counts. Planted bug: remove the turn lock's refusal in `accept-deferral.ts`; its turn lock tests still fail through the shared helper.
6. The template: `scripts/delegation-templates.test.ts`, the pinned list 3 text with the new sentence. It fails with the template reverted.

## Files

- `grill-room/app/components/sessions/create-session-dialog.tsx`, `grill-room/e2e/depth-and-level.spec.ts`
- `grill-room/server/interviewer/claude-cli.test.ts`, `grill-room/actions/set-owner-technical-level.test.ts`, `grill-room/scripts/mutate-diff.test.ts`
- `grill-room/actions/accept-deferral.test.ts`, `accept-restatement.test.ts`, `accept-supersession.test.ts`, `grill-room/test/answer-change.ts` (new)
- `.claude/templates/delegation/preflight.md`, `grill-room/scripts/delegation-templates.test.ts`

## Builds on

Ticket 14, whose guide test reads the folders this ticket adds a file to. Nothing else.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`.

## Out of scope

- The exploration findings (gr-8png.15) and those of gr-llhk.
- Every finding the triage closed.

## Open questions

None.
