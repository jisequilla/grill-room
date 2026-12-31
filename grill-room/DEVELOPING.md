# grill-room — Development Guide

This guide is for development-mode agents editing this app's source code. For app operations and tools, see AGENTS.md.

## Tech Stack

- **Framework:** @agent-native/core + React Router v8 (framework mode)
- **Frontend:** React 19, Vite, TailwindCSS, shadcn/ui
- **Routing:** File-based via `flatRoutes()` — SSR shell + client rendering
- **Backend:** Nitro (via @agent-native/core) — file-based API routing, server plugins, deploy-anywhere presets
- **State:** SQL-backed (SSE for real-time updates)

## Commands

- **Dev:** `pnpm dev` (Vite dev server with both React Router + Nitro plugins)
- **Build:** `pnpm build` (React Router build — client + SSR + Nitro server)
- **Start:** `node .output/server/index.mjs` (production)
- **Unit/action tests:** `pnpm test` (vitest, the action boundary — see "Testing Decisions" in `.grill-room/grill-room/spec.md`)
- **Format:** `pnpm fmt` (oxfmt over every supported file in `grill-room/`, repeated until nothing changes; `pnpm fmt <dir>` for one folder)
- **Format check:** `pnpm fmt:check` (changes nothing, and names each file that is not formatted; `pnpm fmt:check <dir>` for one folder)
- **Lint:** `pnpm lint` (oxlint, type-aware — see "Lint")
- **Mutation tests:** `pnpm test:mutate` (the committed lines this branch changes — see "Testing")
- **Browser tests:** `just e2e`, from the repo root (Playwright — see "Testing")
- **Both:** `pnpm test:all`
- **Everything before a merge:** `just check`, from the repo root (format check, typecheck, lint, unit/action tests, browser tests)

## Git blame

One commit reformatted the whole app. `git blame` skips it after this step, once per clone, from the repo root:

```bash
git config blame.ignoreRevsFile .git-blame-ignore-revs
```

After that, `git blame` fails with `could not open object name list` on a checkout from before the reformat was merged, because the file is not there. This undoes the step:

```bash
git config --unset blame.ignoreRevsFile
```

## Lint

`pnpm lint` has to exit with no findings. `.oxlintrc.json` turns on:

- oxlint's correctness rules: the core ones, and those of its TypeScript, unicorn, oxc and React plugins;
- `typescript/no-floating-promises`: a promise is awaited, returned or marked with `void`;
- `typescript/no-unnecessary-type-parameters`: a type parameter is used more than once;
- the React hooks rules, `react/rules-of-hooks` and `react/exhaustive-deps`, for files under `app/` only;
- `react/set-state-in-effect`: an effect does not set state as soon as it runs. No file names this rule in an exception, but the `exhaustive-deps` exception in `create-session-dialog.tsx` hides one finding of it (see below). State that follows a prop is adjusted during rendering, as React's page "You Might Not Need an Effect" shows, and a stored value is read in the state's initial value.

`e2e/fixtures/` and `.agents/` are not linted.

Run `pnpm typecheck` once before `pnpm lint` in a new worktree. It writes the generated types that the type-aware rules read, and without them lint reports findings that are not real.

An exception is a line of its own that names one rule and gives the reason, straight above the line that lint reports:

```ts
    // oxlint-disable-next-line react/exhaustive-deps -- <reason>
  }, [open]);
```

For `exhaustive-deps` the reported line is the one with the dependencies, not the one with `useEffect(`. No other form is allowed: no `oxlint-disable-line`, no `/* oxlint-disable */`, no `eslint-disable`. `scripts/lint-config.test.ts` checks every tracked file.

An `exhaustive-deps` exception also hides its whole component from the other React compiler rules, such as `refs` and `set-state-in-effect`. Today the one in `create-session-dialog.tsx` hides two writes to refs during rendering, and an effect that sets state at once: `setScreen(1)`, when the dialog opens.

When `x.test.ts` exists, name a second test file `x.view.test.tsx`, not `x.test.tsx`. TypeScript keeps only the `.ts` file of a pair with the same base name, so the other one is never typechecked.

## Hooks

`just setup`, from the repo root, sets up a fresh clone. It runs `pnpm install`, then `scripts/setup-hooks.sh`, which points `core.hooksPath` at the main checkout's `.beads/hooks`. Every worktree of the clone then runs the main checkout's commit hook, on its own staged files and with its own tools and configuration.

