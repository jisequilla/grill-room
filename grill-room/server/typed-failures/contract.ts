/**
 * What both versions of the consistency check's typed path share: the shape of
 * a failure, the two signatures, and the conversions to and from the
 * `InterviewerError` the rest of the app still throws.
 */
import type { ConsistencyFacts } from "../consistency.js";
import type { CliRunner } from "../interviewer/claude-cli.js";
import {
  InterviewerError,
  type InterviewerErrorCode,
  type InterviewerErrorExtras,
} from "../interviewer/errors.js";
import type { CheckConsistencyResult } from "../interviewer/schemas.js";
import type { ToolCallReader } from "../interviewer/transcript-tools.js";
import type {
  CheckConsistencyRequest,
  CliMetrics,
  InterviewerTurn,
  ModelCallObserver,
} from "../interviewer/types.js";
import type { AttemptRecorder } from "../turn-recorder.js";

export interface Failure {
  code: InterviewerErrorCode;
  /** What the owner reads. */
  message: string;
  detail: string;
  rawOutput: string | null;
  reason: string;
  metrics: CliMetrics | null;
}

export interface Failed {
  ok: false;
  failure: Failure;
}

/** Where and how the command line runs: what `createClaudeCliInterviewer` closes over. */
export interface CliSettings {
  command: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  readToolCalls: ToolCallReader;
}

export interface Asked {
  ok: true;
  turn: InterviewerTurn<CheckConsistencyResult>;
  rawOutput: string;
  metrics: CliMetrics | null;
}

/** One call of the command line, stopped after `limitMs`. */
export type AskOnce = (
  runCli: CliRunner,
  request: CheckConsistencyRequest,
  limitMs: number,
  settings: CliSettings,
) => Promise<Asked | Failed>;

/** One attempt, as `askUntilAccepted` describes it to its caller. */
export type Ask = (attempt: {
  conversationId: string | null;
  rejectionReason: string | null;
  observer: ModelCallObserver | undefined;
}) => Promise<
  { ok: true; turn: InterviewerTurn<CheckConsistencyResult> } | Failed
>;

export interface Accepted {
  ok: true;
  result: CheckConsistencyResult;
  dropped: string | null;
}

/** Asks until the findings are supported, or keeps the supported ones of the last answer. */
export type AcceptFindings = (
  ask: Ask,
  facts: ConsistencyFacts,
  recorder: AttemptRecorder | null,
) => Promise<Accepted | Failed>;

export function failureOf(error: InterviewerError): Failure {
  const { code, message, detail, rawOutput, reason, metrics } = error;
  return { code, message, detail, rawOutput, reason, metrics };
}

export function errorOf(failure: Failure): InterviewerError {
  return new InterviewerError(failure.code, failure.message, failure.detail, {
    rawOutput: failure.rawOutput ?? undefined,
    reason: failure.reason,
    metrics: failure.metrics ?? undefined,
  });
}

export function malformedOutput(
  message: string,
  detail: string,
  extras: InterviewerErrorExtras,
): Failure {
  return failureOf(
    new InterviewerError("malformed-output", message, detail, extras),
  );
}

export function timedOut(limitMs: number): Failure {
  return failureOf(
    new InterviewerError(
      "timed-out",
      `The Claude Code command line did not answer within ${limitMs / 1000} seconds, so the call was stopped.`,
    ),
  );
}
