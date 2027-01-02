# 17: A late folder lookup no longer changes what the project form shows

Status: ready
Bead: gr-qgn9 (also closes gr-qr5u)
Route: workflow, on sonnet, one lens
Blocked by: nothing

## Intent

Leaving a folder field of the project form asks the server what it finds there (`detect()` in `project-form-dialog.tsx`). When the answer comes late it does two wrong things. It clears the error that a refused save just showed (gr-qgn9), which also makes `e2e/project-settings.spec.ts` fail in CI now and then (run 52973612621). And an answer asked for by a cancelled edit fills the New project form (gr-qr5u).

## Terms

- **Save error:** an error that a refused `register-project` or `update-project` set.
- **Lookup error:** an error that a failed `suggest-project-defaults` set.

## Behaviour

### Errors

| Case | Expected |
|---|---|
| 1. Edit; the repository folder is changed to a folder inside the same repository, and left; its lookup is held back; the durable folder is changed to one inside the working folder; Save is refused; then the lookup answers | The overlap error stays under both folders. The answer's other results still apply: the line under the repository folder reads `Git root: <root>`, which typing the folder had cleared |
| 2. The same refusal; then the operator enters and leaves the working folder without changing it, and that lookup succeeds | The overlap error stays under both folders |
| 3. New; the folder does not exist, so its lookup fails; the folder is then created on disk, and the operator leaves the field again without changing it | The lookup error is gone, and the line reads `Git root: <root>` |
| 3b. A lookup refused the working folder as outside the repository; the operator types a good one and leaves the field | The error is gone before the field is left, and stays gone after the lookup |
| 3c. A lookup with a working folder outside the repository is held back; the operator types a good one; the held lookup fails, so its error shows; the operator leaves the field and that lookup succeeds | The error is gone |
| 4. An overlap error from a save under both export folders; the operator edits the repository folder | Both are gone at once, before any lookup |
| 4b. A lookup refused the working folder as outside the repository; the operator edits the repository folder | The error is gone at once, before any lookup |
| 4c. An error under the repository folder, once from a save (`project-exists`) and once from a lookup; the operator edits that folder | It is gone at once, as today |
| 5. A save error and a lookup error on the same field | The save error shows |
| 6. A save error under the tickets in flight and a lookup error under the repository folder show, and Save is pressed | Every error, of a save or a lookup, is gone while the save is still running, as today |
| 7. Editing either export folder | Clears the save and lookup errors under both export folders, as today. Example: a lookup refused the working folder as outside the repository, and the operator edits the durable folder: the error is gone |
| 8. Editing the verify command, the slug pattern or the number of tickets in flight, with an error under that field | That error is gone, and a lookup error under the repository folder stays, as today |

### The form that asked

Opening, closing or switching the form makes a running lookup stale: neither its answer nor its failure changes the form.

| Case | Expected |
|---|---|
| 9. Edit a project whose repository has a `verify` recipe; click Cancel, which leaves the folder field and starts a lookup; open New; then the answer comes | New stays empty: the verify command is `""`, the line under the repository folder is the normal hint, and the name has no placeholder |
| 10. As 9, before the answer comes | New shows the normal hint, not the text for a running lookup |
| 11. As 9, but the lookup fails | New shows no error |
| 12. As 9, but project B is opened for editing instead of New | The line reads `Git root:` with B's root, and the name placeholder is B's name |
| 12b. The open project is changed from outside, for example renamed, while a lookup runs; then the answer comes | The form holds the changed project's values and no text for a running lookup; the answer changes nothing |
| 13. As 9, and the operator has typed a folder in New and left it, and that second lookup has answered before the first one does | The second lookup's results stay |

## Pattern to copy

