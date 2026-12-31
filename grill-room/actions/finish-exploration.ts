import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { finishExploration } from "../server/exploration.js";

export default defineAction({
  description:
    "End a decision's open exploration: the interviewer summarises the whole conversation, replacing any earlier summary, and the round can be submitted again. When the summary fails the exploration stays open, and only then can it end without a new one (withoutSummary), keeping the earlier summary if there is one. Never answers the card. Refused with exploration-not-open, turn-in-progress, turn-failed, and summary-not-failed.",
  schema: z.object({
    decisionId: z.string().min(1).describe("Decision id, the card explored"),
    withoutSummary: z
      .boolean()
      .default(false)
      .describe(
        "End it without a new summary. Only right after the summary failed.",
      ),
  }),
  run: ({ decisionId, withoutSummary }) =>
    finishExploration(decisionId, withoutSummary),
});
