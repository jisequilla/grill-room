# 14: Browser tests and root configuration are typechecked, and the guide matches the app

Status: draft
Bead: gr-rib3.15
Route: workflow, on sonnet, one lens
Blocked by: 13 merged

## Intent

`pnpm typecheck` skips the 39 files of browser tests and four configuration files, so a type error there shows only when the test runs. `grill-room/DEVELOPING.md` still describes the framework's template: a chat page the app does not have, folders that do not exist, and one browser test where there are 37 spec files. Spec user stories 37 and 38.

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

"Testing", from its heading to the next one, becomes this text, word for word:

````markdown
## Testing

`pnpm test` runs the unit and action tests with vitest. It never opens a browser and never calls the real Claude CLI. Most behaviour is tested here, at the action boundary.

`just e2e`, from the repo root, runs the browser tests in `e2e/` with Playwright. They cover what a user sees and does, and `e2e/smoke.spec.ts` walks one whole session. `just e2e-demo` checks the recorded demo alone. `pnpm test:e2e` runs both.

Playwright starts its own dev server (the `webServer` in `playwright.config.ts`) and never reuses a running one. The port is `5240`, or `E2E_PORT` when it is set; `just e2e` picks a free one, so two worktrees can run it at the same time. Three values are forced, whatever your shell has:

- `GRILL_ROOM_INTERVIEWER=fake`: the scripted interviewer in `server/interviewer/fake.ts` answers instead of the real `claude` CLI. The configuration refuses to start without it.
- `AUTH_DISABLED=true`: no login.
- `DATABASE_URL=pglite:<a fresh temp directory>`: an empty database for the run, never `data/pglite`.

All browser tests share that server. The fake interviewer keeps one queue of turns per session, so a new test creates its own session with `createSession` from `e2e/support.ts`, and never uses another test's. When it needs other turns than the default scenario's, it calls `chooseScenario` before the session's first turn. There is one worker, because nothing has shown a need for more, and there are no retries.

A failed test leaves a screenshot and a trace in `e2e/artifacts/`, and the report is in `playwright-report/`. Git ignores both. In CI, the failed job uploads the screenshots, the traces and the report.

CI (`.github/workflows/checks.yml`) runs the format check, the typecheck, lint, the unit and action tests and the browser tests on every pull request into `main`.

`pnpm test:mutate` runs mutation tests on the committed source lines that a branch changes against `origin/main`: it makes small deliberate breaks in them, and reports the ones that no test notices.
````

| Where | Today | After |
|---|---|---|
| "Commands" | `**Browser smoke test:** pnpm test:e2e (Playwright — see below)` | `**Browser tests:** just e2e, from the repo root (Playwright — see "Testing")`, with the command in backticks as today |
| "Commands" | no line for mutation tests | `**Mutation tests:** pnpm test:mutate (the committed lines this branch changes — see "Testing")`, after "Lint", with the command in backticks |
| "Directory Structure", the tree | `_index.tsx` is `/ (chat page)` | `/ (list of sessions)` |
| "Directory Structure", the tree | names `server/lib/` and `server/routes/api/`, which do not exist | both lines go. `server/interviewer/`, `server/db/`, `e2e/`, `test/` and `scripts/` are added, each with a comment of a few words. `data/pglite/` stays |
| "Chat-First Shape", with its two subsections | describes AgentKit components that nothing in the app imports | removed |
| "Extensions", last sentence | points to `.agents/skills/extensions/SKILL.md`, which does not exist | the sentence is removed, and the rest of the section stays |
| The two examples with `sendToAgentChat` and `agentChat` | the app uses neither | each example and the bold line above it are removed, and so are their two rows in the import table |

Everything else in the guide stays word for word.

### What the guide's path test accepts

The test reads the text in single backticks outside code blocks, and the names in the tree of "Directory Structure". Every file and folder name in the tree is a path, with its parent folders in front, except a line with a pattern such as `*.ts`. A backticked text is a path when its first part is a tracked file or folder of `grill-room/` or of the repository root, or `..`, and it holds no space, `*`, `<` or `$`.

| Path in the guide | Result |
|---|---|
| `server/interviewer/fake.ts` | accepted: tracked, from `grill-room/` |
| `.github/workflows/checks.yml`, `.git-blame-ignore-revs` | accepted: tracked, from the repository root |
| `../docs/spikes/claude-code-harness.md` | accepted: tracked, relative to `grill-room/` |
| `e2e/artifacts/`, and `data/pglite/` in the tree | accepted on a fresh checkout too: `git check-ignore` says that git ignores it, so it is made at run time |
| `server/routes/api/` in "Adding a Route-Only Endpoint" | accepted: in the test's short list of paths the reader is told to create, each with its reason |
| `server/lib/`, `server/routes/api/` or a top-level `lib/` in the tree | reported: the short list is for backticked texts only |
| `.agents/skills/extensions/SKILL.md` | reported |

## Pattern to copy

- `grill-room/scripts/lint-config.test.ts`, for a test that runs the real tool on a planted file and cleans up after itself.
- `grill-room/scripts/typed-results-page.test.ts`, for a test that reads a documentation page and checks it against the code.

## Acceptance

1. The typecheck covers the files: `grill-room/scripts/typecheck-config.test.ts` › "every tracked source file is typechecked". It compares the whole list of tracked files that the compiler does not read (`tsc -p tsconfig.json --listFilesOnly`) with `[]`, after leaving out the two folders named above. Reverting `tsconfig.json` makes it fail. The PR body shows the three planted rows of the table, each run once by hand with its output.
2. The guide's commands exist: `grill-room/scripts/developing-guide.test.ts` › "every command in the guide exists". Each `pnpm <name>` is a script in `package.json` or a tool in `node_modules/.bin`, or `pnpm install`, `pnpm exec` or `pnpm action`; each `just <name>` is a recipe in the `justfile`. The list of unknown commands equals `[]`. Planted bug: rename `just e2e-demo` to `just e2e-recorded` in the guide.
3. The guide's paths exist: the same file › "every path in the guide exists". The whole list of reported paths equals `[]`. On today's guide it fails, and names `server/lib/`, `server/routes/api/` and `.agents/skills/extensions/SKILL.md`. Its function that decides on one path has one case per row of the table above.
4. The guide names nothing the app does not have: the same file › "the guide describes no chat page". None of `AgentKit`, `sendToAgentChat`, `agentChat`, `Chat-First` and `chat page` is in the text. It fails on today's guide.
5. The commands that matter are there: the same file › "the guide names the checks". `just check`, `just e2e`, `just e2e-demo`, `pnpm test:mutate` and `.github/workflows/checks.yml` are each in the guide as a whole backticked text, so `just e2e-demo` does not count as `just e2e`. It fails on today's guide.
6. The rest of the text has no test. The reviewer compares it with this ticket: the "Testing" section word for word, each row of the table, and no other change in the diff.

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
