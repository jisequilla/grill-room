# 11: Lint checks for correctness, lost promises and React hooks, and starts at zero

Status: draft
Bead: gr-rib3.12
Route: workflow, on opus, one lens
Blocked by: 07 merged

## Intent

The linter runs one rule. The approved spec turns on its correctness rules, unhandled promises and the React hooks rules, and asks that every finding is fixed or has an exception with a reason (user stories 6 to 9). On the formatted code that is 36 findings, all listed below. None of the fixes changes what the app does.

The trial also found that two test files are never typechecked. When `x.test.ts` and `x.test.tsx` both exist, the `include` patterns of `tsconfig.json` keep only the `.ts` file.

## Behaviour

`grill-room/.oxlintrc.json` becomes exactly this:

```json
{
  "plugins": ["typescript", "unicorn", "oxc", "react"],
  "categories": { "correctness": "error" },
  "rules": {
    "typescript/no-unnecessary-type-parameters": "error",
    "typescript/no-floating-promises": "error",
    "react/exhaustive-deps": "off",
    "react/set-state-in-effect": "off"
  },
  "overrides": [
    {
      "files": ["app/**"],
      "rules": {
        "react/rules-of-hooks": "error",
        "react/exhaustive-deps": "error"
      }
    }
  ],
  "ignorePatterns": ["e2e/fixtures/**", ".agents/**"]
}
```

The `react` plugin has to be at the top level. Named only in the override, it misbehaves in one of two ways, depending on that list: with `["react"]` the top-level `off` for `set-state-in-effect` no longer applies, and with all four plugins `categories` does not turn its rules on. `react/set-state-in-effect` is off here because ticket 12 fixes its 11 findings and turns it on.

| Code | `pnpm lint` |
|---|---|
| A promise that nothing awaits, returns or marks with `void` | Fails, `no-floating-promises` |
| A hook called inside an `if`, in a file under `app/` | Fails, `rules-of-hooks` |
| `useEffect` that leaves out a dependency, in a file under `app/` | Fails, `exhaustive-deps` |
| Either of those two files outside `app/` | Passes |
| An effect that sets state at once | Passes, until ticket 12 |
| An unused import | Fails, `no-unused-vars` |
| A type parameter used once | Fails, as today |

An exception is a line of its own, straight above the line that the linter reports. For `exhaustive-deps` that is the line with the dependencies, not the one with `useEffect(`:

```ts
    // oxlint-disable-next-line react/exhaustive-deps -- <reason>
  }, [open]);
```

| Comment in the code | Allowed |
|---|---|
| `// oxlint-disable-next-line <rule> -- <reason>` | Yes |
| The same without `-- <reason>`, or without a rule | No |
| `run(); // oxlint-disable-line <rule> -- <reason>` | No |
| `/* oxlint-disable <rule> -- <reason> */` | No |
| Any `eslint-disable` comment | No |
| The same words inside a string, as in the test itself | Not a comment, so ignored |

An `exhaustive-deps` exception also hides its whole component from the linter's other React compiler rules, such as `refs` and `set-state-in-effect`. `DEVELOPING.md` says so. Today it hides two writes to refs during rendering in `create-session-dialog.tsx`. They stay as they are.

### The findings and their fixes

