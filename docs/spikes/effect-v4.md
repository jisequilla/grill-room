# Spike: Effect v4 against plain typed results

Bead gr-rib3.4. A function that throws does not say so in its type. This spike builds the consistency check, from the Claude command to the accepted result, twice: version A with Effect v4 (`effect@4.2.3`, the `latest` tag on npm when it was installed) and version B in plain TypeScript with a discriminated union. Both add a time limit to each call of the Claude command.

## Recommendation: adopt plain typed results

Use them for new code that can fail in ways a caller must tell apart, and for existing code when it is rewritten. Do not adopt Effect now.

- **Both catch a new failure code.** Today's code compiles with 0 errors. A and B both stop.
- **Only Effect catches a dropped result.** A caller that runs the call and ignores its result stops compiling in A, if the caller's type declares no failure. In B it compiles, and the failure is lost. This matters most for calls whose success value nobody uses, such as writes: nothing else leads the caller to look at the result. Today's `throw` would still surface there, so for those calls a plain result is a step back unless something forces the check.
- **B is smaller here.** B is 155 lines and A is 188. 23 of A's lines only convert between promises and Effects; B has none.
- **B needs no new package.** Effect adds 88 MB to `node_modules`. Both need a check for a call that is never run or awaited. For B it is `typescript/no-floating-promises`, which the installed Oxlint has but this repo has turned off. For A it is `@effect/tsgo`, a second tool. Its compiler supports this repo's TypeScript; its Oxlint rules need newer Oxlint versions than this repo pins.
- **Effect won one part clearly.** The time limit with cancellation is 7 lines in A and 21 in B. One time limit does not pay for the rest.

Plain results need these rules with them:

1. **Turn on `typescript/no-floating-promises`.** It reports a call that is never awaited. On `spike/effect-v4` it has 1 finding in the whole app.
2. **Have reviewers check for ignored results.** No rule in the installed Oxlint reports them.
3. **For a call whose success value nobody uses, take the failure handler as a required argument**, or keep throwing. Leaving out a required handler is a compile error. See "Making a dropped result fail in B".

Look at Effect again if a feature needs several concurrent model calls that are cancelled together, or retries with schedules. Neither was tested here.

Four things limit this evidence:

- **The fixed signatures favour B.** The ticket makes both parts return promises, so A enters and leaves Effect in each part. If both parts and their callers were Effects, the conversions between them would go, and the ones at the app's edge would stay.
- **The result shape favours B too.** Both parts return `{ ok: false, failure }`, which is B's own result type. A has to turn its tagged errors into it.
- **The agent comparison says nothing about either style.** Neither agent had to open the A or B code (question 6).
- **The builder is more fluent in plain TypeScript.** See "How the two were built".

## Comparison

| | Today | A: Effect v4 | B: plain TypeScript |
|---|---|---|---|
| Failures visible in the type | No | Yes, inside Effect code; lost at `runPromise` | Yes |
| Compile errors after adding a code | 0 | 1, and it names the new code | 1 as built, without the name; 2 with `satisfies never`, one of which names it |
| Compile error when the result is dropped | Not applicable: a `throw` still surfaces | Yes, where the caller declares no failure | No |
| Shared tests | Not applicable: no time limit | 14 of 14 | 14 of 14 |
| Lines, without blanks and comments | Not compared: today's code serves every request kind | 188 | 155 |
| Lines that only convert at a boundary | 0 | 23 | 0 |
| Time limit with cancellation | None | 7 lines | 21 lines |
| Test effort | Not applicable | One shared file and one fake clock | The same |
| Learning cost for this builder | None | The v4 pages and type files read first; some v3 names have changed | None |
| Existing tests passing unedited, once wired in | 4,618 of 4,618 | 4,618 of 4,618 | 4,618 of 4,618 |
| `pnpm typecheck`, median of 6 | 2.22 s | 2.28 s | 2.25 s |
| Added to `node_modules` | 0 | 88 MB | 0 |
| Check for a call never run or awaited | `no-floating-promises`, off today | `@effect/tsgo`, not installed; also `no-floating-promises` for `runPromise` | `no-floating-promises`, off today |
| Agent task: tests and typecheck on first attempt | Not run | Pass | Pass |
| Agent task: diff | Not run | +45 −1, in 4 files | +4, in 2 files |

