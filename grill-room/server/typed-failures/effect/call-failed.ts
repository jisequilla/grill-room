import { Effect } from "effect";

import type { InterviewerErrorCode } from "../../interviewer/errors.js";
import type { Failed, Failure } from "../contract.js";

/** A failure in an Effect's error channel: one tagged member per code. */
export type CallFailed = {
  [Code in InterviewerErrorCode]: { readonly _tag: Code; readonly failure: Failure };
}[InterviewerErrorCode];

export const failWith = (failure: Failure): Effect.Effect<never, CallFailed> =>
  // The tag is the failure's own code, which TypeScript cannot follow through a union.
  Effect.fail({ _tag: failure.code, failure } as CallFailed);

export const asFailed = ({ failure }: CallFailed): Failed => ({ ok: false, failure });
