# Naming

- **One word per concept.** Two verbs never mean the same thing, and one verb never means two.
- **Ask or change, not both.** A function that answers a question changes nothing a caller would notice. If it does both, its name says so.
- **Failure is visible.** "Fails" means that the function throws or returns a typed failure (`{ ok: false, … }`).

| Rule | The name promises | Example |
|---|---|---|
| `is…`, `has…`, `can…` | Returns a boolean and changes nothing | `isInterviewerError` in `grill-room/server/interviewer/errors.ts` |
| `find…` | May find nothing, and the return type says so (`null` or `undefined`) | `findLatestTurn` in `grill-room/server/turn-records.ts` |
| `get…` | Returns the value, or fails when it is missing. Never `null` or `undefined` | `getInterviewer` in `grill-room/server/interviewer/index.ts` |
| `load…` | Like `get…`, when the point of the function is to read from disk, the database or the network. A `get…` may read too | `loadSpecTemplate` in `grill-room/server/interviewer/instructions.ts` |
| `parse…` | Turns untrusted input into a typed value. The return type or a comment says what bad input gives | `parseStoredReadiness` in `grill-room/server/readiness.ts` |
| `build…`, `format…` | Returns a new plain value and changes nothing outside | `buildPrompt` in `grill-room/server/interviewer/prompt.ts` |
| `create…` | Stores something new, or is a factory: it returns an object with behaviour, usually behind an interface with more than one implementation. A factory is a function, not a class | `createClaudeCliInterviewer` in `grill-room/server/interviewer/claude-cli.ts` |
| `update…`, `delete…`, `save…` | Changes stored state | `updateProject` in `grill-room/server/projects.ts` |
| `assert…` | Throws when the condition is not met | `assertContained` in `grill-room/server/export-bundle.ts` |
| `use…` | A React hook | `useElapsed` in `grill-room/app/lib/use-elapsed.ts` |

- The name covers everything the function does that a caller would notice. If that needs "and" or "or", consider two functions.
- Domain words come from `GLOSSARY.md`. A word under _Avoid_ is not used for that meaning.
- **Scope:** new functions, and existing ones whose name, return type or side effects change. Other names stay. Names that agent-native requires win.
- **Existing names not to copy:** `getHandoffRow`, `getTechnicalLevel`, `getProject` and `getTurnWithRuns` return nothing when there is nothing, and `loadDemoScenario` returns `null`. `hasGitRemote` can return `null` as well as a boolean, `findSupersessionsForDone` runs a turn and is not a search, and `parseStringArray` returns `[]` for bad input without saying so. The test helpers `useTempGitRepos` and `useTestDatabase` are not hooks.