| Hook                                                                   | When it runs                                                          | What it does                                                                                                                                                                        |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/check-staged.sh`, called by `.beads/hooks/pre-commit`         | At each commit that stages files under `grill-room/`                  | Checks the format and lint of those files as they are staged, not as they are on disk. Refuses the commit when a check fails, and names the fix. Changes no file and stages nothing |
| `.claude/hooks/quality-edit.sh`, registered in `.claude/settings.json` | After each Edit or Write by Claude Code on a file under `grill-room/` | Formats the file, then lints it and reports the findings to the agent. It never fixes a finding. Needs `jq`                                                                         |

- **Before the first commit of code**, a fresh clone also needs `pnpm typecheck`, and a new worktree needs `pnpm install --frozen-lockfile` and `pnpm typecheck`. The hook names the one that is missing.
- **Edits made by shell commands**, such as `sed` or a script, do not start the edit hook. They are caught only at the commit.
- **A partly staged file** is checked in its staged version. Stage the fix with `git add -p`, so that the unfinished part stays out.
- **A merge that stopped for conflicts** is checked only for files that differ from both parents. A merge without conflicts runs no commit hook, and neither does `git rebase --continue`, also when a conflict was resolved by hand. CI checks both.
- **A branch from before the reformat** has to merge `main` first. Until then, the commit hook refuses every file it commits that is not formatted.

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

## The docs folder, and what the CLI actually enforces

A session's optional docs folder is the only path the app ever lets the
interviewer read. `server/interviewer/claude-cli.ts` builds the narrowed
invocation and `server/interviewer/claude-cli.test.ts` is its contract: the
argument list without a folder is asserted whole, so the tool-less turn cannot
drift, and every flag of the narrowed turn is asserted individually.

What the CLI enforces:

- **The tool set.** `--tools Read,Grep,Glob` is the whole set of built-in tools
  that exist for the turn. Nothing that writes, runs a command, or reaches the
  network is in it, and `--restricted` removes those categories again anyway.
- **The directory.** There is no flag that scopes a single tool to a path.
  Confinement comes from `--restricted`, which limits the file tools to the
  working directories — the child's `cwd` (the folder) plus `--add-dir`, which
  names the same folder. Without `--restricted`, `--add-dir` only _widens_.
- **Permission escalation.** `--permission-prompts none` denies anything that
  would prompt rather than waiting on a terminal nobody is watching. No
  `--permission-mode` is passed, so nothing is pre-granted.
- **The folder's own configuration.** `--restricted` ignores the user, project
  and local settings files; `--strict-mcp-config` ignores a `.mcp.json` in the
  folder; `--disable-slash-commands` stops its `.claude/skills` from loading
  (skills resolve from the working directory — see
  `../docs/spikes/claude-code-harness.md`, Q4).

What it does **not** enforce: a `CLAUDE.md` or `AGENTS.md` in the docs folder is
still auto-discovered and prepended to the turn's context. The only flag that
skips memory discovery is `--bare`, and `--bare` reads Anthropic credentials
strictly from `ANTHROPIC_API_KEY` or an `apiKeyHelper` — never OAuth or the
keychain — so it cannot be used with the subscription login this app runs on.
Treat a docs folder's memory files as text the interviewer will read.

## Directory Structure

```
app/                   # React frontend
  root.tsx             # HTML shell + global providers
  entry.client.tsx     # Client hydration entry
  routes.ts            # Route config — flatRoutes()
  routes/              # File-based page routes (auto-discovered)
    _index.tsx         # / (list of sessions)
  components/          # UI components
  hooks/               # React hooks
  lib/                 # Utilities (cn, etc)

server/                # Nitro API server
  routes/
    [...page].get.ts   # SSR catch-all (delegates to React Router)
  plugins/             # Server plugins (startup logic)
  interviewer/         # Real and fake interviewer
  db/                  # Schema and migrations

shared/                # Isomorphic code (imported by both client & server)

actions/               # Shared app operations (defineAction; UI uses action hooks)
  run.ts               # Script dispatcher
  *.ts                 # Individual actions (pnpm action <name>)

e2e/                   # Playwright browser tests
test/                  # Test helpers and tests
scripts/               # Repo tooling and its tests

data/pglite/           # Local PGlite data directory

react-router.config.ts # React Router framework config
.agents/skills/        # Agent skills — detailed guidance for each rule
```

## Framework Basics

**SSR-first framework, CSR-by-default content:** This app uses React Router v8 framework mode with `ssr: true`. But virtually every route renders only an SSR shell (loading spinner + meta tags). Normal app data fetching happens on the client via action hooks. Server-side data fetching is the exception — only used for public pages that need SEO/OG tags.

## Adding a Page

Create a file in `app/routes/`. The filename determines the URL path:

```
app/routes/_index.tsx              → /
app/routes/settings.tsx            → /settings
app/routes/inbox.tsx               → /inbox
app/routes/inbox.$threadId.tsx     → /inbox/:threadId
app/routes/$id.tsx                 → /:id (dynamic param)
```

Each route file exports a default component, optional `meta()`, and optional `HydrateFallback()`:

```tsx
import MyPage from "@/pages/MyPage";

export function meta() {
  return [{ title: "My Page" }];
}

export function HydrateFallback() {
  return (
    <div className="flex items-center justify-center h-screen">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-foreground" />
    </div>
  );
}

