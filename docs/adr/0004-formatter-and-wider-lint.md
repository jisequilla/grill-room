# 4. One formatter and wider lint rules, enforced on every change

- **Status:** Accepted.
- **Decision key:** `formatter-and-wider-lint`

## Context

`oxfmt` came with the scaffold, installed and configured, but nothing ran it. The lint spike (`docs/spikes/lint-format.md`, bead gr-rn6) measured formatters and linters on this code and recommended only a linter, `oxlint`, with a single rule. That was adopted.

The spike's case against more:
- Formatting is safe, but nothing in the record shows that a formatting difference has ever cost anything.
- None of the linter runs found a real bug in the current code. One rule would have caught 1 of 82 failed first attempts, and that is the rule we adopted.

The spike also named what would change the answer: the owner deciding that inconsistent wrapping costs review attention.

## Decision

The owner adopts the formatter and a wider set of lint rules, against the spike's recommendation. The reason: a standard minimum, enforced on every change, is worth a one-time cost.

- `oxfmt`, with the configuration the scaffold gave us, formats every file in `grill-room/` that it supports. There is no ignore list, so the framework's skill files and the demo's fixture files are formatted too.
- `pnpm fmt:check` runs in `just check`, in `scripts/verify-wave.sh`, in CI, and in the commands a ticket names.
- The wider lint rules are `oxlint`'s correctness rules, unhandled promises, and the React hooks rules for the app's React code. They arrive in their own ticket.

## Alternatives

- **Only the linter, with its one rule.** This is what the spike recommended, and it adds no cost. It would have left the code with no single format, and the format to each author.
- **Biome.** One tool for both jobs. With its default settings it re-indents 426 files with tabs, and it competes with the formatter the framework already chose.

## Consequences

- **The price is paid without proof of a saving.** The spike's evidence still stands: no formatting difference had cost anything so far. The case is consistency and prevention, not a known set of defects.
- One commit reformats the whole app. `.git-blame-ignore-revs` names it, and `git blame` skips it once a clone has the setup step from `grill-room/DEVELOPING.md`.
- Branches that are open when it merges get conflicts, and line numbers cited before it are out of date.
- One pass of `oxfmt` is not always enough, so `pnpm fmt` repeats until nothing changes.
- A framework upgrade that replaces the skill files is followed by `pnpm fmt`, or the check fails.
- A formatted fixture file moves the lines that the demo recording cites, so the recording is renumbered with it.

## Tickets

- gr-rn6: the lint spike
- gr-rib3.7: the reformat, the format check and this record
