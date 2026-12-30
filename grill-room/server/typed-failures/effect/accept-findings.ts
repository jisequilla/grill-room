import { Effect } from "effect";

import {
  type ConsistencyFacts,
  consistencyReasons,
  keepValidFindings,
} from "../../consistency.js";
import type { InterviewerTurn } from "../../interviewer/types.js";
import type { CheckConsistencyResult } from "../../interviewer/schemas.js";
import { MAX_TURN_RETRIES } from "../../turn.js";
import type { AttemptRecorder } from "../../turn-recorder.js";
import type { Accepted, AcceptFindings, Ask, Failed } from "../contract.js";
import { asFailed, type CallFailed, failWith } from "./call-failed.js";

const askEffect = (
  ask: Ask,
  attempt: Parameters<Ask>[0],
): Effect.Effect<InterviewerTurn<CheckConsistencyResult>, CallFailed> =>
  Effect.promise(() => ask(attempt)).pipe(
    Effect.flatMap((answer) =>
      answer.ok ? Effect.succeed(answer.turn) : failWith(answer.failure),
    ),
  );

const acceptEffect = (
  ask: Ask,
  facts: ConsistencyFacts,
  recorder: AttemptRecorder | null,
): Effect.Effect<Accepted, CallFailed> =>
  Effect.gen(function* () {
    let conversationId: string | null = null;
    let rejectionReason: string | null = null;

    for (let attempt = 0; ; attempt += 1) {
      const turn: InterviewerTurn<CheckConsistencyResult> = yield* askEffect(ask, {
        conversationId,
        rejectionReason,
        observer: recorder?.observer,
      });
      conversationId = turn.conversationId;

      const reasons = consistencyReasons(turn.result, facts);
      if (attempt === MAX_TURN_RETRIES || reasons.flat().length === 0) {
        const kept = keepValidFindings(turn.result, reasons);
        const { dropped } = kept;
        if (dropped && recorder) yield* Effect.promise(() => recorder.noted(dropped));
        return { ok: true, ...kept };
      }

      const refusal = reasons.flat().join(" ");
      rejectionReason = refusal;
      if (recorder) yield* Effect.promise(() => recorder.refused(refusal));
    }
  });

/** Every code stops the check. `runPromise` below is given no failure, so a new code has to be named here. */
const stopOnFailure = (
  accept: Effect.Effect<Accepted, CallFailed>,
): Effect.Effect<Accepted | Failed> =>
  accept.pipe(
    Effect.catchTag(
      [
        "cli-missing",
        "not-logged-in",
        "rate-limited",
        "malformed-output",
        "timed-out",
        "failed",
      ],
      (failed) => Effect.succeed(asFailed(failed)),
    ),
  );

export const acceptFindings: AcceptFindings = (ask, facts, recorder) =>
  Effect.runPromise(stopOnFailure(acceptEffect(ask, facts, recorder)));
