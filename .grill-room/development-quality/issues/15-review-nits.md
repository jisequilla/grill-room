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
| `actions/set-owner-technical-level.test.ts` › "L3: …" | the schema takes any text, and only the guard in `server/owner-profiles.ts` refuses "expert" | each refusal is the schema's: its message starts with `Invalid action parameters — technicalLevel:`, which the guard's does not |
| `scripts/mutate-diff.test.ts` › "rangesFromCoverage: each table row" | the covered lines are not sorted | a new row: statements on lines 11, 9 and 10, in that order, give `server/a.ts:9-11` |

### One helper instead of copies

`anAnswerChangeFixture`, `readSpec` and `expectTurnLockRefusal` are the same in `actions/accept-deferral.test.ts`, `accept-restatement.test.ts` and `accept-supersession.test.ts`. They move to `test/answer-change.ts`, with `NOW_STAMP`. The three test files import them, and no test case changes.

The helper keeps private copies of `aSession` (with the text of `accept-deferral.test.ts`) and `insertDecision`, and the test files keep their own.

`dismiss-deferral.test.ts`, `dismiss-restatement.test.ts` and `dismiss-supersession.test.ts` have the same `readSpec`, `expectTurnLockRefusal` and `NOW_STAMP`, so they import those three. Their `anAnswerChangeFixture` is different and stays.

### The pre-flight template

List 3 of `.claude/templates/delegation/preflight.md` asks for a planted bug for moved lines, without the exemption that list 4 and `ticket.md` have. The sentence "So is an acceptance line about behaviour in a new source file, or about what re-wrapped or moved lines already do, that names no planted bug." gets a second one after it: "A format-only commit is exempt." The same sentence goes into `.claude/rules/worktrees.md`, straight after "The same holds for a line about behaviour in a new source file, or about what re-wrapped or moved lines already do."

## Pattern to copy

- `e2e/depth-and-level.spec.ts` › "skip keeps the defaults and the profile", for the way to the second step, and any `page.route` that holds a request in `e2e/explore.spec.ts`.
- `test/exploration.ts`, for a shared test helper.
- The pinned sentences in `scripts/delegation-templates.test.ts`.

## Acceptance

1. The buttons: `grill-room/e2e/depth-and-level.spec.ts` › "the spinner is on the button that was clicked", with `create-session` held by a route until the buttons are checked. One case for each of the first two rows. The "Skip" case fails with the source reverted. The "Create" case passes on the old code too; planted bug: show the spinner on Skip whenever something is sent. The third row is its own case, with a refused `create-session`; planted bug: after a failed create, skip the reset of the pending state (today's `setSubmitting(false)`), so the spinner and the disabled buttons stay. The toolkit's `Spinner` has `role="status"` and the label "Loading", which changes the button's accessible name, so the test finds each button in a way that does not depend on it.
2. A1: planted bug, `"sonnet"` as the model of both exploration calls in `server/interviewer/claude-cli.ts`, which takes the model of every call except the scout's from one place, so the bug is a condition on the kind there. The test fails on the `--model` line.
3. L3: planted bug, `technicalLevel: z.string()` in the action's schema. Today's test passes with it; the new one fails on the message for "expert".
4. The sort: planted bug, remove `.sort((a, b) => a - b)` in `scripts/mutate-diff.ts`. Only the new row fails.
5. The helper: the six test files still pass, with the same test names and count as on `main`; the PR body quotes both counts. Planted bug: remove the turn lock's refusal in `accept-deferral.ts`; its turn lock refusal test fails through the shared helper.
6. The template: `scripts/delegation-templates.test.ts`, the pinned list 3 text and the pinned rule text, each with the new sentence. Each fails with its file reverted.

## Files

- `grill-room/app/components/sessions/create-session-dialog.tsx`, `grill-room/e2e/depth-and-level.spec.ts`
- `grill-room/server/interviewer/claude-cli.test.ts`, `grill-room/actions/set-owner-technical-level.test.ts`, `grill-room/scripts/mutate-diff.test.ts`
- `grill-room/actions/accept-deferral.test.ts`, `accept-restatement.test.ts`, `accept-supersession.test.ts`, the three `dismiss-….test.ts` files of the same names, `grill-room/test/answer-change.ts` (new)
- `.claude/templates/delegation/preflight.md`, `.claude/rules/worktrees.md`, `grill-room/scripts/delegation-templates.test.ts`

## Builds on

Nothing. It waits for ticket 14 only so that its new files are checked by that ticket's typecheck test.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`.

## Out of scope

- The exploration findings (gr-8png.15) and those of gr-llhk.
- Every finding the triage closed.

## Open questions

None.
