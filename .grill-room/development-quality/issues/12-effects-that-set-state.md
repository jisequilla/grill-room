# 12: Eleven effects stop setting state immediately, and the screens behave the same

Status: draft
Bead: gr-rib3.13
Route: workflow, on opus, two lenses
Blocked by: 11 merged

## Intent

Eleven effects set state as soon as they run, so React draws the screen twice: once with the old values and once with the new ones. `react/set-state-in-effect` reports them. The approved spec keeps them apart from the other lint fixes because they are interface code (user story 10). Most of the ten components have no browser test for this behaviour, so the tests come first.

## Behaviour

What the user sees after each action stays as it is today. Only the extra drawing goes away.

| Component | Kept behaviour |
|---|---|
| `add-decision-dialog.tsx` | Type a title and a body, cancel, open again: both are empty |
| `set-aside-dialog.tsx` | Pick a target, type a note, cancel, open again: nothing is picked and the note is empty |
| `docs-folder-chip.tsx` | Save a folder that does not exist, so that the error shows. Cancel, open again: the saved folder is shown and the error is gone |
| `docs-folder-chip.tsx` | The dialog is open and shows an error, and the session's docs folder changes from outside: the field shows the new folder and the error is gone |
| `apply-batch-dialog.tsx` | Preview valid text, cancel, open again: no text and no preview |
| `apply-batch-dialog.tsx` | Preview text that does not parse, so that the error shows. Cancel, open again: no text and no error |
| `apply-batch-dialog.tsx` | Apply, close while it runs, open again after it ends: the summary is shown. Close and open once more: the empty form is shown |
| `project-form-dialog.tsx` | On `/projects`, edit a project's name, cancel, open again: the saved name is shown. Open "New project" after that: every field is empty or has its default |
| `project-form-dialog.tsx` | On `/projects`, open Edit on a project, cancel, open "New project", type the folder of a repository whose `justfile` has a `verify` recipe, leave the field: the verify command becomes `just verify` |
| `project-form-dialog.tsx` | Open "New project", cancel, open Edit on a project of that same repository saved with another verify command, focus the folder field and leave it: the saved command stays |
| `project-form-dialog.tsx` | On the project's page, with the dialog open, `update-project` changes the name from outside: the field shows the new name once the page has read it, and the field that had the focus keeps it |
| `build-record-form.tsx` | The stored record changes from outside while the form is open: every field shows the new values, and the panel stays open |
| `build-record-form.tsx` | Save with the keyboard: the focus stays on the save button. Read the screen today first; if the focus is already lost today, this row is dropped and the PR body says so |
| `consistency-section.tsx` | "Answer" on card A: only A is checked. Check B too, cancel, press "Answer" on card C: only C is checked |
| `Layout.tsx`, narrow screen | Go from page A to page B by a link in the app, open the menu, press the browser's back button: page A shows and the menu is closed. Two `page.goto` calls would reload the page and prove nothing |
| `Layout.tsx`, wide screen | Collapse the sidebar and reload: it is collapsed. Expand it and reload: it is expanded. The value is kept under `grill-room.sidebar.collapsed`, as `1` or `0` |
| `round-nudge.tsx`, `review-digest.tsx` | Dismiss the notice and reload: it never appears, not even for one frame. In another session it still appears. For the digest, the other session's review finished before the dismissed one, because a digest shows only what is newer than its dismissal |
| `round-nudge.tsx`, `review-digest.tsx` | Dismiss the notice in session A, open session B by its link in the sidebar, then go back to A the same way: A's notice stays hidden, and B's shows |
| `Layout.tsx`, `round-nudge.tsx`, `review-digest.tsx` when the browser refuses storage | The screen works with its defaults, and nothing is thrown. The sidebar still collapses, and a dismissed notice goes away. How long that lasts is not specified |

`grill-room/.oxlintrc.json` loses its `"react/set-state-in-effect": "off"` line, so the rule runs. No file disables it. The exception that ticket 11 put on `build-record-form.tsx` goes away with its effect.

## Pattern to copy

