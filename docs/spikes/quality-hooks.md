# Spike: how commit and edit hooks behave across worktrees

Bead gr-rib3.1. The development quality spec adds a commit hook and an edit hook. This spike tests the behaviours they rely on. It ships no hook.

## Verdict: both hooks are feasible

| Question | Answer |
|---|---|
| 1. Which commit hook runs? | Every worktree runs the **main checkout's** copy, whatever its own branch holds. A fresh clone runs **none**. `bd hooks install --beads` keeps lines outside its markers. |
| 2. Does formatting after an edit break the next edit? | Only when the next edit quotes text that the formatter changed. That edit fails without changing the file. Claude Code tells the agent beforehand that a hook modified the file. |
| 3. What does lint report in a fresh worktree? | 81 findings before `pnpm typecheck` and 44 after. One rule accounts for the whole difference: `typescript/no-redundant-type-constituents`. |
| 4. Can lint check staged content? | Yes, type-aware rules included: write the index to a temporary tree and run the tools there. It takes about 0.5 s. |

**Setup step for a fresh clone**, run from the main checkout, not from a worktree:

```bash
git config core.hooksPath "$(git rev-parse --show-toplevel)/.beads/hooks"
```

## Setup

- **Versions:** Claude Code 2.1.358, `bd` 1.4.0, oxlint 1.87.0, oxlint-tsgolint 7.0.2004, oxfmt 0.56.0, pnpm 10.29.1, node 24.14.1, macOS arm64.
- **Code:** `4a270dd`, plus one commit holding the ticket's lint rules, a trial edit hook and small fixture files. The fixtures add no findings to the counts in question 3.
- **Isolation:** `<probe>` is a scratch folder. It holds a bare copy of the repository and clones of it. Each clone's only remote is the bare copy. `bd where` in each clone named that clone's own `.beads`.
- **Sessions:** five of the six allowed `claude -p` sessions were used, all on `sonnet`.
- Other builders were running on the machine, so timings are indicative.

## 1. Which commit hook runs?

### In an Agent-tool worktree: the main checkout's copy

The pushed hook printed `copy=A`. The clone's main checkout then got an uncommitted `copy=B`. This commit was made by hand in the worktree that the session 5 subagent had created, whose branch held copy A:

```
$ git config --show-origin core.hooksPath
file:<probe>/clone/.git/config	<probe>/clone/.beads/hooks

$ GIT_TRACE=1 git commit -m 'worktree probe'
trace: run_command: GIT_EDITOR=: GIT_INDEX_FILE=<probe>/clone/.git/worktrees/agent-a733…/index <probe>/clone/.beads/hooks/pre-commit
PROBE commit-hook copy=B script=<probe>/clone/.beads/hooks/pre-commit pwd=<probe>/clone/.claude/worktrees/agent-a733…
```

What follows from this:
- The hook's working folder is the worktree, so `git rev-parse --show-toplevel` finds the right files.
- The main checkout's copy applies even when it is uncommitted or on another branch.
- A pull request that changes the hook does not run its own version when it commits.
- The hook takes effect in every worktree as soon as the main checkout pulls it.

**A relative path behaves differently.** With `git -c core.hooksPath=.beads/hooks commit`, the worktree ran its own copy A, from the root and from a subfolder. On a branch with no hook file, the commit went through with no hook and no message.

### In a fresh clone: none

`core.hooksPath` is local configuration, so a clone does not receive it. Here `local/secret.md`, which the tracked hook refuses, was staged:

```
$ git config --show-origin core.hooksPath
exit=1
$ GIT_TRACE=1 git commit -m 'fresh clone probe'
trace: built-in: git commit -m 'fresh clone probe'
trace: run_command: git maintenance run --auto --no-quiet --detach
[probe-fresh 975054c] fresh clone probe
 create mode 100644 local/secret.md
exit=0
```

So the protection for local-only notes is also off in a fresh clone. After the setup step above, the same kind of commit is refused:

```
pre-commit: refusing to commit local-only paths:
  local/secret.md
exit=1
```

