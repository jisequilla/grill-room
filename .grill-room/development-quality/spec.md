# Development quality: enforced checks, stronger evidence, clearer code

Status: ready-for-agent

## Problem Statement

Grill Room has strong checks, but nothing makes them run. Typecheck, lint, unit tests, browser tests and mutation testing depend on an agent or the main session following the written rules. There is no CI, the commit hooks run no checks, and `main` accepts a merge with nothing verified.

The gaps behind that:

- **Style is not standard.** A formatter is installed and configured but never run: 358 files do not match it. The linter runs a single rule.
- **First attempts often fail review.** Of the last eight logged tickets, seven needed a second round, mostly for weak tests or weak evidence.
- **Large changes escape mutation testing.** Six saved workflow runs exceeded the mutation time budget in at least one round, and that round got no score.
- **Failures are invisible in function types.** Server and action code throws in 54 places, and a `throw` does not appear in a signature. Other code returns typed failures, so there are two conventions.
- **Names have no written convention.** The glossary fixes domain words, but nothing says how a function's name should relate to what it does and returns.
- **Small gaps have piled up.** Browser tests are outside the typechecked files, browser traces are never recorded, the development guide is out of date, and dozens of review-nit beads are open.

## Solution

Every change meets the same minimum, checked by tools instead of memory:

1. One formatter and a wider set of lint rules cover all our own code.
2. An agent's edits are formatted and linted as they are made, and a commit that fails either check is refused.
3. Every pull request runs the full set of checks in CI, and `main` refuses a merge until they pass, for everyone.
4. Tickets ask for evidence that proves the tests work, before building starts.
5. Mutation testing gives a result on large changes too.
6. Names follow a short written convention that reviewers check, and a spike decides whether Effect should make failures visible in types.

## User Stories

### Formatting and linting

1. As the owner, I want all our code in one format, so that diffs show only real changes.
2. As the owner, I want the reformat in its own pull request with no other change, so that I can trust it without reading every line.
3. As a developer, I want `git blame` to skip the reformat, so that history still shows who wrote a line and why.
4. As the owner, I want the reformat to wait for the open pull requests, so that nobody resolves conflicts caused only by formatting.
5. As a developer, I want the recorded demo checked after the reformat, so that formatting its fixture files does not break it.
6. As a reviewer, I want correctness lint rules turned on, so that I spend my attention on behaviour.
7. As a developer, I want unhandled promises reported, so that failures are not lost silently.
8. As a developer, I want React hooks rules applied to the app's React code only, so that test helpers do not cause false alarms.
9. As the owner, I want each existing finding fixed or its exception explained, so that lint starts at zero and stays there.
10. As the owner, I want fixes that change interface behaviour reviewed separately from mechanical ones, so that a lint cleanup cannot hide a regression.

### Hooks

11. As an agent, I want each file I edit formatted and linted straight away, so that I fix problems while I still have the context.
12. As an agent in a worktree, I want the hook to use that worktree's files and configuration, so that parallel work does not interfere.
13. As a developer, I want a commit with format or lint problems refused, with the files and the fixing command named, so that I know what to do next.
14. As a developer, I want the commit hook never to change or stage files, so that a partly staged commit contains only what I chose.
15. As a developer, I want the hook to check what I staged, so that unrelated unfinished edits do not block me.
16. As a developer, I want commits that touch no checked files to stay fast, so that the hook is not a reason to skip it.
17. As the owner, I want the existing protection for local-only notes and the beads integration to keep working, so that adding a check removes nothing.
18. As a developer with a fresh clone, I want one documented setup step to turn on the hooks, so that I am not unprotected without knowing.

### CI

19. As the owner, I want every pull request to run format, lint, typecheck, unit tests and browser tests, so that quality does not depend on who built it.
20. As the owner, I want `main` to refuse a merge until those checks pass, so that skipping a local hook gains nothing.
21. As the owner, I want no bypass, including for my own account, so that agents using it are held to the same rule.
22. As the owner, I want CI proven reliable before it becomes required, so that flaky tests do not block good work.
23. As the owner, I want CI to use the fake interviewer and no Claude credentials, so that a public repository exposes nothing and spends nothing.
24. As a reviewer, I want browser traces and screenshots kept when a browser test fails, so that I can diagnose it without rerunning it.
25. As the main session, I want to keep verifying the branch merged with `main`, so that CI adds a guarantee and does not replace judgment.

