import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { getExploration } from "../server/exploration.js";

export default defineAction({
  description:
    "Read a decision's exploration: its state (open or done), its last summary, its messages in order, and whether the interviewer owes a reply. The exploration is null when the decision was never explored; one archived with an earlier version of the question is not returned.",
  schema: z.object({
    decisionId: z.string().min(1).describe("Decision id"),
  }),
  http: { method: "GET" },
  run: ({ decisionId }) => getExploration(decisionId),
});
