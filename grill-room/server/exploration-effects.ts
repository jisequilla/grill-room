/**
 * What an exploration's reply does beside its text: which replies the app
 * refuses, what an accepted one changes on the decision and its draft, and
 * which offers the round's card still holds for the owner to confirm.
 *
 * An offer is never applied. A prepared answer, a push-back suggestion and an
 * offered decision stay in the message that carried them until the owner acts.
 */
import { and, eq } from "@agent-native/core/db/schema";

import { deriveAttentionLevel } from "../shared/attention-level.js";
import { schema } from "./db/index.js";
import type {
  ExploreDecisionResult,
  ExploredDecision,
  RecommendationBefore,
} from "./interviewer/index.js";
import type { DbHandle } from "./session-state.js";
import {
  giveUpRejection,
  parseChoices,
  recommendedChoiceRejection,
  storedText,
  type DecisionRow,
} from "./tree.js";

/** Everything a reply carries but its text, as its message stores it. */
type ReplyPayload = Omit<ExploreDecisionResult, "text">;

/** Why a revised recommendation cannot be stored without its give-up line, or null when it can. */
export function replyGiveUpRejection(
  key: string,
  reply: ExploreDecisionResult,
): string | null {
  const revision = reply.revisedRecommendation;
  return revision ? giveUpRejection({ key, ...revision }) : null;
}

/** Why a reply cannot be stored, its give-up line aside. Empty when it can. */
export function replyRejectionReasons(
  decision: Pick<ExploredDecision, "key" | "choices">,
  reply: ExploreDecisionResult,
): string[] {
  const { addedChoice, revisedRecommendation, preparedAnswer } = reply;
  const choices = addedChoice
    ? [...decision.choices, addedChoice]
    : decision.choices;
  return [
    addedChoice && addedChoiceRejection(decision.choices, addedChoice.label),
    revisedRecommendation &&
      recommendedChoiceRejection({
        key: decision.key,
        dependsOn: [],
        ask: true,
        choices,
        recommendedChoice: revisedRecommendation.recommendedChoice,
      }),
    preparedAnswer &&
      preparedChoiceRejection(choices.length, preparedAnswer.choice),
  ].filter((reason) => reason !== null);
}

function addedChoiceRejection(
  existing: readonly { label: string }[],
  added: string,
): string | null {
  const label = added.trim();
  if (label === "") {
    return "`addedChoice` has a blank label. Give it one, or set `addedChoice` to null.";
  }
  const repeated = existing.find((choice) => choice.label.trim() === label);
  return repeated
    ? `\`addedChoice\` repeats the existing choice "${repeated.label}". Offer a different one, or set \`addedChoice\` to null.`
    : null;
}

function preparedChoiceRejection(
  count: number,
  choice: number | null,
): string | null {
  if (choice === null || choice < count) return null;
  return count === 0
    ? `The prepared answer sets \`choice\` to ${choice}, but this decision has no choices. Use null.`
    : `The prepared answer sets \`choice\` to ${choice}, which is not one of the ${count} choices. Use an index from 0 to ${count - 1}, or null for an answer in the owner's own words.`;
}

/**
 * Change the decision as its reply says, and clear the draft on its card when
 * the recommendation was revised, since that draft answered another one. The
 * decision is read here, not taken from the caller: the owner may have acted
 * while the reply was being written. A reply that revises nothing writes nothing.
 */
export async function applyReply(
  tx: DbHandle,
  input: {
    decisionId: string;
    /** The open round the decision is a card of, or null. */
    roundId: string | null;
    reply: ExploreDecisionResult;
    now: string;
  },
): Promise<void> {
  const { decisionId, roundId, reply, now } = input;
  const { addedChoice, revisedRecommendation, revisedJudgments } = reply;
  if (!addedChoice && !revisedRecommendation && !revisedJudgments) return;

  const [row] = await tx
    .select()
    .from(schema.decisions)
    .where(eq(schema.decisions.id, decisionId))
    .limit(1);
  if (!row) throw new Error(`Decision ${decisionId} is gone.`);

  await tx
    .update(schema.decisions)
    .set({
      ...(addedChoice && withAddedChoice(row, addedChoice)),
      ...(revisedRecommendation &&
        withRevisedRecommendation(row, revisedRecommendation)),
      ...(revisedJudgments && withRevisedJudgments(row, revisedJudgments)),
      updatedAt: now,
    })
    .where(eq(schema.decisions.id, decisionId));

  if (revisedRecommendation && roundId) {
    await tx
      .update(schema.roundDecisions)
      .set({ draftAnswer: null, draftAnswerKind: null })
      .where(
        and(
          eq(schema.roundDecisions.decisionId, decisionId),
          eq(schema.roundDecisions.roundId, roundId),
        ),
      );
  }
}

