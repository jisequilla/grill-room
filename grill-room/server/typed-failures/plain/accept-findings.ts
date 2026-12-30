import { consistencyReasons, keepValidFindings } from "../../consistency.js";
import { MAX_TURN_RETRIES } from "../../turn.js";
import type { AcceptFindings, Failed, Failure } from "../contract.js";

/** Every code stops the check. There is no default, so a new code has to be named here. */
function stopOnFailure(failure: Failure): Failed {
  switch (failure.code) {
    case "cli-missing":
    case "not-logged-in":
    case "rate-limited":
    case "malformed-output":
    case "timed-out":
    case "failed":
      return { ok: false, failure };
  }
}

export const acceptFindings: AcceptFindings = async (ask, facts, recorder) => {
  let conversationId: string | null = null;
  let rejectionReason: string | null = null;

  for (let attempt = 0; ; attempt += 1) {
    const answer = await ask({
      conversationId,
      rejectionReason,
      observer: recorder?.observer,
    });
    if (!answer.ok) return stopOnFailure(answer.failure);
    const { turn } = answer;
    conversationId = turn.conversationId;

    const reasons = consistencyReasons(turn.result, facts);
    if (attempt === MAX_TURN_RETRIES || reasons.flat().length === 0) {
      const kept = keepValidFindings(turn.result, reasons);
      if (kept.dropped) await recorder?.noted(kept.dropped);
      return { ok: true, ...kept };
    }

    rejectionReason = reasons.flat().join(" ");
    await recorder?.refused(rejectionReason);
  }
};