### Evidence and mutation testing

26. As a builder, I want tickets that create new files to name planted bugs, so that my red run fails on an assertion and not on a missing import.
27. As a pre-flight agent, I want to flag a new-file ticket with no planted bugs, so that the gap is closed before building starts.
28. As a builder, I want the ticket to ask for tests over existing lines my change rewrites, so that surviving mutants there do not surprise me in review.
29. As the owner, I want to know why large mutation runs exceed the budget, so that we fix the cause and not a guess.
30. As a reviewer, I want a large pull request to return a result for at least the lines its evidence claims, so that the gate works where risk is highest.
31. As a reviewer, I want any unjudged lines listed, so that a partial result never looks complete.

### Names and visible failures

32. As a reader, I want a function's name to say what it does and to match what it returns, so that I can use it without reading its body.
33. As a developer, I want the convention to build on the glossary, so that one concept has one word.
34. As a reviewer, I want naming to be an explicit check, so that it is applied evenly.
35. As the owner, I want Effect compared with plain typed results on the same real code, so that I decide from evidence.
36. As the owner, I want the comparison to include the cost of learning, conversion and testing, so that the benefit is not judged alone.

### Small gaps

37. As a developer, I want browser tests typechecked, so that a broken test is found before it runs.
38. As a new contributor, I want the development guide to match how the project works, so that I can trust it.
39. As the owner, I want the open review nits sorted into fix, merge or close, so that the list means something again.

## Implementation Decisions

### Order

| Step | Work | Starts when |
|---|---|---|
| 1 | Hook probe, CI trial, mutation investigation, Effect spike, evidence templates, naming convention | Now |
| 2 | One-time reformat | PRs #309 and #310 are merged, and before the next wave starts |
| 3 | Wider lint rules and cleanup | The reformat is merged |
| 4 | Edit hook and commit hook | The hook probe has reported and lint is at zero |
| 5 | CI required on `main`, bypass removed | CI has proven reliable, and format and lint are at zero |
| 6 | Mutation fix | The investigation has reported |

Small gaps can go in at any point after the reformat.

### Formatting

- The formatter already installed with the framework is adopted, with its existing configuration.
- It covers every file in the app that the formatter supports, including the framework-supplied skill files and the recorded demo fixtures. The demo is run again after the reformat.
- A framework upgrade that replaces skill files is followed by a format run, or the format check fails.
- The reformat pull request also adds the format check to the existing verification: the local check command, the wave verification script, and the ticket and builder verify lists. Without it, code would drift again before the hooks and CI arrive.
- The reformat is a single mechanical commit, listed in the file `git blame` uses to ignore revisions.
- The reformat goes through the hand loop, not the workflow. A mutation run over reformatted lines would say nothing useful.
- Drafted tickets that cite line numbers go through pre-flight again afterwards.

### Linting

- The current linter stays, type-aware, with its correctness rules on, plus the existing type-parameter rule, unhandled promises and the React hooks rules.
- React hooks rules apply to the app's React code only. The test helpers keep their names.
- A trial of this set, with the hooks rules limited to the app's code, reports 44 findings, 21 of them outside test files. The trial ran with the generated types present.
- Every remaining finding is fixed, or has an exception with a written reason next to it.
- The 11 findings about effects that set state immediately are a separate ticket, because fixing them changes interface behaviour.

### Hooks

- The commit hook refuses the commit and names the fix. It never edits or stages anything.
- It checks staged content, and sits outside the section that beads manages.
- The edit hook formats and lints the edited file in the worktree that contains it.
- A probe comes first, because three behaviours are unproven:
  - whether every worktree runs the main checkout's copy of the commit hook;
  - whether formatting straight after an edit makes an agent's next edit fail;
  - how lint behaves in a fresh worktree. Type-aware lint reports false findings until the generated types exist, and every builder starts without them.