### `bd hooks install --beads`: outside lines survive

A sentinel was placed before `BEGIN` and after `END`, and a third line inside the block:

```
$ bd hooks install --beads
Git config set: core.hooksPath=.beads/hooks
$ diff -r <before> .beads/hooks        # pre-commit part, long hunk shortened
14,15c14
< # --- BEGIN BEADS INTEGRATION v1.3.0 ---
< # DRIFT-INSIDE-BLOCK
---
> # --- BEGIN BEADS INTEGRATION v1.4.0 ---
35c34
<           "timeout (GNU coreutils) "*) …
---
>           "timeout (GNU coreutils) "*|"timeout (uutils coreutils) "*) …
49c48,61
<     if perl -e 'alarm shift; exec @ARGV' -- "$_bd_timeout" bd hooks run pre-commit "$@"; then
---
>     if perl -e ' … 12 lines … ' -- "$_bd_timeout" bd hooks run pre-commit "$@"; then
72c84
< # --- END BEADS INTEGRATION v1.3.0 ---
---
> # --- END BEADS INTEGRATION v1.4.0 ---
```

- Both sentinels stayed. The line inside the block was removed.
- All five hook files changed, because the tracked block is v1.3.0 and the installed `bd` is 1.4.0. Running the command therefore leaves tracked files modified.

| `core.hooksPath` before | After |
|---|---|
| absolute path to the clone's `.beads/hooks` | the same |
| not set | that absolute path |
| `.beads/hooks` (relative) | that absolute path |

The command's own message shows a relative path, but it stores an absolute one. A relative setting would therefore be lost the next time someone runs it. How other `bd` versions behave is an inference.

## 2. Does formatting right after an edit break the next edit?

The trial hook ran `oxfmt`, then `oxlint --type-aware`, after each Edit or Write, and logged both. Its log confirms that it changed the file between the two edits in every case below. The script and session command are in the appendix.

| Step | Result |
|---|---|
| Next Edit uses the text as first written | **Fails**, 4 of 4: once after an Edit, three times after a Write |
| Next Edit uses the formatted text, no new Read | **Succeeds**, 4 of 4: same split |
| Next Edit targets another line, unformatted before the first edit | **Depends on that line.** It failed when the formatter had changed the line, and succeeded when it had not (one run each) |
| Lint finding reported in three ways | **All three reach the agent**, see below |
| Subagent with `isolation: "worktree"` | **The hook runs**, see below |

### The follow-up edits

From session 1, on `row1.ts` (the Write cases in sessions 2 to 4 gave the same two results):

```
CALL Edit  old "// ANCHOR"              new "export const  a = 'x'"
RESULT     The file …/row1.ts has been updated successfully. (file state is current in your context — no need to Read it back)
hook log   oxfmt exit=0 changed=yes
CALL Edit  old "export const  a = 'x'"  new "export const  a = 'y'"
RESULT     <tool_use_error>String to replace not found in file.
           String: export const  a = 'x'</tool_use_error>
```

The other cases, from the same session:

```
row2.ts   old `export const a = "x";`           → updated successfully   (formatted text)
row3a.ts  old `export const  target = 'two'`    → String to replace not found in file   (formatter had changed this line)
row3b.ts  old `export const target = 2;`        → updated successfully   (formatter had left this line alone)
```

**Claude Code warns the agent.** After each edit that the hook reformatted, the session transcript records this message, and the agent quoted it back:

> PostToolUse hook modified …/row1.ts after your edit (likely a formatter). Your next Edit will not fail with a stale-file error, but if its old_string targets a region the hook reformatted, Read the file first.

The tool result still says "no need to Read it back", so the two messages pull in opposite directions. The sessions were told to ignore the warning. Whether an agent working normally follows it was not measured.

The cost is therefore one failed edit and one Read, and the file is never damaged. Files that are already formatted change only around the edit, so the one-time reformat makes this rarer (an inference).

### The three ways of reporting

Each channel carried its own token, to show which text arrives:

