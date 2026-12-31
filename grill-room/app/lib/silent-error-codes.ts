import type { InterviewerErrorCode } from "../../server/interviewer/errors.js";

/**
 * Failures each screen already shows in place, so a notice would say the same
 * thing twice, where the user cannot act on it. Every screen shows the
 * interviewer's own failures; each set adds the codes of the turns that screen
 * starts. `turn-in-progress` and `turn-working` are not failures: a turn is
 * already running, and the next poll shows it.
 */

/** A record, so a code missing from it does not compile. */
const INTERVIEWER_ERROR_CODE_RECORD: Record<InterviewerErrorCode, true> = {
  "cli-missing": true,
  "not-logged-in": true,
  "rate-limited": true,
  "timed-out": true,
  "malformed-output": true,
  failed: true,
};

export const INTERVIEWER_ERROR_CODES: readonly string[] = Object.keys(
  INTERVIEWER_ERROR_CODE_RECORD,
);

export const SESSION_SILENT_ERROR_CODES: ReadonlySet<string> = new Set([
  ...INTERVIEWER_ERROR_CODES,
  "turn-in-progress",
  "turn-working",
  "invalid-proposal",
  "invalid-review",
  "invalid-readiness",
]);

export const SPEC_SILENT_ERROR_CODES: ReadonlySet<string> = new Set([
  ...INTERVIEWER_ERROR_CODES,
  "turn-in-progress",
  "invalid-spec",
]);

export const TICKETS_SILENT_ERROR_CODES: ReadonlySet<string> = new Set([
  ...INTERVIEWER_ERROR_CODES,
  "turn-in-progress",
  "invalid-tickets",
]);

export const GENERATE_ALL_SILENT_ERROR_CODES: ReadonlySet<string> = new Set([
  ...INTERVIEWER_ERROR_CODES,
  "turn-in-progress",
  "invalid-tickets",
]);

export const GROUND_BRIEFS_SILENT_ERROR_CODES: ReadonlySet<string> = new Set([
  ...INTERVIEWER_ERROR_CODES,
  "turn-in-progress",
  "invalid-brief-grounding",
]);
