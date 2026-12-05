import type { ScriptedTurn } from "./fake.js";
import type { ResultFor } from "./schemas.js";

/**
 * The scripted exploration of one decision, `storage`: the round that asks
 * it, an opening, a plain reply, one reply per optional part, and a summary.
 * Kept apart from `fake.ts` so it needs no fixture; its values are literals,
 * which `anExploredDecision` in `test-fixtures.ts` copies.
 */

type ExploreReply = ResultFor<"explore-decision">;

function aReply(part: Partial<ExploreReply>): ExploreReply {
  return {
    text: "Here is the comparison.",
    addedChoice: null,
    revisedRecommendation: null,
    revisedJudgments: null,
    preparedAnswer: null,
    pushBackSuggestion: null,
    offeredDecision: null,
    ...part,
  };
}

/** One function per scripted reply, each complete with every unused part null. */
export const explorationReplies = {
  /** Text only: a comparison of both choices. */
  opening: (): ExploreReply =>
    aReply({
      text: "SQLite file: no server to run, but one writer at a time. Postgres: many writers, but a server to run. One owner writes at a time, so the file is enough.",
    }),
  /** Text only. */
  plain: (): ExploreReply =>
    aReply({ text: "A second writer would only come with a second owner." }),
  addedChoice: (): ExploreReply =>
    aReply({
      text: "There is a third option worth weighing.",
      addedChoice: { label: "A JSON file", rationale: "Simplest; no queries." },
    }),
  /** Recommends Postgres, index 1 of the two existing choices. */
  revisedRecommendation: (): ExploreReply =>
    aReply({
      text: "With the sync job writing too, Postgres is the better pick.",
      revisedRecommendation: {
        recommendedChoice: 1,
        recommendedAnswer: "Two writers at once rule out the file.",
        giveUp: "Gives up: a server-free setup.",
        changeReason: "The owner said a sync job writes alongside them.",
      },
    }),
  revisedJudgments: (): ExploreReply =>
    aReply({
      text: "Losing data would cost the owner their users' trust.",
      revisedJudgments: {
        ownerCostly: true,
        closeCall: true,
        pureTaste: false,
        levelReason: "Costly for the owner and a close call.",
      },
    }),
  preparedAnswer: (): ExploreReply =>
    aReply({
      text: "That settles it, if you agree.",
      preparedAnswer: { choice: 1, text: "Postgres" },
    }),
  pushBackSuggestion: (): ExploreReply =>
    aReply({
      text: "This may be the wrong question.",
      pushBackSuggestion: { reason: "Storage is decided by the hosting card." },
    }),
  offeredDecision: (): ExploreReply =>
    aReply({
      text: "Backups are a question of their own.",
      offeredDecision: { title: "Who backs up the data?", body: "" },
    }),
};

export function explorationSummary(): ResultFor<"explore-summary"> {
  return {
    choices: [
      { label: "SQLite file", pros: "No server to run.", cons: "One writer at a time." },
      { label: "Postgres", pros: "Many writers.", cons: "A server to run." },
      { label: "A JSON file", pros: "Simplest.", cons: "No queries." },
    ],
    recommendationChange:
      "A sync job writes alongside the owner, so Postgres replaced the file.",
  };
}

export function explorationTurns(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: {
        proposedDecisions: [
          {
            key: "storage",
            title: "Where does the data live?",
            body: "The app stores one owner's sessions.",
            choices: [
              {
                label: "SQLite file",
                rationale: "No server to run; one writer at a time.",
              },
              { label: "Postgres", rationale: "Many writers; a server to run." },
            ],
            recommendedChoice: 0,
            recommendedAnswer: "One owner writes at a time, so a file is enough.",
            dependsOn: [],
            ask: true,
            adrWorthy: false,
            consequences: null,
            giveUp: "Gives up: concurrent writers.",
            ownerCostly: false,
            closeCall: true,
            pureTaste: false,
            levelReason: "Close, but cheap to change later.",
          },
        ],
        pushBackResponses: [],
        userDecisionPlacements: [],
        done: null,
      },
    },
    { kind: "explore-decision", result: explorationReplies.opening() },
    { kind: "explore-decision", result: explorationReplies.plain() },
    { kind: "explore-decision", result: explorationReplies.addedChoice() },
    { kind: "explore-decision", result: explorationReplies.revisedRecommendation() },
    { kind: "explore-decision", result: explorationReplies.revisedJudgments() },
    { kind: "explore-decision", result: explorationReplies.preparedAnswer() },
    { kind: "explore-decision", result: explorationReplies.pushBackSuggestion() },
    { kind: "explore-decision", result: explorationReplies.offeredDecision() },
    { kind: "explore-summary", result: explorationSummary() },
  ];
}