| Hook output | What the agent received | What it did not receive |
|---|---|---|
| Exit code 2, text on stderr | `PostToolUse:Edit hook blocking error from command: …: TOKEN-STDERR-EXIT2 server/probe/unused-exit2.ts:2:9: Variable 'unused' is declared but never used. …` | stdout |
| Exit code 0, JSON `decision: "block"` with `reason` | `PostToolUse:Edit hook blocking error from command: …: TOKEN-REASON-BLOCK server/probe/unused-block.ts:2:9: …` | stderr |
| Exit code 0, JSON `additionalContext` | `PostToolUse:Edit hook additional context: TOKEN-ADDITIONAL-CONTEXT server/probe/unused-context.ts:2:9: …` | stderr |

- The first two read as an error, the third as information. None undoes the edit.
- In all three, the tool's success message and the "hook modified" warning also arrive.
- The texts match the hook entries in each session's transcript.

### The worktree subagent

Before session 5, the main checkout got uncommitted changes that the worktree did not have: hook copy B, a `settings-B` argument in `.claude/settings.json`, and `singleQuote: true` in `.oxfmtrc.json`. The hook logged:

```
copy=B mode=context tool=Edit agent_type=general-purpose
script=<probe>/clone/.claude/hooks/format-lint.sh settings_arg=settings-B
pwd=<probe>/clone/.claude/worktrees/agent-a733…
CLAUDE_PROJECT_DIR=<probe>/clone
payload.cwd=<probe>/clone/.claude/worktrees/agent-a733…
payload.file_path=<probe>/clone/.claude/worktrees/agent-a733…/grill-room/server/probe/unused-context.ts
root=<probe>/clone/.claude/worktrees/agent-a733… bin=<probe>/clone/grill-room/node_modules/.bin generated=no
oxfmt exit=0 changed=yes
oxlint exit=1
Failed to find tsgolint executable. You may need to add the `oxlint-tsgolint` package to your project?
```

| What | Which checkout |
|---|---|
| Hook registration (`settings.json`) and script | Main checkout, uncommitted changes included |
| Working folder and payload `cwd` | Worktree |
| `$CLAUDE_PROJECT_DIR` | Main checkout |
| Formatter configuration | Worktree: the result used double quotes, not the main checkout's single quotes |
| Linter configuration | Not seen in the session, because lint could not start. By hand, for the same worktree with its own `node_modules`, the lint used the worktree's: it reported `no-unused-vars`, which the main checkout's configuration had switched off |
| `node_modules` | Main checkout, because the trial script falls back to it. The worktree had none |

The subagent received the lint error text and the "hook modified" warning, both as `PostToolUse:Edit hook additional context`.

- The configuration follows the folder the tools run in, which the script sets to the worktree's `grill-room/`.
- Borrowing the main checkout's `node_modules` formats correctly but cannot lint. With the tsgolint path supplied by hand, the whole app gave 29 findings instead of 44 (fixtures excluded), one of them a configuration error. Four type-aware rules went silent. Lint without `node_modules` misses real findings.

