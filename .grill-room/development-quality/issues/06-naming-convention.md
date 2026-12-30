# 06: A naming convention, checked in review

Status: draft
Route: workflow, one lens
Blocked by: 05 (both edit the template tests)

## Intent

The glossary fixes the domain words, but nothing says how a function's name relates to what it does and returns. This ticket writes that down and makes it a review check. It renames nothing.

## Behaviour

`docs/agents/naming.md` holds these rules, each with an example from our own code:

| Rule | Name promises |
|---|---|
| `is…`, `has…`, `can…` | Returns a boolean and changes nothing |
| `find…` | May find nothing, and the return type says so (`null` or `undefined`) |
| `get…`, `load…` | Returns the value, or fails if it is missing. `load…` reads from disk, the database or the network |
| `parse…` | Turns untrusted input into a typed value, and the return type or a documented error says how it fails |
| `build…`, `format…` | Returns a new value and changes nothing outside |
| `create…`, `update…`, `delete…`, `save…` | Changes stored state |
| `assert…`, `require…` | Throws when the condition is not met |
| Any function | The name covers everything the function does that a caller would notice. If it needs "and", consider two functions |
| Domain words | Come from `GLOSSARY.md`. A word under _Avoid_ is not used for that meaning |
| `use…` | Reserved for React hooks in new code. The test helpers `useTempGitRepos` and `useTestDatabase` keep their names |

It applies to new and renamed functions. Existing names stay, and agent-native's own names win where the framework requires them.

`reviewer.md` gains one bullet at the end of the "What to check" list, exactly:

`- **Names.** Check new and renamed functions against docs/agents/naming.md. A name that misleads about what the function returns, changes or can fail with is a should-fix. A name that is only unattractive is a nit.`

| A new function in the PR | Finding |
|---|---|
| `getSession` that returns `null` when there is none | should-fix |
| `isReady` that also writes a row | should-fix |
| `findSession` that returns `Session \| null` | none |
| `buildThing`, correct but vague | nit |
| An untouched older function that breaks a rule | none |

## Pattern to copy

The exact-text tests in `grill-room/scripts/delegation-templates.test.ts`.

## Acceptance

1. The reviewer bullet is present word for word, last in its list: proved by `grill-room/scripts/delegation-templates.test.ts` › "reviewer.md: the names bullet".
2. The file the bullet names exists and has a row for each rule above: same file › "naming.md: every rule is present", comparing the list of rules with `toEqual`.
3. `CLAUDE.md` links to the convention under "Domain docs": same file › "CLAUDE.md points at the naming convention".
4. Every example quoted in `naming.md` exists in the code. The PR body lists each with its file and line.

## Files

`docs/agents/naming.md` (new), `.claude/templates/delegation/reviewer.md`, `CLAUDE.md` (one line), `grill-room/scripts/delegation-templates.test.ts`

## Builds on

`GLOSSARY.md`, `.claude/templates/delegation/reviewer.md`, ticket 05's tests

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint` exit 0.

## Open questions

None.