| Where | Fix |
|---|---|
| `app/components/workspace/round-nudge.tsx`, unused `ROUND_NUDGE_THRESHOLD` | Remove the import. The comment that links to the name uses backticks instead |
| `server/handoff.ts`, `closeStep`, two useless escapes | Remove the two backslashes. The text stays the same |
| `server/e2e-warm-up.ts`, `throw` inside `finally` | Move the cleanup out of `finally`. The same error is thrown and the same lines are logged, in every combination of a failed or passed warm-up and a failed or passed cleanup |
| `scripts/mutate-diff.ts`, `ANSI_ESCAPE` | Exception: the pattern has to match the escape character |
| `app/hooks/use-exploration.ts`, the effect on `catchingUp` | Exception: `readExploration` is a new function on every render, so listing it would read again on every render |
| `app/components/output/build-record-form.tsx`, the effect that re-syncs the form | Exception: `updatedAt` stands for every field of the record. Ticket 12 replaces this effect. Until then the exception hides this file's `set-state-in-effect` finding too |
| `app/components/output/consistency-section.tsx`, `navigate(...)` | `void navigate(...)` |
| `server/interviewer/prompt.ts`, `unknown \| null` | `unknown` |
| `server/current-owner.ts`, `String(row.id)` on an `unknown` | Type `id` as what the column can hold |
| `app/components/output/build-records-section.tsx`, `formatNumber` taken off its object | Call it on the object |
| `app/hooks/use-exploration.ts`, `open` and `finishFromMarker`, passed on by `app/routes/sessions.$sessionId.tsx` | Write them as arrow-function properties of the returned object |
| `actions/break-into-tickets.test.ts`, `actions/find-superseded.test.ts`, methods taken off the fake interviewer | Keep the method on its object: an arrow function, or `bind` |
| Eight `.sort()` calls on numbers or pairs, in `actions/export-session.test.ts` (4), `actions/preview-export.test.ts` (2), `actions/register-project.test.ts` (2) | Pass a compare function |
| `actions/remove-rule-waiver.test.ts` (`previewExport`), `actions/export-session.test.ts` (an unused `bundleDir`) | Remove them |
| `actions/set-adr-worthy.test.ts`, five names dropped by destructuring | Rename to start with `_`, as in `adrWorthy: _adrWorthy` |
| `server/decisions-file.test.ts`, `server/handoff.test.ts`, spreads that copy a new value | Remove the spread |
| `app/components/workspace/brief-strip.test.tsx`, `String(params[name] ?? "")` | In the replace callback, use the value when it is a string or a number, and an empty string otherwise. `params` keeps its type |
| `scripts/review-loop.test.ts`, `unknown \| unknown[] \| …` | `unknown` |
| `app/components/workspace/round-panel.test.tsx`, `app/components/output/export-section.test.tsx`, types that do not resolve | Rename to `round-panel.view.test.tsx` and `export-section.view.test.tsx`. They are then typechecked, and pass |
| `app/components/sessions/create-session-dialog.tsx`, three `eslint-disable-next-line` comments | Two hide nothing: remove them. The one after the effect on `[open]` becomes an exception with its reason: the form is filled once, when the dialog opens |

If a finding appears that this table does not list, fix it when the fix changes no behaviour, and name it in the PR body. If its fix would change behaviour, stop and report.

## Pattern to copy

- `lintFixture` in `grill-room/scripts/lint-config.test.ts`, for the real linter on a small file. Overrides match paths relative to the configuration, so the cases about `app/` copy the configuration into the temporary folder.
- `void queryClient.invalidateQueries(...)` in `apply-batch-dialog.tsx`, for a promise that nobody waits for.

## Acceptance

1. The configuration is exactly the one above: `grill-room/scripts/lint-config.test.ts` › "the configuration".
2. Every row of the first table, on real files with the real configuration: same file › "what lint reports". Each failing case checks the rule's name. Planted bugs, one at a time: remove the `react` plugin; remove the override; move the two hooks rules to the top-level rules; move `react` from the top-level list to `"plugins": ["react"]` in the override, which the row about setting state at once catches; set `correctness` to `off`.
3. Every row of the comment table: same file › "every exception says why", on small samples, and then on all tracked `.ts` and `.tsx` files outside the ignored folders. Planted bugs in the tracked files, one at a time: remove the reason from one comment; put back one `eslint-disable-next-line` comment.
4. No tracked `.tsx` file sits beside a `.ts` file with the same base name, outside the ignored folders: same file › "no file is hidden from the typecheck". It fails with the two renames reverted.
5. The two renamed files run the same tests as before: quote the passed counts of the two pairs before and after.
6. The warm-up's errors and log lines are unchanged: the existing tests in `grill-room/server/e2e-warm-up.test.ts` pass unedited. Planted bugs, one at a time: throw the cleanup error when the warm-up failed too; drop the cleanup error when the warm-up passed; skip the cleanup when the warm-up failed. Add a test for any of the three that no existing test catches.
7. The text of `closeStep` is unchanged with a review and a `markdown` tracker: the snapshot of "renders the local-merge recipe with review on…" in `grill-room/server/handoff.test.ts` holds that line and passes unedited. Planted bug: remove the backticks instead of the backslashes.
8. `pnpm lint` exits 0 with no findings, after `pnpm typecheck`.

`grill-room/DEVELOPING.md` says which groups of rules run, how to write an exception, and that `pnpm typecheck` has to run once before `pnpm lint` in a new worktree, because it writes the generated types. The reviewer checks that text against this ticket.

## Files

- `grill-room/.oxlintrc.json`, `grill-room/scripts/lint-config.test.ts`, `grill-room/DEVELOPING.md`
- Every file in the table of findings
- `grill-room/server/handoff.test.ts`, `grill-room/server/e2e-warm-up.test.ts`

## Builds on

`pnpm fmt` and `pnpm fmt:check` from ticket 07, `oxlint` 1.87.0 and `oxlint-tsgolint` 7.0.2004.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`.

## Out of scope

- The 11 `set-state-in-effect` findings: ticket 12.
- Lint in the edit and commit hooks, and typechecking `e2e/`: later tickets.

## Merge danger

Two-way door.

## Open questions

None.
