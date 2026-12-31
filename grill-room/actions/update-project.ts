import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { failWithProjectRefusal } from "../server/project-refusal.js";
import { updateProject } from "../server/projects.js";
import {
  DELIVERY_RECIPES,
  PROJECT_TRACKER_KINDS,
  PROJECT_VISIBILITIES,
} from "../shared/session-constants.js";

export default defineAction({
  description:
    "Edit a registered project. Omitted fields keep their value; the result is validated exactly as registration validates it, including resolving a changed root to its git top-level. The visibility flag changes only when given. The delivery recipe and the review switch change only when given; editing never re-guesses the recipe from the repository's remotes. Tickets in flight, how many tickets the handoff lets run at once, changes only when given and must be a whole number from 1 to 10.",
  schema: z.object({
    id: z.string().min(1).describe("Project id"),
    root: z
      .string()
      .min(1)
      .optional()
      .describe("Absolute path to any folder inside the repository"),
    verifyCommand: z
      .string()
      .optional()
      .describe("The repository's verify command"),
    workingExportFolder: z
      .string()
      .optional()
      .describe(
        "Where the working files land (tickets, handoff, briefs), relative to the repository root",
      ),
    durableExportFolder: z
      .string()
      .optional()
      .describe(
        "Where the durable files land (spec, decisions, intent), relative to the repository root; must not overlap the working export folder",
      ),
    name: z.string().optional().describe("Display name"),
    slugPattern: z
      .string()
      .optional()
      .describe("Folder name pattern with placeholders"),
    trackerKind: z
      .enum(PROJECT_TRACKER_KINDS)
      .optional()
      .describe('"beads" or "markdown"'),
    buildRecordLogging: z
      .boolean()
      .optional()
      .describe("Whether handoffs instruct logging build records"),
    visibility: z
      .enum(PROJECT_VISIBILITIES)
      .optional()
      .describe(
        'Whether the working export folder is "tracked" or "ignored" by git',
      ),
    deliveryRecipe: z
      .enum(DELIVERY_RECIPES)
      .optional()
      .describe(
        'How a ticket built for this project reaches main: "pull-request" or "local-merge"',
      ),
    adversarialReview: z
      .boolean()
      .optional()
      .describe(
        "Whether a second, fresh-context reviewer checks each ticket against its spec before it merges",
      ),
    preflightStep: z
      .boolean()
      .optional()
      .describe(
        "Whether the handoff carries a pre-flight step before each ticket launches",
      ),
    maxTicketsInFlight: z
      .number()
      .optional()
      .describe(
        "How many tickets the handoff lets run at once, a whole number from 1 to 10",
      ),
  }),
  run: async ({ id, ...patch }) => {
    const outcome = await updateProject(id, patch);
    if ("refusal" in outcome) failWithProjectRefusal(outcome.refusal);
    return outcome.project;
  },
});
