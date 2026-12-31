import { defineAction, fail } from "@agent-native/core/action";
import { and, desc, eq } from "@agent-native/core/db/schema";
import { z } from "zod";

import { getDb, schema } from "../server/db/index.js";
import { changesOnCard } from "../server/exploration-effects.js";
import {
  explorationsOnCards,
  openExplorationDecision,
} from "../server/exploration.js";
import {
  canEditIdea,
  currentReadiness,
  sessionHasRounds,
} from "../server/readiness.js";
import { describeDecisions } from "../server/tree.js";
import { findRunningTurn } from "../server/turn-records.js";

export default defineAction({
  description:
    "Read the round a session is currently answering, with each card's question, recommended answer, derived state, saved draft, the id of the turn that proposed the round (null for a round from before turn records existed), and its exploration's state and last summary (null when never explored). Each card also says what an exploration changed on it (recommendationChanged with recommendationChangeReason, levelChanged, choicesAddedByExploration as indices into choices) and what the exploration offers for the owner to confirm: a preparedAnswer, a pushBackSuggestion, and the offeredDecisions not yet in the tree. An offer is not an answer and not a saved draft. Also reports the session's state, its done-proposal summary when it has one, whether the interviewer is working, idle, or failed, the kind of the turn that is running (null when none is), the idea's readiness judgment (null when none, or when it judged an earlier idea), whether the idea can still be edited (no round yet, no turn working), and the decision whose exploration is open (null when none is).",
  schema: z.object({
    sessionId: z.string().min(1).describe("Session id"),
  }),
  http: { method: "GET" },
  run: async ({ sessionId }) => {
    const db = getDb();

    const [session] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, sessionId))
      .limit(1);

    if (!session) fail(`Session not found: ${sessionId}`, { statusCode: 404 });

    const turn = {
      sessionId,
      state: session.state,
      doneSummary: session.doneSummary,
      turnStatus: session.turnStatus,
      /** The kind of the turn that is running, or null. A record left unfinished by a session that is not working is not running. */
      runningTurnKind:
        session.turnStatus === "working"
          ? ((await findRunningTurn(sessionId))?.turnKind ?? null)
          : null,
      turnStartedAt: session.turnStartedAt,
      turnError: session.turnErrorCode
        ? {
            code: session.turnErrorCode,
            message: session.turnErrorMessage ?? "",
          }
        : null,
      readiness: await currentReadiness(session),
      canEditIdea: canEditIdea(session, await sessionHasRounds(sessionId)),
      /** The decision whose exploration is open, which the round's submit waits for. */
      openExplorationDecision: await openExplorationDecision(sessionId),
    };

    const [round] = await db
      .select()
      .from(schema.rounds)
      .where(
        and(
          eq(schema.rounds.sessionId, sessionId),
          eq(schema.rounds.submissionState, "open"),
        ),
      )
      // Only one round is ever "open" at a time, so this tie-break is
      // defensive rather than load-bearing: total order still costs nothing.
      .orderBy(desc(schema.rounds.createdAt), schema.rounds.id)
      .limit(1);

    if (!round) return { ...turn, round: null };

    const placements = await db
      .select()
      .from(schema.roundDecisions)
      .where(eq(schema.roundDecisions.roundId, round.id))
      .orderBy(schema.roundDecisions.sortOrder);

    // The whole tree, not just this round's cards: a card's state depends on
    // decisions the round does not contain, and a dependency missing from the
    // set being derived would read as blocked.
    const rows = await db
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.sessionId, sessionId));

    const views = new Map(
      describeDecisions(rows).map((view) => [view.id, view]),
    );
    const changes = new Map(rows.map((row) => [row.id, changesOnCard(row)]));
    const explorations = await explorationsOnCards(
      placements.map((placement) => placement.decisionId),
      rows,
    );

    return {
      ...turn,
      round: {
        id: round.id,
        submissionState: round.submissionState,
        /** The turn that proposed this round, or null for a round from before turn records existed. Feeds the collapsed attempt log shown on the round. */
        turnId: round.turnId,
        createdAt: round.createdAt,
        submittedAt: round.submittedAt,
        decisions: placements.flatMap((placement) => {
          const view = views.get(placement.decisionId);
          const changed = changes.get(placement.decisionId);
          const exploration = explorations.get(placement.decisionId);
          if (!view || !changed || !exploration) return [];
          return [
            {
              ...view,
              sortOrder: placement.sortOrder,
              draft: placement.draftAnswerKind
                ? {
                    answer: placement.draftAnswer,
                    answerKind: placement.draftAnswerKind,
                  }
                : null,
              ...changed,
              ...exploration,
            },
          ];
        }),
      },
    };
  },
});
