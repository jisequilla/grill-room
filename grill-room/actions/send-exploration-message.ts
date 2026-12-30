import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { sendExplorationMessage } from "../server/exploration.js";

export default defineAction({
  description:
    "Send the owner's message in a decision's open exploration and wait for the interviewer's reply. The message is saved, trimmed, before the interviewer is asked, so when the reply fails it stays and replyOwed reads true: ask again with retry-exploration-reply. A reply may change the card: add a choice, revise its recommendation (which clears its draft) and revise its level. Refused with empty_message, exploration-not-open, turn-in-progress, and turn-failed. Fails with invalid-exploration when the interviewer's reply is unusable three times.",
  schema: z.object({
    decisionId: z.string().min(1).describe("Decision id, the card explored"),
    text: z.string().describe("The owner's message"),
  }),
  run: ({ decisionId, text }) => sendExplorationMessage(decisionId, text),
});