### CI

- CI runs on every pull request, on hosted runners, with the fake interviewer and no secrets.
- Typecheck runs before lint, because it writes the generated types that lint needs.
- The browser tests are split across machines before CI becomes required, because one machine takes up to 15 minutes.
- It lands as not required. It becomes required after 10 pull request runs in a row with no failure caused by the environment or by timing.
- The rule on `main` then requires the checks, and the administrator bypass is removed. In an emergency the owner edits the rule.
- The owner makes the change to the GitHub rule, or confirms it in a typed message. No agent changes it alone.

### Evidence

- The ticket template requires planted bugs for behaviour in new files, and tests for existing lines a change rewrites.
- The pre-flight template checks for both.
- The workflow and the hand loop keep using the same words.

### Mutation testing

- Earlier spikes explain two of the six overruns. The cause of the others is investigated first: slow initial test run, too many mutants, slow tests, or machine load.
- Whatever the fix, the lines a pull request's evidence claims are judged first, and unjudged lines are reported.
- The gate's rule does not change: a surviving mutant blocks only on lines the evidence claims.

### Naming

- A one-page convention covers verbs, what a name promises about the return value, and how a function that can fail or return nothing is named.
- It follows Clean Code: one word per concept, and a function either answers or changes something. `get…` returns the value or fails, `find…` may find nothing, and `create…` stores something or is a factory function.
- Domain words come from the glossary.
- The reviewer template gains a naming check. A misleading name is a should-fix. A name that is only unattractive is a nit.
- It applies to new and changed code. There is no mass rename.

### Effect spike

- One interviewer path, with its retry and rate-limit handling and a new time limit, is rebuilt twice on a throwaway branch: once with Effect v4, once with plain typed results.
- Both versions must pass the same tests.
- The report compares failure cases the compiler catches, code size, test effort, conversion needed at the framework's boundaries, and how well an agent writes each style.
- The spike ends in a recommendation. The owner decides, and nothing is merged from it.
- **Decided:** plain typed results for new code that can fail, and for existing code when it is rewritten. No Effect for now. The three rules that go with it are in the report: the unhandled-promise lint rule, a review check for ignored results, and a required failure handler (or a `throw`) where nobody uses the success value.

### Records

- An architecture decision record states that the owner adopted a formatter and wider lint rules, against the earlier lint spike's recommendation, and why: a standard minimum enforced on every change is worth a one-time cost.

## Testing Decisions

- **A good test shows that something is really blocked.** Checking that a setting exists is not enough.
- **Lint and format:** run the real tools with the real configuration on small good and bad files. The existing lint configuration tests are the model. They pin the current one-rule setup, so they change with it.
- **Commit hook:** make real commits in a temporary repository. Cases: clean, badly formatted, lint failure, partly staged, no checked files, and a local-only note. The existing shell tests for the delivery scripts are the model.
- **Edit hook:** run it with a sample edit event for a file in a worktree, and check that only that file changes.
- **CI:** open a pull request with a deliberate failure for each check, and confirm that each one is reported and, once required, that the merge is refused.
- **Templates:** extend the existing delegation template tests.
- **Mutation fix:** replay a change the size of PR #306 and confirm that it returns a result inside the budget.

## Out of Scope

- Adopting Effect across the app. The spike only informs that decision.
- Renaming existing code to match the convention.
- Replacing the main session's own verification or the adversarial review.
- Running mutation testing or the real Claude command in CI.
- Changing which framework, database or test runners we use.
- Limits on complexity or file size, and the hotspot report from the earlier delivery-loop proposal.

## Further Notes

- The figures come from the main checkout while PRs #309 and #310 were open, so they will move slightly.
- The earlier lint spike found no real bug with the wider rules. The case for them here is consistency and prevention, not a known set of defects.
- Effect v4 is described as stable by its own site. The pages read did not cover adopting it gradually in an existing app, so the spike has to answer that.
