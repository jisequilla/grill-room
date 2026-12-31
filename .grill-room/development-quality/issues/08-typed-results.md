# 08: Plain typed results, the convention and its review check

Status: draft
Route: workflow, one lens
Blocked by: 06 merged (both change the reviewer template and its test)

## Intent

Our server and action code throws in about 55 places, and a `throw` does not appear in a signature. The Effect spike (`docs/spikes/effect-v4.md`) compared two ways to make failures visible, and the owner chose plain typed results. This ticket writes the convention down, records the decision, and makes it a review check. It changes no application code.

## Behaviour

`docs/agents/typed-results.md` is one page and says all of this:

| Topic | What the page says |
|---|---|
| When | New code that can fail in ways a caller must tell apart returns a typed result. Existing code changes when it is rewritten for another reason. There is no mass conversion |
| Shape | `type Failure = { code: "rate-limited" \| "timed-out"; message: string }` and `type Result<T> = { ok: true; value: T } \| { ok: false; failure: Failure }`. One failure type with a union in `code`, not one object type per code: with one type per code, the `satisfies never` line below does not compile |
| When a `throw` stays right | A bug or a broken assumption that no caller can act on. Also the edge of an action, where `fail(…)` sets the response |
| Every code handled | A `switch` over the code ends with `default: return failure.code satisfies never;`, so a new code is a compile error that names it |
| Nobody uses the success value | The function takes a required failure handler, `(failure: Failure) => void \| Promise<void>`, and awaits it. Or it keeps throwing |
| Never dropped | A result is checked, returned or passed on. TypeScript and the linter do not report a dropped one, so the reviewer does |

It shows two short examples in TypeScript, each in its own `ts` block: first the types and a function that returns a typed result, then a caller that handles each code with `satisfies never`. The two blocks joined in that order are one complete module, with no imports. It links to the spike and to the decision record.

`docs/adr/0003-plain-typed-results-no-effect.md` follows the sections of `docs/adr/0001-…`: status, decision key (`visible-failures`), context, decision, alternatives, consequences, tickets. The alternatives are Effect v4 and keeping `throw`. Each says what it would have cost, with figures from the spike. It names the condition for looking at Effect again: several concurrent model calls that are cancelled together, or retries with schedules.

`.claude/templates/delegation/reviewer.md` gains one bullet at the end of the list under "What to check":

> - **Typed results.** `docs/agents/typed-results.md` applies to new and rewritten code. A result whose failure is dropped is a `blocker`: a bare `await` or call of a function that returns `{ ok: false, … }`, or a result that is read without checking `ok`. New code that throws a failure its caller must tell apart is a `should-fix`, unless nobody uses the function's success value.

The bullet comes straight after the Names bullet from ticket 06, which stays word for word. Ticket 06's test says that the Names bullet closes the list. That test changes to say that it comes just before the typed results bullet.

`CLAUDE.md` gains a `### Typed results` subsection of one or two sentences that points at the page. It goes after "Domain docs" and before the `BEGIN BEADS INTEGRATION` marker. The "Domain docs" paragraph does not change.

## Pattern to copy

- `docs/agents/naming.md` and its reviewer bullet, from ticket 06.
- The template tests in `grill-room/scripts/delegation-templates.test.ts` that compare a whole line with a constant.

## Acceptance

1. The reviewer template holds the bullet exactly as quoted above, as the last item of the list under "What to check": proved by `grill-room/scripts/delegation-templates.test.ts` › "reviewer.md › the typed results bullet closes the What to check list". It compares the whole line with `toBe`.
2. The Names bullet is still there word for word, directly before the typed results bullet: proved by the changed names-bullet test in the same file. Planted bug: delete the Names bullet.
3. The page's two examples compile: proved by `grill-room/scripts/typed-results-page.test.ts` › "the page's examples type-check under strict settings". It reads the `ts` blocks from the page, joins them, and type-checks them with the installed TypeScript and `strict`. It expects no errors. Planted bug: call a code in the second example's `switch` that is not in the union.
4. A code added to the union is a compile error that names it: same file › "a new failure code stops the example compiling". The test adds `"overloaded"` to the union in memory and expects an error that contains `"overloaded"`. Planted bug: replace the `satisfies never` line in the page with `default: return "";`.

The rest is prose. The reviewer checks it against the Behaviour section.

## Files

- `docs/agents/typed-results.md` (new)
- `docs/adr/0003-plain-typed-results-no-effect.md` (new)
- `.claude/templates/delegation/reviewer.md`
- `grill-room/scripts/delegation-templates.test.ts`
- `grill-room/scripts/typed-results-page.test.ts` (new)
- `CLAUDE.md`

## Builds on

- `docs/spikes/effect-v4.md`, "Recommendation" and "Making a dropped result fail in B".
- `docs/agents/naming.md` from ticket 06.

## Verify

From `grill-room/`: `pnpm test`, `pnpm typecheck` and `pnpm lint`, each exit 0 with no findings. If `pnpm fmt:check` exists by then, it passes too.

## Out of scope

Turning on `typescript/no-floating-promises`: that is the wider lint ticket.

## Merge danger

Two-way door.

## Open questions

None.