/** The choice goes last, so every index already stored keeps its meaning. */
function withAddedChoice(
  row: DecisionRow,
  added: NonNullable<ExploreDecisionResult["addedChoice"]>,
) {
  const existing = parseChoices(row);
  const choices = [
    ...existing,
    { label: added.label.trim(), rationale: added.rationale.trim() },
  ];
  return {
    offeredChoicesJson: JSON.stringify(choices.map(({ label }) => label)),
    choiceRationalesJson: JSON.stringify(
      choices.map(({ rationale }) => rationale),
    ),
    choicesAddedByExplorationJson: JSON.stringify([
      ...addedIndices(row),
      existing.length,
    ]),
  };
}

function withRevisedRecommendation(
  row: DecisionRow,
  revision: NonNullable<ExploreDecisionResult["revisedRecommendation"]>,
) {
  const giveUp = storedText(revision.giveUp);
  const before: RecommendationBefore = {
    recommendedAnswer: row.recommendedAnswer ?? "",
    recommendedChoice: row.recommendedChoice,
    giveUp: row.giveUp,
  };
  return {
    recommendedChoice: revision.recommendedChoice,
    recommendedAnswer: revision.recommendedAnswer,
    giveUp,
    costNotStated: giveUp === null,
    recommendationChangeReason: storedText(revision.changeReason),
    // The recommendation as the owner first saw it, so only the first revision writes it.
    previousRecommendationJson:
      row.previousRecommendationJson ?? JSON.stringify(before),
  };
}

function withRevisedJudgments(
  row: DecisionRow,
  revised: NonNullable<ExploreDecisionResult["revisedJudgments"]>,
) {
  const { ownerCostly, closeCall, pureTaste, levelReason } = revised;
  const judgments = { ownerCostly, closeCall, pureTaste };
  const levelMoved =
    deriveAttentionLevel(row) !==
    deriveAttentionLevel({ adrWorthy: row.adrWorthy, ...judgments });
  return {
    ...judgments,
    levelReason: storedText(levelReason),
    // Once an exploration has moved the level, the card keeps saying so.
    ...(levelMoved && { levelChangedByExploration: true }),
  };
}

function addedIndices(
  row: Pick<DecisionRow, "choicesAddedByExplorationJson">,
): number[] {
  return JSON.parse(row.choicesAddedByExplorationJson ?? "[]") as number[];
}

/** What explorations have changed on a decision, as its card reports it. */
export function changesOnCard(row: DecisionRow) {
  return {
    /** True once an exploration has revised the recommendation. */
    recommendationChanged: row.previousRecommendationJson !== null,
    recommendationChangeReason: row.recommendationChangeReason,
    /** True once an exploration has moved the attention level. */
    levelChanged: row.levelChangedByExploration === true,
    /** Indices into the card's `choices`. */
    choicesAddedByExploration: addedIndices(row),
  };
}

/** What an exploration offers for the owner to confirm on the card. */
export interface ExplorationOffers {
  preparedAnswer: { choice: number | null; text: string } | null;
  pushBackSuggestion: { reason: string } | null;
  /** In the order first offered, without those already in the tree. */
  offeredDecisions: { title: string; body: string }[];
}

/**
 * The offers still standing after a conversation. A prepared answer and a
 * push-back are two ways to answer the card, so only the newest message with
 * either counts, and a later revision of the recommendation drops it. Offered
 * decisions add up, one per title.
 */
export function standingOffers(
  /** Each message's `payloadJson`, in `seq` order. */
  payloads: readonly (string | null)[],
  /** The title of every decision of the session, withdrawn ones included. */
  treeTitles: readonly string[],
): ExplorationOffers {
  let preparedAnswer: ExplorationOffers["preparedAnswer"] = null;
  let pushBackSuggestion: ExplorationOffers["pushBackSuggestion"] = null;
  const offered = new Map<string, { title: string; body: string }>();

  for (const json of payloads) {
    if (json === null) continue;
    const payload = JSON.parse(json) as Partial<ReplyPayload>;
    if (
      payload.revisedRecommendation ||
      payload.preparedAnswer ||
      payload.pushBackSuggestion
    ) {
      preparedAnswer = payload.preparedAnswer ?? null;
      pushBackSuggestion = payload.pushBackSuggestion ?? null;
    }
    if (payload.offeredDecision) {
      const { title, body } = payload.offeredDecision;
      // Setting a title again keeps its place.
      offered.set(title.trim(), { title: title.trim(), body });
    }
  }

  for (const title of treeTitles) offered.delete(title.trim());
  return {
    preparedAnswer,
    pushBackSuggestion,
    offeredDecisions: [...offered.values()],
  };
}
