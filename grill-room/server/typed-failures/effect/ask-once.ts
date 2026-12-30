import { Effect } from "effect";

import {
  buildCliArgs,
  childEnvironment,
  classifyFailure,
  type CliEnvelope,
  type CliInvocation,
  type CliRunner,
  measure,
  parsedOrNull,
  RECORD_TURNS_ENV_VAR,
  recordTurn,
} from "../../interviewer/claude-cli.js";
import { schemaIssuesReason } from "../../interviewer/observe.js";
import { buildPrompt } from "../../interviewer/prompt.js";
import { checkConsistencyResultSchema } from "../../interviewer/schemas.js";
import type { CheckConsistencyRequest } from "../../interviewer/types.js";
import {
  type Asked,
  type AskOnce,
  type CliSettings,
  failureOf,
  malformedOutput,
  timedOut,
} from "../contract.js";
import { asFailed, type CallFailed, failWith } from "./call-failed.js";

/** Interrupting the promise aborts its signal, which is what stops the process. */
const runWithin = (runCli: CliRunner, invocation: CliInvocation, limitMs: number) =>
  Effect.promise((signal) => runCli({ ...invocation, signal })).pipe(
    Effect.timeoutOrElse({
      duration: limitMs,
      orElse: () => failWith(timedOut(limitMs)),
    }),
  );

const parseEnvelope = (stdout: string): Effect.Effect<CliEnvelope, CallFailed> =>
  Effect.try({
    try: () => JSON.parse(stdout) as CliEnvelope,
    catch: (error) =>
      malformedOutput(
        "The interviewer returned output that is not JSON.",
        `${(error as Error).message}\n${stdout.slice(0, 2000)}`,
        { rawOutput: stdout, reason: "The output is not JSON." },
      ),
  }).pipe(Effect.catch(failWith));

const askEffect = (
  runCli: CliRunner,
  request: CheckConsistencyRequest,
  limitMs: number,
  settings: CliSettings,
): Effect.Effect<Asked, CallFailed> =>
  Effect.gen(function* () {
    const { command, cwd } = settings;
    const env = childEnvironment(settings.env);
    const args = buildCliArgs(request, {
      prompt: buildPrompt(request, { primed: false }),
      resume: null,
    });
    const child = { cwd, env, since: new Date() };
    const outcome = yield* runWithin(runCli, { command, args, cwd, env }, limitMs);

    if (outcome.spawnError || outcome.exitCode !== 0) {
      const metrics = outcome.spawnError
        ? undefined
        : measure(settings.readToolCalls, parsedOrNull(outcome.stdout), child);
      const summary = `The interviewer turn failed (exit code ${outcome.exitCode ?? "none"}).`;
      return yield* failWith(failureOf(classifyFailure(outcome, summary, metrics)));
    }

    const envelope = yield* parseEnvelope(outcome.stdout);
    const metrics = measure(settings.readToolCalls, envelope, child);

    if (envelope.is_error === true) {
      const summary = "The interviewer reported an error for this turn.";
      return yield* failWith(failureOf(classifyFailure(outcome, summary, metrics)));
    }

    const conversationId = envelope.session_id;
    if (typeof conversationId !== "string" || !conversationId) {
      return yield* failWith(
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
      return yield* failWith(
        malformedOutput(
          "The interviewer returned a result that does not match the expected shape.",
          JSON.stringify(parsed.error.issues).slice(0, 2000),
          { rawOutput, reason: schemaIssuesReason(parsed.error.issues), metrics },
        ),
      );
    }

    const recordingFile = settings.env[RECORD_TURNS_ENV_VAR];
    if (recordingFile) {
      yield* Effect.promise(() => recordTurn(recordingFile, request.kind, parsed.data));
    }

    return {
      ok: true,
      turn: { result: parsed.data, conversationId },
      rawOutput,
      metrics: metrics ?? null,
    };
  });

export const askOnce: AskOnce = (runCli, request, limitMs, settings) =>
  Effect.runPromise(
    askEffect(runCli, request, limitMs, settings).pipe(
      Effect.match({ onSuccess: (asked) => asked, onFailure: asFailed }),
    ),
  );
