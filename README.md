# grill-room

A local app that runs Matt Pocock's grilling interview as a workspace instead
of a chat: rounds of question cards, a design tree whose states the app
derives, steering moves, reopening with a stale review of everything
downstream, a done gate, then spec synthesis and ticket breakdown. It is built
on the [agent-native](https://www.agent-native.com/) framework and drives
Claude through the Claude Code CLI on a subscription — no API key anywhere.

It is also the subject of the experiment that produced it. One top-tier model
did all the judgment — grilling the idea, writing the spec, cutting tickets,
reviewing results, deciding what was done — and cheaper models did all the
implementation. Every delegation was recorded, so the split is measured rather
than asserted, and that record is the most reusable thing here.

An experiment, not a maintained product.

[![Grill Room in 36 seconds](docs/media/intro.webp)](video/out/grill-room-16x9.mp4)

Grill Room in 36 seconds; the image links to the video with sound. A vertical cut is in [`video/out/grill-room-9x16.mp4`](video/out/grill-room-9x16.mp4).

## What came out of it

| | |
|---|---|
| Delegated tasks | 32 tickets and 1 spike |
| Model split | 15 on Opus, 17 on Sonnet; the planning session wrote no implementation code |
| Escalations to a larger model | 0 |
| Delegation prompts with a gap the agent had to work around | 24 of 33 |
| Result | 38 actions, 437 tests, ~17,000 lines of TypeScript |

Zero escalations is a claim about the prompts, not the models: a ticket was not
delegated until it could be specified tightly, which moved the difficulty
upstream into planning. Every defect that survived the tests lived *between*
tickets, not inside one.

**Start here:** [`docs/poc-findings.md`](docs/poc-findings.md) — the write-up.
[`docs/delegation-log.md`](docs/delegation-log.md) — one row per delegated task
with the model, the outcome, and what the prompt was missing.

## Map

| Path | What it is |
|---|---|
| `docs/poc-findings.md` | The findings |
| `docs/delegation-log.md` | Per-task record: model, first-attempt outcome, prompt gap |
| `docs/design/session-retrospective.md` | The first real interview, in numbers |
| `docs/design/workspace-review.md` | Design review of the app, and its verification |
| `docs/spikes/claude-code-harness.md` | Why the app shells out to `claude -p` |
| `.claude/skills/` | The grilling skills, vendored verbatim |
| `.grill-room/grill-room/` | The spec and tickets the skills produced |
| `grill-room/` | The app |

## Running the app

Requires the Claude Code CLI, authenticated on a subscription. Interview turns
are real model calls that take a minute or two each.

```bash
just setup
just dev        # http://localhost:8080
```

The `justfile` at the repo root owns the dev workflow. Only one process can
open the local database, so `just dev` refuses to start a second server and
points at the running one instead; `just status`, `just open`, `just stop` and
`just restart` find that server wherever it listens. `just dev-fake` runs the
UI against a fake interviewer, without calling the CLI.

`just setup` sets up a fresh clone: it installs the dependencies and turns on
the commit hook. Before your first commit of code, also run `pnpm typecheck` in
`grill-room/`: it writes the generated types that lint reads. The hook refuses
a commit that stages a path under `local/`, or a staged file under
`grill-room/` that is not formatted or has a lint finding. In Claude Code, a
second hook formats and lints each file as soon as an agent edits it. That one
needs `jq`, and it does not see edits made by shell commands: those are caught
only at the commit. A branch from before the app was reformatted has to merge
`main` first, or its commits are refused.

`just test` runs the suite at the action boundary without opening a browser or
calling the CLI; `just e2e` walks a session through the real UI against a fake
interviewer; `just check` runs the format check, the typecheck and lint, then
both of those. `just register-project`
registers a repository for session exports from the command line, root
defaulting to the current git top-level. `just --list` shows every recipe, and
`grill-room/DEVELOPING.md` covers the rest.

## Demo

![Grill Room, one interview end to end](docs/media/demo.webp)

[`docs/media/demo.webm`](docs/media/demo.webm) is the full-quality video: a recording of one real
interview (idea, project scout, rounds, a reopen and its stale review, done,
spec, tickets, export) walked through the UI at a watchable pace. Regenerate
it with `just demo` after a UI change; it replays the committed recording in
`grill-room/e2e/fixtures/` through the fake interviewer, so it costs no model
calls.

## Attribution

The skills under `.claude/skills/` are unmodified copies from
[mattpocock/skills](https://github.com/mattpocock/skills), MIT licensed — see
`.claude/skills/LICENSE`. They are kept verbatim on purpose: the experiment
measures them as published, so anything worth changing about them is recorded
as a finding instead of an edit.

Everything else is MIT licensed — see `LICENSE`.