- `detection.current` and its `run` checks in `detect()` already drop an answer that a newer lookup replaced. Cases 9 to 13 need the same counter to move when the form opens, closes or changes project, in the layout effect that resets the refs.
- State resets belong in the `if (previous.open !== open || previous.project !== project)` block, never in an effect: the lint rule on effects that set state refuses that. `detecting` has to become false there on closing too, not only on opening.
- Holding an answer back in a browser test: "a batch that ends while the dialog is closed shows its summary once" in `e2e/dialog-resets.spec.ts`. The fields and hints of the form: `fieldsOf`, `hintsOf`, `leaveField`, `createRepoWithVerifyRecipe` in the same file.

## Acceptance

All in `grill-room/e2e/dialog-resets.spec.ts`, in the `a project` group. Every lookup answer that a case calls late is held back with `page.route` and released by the test, never by a fixed delay.

1. Cases 1 and 2: "a refused save keeps its error when a folder lookup answers". It waits for `Git root:` after the release, so the answer has been applied when it checks both errors. Fails with the change reverted.
2. Cases 3, 3b and 3c: "a good folder clears the error of an earlier lookup". Passes before and after the change. Planted bugs, one at a time: a successful lookup no longer clears the lookup error under the repository folder (case 3 fails); typing in the working folder no longer clears its lookup error, checked before the field is left (case 3b fails); a successful lookup no longer clears the lookup error under the working folder (case 3c fails).
3. Cases 4, 4b and 4c: "editing the repository folder clears the errors under the folders". The next lookup is held back while it checks. Cases 4 and 4b fail with the change reverted. Planted bugs for 4c, one at a time: editing the repository folder no longer clears its save error; it no longer clears its lookup error.
4. Case 5: "a refused save shows its own error over the one of a lookup". The save is refused with `project-exists`, or the two actions are answered through `page.route` with two different refusals for the same field; it checks the text. The lookup's failure comes after the refusal. Fails with the change reverted.
5. Cases 9 and 10: "a lookup of a cancelled edit changes nothing in a new project". Fails with the change reverted.
6. Case 11: "a failed lookup of a cancelled edit shows no error in a new project". The failure carries a code that `PROJECT_ERROR` knows, such as `folder-not-found`; any other code shows nothing even today. Fails with the change reverted.
7. Cases 12 and 12b: "a lookup of a cancelled edit changes nothing in the next project edited" and "a lookup that was running when the project changed outside changes nothing". Both fail with the change reverted.
8. Case 13: "a late lookup of a cancelled edit does not replace the results of the new project's own". Passes before and after, because the counter already covers it. Planted bug: remove the `run !== detection.current` check on success.
9. Cases 6, 7 and 8: "a save and an edit clear the errors they cleared before". They pass before and after. The save of case 6 is held back while it checks. Planted bugs, one at a time: Save clears only the save errors; Save clears only the lookup errors; editing the working folder no longer clears a save error under the durable folder; editing the durable folder no longer clears lookup errors; editing the verify command, the slug pattern, or the tickets in flight (three bugs) no longer clears the error under it; each of those three clears every error (three bugs). The lookup error of case 8 comes from a held lookup that fails after the save's refusal. Case 8 may answer the save through `page.route` with the refusal of each field.
10. The existing tests of `project-settings.spec.ts` and `dialog-resets.spec.ts` pass unedited.

A test that checks that nothing changed after a release must first wait until the page has handled the answer: wait for the response to finish, then for two animation frames in the page. Run each of the tests for lines 5 to 7 five times with the change reverted (`--repeat-each=5`): all five runs must fail. Run the whole file three times with the change in place: all pass.

## Files

- `grill-room/app/components/projects/project-form-dialog.tsx`
- `grill-room/e2e/dialog-resets.spec.ts`

`leaveField`'s comment says that a late answer would fill the other form. Correct that sentence.

## Builds on

`detect`, `showError`, `clearFolderErrors`, `onSaveError` and `handleSubmit` in `project-form-dialog.tsx`; `PROJECT_ERROR` in `app/lib/projects.ts`; the helpers named above.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`, all pass. No screenshots: no layout or text changes, only when an error shows.

## Out of scope

- The answer of a save that was sent before the form was closed.
- The texts of the errors, and the server's checks.

## Merge danger

Two-way door. Only the project form reads this state.

## Open questions

None.
