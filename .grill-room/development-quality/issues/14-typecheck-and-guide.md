# 14: Browser tests and root configuration are typechecked, and the guide matches the app

Status: draft
Bead: gr-rib3.15
Route: workflow, on sonnet, one lens
Blocked by: 13 merged

## Intent

`pnpm typecheck` skips the 40 files of browser tests and four configuration files, so a type error there shows only when the test runs. `grill-room/DEVELOPING.md` still describes the framework's template: a chat page the app does not have, folders that do not exist, and one browser test where there are 37 spec files. Spec user stories 37 and 38.

## Behaviour

### Typecheck

| Input | `pnpm typecheck` from `grill-room/` |
|---|---|
| The code of `main` | exit 0 |
| `const n: number = "x"` added to `e2e/smoke.spec.ts` | fails, and names that file |
| The same line added to `playwright.config.ts` | fails, and names that file |
| The same line added to `e2e/fixtures/demo-project/grill-room/server/tree.ts` | exit 0: the fixture is a copy of old code, with imports that point nowhere |

Every tracked `.ts` and `.tsx` file under `grill-room/` is in the program, except those under `e2e/fixtures/demo-project/` and `.agents/`. A trial of this set on `main` at 2462edb gave no errors.

### The guide

| Where | Today | After |
|---|---|---|
| "Testing", browser tests | one test, one file, "extend the existing test's one session" | many spec files share one server; each test creates its own session and chooses its own scenario first, with the helpers of `e2e/support.ts`; one worker and no retries, with the reason |
| "Testing", port paragraph | stands between "two things forced" and their list | after the list |
| "Testing", failures | screenshots only | screenshots and traces in `e2e/artifacts/`, and CI uploads them |
| "Commands" | `pnpm test:e2e` is the smoke test | `just e2e` runs the browser tests, `just e2e-demo` the recorded demo alone; `pnpm test:e2e` runs both |
| "Commands" | nothing on CI or mutation tests | one line each: CI runs the format check, typecheck, lint, tests and browser tests on every pull request (`.github/workflows/checks.yml`); `pnpm test:mutate` runs mutation tests on the changed lines |
| "Directory Structure" | `_index.tsx` is the chat page; `server/lib/` and `server/routes/api/` exist | `_index.tsx` is the list of sessions; only folders that exist, with `server/interviewer/`, `server/db/`, `e2e/`, `test/` and `scripts/` added |
| "Chat-First Shape", with its two subsections | describes AgentKit components that nothing in the app imports | removed |
| "Extensions" | points to `.agents/skills/extensions/SKILL.md`, which does not exist | the pointer is removed, and the rest stays |
| Examples that import `sendToAgentChat` and `agentChat` | the app uses neither | removed, with their two rows in the import table |

Everything else in the guide stays word for word, "Lint", "Git blame" and "The docs folder" included.

A path that a sentence tells the reader to create, such as `server/routes/api/` in "Adding a Route-Only Endpoint", is not a claim that it exists. The test keeps a short list of such paths, each with its reason.

## Pattern to copy

- `grill-room/scripts/lint-config.test.ts`, for a test that runs the real tool on a planted file and cleans up after itself.
- `grill-room/scripts/typed-results-page.test.ts`, for a test that reads a documentation page and checks it against the code.

## Acceptance

1. The typecheck covers the files: `grill-room/scripts/typecheck-config.test.ts` › "every tracked source file is typechecked". It compares the whole list of tracked files that the compiler does not read (`tsc -p tsconfig.json --listFilesOnly`) with `[]`, after leaving out the two folders named above. Reverting `tsconfig.json` makes it fail. The PR body shows the three planted rows of the table, each run once by hand with its output.
2. The guide's commands exist: `grill-room/scripts/developing-guide.test.ts` › "every command in the guide exists". Each `pnpm <name>` is a script in `package.json` or a tool in `node_modules/.bin`, or `pnpm install`, `pnpm exec` or `pnpm action`; each `just <name>` is a recipe in the `justfile`. The test compares the list of unknown commands with `[]`. Planted bug: rename `just e2e-demo` to `just e2e-recorded` in the guide.
3. The guide's paths exist: the same file › "every path in the guide exists". It takes the text in single backticks that starts with a folder or file of `grill-room/`, or with `../`, and leaves out patterns with `*`, `<` or `$` and the short list. The whole list of missing paths equals `[]`. On today's guide it fails and names `.agents/skills/extensions/SKILL.md`.
4. The guide names nothing the app does not have: the same file › "the guide describes no chat page". None of `AgentKit`, `sendToAgentChat`, `agentChat` and `Chat-First` is in the text. It fails on today's guide.

## Files

- `grill-room/tsconfig.json`
- `grill-room/DEVELOPING.md`
- `grill-room/scripts/typecheck-config.test.ts`, `grill-room/scripts/developing-guide.test.ts` (new)
- A browser test or configuration file, only where the typecheck reports an error in it

## Builds on

Tickets 11, 12 and 13, which also change `DEVELOPING.md`; ticket 11 renames the two test files that TypeScript left out because a `.ts` file has the same name.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`, because `tsconfig.json` is also read by the dev server.

## Out of scope

- Any change to how the browser tests run.
- `AGENTS.md`, `README.md` and the skill files.

## Open questions

None.
