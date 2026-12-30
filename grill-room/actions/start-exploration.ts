import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { startExploration } from "../server/exploration.js";

export default defineAction({
  description:
    "Explore one card of the open round with the interviewer before answering it. The first time, the interviewer opens with a comparison of the choices; a finished exploration is opened again with its conversation and summary, without asking the interviewer; one already open is returned as it is. Never answers the card. The opening is a reply, and a reply may change the card: add a choice, revise its recommendation (which clears its draft) and revise its level. Refused with not_in_open_round, already-answered, exploration-open-elsewhere (one exploration is open per session), batch-in-progress, turn-in-progress, and turn-failed. Fails with invalid-exploration when the interviewer's reply is unusable three times. An opening that fails leaves the card never explored.",
  schema: z.object({
    decisionId: z.string().min(1).describe("Decision id, the card to explore"),
  }),
  run: ({ decisionId }) => startExploration(decisionId),
});