export default function MyPageRoute() {
  return <MyPage />;
}
```

**Do NOT fetch data server-side** in route loaders unless the page genuinely needs SEO/OG content. The standard pattern is: SSR renders the shell, client hydrates, and React reads/writes normal app data through actions with `useActionQuery` / `useActionMutation`.

## Adding App Data

Normal app data starts as an action, not a custom route. Add `actions/<verb>-<resource>.ts` with `defineAction`, mark reads with `http: { method: "GET" }`, and call reads/writes from React with `useActionQuery` / `useActionMutation` from `@agent-native/core/client`. This keeps the UI and agent on one contract and lets mutating actions refresh action-backed queries automatically.

## Adding a Route-Only Endpoint

Use `server/routes/api/` only for protocols that cannot be modeled as JSON actions: multipart uploads, streaming/SSE/WebSocket, webhooks, OAuth callbacks/redirects, public SEO/OG endpoints, or binary/static asset serving. Do not add `/api/*` routes for normal CRUD, data queries, or pass-through wrappers around actions; the action endpoint already exists at `/_agent-native/actions/:name`.

Each route-only endpoint still exports a default `defineEventHandler`, but keep shared app logic in actions or server libraries so agent and UI behavior do not fork.

## Adding a Server Plugin

Startup logic (auth, SSE, etc.) lives in `server/plugins/`. Use `defineNitroPlugin` from core:

```ts
import { defineNitroPlugin } from "@agent-native/core";

export default defineNitroPlugin(async (nitroApp) => {
  // Runs once at server startup
});
```

## Key Imports from `@agent-native/core`

| Import                                       | Purpose                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `defineNitroPlugin`                          | Define a server plugin (re-exported from Nitro)                            |
| `createDefaultSSEHandler`                    | Create SSE endpoint for DB change events (server)                          |
| `readAppState`, `writeAppState`              | Read/write application state (from `@agent-native/core/application-state`) |
| `readSetting`, `writeSetting`                | Read/write settings (from `@agent-native/core/settings`)                   |
| `defineEventHandler`, `readBody`, `getQuery` | H3 route handler utilities (re-exported)                                   |

## Adding an Action

Create `actions/<verb>-<resource>.ts` with `defineAction`. Run with `pnpm action <name> --id value`; React callers should use `useActionQuery` for GET actions and `useActionMutation` for mutating actions, not a matching `/api/*` wrapper.

## Database & Environment Variables

Local development uses PGlite at `data/pglite`. For production and shared environments, set `DATABASE_URL` to a persistent hosted PostgreSQL database.

Real credential values belong only in local `.env` files, deployment configuration, or registered secrets/settings UI. Never commit, document, log, return, paste, or include real keys, tokens, webhook URLs, signing secrets, or private data in examples; use empty values or obvious placeholders.

When adding app data, define tables with `@agent-native/core/db/schema` helpers and use Drizzle's query builder for reads/writes. Keep SQL PostgreSQL-compatible and reserve raw SQL for additive migrations, health checks, or carefully scoped maintenance.

### App tables carry a `gr_` prefix

The app shares its database with the framework, which creates well over a hundred generically named tables of its own — `sessions`, `settings`, `documents`, `resources`, `tools`. A collision is silent: the app's `CREATE TABLE IF NOT EXISTS` becomes a no-op against the framework's table, and the failure surfaces migrations later as a foreign key to a column that does not exist.

Every app table, index, and the migrations bookkeeping table therefore carries the SQL name prefix `gr_`. Drizzle's export names in `server/db/schema.ts` do not — `schema.sessions` is the `gr_sessions` table — so query code is unaffected. `test/table-names.test.ts` fails if a new table breaks the rule.

### Migrations

`server/db/migrations.ts` holds the schema as an ordered list of additive entries. Append with a new `version` and a stable `name`; never renumber, rename, or edit an entry that has shipped. An entry may contain several statements separated by semicolons: both the startup plugin and the test harness apply the list through the framework's migration runner, which splits them.

| Variable        | Required                     | Description                                                                   |
| --------------- | ---------------------------- | ----------------------------------------------------------------------------- |
| `DATABASE_URL`  | Production yes, local dev no | PostgreSQL or PGlite database URL (local dev default: `pglite:./data/pglite`) |
| `AUTH_DISABLED` | Optional                     | Set to `true` or `1` to skip login/signup (local dev/preview only)            |

## Extensions (Framework Feature)

The framework provides **Extensions** — mini sandboxed Alpine.js apps that run inside iframes. Extensions let users (or the agent) create interactive widgets, dashboards, and utilities without modifying the app's source code. They appear in the sidebar under an "Extensions" section. (Distinct from LLM tools — the function-calling primitives the agent invokes.)

- **Creating extensions**: Via the sidebar "+" button, agent chat, or `POST /_agent-native/extensions`
- **API calls**: Extensions use `extensionFetch()` (legacy alias `toolFetch`) which proxies requests through the server with `${keys.NAME}` secret injection
- **Styling**: Extensions inherit the main app's Tailwind v4 theme automatically
- **Sharing**: Private by default, shareable with org or specific users (same model as other ownable resources)
- **Security**: Iframe sandbox + CSP + SSRF protection on the proxy