- For state that follows a prop or `open`: keep the previous value in state and adjust during rendering, as React's page "You Might Not Need an Effect" shows under "Adjusting some state when a prop changes". It draws nothing twice, remounts nothing and keeps the focus.
- `project-form-dialog.tsx` also resets refs, which must not be written during rendering. Its state is adjusted during rendering like the others, when `open` or the `project` object changes. Its effect stays, resets only the refs, and becomes a `useLayoutEffect`, so that a detection that ends in between cannot use the old ones. The form is not mounted again, so the focus stays.
- `consistency-section.tsx`: set the checked cards where the dialog is opened, and remove the effect.
- For browser storage: read it in the initial value of the state, `useState(() => read…())`, with the `try`/`catch` that is there today. All of this renders in the browser only (`ClientOnly` in the framework's `AppProviders`), so there is no server version to agree with. The `ready` flags go away, and so do the two comments that explain them. The two notices read again when `sessionId` changes, with the first pattern.
- `e2e/sidebar.spec.ts`, for a test that creates its own session and is safe on the shared server.

## Acceptance

Every browser test below is written first, and passes on the code before the change, too. So none of them can prove a line by reverting the change: each names a planted bug instead. The PR body quotes both runs.

1. The dialog rows: `grill-room/e2e/dialog-resets.spec.ts`, one test per row. Planted bug for each cancel row: remove that dialog's reset. For the row about a changed docs folder: reset only when the dialog opens. For the batch summary row: also clear the result when the dialog opens. For the project's cancel row: fill the form only when the project object changes, not when the dialog opens. For the two rows about the verify command, in order: do not reset the refs; always reset them to false. Both tests wait for the `suggest-project-defaults` answer before they check the command. For the row about a changed project, one at a time: start again only when the project's id changes; mount the form again when the project changes.
2. The two build-record rows: `grill-room/e2e/build-record.spec.ts`. The outside change is made through the `set-build-record` action. Planted bugs: remove the re-sync; remount the whole form when the record changes.
3. The consistency row: added to `grill-room/e2e/consistency-cards.spec.ts`. Planted bug: keep the earlier checked cards.
4. The two `Layout.tsx` rows: added to `grill-room/e2e/sidebar.spec.ts`. Planted bugs: do not close the menu on a page change; do not read the stored value.
5. The notices: `grill-room/e2e/dismissed-notices.spec.ts`. An observer added before the page loads records whether the notice was ever in the page. The round notice needs ten submitted rounds of one card, so its test answers `list-rounds` and `get-session` with `page.route`. The notice shows only above an open round, so both of its sessions have one. The digest's test uses real sessions, as `e2e/reopen-stale-review.spec.ts` does. Planted bugs, for each notice: start as not dismissed and read the storage 2 seconds later; use one storage key for all sessions; do not read again when the session changes. Before it reads what the observer recorded, the round notice's test waits for the round card and for the `list-rounds` answer, and the digest's test for the tree.
6. The storage row: `grill-room/e2e/refused-storage.spec.ts`, with `localStorage.getItem` and `setItem` throwing for keys that start with `grill-room`, and only for those: when every key throws, the framework's theme script replaces `localStorage` with its own copy in memory. It collapses the sidebar, and dismisses the round notice and the digest, set up as in line 5. Each one shows, reacts and raises no page error. Planted bugs, one at a time, in each of the three components: remove the `catch` around the read; remove the one around the write.
7. The rule runs, and nothing disables it: `grill-room/scripts/lint-config.test.ts` › "the configuration"; "what lint reports", with the row "An effect that sets state at once" now failing `pnpm lint`; and "no file turns off set-state-in-effect", which searches the tracked files. Planted bug for the last: an exception with a reason in one file. `pnpm lint` exits 0.

## Files

- The ten components in the first column, under `grill-room/app/components/`
- `grill-room/e2e/dialog-resets.spec.ts`, `build-record.spec.ts`, `dismissed-notices.spec.ts`, `refused-storage.spec.ts` (new), `consistency-cards.spec.ts`, `sidebar.spec.ts`
- `grill-room/.oxlintrc.json`, `grill-room/scripts/lint-config.test.ts`, `grill-room/DEVELOPING.md`

## Builds on

Ticket 11's configuration and its "what lint reports" test.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`.

## Out of scope

- The effects in `create-session-dialog.tsx`: the rule does not report them.
- Any visible change to these screens.

## Merge danger

Two-way door.

## Open questions

None.
