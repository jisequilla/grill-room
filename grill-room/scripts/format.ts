import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const PASS_LIMIT = 10;
const OXFMT = ["exec", "oxfmt", "-c", ".oxfmtrc.json"];
const FILES_DIFFER = 1;

export type UnformattedFiles =
  | { ok: true; files: string[] }
  | { ok: false; exitCode: number };

/**
 * Formats until no file would change, because oxfmt can need several passes
 * over one file. Returns the exit code for the process.
 */
export function formatUntilStable(
  format: () => number,
  listUnformatted: () => UnformattedFiles,
): number {
  let unformatted: string[] = [];
  for (let pass = 1; pass <= PASS_LIMIT; pass++) {
    const exitCode = format();
    if (exitCode !== 0) return exitCode;

    const listed = listUnformatted();
    if (!listed.ok) return listed.exitCode;
    if (listed.files.length === 0) return 0;
    unformatted = listed.files;
  }
  console.error(
    `Still changing after ${PASS_LIMIT} passes:\n${unformatted.join("\n")}`,
  );
  return 1;
}

function runFormat(paths: string[]): number {
  const run = spawnSync("pnpm", [...OXFMT, ...paths], { stdio: "inherit" });
  if (run.error) console.error(run.error.message);
  return run.status ?? 1;
}

function listUnformattedFiles(paths: string[]): UnformattedFiles {
  const run = spawnSync("pnpm", [...OXFMT, "--list-different", ...paths], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
  if (run.error) console.error(run.error.message);
  const files = (run.stdout ?? "").split("\n").filter((line) => line !== "");
  if (run.status === 0) return { ok: true, files: [] };
  if (run.status === FILES_DIFFER && files.length > 0) {
    return { ok: true, files };
  }
  return { ok: false, exitCode: run.status ?? 1 };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const paths = process.argv.slice(2);
  process.exitCode = formatUntilStable(
    () => runFormat(paths),
    () => listUnformattedFiles(paths),
  );
}
