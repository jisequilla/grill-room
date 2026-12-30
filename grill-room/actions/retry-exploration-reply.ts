import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { retryExplorationReply } from "../server/exploration.js";

export default defineAction({
  description:
    "Ask the interviewer again for a reply that never arrived in a decision's open exploration, without sending the owner's message twice. A reply may change the card: add a choice, revise its recommendation (which clears its draft) and revise its level. Refused with exploration-not-open, turn-in-progress, turn-failed, and no-reply-owed when the last message is already the interviewer's. Fails with invalid-exploration when the interviewer's reply is unusable three times.",
  schema: z.object({
    decisionId: z.string().min(1).describe("Decision id, the card explored"),
  }),
  run: ({ decisionId }) => retryExplorationReply(decisionId),
});
