import { appendFileSync } from "node:fs";
import path from "node:path";

// A Stryker reporter that keeps every result as it lands. One synchronous
// append per mutant, so a stopped run loses nothing it had already judged.
// `parseResults` in mutate-diff.ts reads the file.
//
// Lines and columns count from 1, as in Stryker's own report and the Evidence
// ranges.
export class MutationResultsReporter {
  #file;

  constructor() {
    const file = process.env.MUTATION_RESULTS_FILE;
    if (!file) throw new Error("MUTATION_RESULTS_FILE is not set.");
    this.#file = file;
  }

  onDryRunCompleted({ result }) {
    this.#append({ event: "tests", found: result.tests.length > 0 });
  }

  // Mutants that Stryker ignores at once are not in the "Run" plans.
  onMutationTestingPlanReady({ mutantPlans }) {
    const toRun = mutantPlans.filter(({ plan }) => plan === "Run");
    this.#append({
      event: "plan",
      coverageData:
        toRun.length === 0 ||
        toRun.some(({ mutant }) => mutant.coveredBy !== undefined),
    });
  }

  onMutantTested(mutant) {
    const { start, end } = mutant.location;
    this.#append({
      event: "mutant",
      file: path
        .relative(process.cwd(), path.resolve(mutant.fileName))
        .split(path.sep)
        .join("/"),
      startLine: start.line,
      startColumn: start.column,
      endLine: end.line,
      endColumn: end.column,
      mutator: mutant.mutatorName,
      replacement: mutant.replacement,
      status: mutant.status,
      // A kill's reason is a whole failure message, and only a timeout's is read.
      reason:
        mutant.status === "Timeout" ? (mutant.statusReason ?? null) : null,
    });
  }

  #append(line) {
    appendFileSync(this.#file, `${JSON.stringify(line)}\n`);
  }
}

export const strykerPlugins = [
  {
    kind: "Reporter",
    name: "mutation-results",
    injectableClass: MutationResultsReporter,
  },
];
