# 06: A naming convention, checked in review

Status: draft
Route: workflow, one lens
Blocked by: none (05 is merged)

## Intent

The glossary fixes the domain words, but nothing says how a function's name relates to what it does and returns. This ticket writes that down, following Clean Code's advice on names, and makes it a review check. It renames nothing.

## Behaviour

`docs/agents/naming.md` opens with three principles:

- **One word per concept.** Two verbs never mean the same thing, and one verb never means two.
- **Ask or change, not both.** A function that answers a question changes nothing a caller would notice. If it does both, its name says so.
- **Failure is visible.** "Fails" means that the function throws or returns a typed failure (`{ ok: false, … }`).

Then a table with these rules, in this order. The third column gives one example from our own code, written as `` `name` in `path` ``, with the path from the repository root:

| Rule | The name promises |
|---|---|
| `is…`, `has…`, `can…` | Returns a boolean and changes nothing |
| `find…` | May find nothing, and the return type says so (`null` or `undefined`) |
| `get…` | Returns the value, or fails when it is missing. Never `null` or `undefined` |
| `load…` | Like `get…`, when the point of the function is to read from disk, the database or the network. A `get…` may read too |
| `parse…` | Turns untrusted input into a typed value. The return type or a comment says what bad input gives |
| `build…`, `format…` | Returns a new plain value and changes nothing outside |
| `create…` | Stores something new, or is a factory: it returns an object with behaviour, usually behind an interface with more than one implementation. A factory is a function, not a class |
| `update…`, `delete…`, `save…` | Changes stored state |
| `assert…` | Throws when the condition is not met |
| `use…` | A React hook |

After the table:

- The name covers everything the function does that a caller would notice. If that needs "and" or "or", consider two functions.
- Domain words come from `GLOSSARY.md`. A word under _Avoid_ is not used for that meaning.
- **Scope:** new functions, and existing ones whose name, return type or side effects change. Other names stay. Names that agent-native requires win.
- **Existing names not to copy:** `getHandoffRow`, `getTechnicalLevel`, `getProject` and `getTurnWithRuns` return nothing when there is nothing, and `loadDemoScenario` returns `null`. `hasGitRemote` can return `null` as well as a boolean, `findSupersessionsForDone` runs a turn and is not a search, and `parseStringArray` returns `[]` for bad input without saying so. The test helpers `useTempGitRepos` and `useTestDatabase` are not hooks.

`reviewer.md` gains one bullet at the end of the "What to check" list, exactly:

````text
- **Names.** Check new functions, and existing ones whose name, return type or side effects change, against docs/agents/naming.md. A name that misleads about what the function returns, changes or can fail with is a should-fix. A name that is only unattractive is a nit.
````

`CLAUDE.md` gains this sentence at the end of the "Domain docs" paragraph, exactly:

````text
Function names follow `docs/agents/naming.md`.
````

What the rules mean in a review. This table explains the wording and is not tested, because no code reads it:

| In the PR | Finding |
|---|---|
| New `getSession` that returns `null` when there is none | should-fix |
| New `getSession` that reads the database and throws when there is none | none |
| New `findSession` that returns `Session \| null` | none |
| New `isReady` that also writes a row | should-fix |
| New `getOrCreateDraft` that writes when there is none | none: the name says so |
| New `createCodexInterviewer` that returns an `Interviewer` and stores nothing | none |
| New `createSummary` that returns a string and stores nothing | should-fix: `build…` |
| New `parseTags` that returns `[]` for bad input, with a comment saying so | none |
| `buildThing`, correct but vague | nit |
| `getProject`, changed only inside | none |
| `getProject`, given a new return type that can still be `null` | should-fix |

## Pattern to copy

The exact-text tests in `grill-room/scripts/delegation-templates.test.ts`. Read `naming.md` inside each test, not in a constant at the top of the file: there, a missing file would fail every test in it.

## Acceptance

Tests in `grill-room/scripts/delegation-templates.test.ts`.

1. The reviewer bullet is present word for word, last in its list: proved by › "reviewer.md: the names bullet".
2. The first column of the table in `naming.md` equals the list of rules above, in order (`toEqual`): proved by › "naming.md: every rule is present". `naming.md` is a new file. Planted bug: delete the `find…` row.
3. The table has 10 examples and every one exists: its file declares a function with that name. Proved by › "naming.md: every example exists". Planted bug: change one example's name to `findNothingAtAll`.
4. The sentence is present word for word at the end of the "Domain docs" paragraph: proved by › "CLAUDE.md points at the naming convention".

## Files

`docs/agents/naming.md` (new), `.claude/templates/delegation/reviewer.md`, `CLAUDE.md` (one sentence), `grill-room/scripts/delegation-templates.test.ts`

## Builds on

`GLOSSARY.md`, `.claude/templates/delegation/reviewer.md`, `grill-room/scripts/delegation-templates.test.ts`. For the examples: `isInterviewerError` in `errors.ts`, `getInterviewer` in `index.ts`, `createClaudeCliInterviewer` in `claude-cli.ts` and `buildPrompt` in `prompt.ts`, all under `grill-room/server/interviewer/`.

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint` exit 0.

## Open questions

None.
