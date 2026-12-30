# 05: Tickets ask for evidence that proves the tests work

Status: draft
Route: workflow, one lens
Blocked by: none

## Intent

Of the last eight logged tickets, seven needed a second review round. Two causes repeat, and the ticket could have prevented both:

- **New files.** Reverting a new file gives an import error, not a failed assertion, so the red run proves nothing (gr-8png.6 and gr-8png.8).
- **Rewritten lines.** A change that re-wraps or moves existing lines makes them count as changed, and mutants survive there because no test covers them (gr-8png.5).

## Behaviour

| Template | Line added, exactly |
|---|---|
| `ticket.md`, in Acceptance, after the paragraph that starts "An acceptance line that says something never happens" | `An acceptance line about behaviour in a new file also names its planted bug, because reverting a new file gives an import error and proves nothing. When the change re-wraps or moves existing lines, one acceptance line covers what those lines already do.` |
| `preflight.md`, in list 3 (Contradictions), after "So is an acceptance line that says something never happens but names no planted bug." | `So is an acceptance line about behaviour in a new file that names no planted bug.` |
| `preflight.md`, in list 4 (Boundary gaps), after its first sentence | `Or the change re-wraps or moves existing lines, and no acceptance line covers what those lines already do.` |

| Ticket given to pre-flight | Expected list |
|---|---|
| New file, acceptance line with no planted bug | 3 |
| New file, acceptance line with a planted bug | none for this rule |
| Existing file, new behaviour, no planted bug | none for this rule: the revert proves it |
| Existing header re-wrapped, no line covering it | 4 |

## Pattern to copy

The exact-text tests in `grill-room/scripts/delegation-templates.test.ts`, such as "the planted-bug bullet".

## Acceptance

1. `ticket.md` holds the new paragraph right after the "never happens" paragraph: proved by `grill-room/scripts/delegation-templates.test.ts` › "ticket.md: new files and rewritten lines".
2. `preflight.md` list 3 holds the new sentence in that position: same file › "preflight.md: a new file needs a planted bug".
3. `preflight.md` list 4 holds the new sentence in that position: same file › "preflight.md: rewritten lines need a test".

Each test compares the whole paragraph or list item with `toBe`.

## Files

`.claude/templates/delegation/ticket.md`, `.claude/templates/delegation/preflight.md`, `grill-room/scripts/delegation-templates.test.ts`

## Builds on

The three files above.

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint` exit 0.

## Open questions

None.
