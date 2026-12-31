# 3. Failures a caller must tell apart are plain typed results

- **Status:** Accepted.
- **Decision key:** `visible-failures`

## Context

The server and action code throws in about 55 places, and a `throw` does not appear in a signature. A caller cannot see from the type that a function can fail, or how. The spike (`docs/spikes/effect-v4.md`, bead gr-rib3.4) built the consistency check twice, with Effect v4 and with a discriminated union in plain TypeScript.

## Decision

Use plain typed results, without Effect.

`docs/agents/typed-results.md` states the convention:
- New code that can fail in ways a caller must tell apart returns a typed result. Existing code changes when it is rewritten for another reason.
- A `switch` over the failure code ends in `satisfies never`, so a new code is a compile error that names it.
- A function whose success value nobody uses takes a required failure handler, or keeps throwing.
- `.claude/templates/delegation/reviewer.md` makes a dropped result a `blocker`.

## Alternatives

- **Effect v4.** It is the only option of the two that stops a dropped result from compiling, and only where the caller is an Effect whose type declares no failure. Its time limit with cancellation is 7 lines, against 21 in plain TypeScript. It would have cost:
  - 88 MB added to `node_modules`, for one package.
  - 188 lines for the spike's code, against 155, with 23 of them only converting between promises and Effects.
  - A second tool to catch a forgotten Effect: `@effect/tsgo`, which installed at 289 MB, and whose Oxlint rules need newer Oxlint versions than this repo pins.
  - Conversions on both sides of each function converted alone, until its callers convert too, which pushes the change outwards to the 85 actions.
- **Keep `throw`.** No new convention and no code to change. It would have cost the visibility: the signature says nothing, and adding an error code to `InterviewerErrorCode` gave 0 compile errors, against at least 1 with either typed version.

## Consequences

- Neither TypeScript nor the linter reports a dropped result, so the review is the only check.
- `typescript/no-floating-promises` reports a call that is never awaited. It is off in this repo, and turning it on belongs to the wider lint ticket.
- A converted function costs its neighbours nothing: each caller checks `ok`, or turns the failure back into a `throw`.
- Look at Effect again if a feature needs several concurrent model calls that are cancelled together, or retries with schedules. The spike tested neither.

## Tickets

- gr-rib3.4: the spike
- gr-rib3.8: the convention, this record and the review check
