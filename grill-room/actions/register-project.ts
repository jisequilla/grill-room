import { defineAction } from "@agent-native/core/action";
import { z } from "zod";

import { failWithProjectRefusal } from "../server/project-refusal.js";
import { registerProject } from "../server/projects.js";
import {
  DELIVERY_RECIPES,
  PROJECT_TRACKER_KINDS,
  PROJECT_VISIBILITIES,
} from "../shared/session-constants.js";

export default defineAction({
  description:
    'Register a project sessions export into. The root is resolved to its git top-level and a folder outside any git repository is refused. Root and verify command are required; a blank working export folder or slug pattern falls back to the repository\'s declared tracker block when it has a valid one, otherwise to the fixed layout. The visibility flag is seeded from git check-ignore on the working export folder unless given. The delivery recipe is guessed from the repository\'s remotes (any remote gives "pull-request", none gives "local-merge") unless given. Tickets in flight, how many tickets the handoff lets run at once, defaults to 3.',
  schema: z.object({
    root: z
      .string()
      .min(1)
      .describe(
        "Absolute path to any folder inside the repository; a leading ~ is expanded",
      ),
    verifyCommand: z
      .string()
      .min(1)
      .describe(
        "The command that verifies a change in this repository, e.g. 'pnpm test'",
      ),
    workingExportFolder: z
      .string()
      .optional()
      .describe(
        "Where the working files land (tickets, handoff, briefs; deletable after the build), relative to the repository root, e.g. '.grill-room'. Omit it to fall back to the repository's declared tracker block when it has a valid one; required otherwise.",
      ),
    durableExportFolder: z
      .string()
      .optional()
      .describe(
        "Where the durable files land (spec, decisions, intent; kept after the build), relative to the repository root; defaults to 'docs/specs'. Must not be, contain, or lie inside the working export folder, compared ignoring case.",
      ),
    name: z
      .string()
      .optional()
      .describe("Display name; defaults to the root folder's name"),
    slugPattern: z
      .string()
      .optional()
      .describe("Folder name pattern with placeholders; defaults to '{slug}'"),
    trackerKind: z
      .enum(PROJECT_TRACKER_KINDS)
      .optional()
      .describe(
        'How the repository tracks tickets: "beads" or "markdown"; defaults to "markdown"',
      ),
    buildRecordLogging: z
      .boolean()
      .optional()
      .describe(
        "Whether handoffs instruct logging build records; defaults to false",
      ),
    visibility: z
      .enum(PROJECT_VISIBILITIES)
      .optional()
      .describe(
        'Whether the working export folder is "tracked" or "ignored" by git; seeded from git check-ignore when omitted',
      ),
    deliveryRecipe: z
      .enum(DELIVERY_RECIPES)
      .optional()
      .describe(
        'How a ticket built for this project reaches main: "pull-request" or "local-merge"; guessed from the repository\'s remotes when omitted',
      ),
    adversarialReview: z
      .boolean()
      .optional()
      .describe(
        "Whether a second, fresh-context reviewer checks each ticket against its spec before it merges; defaults to true",
      ),
    preflightStep: z
      .boolean()
      .optional()
      .describe(
        "Whether the handoff carries a pre-flight step before each ticket launches; defaults to true",
      ),
    maxTicketsInFlight: z
      .number()
      .optional()
      .describe(
        "How many tickets the handoff lets run at once, a whole number from 1 to 10; defaults to 3",
      ),
  }),
  run: async (input) => {
    const outcome = await registerProject(input);
    if ("refusal" in outcome) failWithProjectRefusal(outcome.refusal);
    return outcome.project;
  },
});