## Where the code is

| Branch | Commit | Holds |
|---|---|---|
| `spike/effect-v4` | [`56ac44d`](https://github.com/jisequilla/grill-room/tree/56ac44da3064bf09c521c7a1102a7dbb1bc44a04) | Both versions and the shared tests, not wired in |
| `spike/effect-v4-a` | [`8fbe806`](https://github.com/jisequilla/grill-room/tree/8fbe806af1ee8cde01463244d47a490388f35362) | A wired in |
| `spike/effect-v4-b` | [`a0e8927`](https://github.com/jisequilla/grill-room/tree/a0e892783dc33256fe5c725f17ee3c1975b5f946) | B wired in |

The new code is in `grill-room/server/typed-failures/`: `contract.ts` (the shared types and conversions), `effect/` (A), `plain/` (B) and `typed-failures.test.ts`. The wired branches differ from each other in two import lines, and also hold the version they do not use.

### Shared tests

`pnpm vitest --run server/typed-failures --reporter=verbose` on `spike/effect-v4` runs one file against both versions. The first 11 names are the ticket's rows, in its order:

```
accepts valid, supported findings
stops after one call on a 429 on stderr
stops after one call on not logged in on stderr
stops after one call on text that matches no pattern
stops after one call on a spawn error ENOENT
stops after one call on output that is not JSON
stops after one call on JSON that does not fit the result schema
sends an unsupported quote back once, then accepts
keeps the supported findings of a third unsupported answer
stops a call with no reply at the limit, and aborts its signal
limits each call, not the whole check
still reads timed-out when the runner answers the abort with an outcome of its own
rejects with the recorder's own error, unwrapped
carries the call's cost on success and on failure
```

Each passes under `A (Effect)` and under `B (plain)`:

```
 Test Files  1 passed (1)
      Tests  28 passed (28)
```

To check that the tests can fail, the abort was removed from B, and the signal from A's call to the runner. Five tests failed: four for A and one for B. The time-limit row was among them for both:

```
 FAIL  … > A (Effect) > stops a call with no reply at the limit, and aborts its signal
AssertionError: expected undefined to be true // Object.is equality
 FAIL  … > B (plain) > stops a call with no reply at the limit, and aborts its signal
AssertionError: expected false to be true // Object.is equality
```

Two things the shared tests do not check, each confirmed by a planted change that left all 28 passing:

- **When a call times out.** They check that it does. With both limits multiplied by 1.5, nothing fails.
- **The conversation id carried to the next attempt.** With `conversationId = null` after each attempt in both versions, nothing fails. The consistency check never resumes a conversation, so its behaviour does not depend on this.

One set of Vitest fake timers drove both versions, so neither was easier to test. Effect has its own [TestClock](https://effect.website/docs/v4/testing/testclock), which was not needed.

## Question 1: which failures must a caller handle?

All six codes, in both versions: `acceptFindings` lists every code that stops the check.

- **A** lists them in `Effect.catchTag`, which [removes each handled error from the resulting type](https://effect.website/docs/v4/error-management/expected-errors/#catchtag). The function's return type allows no failure to remain.
- **B** lists them in a `switch` with no default, in a function that must return a value.

The same uncommitted line, `| "overloaded"`, was then added to `InterviewerErrorCode` on `main`'s code and on both wired branches, and `pnpm typecheck` was run:

| Code | Errors | Output |
|---|---|---|
| Today (`4a270dd`) | 0 | `exit 0` |
| A | 1 | `effect/accept-findings.ts(60,3): error TS2322: Type 'Effect<Accepted \| Failed, { readonly _tag: "overloaded"; readonly failure: Failure; }, never>' is not assignable to type 'Effect<Accepted \| Failed, never, never>'.` |
| B | 1 | `plain/accept-findings.ts(6,43): error TS2366: Function lacks ending return statement and return type does not include 'undefined'.` |

Both wired branches hold both versions, so each reported both errors. The table assigns each error by its path. Each version has one place that handles codes, so the count shows that the compiler asks, not how often.

B's error does not name the new code because of how B was written, not because of a limit in plain TypeScript. With `default: return failure.code satisfies never;` added to its `switch`, the same edit gives two errors, and the second names the code:

```
plain/accept-findings.ts(16,7): error TS2322: Type 'string' is not assignable to type 'Failed'.
plain/accept-findings.ts(16,27): error TS1360: Type '"overloaded"' does not satisfy the expected type 'never'.
```

Neither version covers the screens. The owner's headlines are in a `Record<string, string>` in `turn-panels.tsx`, so a code with no headline still compiles.

### What still gets through

Probe files, type-checked on the spike code and then deleted, tried ways of losing a failure. The lint results use the installed Oxlint 1.87.0 with `typescript/no-floating-promises` and `no-unused-expressions` on; this repo has both off.

| Mistake | A | B |
|---|---|---|
| Use the result without checking for failure | Error, where a type with no failure is declared | Error |
| Never run or awaited | Compiles, and the work never runs. Lint reports a bare `eff;` but not a bare call, `effCall();`. `@effect/tsgo` reports both | Compiles, and the work runs unwatched. Lint reports it |
| Run, result dropped | Error, where a type with no failure is declared. With an inferred type it compiles, and the failure stays in the caller's type | Compiles, and lint is silent. The failure is lost |
| Cross back to a promise with `Effect.runPromise` | Compiles, and the promise's type has no failure | Not applicable |
| `throw` inside the function | Compiles, invisible in the type | Compiles, invisible in the type |

The dropped result, in both versions:

```ts
export const aDropped: Effect.Effect<void> = Effect.gen(function* () { yield* eff; });
export async function bDropped() { await plain(); }
```

```
probe.ts(8,14): error TS2322: Type 'Effect<void, CallFailed, never>' is not assignable to type 'Effect<void, never, never>'.
```

That is the only error: `bDropped` gives none. A's advantage lasts only while the caller is an Effect too. A's public `askOnce` returns a promise of the shared result, and `await askOnce(…);` with its result dropped compiles there as well.

### Making a dropped result fail in B

| Tried | Result on `await plain();` |
|---|---|
| Oxlint 1.87.0 with every category on, and the TypeScript, Unicorn, Oxc, import, promise, Node, Vitest, JSDoc and React plugins | No finding about the dropped result, only style rules |
| `no-restricted-syntax`, to ban the pattern | Not available: `Rule 'no-restricted-syntax' not found in plugin 'eslint'` |
| A small custom Oxlint plugin (`jsPlugins`) that reports a bare `await` of the functions it is given by name | Works: `results(no-dropped-result): The result of plain is dropped: check its failure.` |
| A required failure handler instead of a returned failure | Works, in the types alone: leaving it out is an error |

```ts
declare const write: (onFailure: (failure: Failure) => void) => Promise<void>;
export async function noHandler() { await write(); }
```

```
probe.ts(14,43): error TS2554: Expected 1 arguments, but got 0.
```

- **No built-in rule was found**, and TypeScript itself does not report an unused return value.
- **The custom plugin** was only a trial. It matches names, not types, so its list has to be maintained.
- **The required handler** needs no tooling. An empty handler still compiles, but it is visible in review. It suits writes. Where the caller needs the success value, the returned result already forces the check.

## Question 2: how much code, and how much only converts?

Lines without blanks and comments, on `spike/effect-v4`:

| Part | A | B |
|---|---|---|
| `ask-once.ts` | 113 | 119 |
| `accept-findings.ts` | 66 | 36 |
| `call-failed.ts` | 9 | none |
| **Total** | **188** | **155** |
| Only converts at a boundary | 23 | 0 |

Both also share `contract.ts`, 91 lines. Each count comes from `grep -cvE '^\s*(//|/?\*|$)' <file>`. The other two line counts are these ranges at `56ac44d`, under `grill-room/server/typed-failures/`:

| Count | Ranges |
|---|---|
| 23 converting lines in A | `effect/accept-findings.ts` 15–23, 46, 52, 70 and 74–75; `effect/ask-once.ts` 47, 110 and 121–126; `effect/call-failed.ts` 15 |
| Time limit in A, 7 lines | `effect/ask-once.ts` 30–36 |
| Time limit in B, 21 lines | `plain/ask-once.ts` 28–48 |

| Boundary | A | B |
|---|---|---|
| The port and other promises | 20 lines: a promise into an Effect for `ask`, Effects back into promises for both parts, and the tagged error back into a `Failure` | None |
| agent-native's actions | None here: they call `scan`, which stays a promise. An action written as an Effect would need `runPromise` | None |
| Zod | None: `safeParse` returns a value | None |
| Database work | 3 `Effect.promise` calls: two for the recorder, which writes to the database, and one for the recording file | None: `await` |

Wiring costs the same in both. The rest of the app still throws, so `failureOf` and `errorOf` (11 lines) convert to and from `InterviewerError`, in the adapter and in `scan`. The rebuilt error has the same fields but a new stack trace.

## Question 3: how many existing tests pass without edits?

All of them, in both versions. `main` had 4,618 tests in 159 files. Each wired branch adds 30 tests in 2 files:

```
spike/effect-v4-a   Test Files  161 passed (161)   Tests  4648 passed (4648)   typecheck exit 0
spike/effect-v4-b   Test Files  161 passed (161)   Tests  4648 passed (4648)   typecheck exit 0
```

This is partly by design: the port and the thrown errors stay the same, and most of these tests script the fake interviewer.

Two of the new tests cover the wiring. One checks that an observer receives the raw output and metrics on success. The other gives the real process runner a shell script that sleeps for 60 seconds, and checks that the process is gone after a 1 second limit. No test or experiment ran the real `claude` command.

The wired branches use a 10 minute limit. That number is a placeholder; no real run was measured to choose it.

## Question 4: how would each spread gradually?

**Effect has no official guide to gradual adoption that this spike could find.** The 112 v4 pages linked from the [onboarding](https://effect.website/docs/v4/onboarding) and [guides](https://effect.website/docs/v4/guides) pages were downloaded and searched for "gradual", "adoption", and "existing code", "app" or "project". The only matches were navigation links to an adoption partner. The [migration guide](https://github.com/Effect-TS/effect/blob/main/MIGRATION.md) covers moving from v3 to v4 only.

The official pages do support the pieces:

| Claim | Source |
|---|---|
| "Start with a single function or build your entire application with Effect." | [README](https://github.com/Effect-TS/effect#readme) |
| Put most logic in Effects, and run them near the program's edge | [Running Effects](https://effect.website/docs/v4/getting-started/running-effects) |
| `runPromise` is for compatibility with other promise-based code | [Running Effects](https://effect.website/docs/v4/getting-started/running-effects) |
| `Effect.promise` and `Effect.tryPromise` bring promises in | [Creating Effects](https://effect.website/docs/v4/getting-started/creating-effects) |
| `ManagedRuntime` helps where Effect is not the main framework | [Runtime: Integrations](https://effect.website/docs/v4/runtime/#integrations) |
| Effect 4.x has at least three years of bug and security fixes | [Long-term support](https://github.com/Effect-TS/effect#long-term-support) |

What that means here:

- **Effect** can start in one function, as A shows. Each function converted alone adds conversions on both sides. They go away only when its callers convert too, which pushes the change outwards to the 85 actions.
- **Plain results** can also start in one function. Each caller checks `ok`, or turns the failure back into a throw. A converted function costs its neighbours nothing else.

## Question 5: typecheck time, size and tooling

**Typecheck time: no meaningful change.** Each tree held one version only. Medians of 6 interleaved runs, on a load average of 6.3 to 9.2 (other builders shared the machine):

| | `main` | A only | B only |
|---|---|---|---|
| `pnpm typecheck` | 2.22 s | 2.28 s | 2.25 s |
| `tsc --noEmit` | 0.97 s | 0.98 s | 0.92 s |
| Files read | 2,642 | 2,828 | 2,647 |
| Lines read | 608,142 | 850,542 | 608,795 |
| Memory (one run) | 1.05 GB | 1.13 GB | 1.07 GB |

These differences are within the spread between runs, except the files and lines read. Wide use of Effect was not measured.

**Installed size: 88 MB** (90,036 KB, from `du -sk`), on top of 1.6 GB. It is one package with no dependencies: the lockfile gains 8 lines.

**Tooling.** B needs only `typescript/no-floating-promises`, which is installed and turned off. For A, the onboarding page says Effect needs [no required tooling](https://effect.website/docs/v4/onboarding). Without any, a forgotten Effect compiles in silence, and stock Oxlint reports only some of them (question 1). The [devtools page](https://effect.website/docs/v4/getting-started/devtools) offers `@effect/tsgo`, a patched TypeScript compiler with an editor service and lint rules. On a small file with two forgotten Effects, outside the repo:

```
== stock tsc
exit 0
== effect-tsgo
probe.ts(6,3): error TS377001: This Effect value is neither yielded nor used in an assignment. effect(floatingEffect)
probe.ts(7,3): error TS377001: This Effect value is neither yielded nor used in an assignment. effect(floatingEffect)
exit 1
```

That used its patched compiler. Running it through this repo's `agent-native typecheck` was not tried. It has two costs:

- **Versions, for the Oxlint route only.** `@effect/tsgo@0.81.1` [supports](https://github.com/Effect-TS/tsgo#supported-package-versions) TypeScript 7.0.2, which this repo uses. For Oxlint rules it supports Oxlint 1.98 to 1.100 and oxlint-tsgolint 7.1.2000. This repo has 1.87.0 and 7.0.2004, so both would need an upgrade first.
- **Size.** It installed at 289 MB on this machine.

## Question 6: how well does an agent write each?

**This run cannot answer the question.** Two fresh `sonnet` agents got the same prompt, apart from the folder. Each worked in a copy that held only its own version. They were told not to run the tests, so the first attempt is what was measured.

| | Agent on A | Agent on B |
|---|---|---|
| Typecheck | Exit 0 | Exit 0 |
| Tests | 4,636 passed, 2 of them its own | 4,634 passed, none added |
| Diff | +45 −1, in 4 files | +4, in 2 files |
| Server files changed | None | None |

- **The task never touched the typed code.** The message belongs in `app/`, which is identical in both copies. Both agents made the same edit to the same lookup tables.
- **The difference is one agent's thoroughness, not the style.** The agent on A also changed the note left by the check that follows a breakdown, and added two tests. The agent on B left that note showing the server's sentence, which does name the time limit.
- **There was one run for each version**, so even a relevant difference could have been chance.

A task that changes the retry loop or the time limit would test the question. It was not run, because the ticket sets this one.

### Prompt

```
Work only inside this folder, which is its own git clone: <folder>

The app is in `grill-room/` there. When the consistency check's call of the Claude command line takes too long, the check fails with the interviewer error code `timed-out`.

Task: show the owner a separate message for `timed-out`.

- You may edit files under `grill-room/app/` and `grill-room/server/`, tests included. Follow the conventions of the code around your change.
- Do not run the tests, the typecheck, the linter or any server: they are run for you once you have finished, and your first version is the one that counts. Reading and searching are fine.
- Never run the `claude` command. Commit nothing, push nothing, and run no git command that changes the repository.
- Do not read or write outside the folder above. Do not start other agents.

When the edit is complete, report the files you changed and why, in at most ten lines.
```

### Diff on A

```diff
diff --git a/grill-room/app/components/output/consistency-section.test.tsx b/grill-room/app/components/output/consistency-section.test.tsx
index de9ce81..40882cc 100644
--- a/grill-room/app/components/output/consistency-section.test.tsx
+++ b/grill-room/app/components/output/consistency-section.test.tsx
@@ -13,6 +13,7 @@ import {
   ConsistencyCardsView,
   type ConsistencyList,
 } from "@/components/output/consistency-section";
+import { TurnStatusBanner } from "@/components/output/turn-status-banner";
 
 /** Renders with the app's English messages, as the page does. */
 function renderToStaticMarkup(node: ReactNode): string {
@@ -129,6 +130,38 @@ describe("ConsistencyCardsView", () => {
     expect(html).not.toContain('data-testid="consistency-unchecked"');
   });
 
+  it("shows its own message, not the server's, for a note of a timed-out check", () => {
+    const html = render(
+      aList({
+        findings: [],
+        checked: false,
+        current: false,
+        askable: false,
+        note: { code: "timed-out", message: "Raw server sentence." },
+      }),
+    );
+
+    const note = element(html, "consistency-note");
+    expect(note).toContain('data-error-code="timed-out"');
+    expect(html).toContain("The Claude Code command line took too long to answer.");
+    expect(html).toContain("The call was stopped at its time limit. Try again.");
+    expect(html).not.toContain("Raw server sentence.");
+    expect(html).toContain('data-testid="consistency-check-again"');
+  });
+
+  it("shows its own headline and hint on the banner of a timed-out turn", () => {
+    const html = renderToStaticMarkup(
+      <TurnStatusBanner
+        turnStatus="failed"
+        turnStartedAt={null}
+        turnError={{ code: "timed-out", message: "Raw server sentence." }}
+      />,
+    );
+
+    expect(html).toContain("The Claude Code command line took too long to answer.");
+    expect(html).toContain("The call was stopped at its time limit. Try again.");
+  });
+
   it("shows no Check again for a note of too many tickets", () => {
     const html = render(
       aList({
diff --git a/grill-room/app/components/output/consistency-section.tsx b/grill-room/app/components/output/consistency-section.tsx
index 56a4468..aad1ced 100644
--- a/grill-room/app/components/output/consistency-section.tsx
+++ b/grill-room/app/components/output/consistency-section.tsx
@@ -235,7 +235,13 @@ export function ConsistencyCardsView({
           <IconAlertTriangle className="size-4" />
           <AlertTitle>{t("output.consistencyNoteTitle")}</AlertTitle>
           <AlertDescription className="space-y-3">
-            <p className="break-words">{list.note.message}</p>
+            {list.note.code === "timed-out" ? (
+              <p>
+                {t("workspace.errorTimedOut")} {t("workspace.errorTimedOutHint")}
+              </p>
+            ) : (
+              <p className="break-words">{list.note.message}</p>
+            )}
             {list.note.code !== "too-many-tickets" ? checkAgain : null}
           </AlertDescription>
         </Alert>
diff --git a/grill-room/app/components/workspace/turn-panels.tsx b/grill-room/app/components/workspace/turn-panels.tsx
index 2435fbd..f5fbdf2 100644
--- a/grill-room/app/components/workspace/turn-panels.tsx
+++ b/grill-room/app/components/workspace/turn-panels.tsx
@@ -136,6 +136,7 @@ export const HEADLINE_KEY_BY_CODE: Record<string, string> = {
   "rate-limited": "workspace.errorRateLimited",
   "cli-missing": "workspace.errorCliMissing",
   "not-logged-in": "workspace.errorNotLoggedIn",
+  "timed-out": "workspace.errorTimedOut",
   "malformed-output": "workspace.errorMalformed",
   "invalid-readiness": "workspace.errorInvalidReadiness",
 };
@@ -144,6 +145,7 @@ export const HINT_KEY_BY_CODE: Record<string, string> = {
   "rate-limited": "workspace.errorRateLimitedHint",
   "cli-missing": "workspace.errorCliMissingHint",
   "not-logged-in": "workspace.errorNotLoggedInHint",
+  "timed-out": "workspace.errorTimedOutHint",
 };
 
 export function TurnFailedPanel({
diff --git a/grill-room/app/i18n/en-US.ts b/grill-room/app/i18n/en-US.ts
index 0c917e2..06cb7e8 100644
--- a/grill-room/app/i18n/en-US.ts
+++ b/grill-room/app/i18n/en-US.ts
@@ -410,6 +410,9 @@ const messages = {
     errorNotLoggedIn: "The Claude Code command line is not logged in.",
     errorNotLoggedInHint:
       "Run `claude` once in a terminal and sign in, then try again.",
+    errorTimedOut: "The Claude Code command line took too long to answer.",
+    errorTimedOutHint:
+      "The call was stopped at its time limit. Try again.",
     errorMalformed: "The interviewer returned something unusable.",
     errorInvalidReadiness:
       "The interviewer's readiness verdict kept contradicting its own findings.",
```

### Diff on B

```diff
diff --git a/grill-room/app/components/workspace/turn-panels.tsx b/grill-room/app/components/workspace/turn-panels.tsx
index 2435fbd..f5fbdf2 100644
--- a/grill-room/app/components/workspace/turn-panels.tsx
+++ b/grill-room/app/components/workspace/turn-panels.tsx
@@ -136,6 +136,7 @@ export const HEADLINE_KEY_BY_CODE: Record<string, string> = {
   "rate-limited": "workspace.errorRateLimited",
   "cli-missing": "workspace.errorCliMissing",
   "not-logged-in": "workspace.errorNotLoggedIn",
+  "timed-out": "workspace.errorTimedOut",
   "malformed-output": "workspace.errorMalformed",
   "invalid-readiness": "workspace.errorInvalidReadiness",
 };
@@ -144,6 +145,7 @@ export const HINT_KEY_BY_CODE: Record<string, string> = {
   "rate-limited": "workspace.errorRateLimitedHint",
   "cli-missing": "workspace.errorCliMissingHint",
   "not-logged-in": "workspace.errorNotLoggedInHint",
+  "timed-out": "workspace.errorTimedOutHint",
 };
 
 export function TurnFailedPanel({
diff --git a/grill-room/app/i18n/en-US.ts b/grill-room/app/i18n/en-US.ts
index 0c917e2..f6bf325 100644
--- a/grill-room/app/i18n/en-US.ts
+++ b/grill-room/app/i18n/en-US.ts
@@ -410,6 +410,8 @@ const messages = {
     errorNotLoggedIn: "The Claude Code command line is not logged in.",
     errorNotLoggedInHint:
       "Run `claude` once in a terminal and sign in, then try again.",
+    errorTimedOut: "The Claude Code command line took too long to answer.",
+    errorTimedOutHint: "The call was stopped at its time limit. Try again.",
     errorMalformed: "The interviewer returned something unusable.",
     errorInvalidReadiness:
       "The interviewer's readiness verdict kept contradicting its own findings.",
```

## What Effect does not solve

- **Names.** Nothing in Effect ties a function's name to what it does or returns. The naming convention is still needed with either choice.
- **Hidden throws.** A `throw` inside Effect code is a defect, which [the type does not show](https://effect.website/docs/v4/error-management/two-error-types). Code that throws today has to be converted by hand.
- **Failures past the edge.** `runPromise` returns a plain promise, so agent-native's actions and the screens see no more than they do today.
- **Missing messages.** The compiler asks for a code to be handled only where the types demand it. The screens' lookup tables do not.
- **Wrong decisions.** Handling every code does not mean handling it correctly. That still takes tests.

## How the two were built

- A was written first, and B second with A's structure in view. B may have gained from that.
- For A, the v4 pages on errors, timeouts, running Effects and the migration guide were read first, and signatures were checked in the installed type files. B needed no reading.
- Both compiled and passed the shared tests on the first run.
- The builder is a model that knows plain TypeScript better than Effect v4. Some v3 names it knew have changed, such as `catchAll`, which is [now `catch`](https://github.com/Effect-TS/effect/blob/main/migration/error-handling.md).
- Both versions take a fourth `askOnce` parameter the ticket does not list: the command, folder, environment and transcript reader that the adapter holds today.