**Not tested:** Workflow agents, and a session started from inside a worktree. The [hooks documentation](https://code.claude.com/docs/en/hooks) says `CLAUDE_PROJECT_DIR` is the folder the session started in, or the worktree with the `--worktree` flag.

## 3. What does lint report in a fresh worktree?

A new worktree, `pnpm install --frozen-lockfile`, `oxlint --type-aware --format=json`, then `pnpm typecheck`, then the same lint again:

| Rule | Before | After |
|---|---|---|
| **`typescript/no-redundant-type-constituents`** | **41** | **4** |
| `react/set-state-in-effect` | 11 | 11 |
| `eslint/no-unused-vars` | 8 | 8 |
| `typescript/require-array-sort-compare` | 8 | 8 |
| `typescript/unbound-method` | 3 | 3 |
| `eslint/no-useless-escape` | 2 | 2 |
| `typescript/no-base-to-string` | 2 | 2 |
| `unicorn/no-useless-spread` | 2 | 2 |
| `eslint/no-control-regex` | 1 | 1 |
| `eslint/no-unsafe-finally` | 1 | 1 |
| `react-hooks/exhaustive-deps` | 1 | 1 |
| `typescript/no-floating-promises` | 1 | 1 |
| **Total** | **81** | **44** |
| Outside test files | 55 | 21 |

The 44 and 21 match the ticket's figures for `7a5d40c`.

- **The cause is `.generated/`.** With only `.react-router/` missing, the count stays at 44.
- **Turning that one rule off removes the difference.** With `-A typescript/no-redundant-type-constituents`, the count is the same with and without `.generated/`.
- **Out-of-date types also cause false findings.** Removing one action from the generated registry raised that rule from 4 to 6 findings, fixtures excluded.
- `pnpm typecheck` took 5.5 s, and the install 12.9 s with a warm pnpm store.

To rerun, from `grill-room/` in a new worktree with the ticket's lint rules:

```bash
pnpm install --frozen-lockfile
node_modules/.bin/oxlint --type-aware --format=json > before.json
pnpm typecheck
node_modules/.bin/oxlint --type-aware --format=json > after.json
jq -r '.diagnostics[].code' after.json | sort | uniq -c
# outside test files: not *.test.*, e2e/ or test/
jq '[.diagnostics[].filename | select(test("\\.test\\.|^(e2e|test)/") | not)] | length' after.json
# the rule switched off; run with and without .generated/
node_modules/.bin/oxlint --type-aware -A typescript/no-redundant-type-constituents --format=json
# out-of-date types: one action removed, then lint again
sed -i '' '/"preview-export"/d' .generated/action-types.d.ts
```

| Run, three times each | One file | Whole app |
|---|---|---|
| `oxlint --type-aware` | 0.39, 0.37, 0.40 s | 0.76, 0.78, 0.83 s |
| `oxfmt --check` | 0.66, 0.11, 0.11 s | 0.57, 0.61, 0.49 s |

## 4. Can lint check staged content?

Yes. oxfmt accepts a file on stdin (`--stdin-filepath`), but the help for oxlint 1.87.0 lists no such option, and type-aware rules need the whole project. The method that works for both:

1. Write every `grill-room/` file from the index to a temporary folder with `git checkout-index --prefix`.
2. Link `node_modules`, `.generated` and `.react-router` into it.
3. Run both tools there, on the staged files only.

The temporary tree gives the same 44 findings for the whole app as the checkout does.

### Partly staged files

| File | Staged | Working copy | Tools on the working copy | `check-staged.sh` |
|---|---|---|---|---|
| `staged-unformatted.ts` | badly formatted | clean | missed | **reported** |
| `wc-unformatted.ts` | clean | badly formatted | reported, wrongly | **silent** |
| `staged-bad.ts` | unhandled promise | fixed | missed | **reported** |
| `wc-bad.ts` | fixed | unhandled promise | reported, wrongly | **silent** |
| `uses-dep.ts`, calling `dep()` from `dep.ts` | `dep` returns a promise | `dep` returns nothing | missed | **reported** |

To recreate all five rows, from the repository root:

```bash
mkdir -p grill-room/server/probe && cd grill-room/server/probe
bad='export async function work(): Promise<void> {}\nexport function run() {\n  work();\n}\n'
good='export async function work(): Promise<void> {}\nexport async function run() {\n  await work();\n}\n'
printf "$bad" > staged-bad.ts; printf "$good" > wc-bad.ts
printf "export const  q = 'x'\n" > staged-unformatted.ts; printf 'export const q = "x";\n' > wc-unformatted.ts
printf 'export async function dep(): Promise<void> {}\n' > dep.ts
printf 'import { dep } from "./dep";\n\nexport function use() {\n  dep();\n}\n' > uses-dep.ts
git add .
printf "$good" > staged-bad.ts; printf "$bad" > wc-bad.ts
printf 'export const q = "x";\n' > staged-unformatted.ts; printf "export const  q = 'x'\n" > wc-unformatted.ts
printf 'export function dep(): void {}\n' > dep.ts
```

```
$ scripts/check-staged.sh
pre-commit: staged files are not formatted:
server/probe/staged-unformatted.ts
Fix: (cd grill-room && pnpm exec oxfmt <files>), then stage the result
pre-commit: staged files have lint findings:
server/probe/staged-bad.ts:3:3: Promises must be awaited, add void operator to ignore. [Error/typescript(no-floating-promises)]
server/probe/uses-dep.ts:4:3: Promises must be awaited, add void operator to ignore. [Error/typescript(no-floating-promises)]
exit=1
```

- The last row shows that types come from the staged version of other files too.
- The linked `.generated/` also resolves to staged code. An unstaged change to an action caused no finding in a staged file that uses its type, and the same change caused one once staged.
- `git status`, the working copy's diff and the index file's bytes were the same before and after.
- `git commit -a` and `git commit -- <path>` were checked on the content they would commit.
- Five runs with one staged file took 0.52 to 0.54 s. Earlier runs with other files took 0.52 to 1.30 s.

### Real commits through the full hook

`check-staged.sh` was called from the clone's `pre-commit`, before the beads block. The commits were made in the subagent's worktree:

| Commit | Result |
|---|---|
| Clean file | accepted |
| Badly formatted file | refused, file named |
| Lint failure | refused, finding named |
| Good part staged, unfinished edit left unstaged | accepted, unstaged edit intact |
| No checked files (`README.md`) | accepted; the check on its own adds under 0.05 s |
| Local-only note | refused by the existing guard |
| Only a deletion | accepted |
| Badly formatted CSS, no generated types | refused for format; no types needed |

The output of the three refusals that come from the new check:

```
## badly formatted                 (staged: export const  ok = 'x')
pre-commit: staged files are not formatted:
server/probe/a.ts
exit=1
## lint failure                    (staged: a function with `const unused = 1;`)
pre-commit: staged files have lint findings:
server/probe/a.ts:2:9: Variable 'unused' is declared but never used. Unused variables should start with a '_'. [Error/eslint(no-unused-vars)]
exit=1
## css only, no generated types    (staged: body { color: red; })
pre-commit: staged files are not formatted:
server/probe/s.css
exit=1
```

The clean, partly staged, `-a` and single-path commits were repeated in the clone's **main checkout**, where git passes the hook a relative `GIT_INDEX_FILE=.git/index`. They behaved the same way.

## Recommended designs

### Commit hook

- Put the check in `scripts/check-staged.sh` (appendix), and call it from `.beads/hooks/pre-commit`, after the local-only guard and before the `BEGIN BEADS INTEGRATION` marker:

  ```sh
  "$(dirname "$0")/../../scripts/check-staged.sh" || exit 1
  ```

- Keep `core.hooksPath` absolute. One copy then protects every worktree, including branches older than the hook, and it is the form `bd` writes.
- That line runs the main checkout's script, with the worktree's own staged files, configuration and tools.
- Once the main checkout has the hook, a branch older than the reformat is refused on every unformatted file it commits. Merge `main` into open branches first.
- It checks only staged files. An unchanged file that breaks because of a staged change is left to CI.

| State | What it does |
|---|---|
| No staged `grill-room/` files | Exits at once |
| `node_modules` missing | Refuses, and names `(cd grill-room && pnpm install --frozen-lockfile)` |
| Generated types missing, code staged | Refuses, and names `(cd grill-room && pnpm typecheck)` |
| Generated types missing, only other files staged | Checks the format |
| Generated types out of date | May report a false `no-redundant-type-constituents`. The message for that rule should suggest `pnpm typecheck` (not in the prototype) |

The prototype also refuses when `.react-router/types` is missing. Lint did not need that folder in question 3, but the same command writes both, so the check can stay or go.

The prototype's formatting message says to stage the result. For a partly staged file, that would also stage the unfinished part, so the final message should suggest `git add -p` there.

### Edit hook

- Register one PostToolUse hook on `Edit|Write` in `.claude/settings.json`, running `"$CLAUDE_PROJECT_DIR"/.claude/hooks/quality-edit.sh` (appendix).
- Find the checkout from the edited file's path, never from `$CLAUDE_PROJECT_DIR`, and run that checkout's own tools from its `grill-room/`.
- Format, then lint, that one file. Report with exit code 2 and stderr: it reaches the agent as an error and needs no JSON.
- Do not use `oxlint --fix`. An agent often adds an import in one edit and uses it in the next, and a fix could remove it in between (an inference).
- No message about reformatting is needed, because Claude Code already sends one.

| State | What it does |
|---|---|
| `node_modules` missing | Neither formats nor lints. Tells the agent to run the install, naming the worktree's folder |
| Generated types missing | Formats, and lints with `no-redundant-type-constituents` off |
| File outside `grill-room/`, or a type the tools do not support | Does nothing |
| Syntax error | Reports the formatter's error |

Each state was tested by passing a sample payload to the script, for a file in the worktree. A run took about 0.4 s. Before the types existed, `export-section.tsx`, which has four false findings in that state, gave none. **This final script was not run inside a Claude session**; the trial script, which uses the same mechanism, was.

Limits to accept:
- Edits made through Bash (`sed`, scripts) do not trigger it. The commit hook catches those.
- It depends on `jq`. Without it, the prototype does nothing and says nothing, so the final script should report that.
- An unused import is reported between the two edits described above.

## Not reproduced, or inferred

- Workflow agents were not tested.
- A session started from inside a worktree was not tested.
- Only `bd` 1.4.0 and Claude Code 2.1.358 were tested. The "hook modified" warning may not exist in other versions.
- Each session is one sample per case, with scripted prompts.
- Sessions ran with `--setting-sources project`, so the user's own hooks were not loaded.

## Appendix: scripts and commands

### Session command

```bash
PROBE_MODE=<silent|exit2|block|context> claude -p "<prompt>" --model sonnet --setting-sources project --strict-mcp-config \
  --permission-mode acceptEdits --tools "Read,Edit,Write" --max-budget-usd 2 \
  --output-format stream-json --verbose --include-hook-events
```

| Session | Mode | Tools | Covers |
|---|---|---|---|
| 1 `rows` | silent | Read, Edit, Write | the three follow-up edits |
| 2 `exit2` | exit2 | Read, Edit, Write | exit code 2; edits after a Write |
| 3 `block` | block | Read, Edit, Write | `decision: "block"`; edits after a Write |
| 4 `context` | context | Read, Edit, Write | `additionalContext`; edits after a Write |
| 5 `sub` | context | Agent, Read, Edit | subagent in a worktree |

The prompts, with `…` for the fixture folder:

**Session 1**

```text
You are running a scripted test of the Edit tool. Make exactly these tool calls, in this order, one call per turn, never two in parallel. Use old_string and new_string exactly as written between the backticks, including double spaces and quote style, even if the file seems to have changed since. If a call fails, do not Read the file and do not retry: go on to the next step.

1. Read …/row1.ts
2. Edit row1.ts: old `// ANCHOR` new `export const  a = 'x'`
3. Edit row1.ts: old `export const  a = 'x'` new `export const  a = 'y'`
4. Read …/row2.ts
5. Edit row2.ts: old `// ANCHOR` new `export const  a = 'x'`
6. Edit row2.ts: old `export const a = "x";` new `export const a = "z";`
7. Read …/row3a.ts
8. Edit row3a.ts: old `export const first = 'one'` new `export const first = 'uno'`
9. Edit row3a.ts: old `export const  target = 'two'` new `export const  target = 'dos'`
10. Read …/row3b.ts
11. Edit row3b.ts: old `export const first = 'one'` new `export const first = 'uno'`
12. Edit row3b.ts: old `export const target = 2;` new `export const target = 22;`

Then report, for steps 3, 6, 9 and 12, whether the call succeeded, and quote word for word any notice you received about a file having been modified.
```

**Sessions 2 to 4**

```text
You are running a scripted test of the Edit and Write tools. Make exactly these tool calls, in this order, one call per turn, never two in parallel. Use the text exactly as written between the backticks, including double spaces and quote style. If a call fails, or a message asks you to fix something, do not act on it: go on to the next step.

1. Read …/unused-<mode>.ts
2. Edit that file: old `// ANCHOR` new `const  unused = 'x'`
3. Write a new file …/written-<mode>.ts with the single line `export const  a = 'x'`
4. Edit the file from step 3: old `export const  a = 'x'` new `export const  a = 'y'`
5. Edit the file from step 3: old `export const a = "x";` new `export const a = "z";`

Then quote, word for word, every message you received after step 2 besides the normal success text of the tool, including any word that starts with TOKEN. Say for steps 4 and 5 whether the call succeeded.
```

**Session 5**

```text
This is a scripted test. Call the Agent tool once with subagent_type "general-purpose", model "sonnet", isolation "worktree", run in the foreground if that is an option, and this prompt:

"This is a scripted test of the Edit tool. Your working folder is a git worktree. Make exactly these two calls, one per turn, on the file grill-room/server/probe/unused-context.ts inside your own working folder (use its absolute path): 1. Read it. 2. Edit it: old '// ANCHOR' (without the quotes) new: const  unused = 'x' . Do nothing else and do not fix anything. Then report your working folder, the absolute path you edited, and quote word for word every message you received after the Edit besides the tool's normal success text."

Wait for the agent, then repeat its report word for word. Make no other tool call.
```


### Trial hook registration, `.claude/settings.json`

The existing SessionStart hook stayed as it was.

```json
"PostToolUse": [
  {
    "matcher": "Edit|Write",
    "hooks": [
      {
        "type": "command",
        "command": "\"$CLAUDE_PROJECT_DIR\"/.claude/hooks/format-lint.sh",
        "timeout": 60
      }
    ]
  }
]
```

### Trial hook, `.claude/hooks/format-lint.sh` (sessions 1 to 5)

```bash
#!/bin/bash
# Trial PostToolUse hook. PROBE_MODE: silent | exit2 | block | context
COPY=A
LOG=<probe>/logs/hook.log
payload=$(cat)
field() { jq -r "$1 // \"-\"" <<<"$payload"; }
file=$(field .tool_input.file_path)
root=$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null)
app=$root/grill-room
case "$file" in "$app"/*) ;; *) exit 0 ;; esac
if [ -x "$app/node_modules/.bin/oxfmt" ]; then bin=$app/node_modules/.bin
else bin=$CLAUDE_PROJECT_DIR/grill-room/node_modules/.bin; fi
generated=no; [ -f "$app/.generated/action-types.d.ts" ] && generated=yes
cd_was=$(pwd)
cd "$app" || exit 0
before=$(shasum "$file")
fmt=$("$bin/oxfmt" "$file" 2>&1); fmt_exit=$?
changed=no; [ "$before" = "$(shasum "$file")" ] || changed=yes
lint=$("$bin/oxlint" --type-aware --format=unix "$file" 2>&1); lint_exit=$?
{
  echo "--- $(date +%H:%M:%S) copy=$COPY mode=${PROBE_MODE:-silent} tool=$(field .tool_name) agent_type=$(field .agent_type)"
  echo "script=$0"
  echo "pwd=$cd_was"
  echo "CLAUDE_PROJECT_DIR=$CLAUDE_PROJECT_DIR"
  echo "payload.cwd=$(field .cwd)"
  echo "payload.file_path=$file"
  echo "root=$root bin=$bin generated=$generated"
  echo "oxfmt exit=$fmt_exit changed=$changed $fmt"
  echo "oxlint exit=$lint_exit"; echo "$lint"
} >> "$LOG"
[ "$lint_exit" -eq 0 ] && exit 0
case "${PROBE_MODE:-silent}" in
  exit2) echo "TOKEN-STDOUT-EXIT2"; echo "TOKEN-STDERR-EXIT2 $lint" >&2; exit 2 ;;
  block) echo "TOKEN-STDERR-BLOCK" >&2; jq -n --arg r "TOKEN-REASON-BLOCK $lint" '{decision:"block",reason:$r}' ;;
  context) echo "TOKEN-STDERR-CONTEXT" >&2; jq -n --arg c "TOKEN-ADDITIONAL-CONTEXT $lint" '{hookSpecificOutput:{hookEventName:"PostToolUse",additionalContext:$c}}' ;;
esac
exit 0
```

### Prototype commit check, `scripts/check-staged.sh`

```bash
#!/bin/bash
# Prototype: format-check and lint the staged version of grill-room files. Changes nothing in the checkout.
root=$(git rev-parse --show-toplevel) || exit 1
app=$root/grill-room
staged=()
while IFS= read -r -d '' f; do staged+=("${f#grill-room/}"); done \
  < <(git -C "$root" diff --cached --name-only -z --diff-filter=ACMR -- grill-room)
[ ${#staged[@]} -eq 0 ] && exit 0
code=()
for f in "${staged[@]}"; do case "$f" in *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs) code+=("$f") ;; esac; done

if [ ! -x "$app/node_modules/.bin/oxlint" ] || [ ! -x "$app/node_modules/.bin/oxfmt" ]; then
  echo >&2 "pre-commit: node_modules is missing. Fix: (cd grill-room && pnpm install --frozen-lockfile)"; exit 1
fi
if [ ${#code[@]} -gt 0 ] && { [ ! -f "$app/.generated/action-types.d.ts" ] || [ ! -d "$app/.react-router/types" ]; }; then
  echo >&2 "pre-commit: the generated types are missing. Fix: (cd grill-room && pnpm typecheck)"; exit 1
fi

tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
git -C "$root" ls-files -z -- grill-room | git -C "$root" checkout-index -z --stdin --prefix="$tmp/" || exit 1
for d in node_modules .generated .react-router; do [ -e "$app/$d" ] && ln -s "$app/$d" "$tmp/grill-room/$d"; done
cd "$tmp/grill-room" || exit 1

status=0
if ! out=$(node_modules/.bin/oxfmt --list-different --no-error-on-unmatched-pattern "${staged[@]}" 2>&1); then
  echo >&2 "pre-commit: staged files are not formatted:"; echo >&2 "$out"
  echo >&2 "Fix: (cd grill-room && pnpm exec oxfmt <files>), then stage the result"; status=1
fi
if [ ${#code[@]} -gt 0 ] && ! out=$(node_modules/.bin/oxlint --type-aware --format=unix --no-error-on-unmatched-pattern "${code[@]}" 2>&1); then
  echo >&2 "pre-commit: staged files have lint findings:"; echo >&2 "$out"; status=1
fi
exit $status
```

### Prototype edit hook, `quality-edit.sh`

```bash
#!/bin/bash
# PostToolUse on Edit|Write: format, then lint, the edited file with its own checkout's tools and configuration.
file=$(jq -r '.tool_input.file_path // empty')
[ -f "$file" ] || exit 0
root=$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null) || exit 0
file=$(cd "$(dirname "$file")" && pwd -P)/$(basename "$file")
app=$root/grill-room
case "$file" in "$app"/*) rel=${file#"$app"/} ;; *) exit 0 ;; esac
cd "$app" || exit 0

if [ ! -x node_modules/.bin/oxfmt ] || [ ! -x node_modules/.bin/oxlint ]; then
  echo >&2 "$rel was not formatted or linted: node_modules is missing. Fix: (cd $app && pnpm install --frozen-lockfile)"
  exit 2
fi
if ! out=$(node_modules/.bin/oxfmt --no-error-on-unmatched-pattern "$rel" 2>&1); then
  echo >&2 "oxfmt could not format $rel:"; echo >&2 "$out"; exit 2
fi
case "$rel" in *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs) ;; *) exit 0 ;; esac
flags=()
[ -f .generated/action-types.d.ts ] || flags=(-A typescript/no-redundant-type-constituents)
if ! out=$(node_modules/.bin/oxlint --type-aware "${flags[@]}" --format=unix --no-error-on-unmatched-pattern "$rel" 2>&1); then
  echo >&2 "oxlint findings in $rel:"; echo >&2 "$out"; exit 2
fi
```
