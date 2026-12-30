import {
  buildCliArgs,
  childEnvironment,
  classifyFailure,
  type CliEnvelope,
  type CliInvocation,
  type CliOutcome,
  type CliRunner,
  measure,
  parsedOrNull,
  RECORD_TURNS_ENV_VAR,
  recordTurn,
} from "../../interviewer/claude-cli.js";
import { schemaIssuesReason } from "../../interviewer/observe.js";
import { buildPrompt } from "../../interviewer/prompt.js";
import { checkConsistencyResultSchema } from "../../interviewer/schemas.js";
import {
  type AskOnce,
  type Failed,
  type Failure,
  failureOf,
  malformedOutput,
  timedOut,
} from "../contract.js";

const failed = (failure: Failure): Failed => ({ ok: false, failure });

async function runWithin(
  runCli: CliRunner,
  invocation: CliInvocation,
  limitMs: number,
): Promise<{ ok: true; outcome: CliOutcome } | Failed> {
  const stop = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<Failed>((resolve) => {
    timer = setTimeout(() => {
      resolve(failed(timedOut(limitMs)));
      stop.abort();
    }, limitMs);
  });
  const running = async () =>
    ({ ok: true, outcome: await runCli({ ...invocation, signal: stop.signal }) }) as const;
  try {
    return await Promise.race([running(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

function parseEnvelope(stdout: string): { ok: true; envelope: CliEnvelope } | Failed {
  try {
    return { ok: true, envelope: JSON.parse(stdout) as CliEnvelope };
  } catch (error) {
    return failed(
      malformedOutput(
        "The interviewer returned output that is not JSON.",
        `${(error as Error).message}\n${stdout.slice(0, 2000)}`,
        { rawOutput: stdout, reason: "The output is not JSON." },
      ),
    );
  }
}

export const askOnce: AskOnce = async (runCli, request, limitMs, settings) => {
  const { command, cwd } = settings;
  const env = childEnvironment(settings.env);
  const args = buildCliArgs(request, {
    prompt: buildPrompt(request, { primed: false }),
    resume: null,
  });
  const child = { cwd, env, since: new Date() };
  const run = await runWithin(runCli, { command, args, cwd, env }, limitMs);
  if (!run.ok) return run;
  const { outcome } = run;

  if (outcome.spawnError || outcome.exitCode !== 0) {
    const metrics = outcome.spawnError
      ? undefined
      : measure(settings.readToolCalls, parsedOrNull(outcome.stdout), child);
    const summary = `The interviewer turn failed (exit code ${outcome.exitCode ?? "none"}).`;
    return failed(failureOf(classifyFailure(outcome, summary, metrics)));
  }

  const parsedEnvelope = parseEnvelope(outcome.stdout);
  if (!parsedEnvelope.ok) return parsedEnvelope;
  const { envelope } = parsedEnvelope;
  const metrics = measure(settings.readToolCalls, envelope, child);

  if (envelope.is_error === true) {
    const summary = "The interviewer reported an error for this turn.";
    return failed(failureOf(classifyFailure(outcome, summary, metrics)));
  }

  const conversationId = envelope.session_id;
  if (typeof conversationId !== "string" || !conversationId) {
    return failed(
      malformedOutput(
        "The interviewer returned no conversation id.",
        outcome.stdout.slice(0, 2000),
        {
          rawOutput: outcome.stdout,
          reason: "The output carries no conversation id.",
          metrics,
        },
      ),
    );
  }

  const rawOutput = JSON.stringify(envelope.structured_output ?? null);
  const parsed = checkConsistencyResultSchema.safeParse(envelope.structured_output);
  if (!parsed.success) {
    return failed(
      malformedOutput(
        "The interviewer returned a result that does not match the expected shape.",
        JSON.stringify(parsed.error.issues).slice(0, 2000),
        { rawOutput, reason: schemaIssuesReason(parsed.error.issues), metrics },
      ),
    );
  }

  const recordingFile = settings.env[RECORD_TURNS_ENV_VAR];
  if (recordingFile) await recordTurn(recordingFile, request.kind, parsed.data);

  return {
    ok: true,
    turn: { result: parsed.data, conversationId },
    rawOutput,
    metrics: metrics ?? null,
  };
};
