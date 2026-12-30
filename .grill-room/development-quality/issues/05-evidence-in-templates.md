# 05: Tickets ask for evidence that proves the tests work

Status: draft
Route: workflow, one lens
Blocked by: none

## Intent

Of the last eight logged tickets, seven needed a second review round. Two causes repeat, and the ticket could have prevented both:

- **New source files.** Reverting a new file gives an import error, not a failed assertion, so the red run proves nothing (gr-8png.6 and gr-8png.8).
- **Rewritten lines.** A change that re-wraps or moves existing lines makes them count as changed, and mutants survive there because no test covers them (gr-8png.5).

A planted bug answers both: the test must fail with a named small edit applied.

## Behaviour

Four lines change. Each is given in full.

**`ticket.md`**, a new paragraph after the one that starts "An acceptance line that says something never happens", with one blank line on each side:

````text
An acceptance line about behaviour in a new source file also names its planted bug, because reverting a new file gives an import error and proves nothing. When the change re-wraps or moves existing lines, one acceptance line covers what those lines already do. It names its planted bug too, because its test passes with the change reverted. A format-only commit is exempt.
````

**`preflight.md`**, the line that starts `3. **Contradictions.**` becomes:

````text
3. **Contradictions.** The ticket conflicts with itself, with an existing rule in the code, or with a check that enforces it. For example, a prompt rule whose compliant answer the server check refuses. Run each acceptance check against the Behaviour table: it must fail for some input a row forbids and pass for every input a row allows. A check that cannot tell two rows apart, such as a grep that matches both a real citation and a kept example, is a contradiction. So is a table that leaves out a sentence or case the change must also cover. So is an acceptance line that says something never happens but names no planted bug. So is an acceptance line about behaviour in a new source file, or about what re-wrapped or moved lines already do, that names no planted bug. So is a row that cannot fail on its own rule:
````

**`preflight.md`**, the line that starts `4. **Boundary gaps.**` becomes:

````text
4. **Boundary gaps.** The acceptance lines need a file outside the ticket's file list. Or the change re-wraps or moves existing lines, and no acceptance line covers what those lines already do; a format-only commit is exempt.
````

**`.claude/rules/worktrees.md`**, the line that starts `- Each acceptance line names the test that proves it` becomes:

````text
- Each acceptance line names the test that proves it, and that test must fail with the change reverted. A line that says something never happens names a planted bug instead, and its test must fail with that bug applied. The same holds for a line about behaviour in a new source file, or about what re-wrapped or moved lines already do.
````

What the rules mean for a ticket. This table explains the wording. It is not tested, because no code reads these sentences:

| Ticket given to pre-flight | Expected list |
|---|---|
| New source file, acceptance line with no planted bug | 3 |
| New source file, acceptance line with a planted bug | none for this rule |
| New test file over an existing source file, new behaviour, no planted bug | none for this rule: the revert proves it |
| Existing header re-wrapped, no line covering it | 4 |
| Existing header re-wrapped, a line covering it with no planted bug | 3 |
| Existing header re-wrapped, a line covering it with a planted bug | none for this rule |
| A commit that only runs the formatter | none for this rule |

## Pattern to copy

The exact-text tests in `grill-room/scripts/delegation-templates.test.ts`: "the planted-bug paragraph" and "the planted-bug rule".

## Acceptance

Tests in `grill-room/scripts/delegation-templates.test.ts`. Each compares whole lines.

1. `ticket.md` holds the new paragraph two lines below the "never happens" paragraph: proved by › "the new-file and rewritten-line paragraph".
2. Both `preflight.md` lines and the `worktrees.md` line match the text above: proved by › "the planted-bug rule". That test already pins the old text of two of these lines, so its expected strings are updated here. This ticket changes the rule they encode, so the edit is intended.

## Files

`.claude/templates/delegation/ticket.md`, `.claude/templates/delegation/preflight.md`, `.claude/rules/worktrees.md`, `grill-room/scripts/delegation-templates.test.ts`

## Builds on

The four files above.

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint` exit 0.

## Open questions

None.
