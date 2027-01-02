# 18: The dev server keeps idle connections open, so browser tests stop failing on a dropped one

Status: ready
Bead: gr-m7aq
Route: workflow, on sonnet, one lens
Blocked by: nothing

## Intent

Two CI runs failed with `socket hang up` on a test's own API request (53002265416 and 53046722485). Their traces show the same cause: the connection had been idle for 5.998 s in one and 6.000 s in the other when the test used it again. The dev server closes an idle connection after Node's default of 5 s plus a margin of 1 s. Playwright's request context keeps connections open and ignores the server's `Keep-Alive: timeout=5` hint. When a request leaves at the moment the server closes, it fails. Any test that calls the API again after about 6 s of page work can hit this.

## Behaviour

| Case | Expected |
|---|---|
| A connection to the dev server is idle for 8 s, then used again | The same connection is used, and the request gets its answer |
| A connection idle for longer, as in a test of two minutes | The same: the dev server never closes a connection for being idle |
| The production build | Unchanged |
| The dev server stops or restarts | As today: Vite destroys the open connections itself (`createServerCloseFn`) |

No request is retried. A retry would hide a server that really drops requests, and could send a change twice.

## Pattern to copy

Vite's `configureServer(server)` hook gives the plugin the HTTP server. `keepAliveTimeout = 0` on a Node HTTP server means that an idle connection is never closed. Add one small named plugin to the `plugins` list of `grill-room/vite.config.ts`, with a comment that gives the reason: Node's 5 s default against a client that reuses connections. `server.httpServer` is null in middleware mode: leave it alone then.

## Acceptance

1. "the dev server keeps an idle connection open": new `grill-room/e2e/idle-connection.spec.ts`. It uses Node's own `http.Agent({ keepAlive: true, maxSockets: 1 })`, calls `/_agent-native/actions/list-projects`, reads the whole answer, waits 8 s, and calls it again. It expects status 200 twice, `reusedSocket` true on the second request, and no `keep-alive` header on either answer: Node sends `Keep-Alive: timeout=N` for every limit except 0, which stands for "never". It fails with the change reverted, because the server has closed the connection by then and the agent opens a new one. Planted bug for "never": `keepAliveTimeout = 60_000`, which fails on the header. The address comes from the `baseURL` fixture, never a fixed port. The test destroys its agent at the end.

## Files

- `grill-room/vite.config.ts`
- `grill-room/e2e/idle-connection.spec.ts` (new)

## Builds on

`playwright.config.ts` starts the app with `agent-native dev`, which loads `vite.config.ts`.

## Verify

From `grill-room/`: `pnpm fmt:check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, each exit 0. From the repository root: `just e2e`, all pass.

## Out of scope

- Playwright's own settings, its version, and retries.

## Merge danger

Two-way door. Only the local dev server and the browser tests use it.

## Open questions

None.
