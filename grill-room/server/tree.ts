/**
 * The design tree's rules, as pure functions over decisions and dependency
 * links. Nothing here reads a table, calls the interviewer, or knows what time
 * it is: actions load rows, hand them here, and write back what comes out.
 *
 * Two things live here. **Derivation** turns the raw facts a decision carries —
 * its answer kind, when it settled, when it was reopened — into the four states
 * the user sees, so the tree is always computed rather than claimed by the
 * interviewer. **Validation** decides whether a proposed round may be stored at
 * all: it is the app's guarantee that no question is asked while something it
 * depends on is still open.
 *
 * Tested through the actions that use it, never directly.
 */

import {
  deriveAttentionLevel,
  type AttentionLevel,
} from "../shared/attention-level.js";
import { LEAVE_IT_TO_THE_BUILDER } from "../shared/session-constants.js";
import type {
  decisionHistory,
  decisions,
  DecisionAnswerKind,
} from "./db/schema.js";

/**
 * The six states of a decision. Computed, never stored. `withdrawn` and
 * `unplaced` are terminal-ish housekeeping states outside the normal
 * settled/frontier/blocked/stale lifecycle: a withdrawn decision has left the
 * tree (a push back's response), and an unplaced one is a user-added decision
 * the interviewer has not yet placed with its dependencies.
 */
export type DerivedDecisionState =
  | "settled"
  | "frontier"
  | "blocked"
  | "stale"
  | "withdrawn"
  | "unplaced";

/**
 * Answer kinds that count as a real answer. Unknown, pushed back, deferred and
 * prototype flagged are deliberately absent: they are answers the user gave,
 * but they leave the decision open and hold everything downstream blocked.
 * `repo-established` is a repo decision the user kept: settled from the start,
 * so the frontier never offers it and a proposal cannot re-ask it.
 */
export const SETTLING_ANSWER_KINDS = [
  "accepted-recommendation",
  "own-answer",
  "dispositioned",
  "repo-established",
] as const satisfies readonly DecisionAnswerKind[];

/** Answer kinds a decision holds while still open: steering moves, not answers. */
export const LOOSE_END_ANSWER_KINDS = [
  "unknown",
  "pushed-back",
  "deferred",
  "prototype-flagged",
] as const satisfies readonly DecisionAnswerKind[];

/** The answer kinds submitting a round can produce. */
export const ROUND_ANSWER_KINDS = [
  "accepted-recommendation",
  "own-answer",
  ...LOOSE_END_ANSWER_KINDS,
] as const satisfies readonly DecisionAnswerKind[];

export type RoundAnswerKind = (typeof ROUND_ANSWER_KINDS)[number];

export function isSettlingAnswerKind(
  kind: DecisionAnswerKind | null | undefined,
): boolean {
  return (
    kind != null && (SETTLING_ANSWER_KINDS as readonly string[]).includes(kind)
  );
}

/** The facts derivation needs. Any row with these fields will do. */
export interface TreeDecision {
  id: string;
  /** Ids of the decisions this one hangs off. */
  dependsOn: readonly string[];
  answerKind: DecisionAnswerKind | null;
  settledAt: string | null;
  reopenedAt: string | null;
  /** Set once a push back's response withdraws, replaces, or restructures this decision. */
  withdrawnAt?: string | null;
  /** Set while a user-added decision awaits the interviewer's placement. */
  awaitingPlacementSince?: string | null;
}

/** Every transitive dependency of `id`. Cycle-safe, and tolerates dangling ids. */
export function transitiveDependencies(
  id: string,
  byId: ReadonlyMap<string, TreeDecision>,
): Set<string> {
  const seen = new Set<string>();
  const queue = [...(byId.get(id)?.dependsOn ?? [])];

  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined || seen.has(next)) continue;
    seen.add(next);
    const node = byId.get(next);
    if (node) queue.push(...node.dependsOn);
  }

  return seen;
}

/**
 * The state of every decision, by id.
 *
 * A withdrawn decision (a push back's response left it) is always
 * **withdrawn**, and an unplaced one (a user-added decision the interviewer
 * has not yet placed) is always **unplaced**: neither takes part in the
 * settled/frontier/blocked/stale computation below, and a dependency link
 * pointing at a withdrawn decision counts as satisfied — it has left the tree,
 * so nothing should wait on it.
 *
 * Otherwise, a decision with a real answer is **settled** unless something it
 * depends on, directly or transitively, was reopened after it settled — then
 * it is **stale**. Anything without a real answer is **frontier** when every
 * dependency is settled (or withdrawn) and **blocked** otherwise. A dependency
 * id that matches no decision is treated as unsettled, so a dangling link
 * blocks rather than silently opening the frontier.
 */
export function deriveTreeStates(
  decisions: readonly TreeDecision[],
): Map<string, DerivedDecisionState> {
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const withdrawn = new Set(
    decisions
      .filter((decision) => decision.withdrawnAt != null)
      .map((d) => d.id),
  );
  const unplaced = new Set(
    decisions
      .filter((decision) => decision.awaitingPlacementSince != null)
      .map((d) => d.id),
  );
  const settled = new Set<string>();
  const stale = new Set<string>();

  for (const decision of decisions) {
    if (withdrawn.has(decision.id) || unplaced.has(decision.id)) continue;
    if (!isSettlingAnswerKind(decision.answerKind)) continue;

    // A decision answered but never stamped is treated as settled at the dawn
    // of time, so any reopen at all unsettles it.
    const since = decision.settledAt ?? "";
    const disturbed = [...transitiveDependencies(decision.id, byId)].some(
      (dependencyId) => {
        if (withdrawn.has(dependencyId)) return false;
        const reopenedAt = byId.get(dependencyId)?.reopenedAt;
        return reopenedAt != null && reopenedAt > since;
      },
    );

    if (disturbed) stale.add(decision.id);
    else settled.add(decision.id);
  }

  const states = new Map<string, DerivedDecisionState>();
  for (const decision of decisions) {
    if (withdrawn.has(decision.id)) {
      states.set(decision.id, "withdrawn");
    } else if (unplaced.has(decision.id)) {
      states.set(decision.id, "unplaced");
    } else if (stale.has(decision.id)) {
      states.set(decision.id, "stale");
    } else if (settled.has(decision.id)) {
      states.set(decision.id, "settled");
    } else {
      const ready = decision.dependsOn.every(
        (dependencyId) =>
          settled.has(dependencyId) || withdrawn.has(dependencyId),
      );
      states.set(decision.id, ready ? "frontier" : "blocked");
    }
  }

  return states;
}

/** The ids of every decision that can be asked right now. */
export function frontierDecisionIds(
  decisions: readonly TreeDecision[],
): string[] {
  const states = deriveTreeStates(decisions);
  return decisions
    .filter((decision) => states.get(decision.id) === "frontier")
    .map((decision) => decision.id);
}

/**
 * The ids of every decision that belongs in the session's next round: on the
 * frontier, and never answered at all. This is what actually needs asking,
 * regardless of when or why the decision was added to the tree — a decision a
 * proposal marked `ask: false` because a dependency was still open belongs
 * here too, the moment that dependency settles and the frontier reaches it.
 *
 * Deliberately narrower than "frontier": a decision with a non-settling
 * answer (pushed back, deferred, unknown, prototype flagged) is also
 * frontier-derived, since it left the decision open, but re-surfacing those
 * is {@link deferredFrontierIds}'s concern (for `deferred`) or
 * {@link import("../actions/answer-decision.js")}'s (for the rest), not this
 * function's.
 *
 * Preserves the order given, so a caller that loads decisions oldest-first
 * gets oldest-first output.
 */
export function neverAnsweredFrontierIds(
  decisions: readonly TreeDecision[],
): string[] {
  const states = deriveTreeStates(decisions);
  return decisions
    .filter(
      (decision) =>
        decision.answerKind === null && states.get(decision.id) === "frontier",
    )
    .map((decision) => decision.id);
}

/**
 * The ids of every deferred decision whose dependencies have since settled: it
 * asked to be put off, and its moment has come back around. A caller opening
 * the next round includes these after {@link neverAnsweredFrontierIds}'s, so a
 * fresh question is never bumped by one the user already chose to postpone.
 *
 * Preserves the order given, like {@link neverAnsweredFrontierIds}.
 */
export function deferredFrontierIds(
  decisions: readonly TreeDecision[],
): string[] {
  const states = deriveTreeStates(decisions);
  return decisions
    .filter(
      (decision) =>
        decision.answerKind === "deferred" &&
        states.get(decision.id) === "frontier",
    )
    .map((decision) => decision.id);
}

/**
 * Which category of loose end a decision belongs to. The four answer-kind
 * reasons mirror {@link LOOSE_END_ANSWER_KINDS}; `stale` and `unplaced` mirror
 * the derived states of the same name; `never-answered` is a decision with no
 * answer at all, on the frontier or still blocked.
 */
export type LooseEndReason =
  | "unknown"
  | "pushed-back"
  | "deferred"
  | "prototype-flagged"
  | "stale"
  | "unplaced"
  | "never-answered";

/**
 * Which loose-end category `decision` falls under, given its already-derived
 * `state`, or null when it is not one. A real answer (settled, including
 * dispositioned) and a decision that has left the tree (withdrawn) are never
 * loose ends; `stale` and `unplaced` take priority over an answer-kind reason,
 * though in practice neither state co-occurs with a loose-end answer kind.
 */
export function looseEndReason(
  decision: TreeDecision,
  state: DerivedDecisionState,
): LooseEndReason | null {
  if (state === "stale") return "stale";
  if (state === "unplaced") return "unplaced";
  if (state === "withdrawn" || state === "settled") return null;

  if (
    decision.answerKind != null &&
    (LOOSE_END_ANSWER_KINDS as readonly string[]).includes(decision.answerKind)
  ) {
    return decision.answerKind as LooseEndReason;
  }

  if (
    decision.answerKind == null &&
    (state === "frontier" || state === "blocked")
  ) {
    return "never-answered";
  }

  return null;
}

/**
 * Every decision blocking confirmation, by id, with the category it falls
 * under. Used by `list-loose-ends` and by `confirm-session`'s refusal.
 */
export function classifyLooseEnds(
  decisions: readonly TreeDecision[],
): Map<string, LooseEndReason> {
  const states = deriveTreeStates(decisions);
  const result = new Map<string, LooseEndReason>();

  for (const decision of decisions) {
    const state = states.get(decision.id);
    if (state === undefined) continue;
    const reason = looseEndReason(decision, state);
    if (reason) result.set(decision.id, reason);
  }

  return result;
}

/**
 * The lasting links a decision's own answer carries: which later decision
 * replaced it, and which decision's answer settled it. Both describe the
 * answer as it stands, so Answer change (`server/answer-change.ts`) clears
 * them on every transition but a reword. Accepting a supersession is what
 * sets them.
 */
export const CLEARED_ANSWER_LINKS = {
  replacedById: null,
  replacedReason: null,
  settledById: null,
} as const;

/**
 * A pending supersession proposal alone: the three columns that name another
 * decision as answering or replacing this one, and the Proposal kind they
 * are stored under. What Answer change (`server/answer-change.ts`) withdraws
 * from the *other* rows whose proposal names the decision it changes — a
 * deferral names no other decision, so it is not part of this.
 */
export const CLEARED_SUPERSESSION = {
  supersededById: null,
  supersessionAnswer: null,
  supersessionReason: null,
  proposalKind: null,
} as const;

/**
 * A decision's own pending restatement: the clean statement proposed for its
 * own answer, the notes it would take out, and why, with the Proposal kind
 * they are stored under. Names no other decision.
 */
export const CLEARED_RESTATEMENT = {
  restatementText: null,
  restatementNotes: null,
  restatementReason: null,
  proposalKind: null,
} as const;

/**
 * A decision's pending Proposal, whatever its kind: a supersession, a
 * deferral or a restatement, and the kind column. What accepting a
 * replacement and dismissing clear (`server/proposal.ts`): neither changes
 * the answer, so the remembered dismissals stay.
 */
export const CLEARED_PENDING_PROPOSAL = {
  ...CLEARED_SUPERSESSION,
  deferralReason: null,
  ...CLEARED_RESTATEMENT,
} as const;

/**
 * A decision's own pending Proposal and its remembered dismissals. Each is
 * about the answer the decision holds, so Answer change
 * (`server/answer-change.ts`) drops them in the same update on every
 * transition, a reword included, beside {@link CLEARED_ANSWER_LINKS}.
 */
export const CLEARED_PROPOSAL = {
  ...CLEARED_PENDING_PROPOSAL,
  dismissedProposalsJson: null,
} as const;

/** A stored decision, exactly as the table holds it. */
export type DecisionRow = typeof decisions.$inferSelect;

/**
 * One offered choice, as the app stores and reports it: the label the chip
 * reads and the case for it. Structurally the interviewer port's
 * `OfferedChoice`, restated here because the port's types stop at the port —
 * `DecisionView` restates every other field for the same reason.
 */
export interface DecisionChoice {
  label: string;
  rationale: string;
}

/**
 * A settled decision the interviewer believes already answers a loose end,
 * resolved for reading: the superseding decision's id, key and title beside the
 * answer and reason proposed for the loose end itself.
 *
 * `byKey` and `byTitle` are null when the superseding decision is not among the
 * rows being described — a read of one decision on its own, rather than a whole
 * session — which is why neither is what the UI keys off.
 */
export interface DecisionSupersession {
  /**
   * What accepting it does: a loose end takes the later decision's answer, and
   * a settled decision keeps its answer and is marked replaced.
   */
  kind: "answers-loose-end" | "replaces-settled";
  byId: string;
  byKey: string | null;
  byTitle: string | null;
  answer: string;
  reason: string;
}

/**
 * The settled decision that replaced this one, accepted by the user. `key` and
 * `title` are null when it is not among the rows being described.
 */
export interface DecisionReplacedBy {
  id: string;
  key: string | null;
  title: string | null;
  reason: string;
}

/**
 * The decision whose answer settled this former loose end, when the user
 * accepted a supersession. `key` and `title` are null when it is not among the
 * rows being described.
 */
export interface DecisionSettledBy {
  id: string;
  key: string | null;
  title: string | null;
}

/**
 * Where a repo decision came from: the scout report's source and citation, and
 * the statement the project holds. After a reopen answered in the interview,
 * `statement` is the repo statement that answer replaced.
 */
export interface RepoOrigin {
  source: NonNullable<DecisionRow["repoSource"]>;
  citation: string;
  statement: string;
  /** The scout report it was kept from; it may since have been replaced. */
  scoutReportId: string | null;
}

/** A repo decision's origin, or null for any other decision. */
export function repoOrigin(row: DecisionRow): RepoOrigin | null {
  if (row.introducedBy !== "repo") return null;
  return {
    source: row.repoSource ?? "inferred",
    citation: row.repoCitation ?? "",
    statement: row.repoStatement ?? "",
    scoutReportId: row.scoutReportId,
  };
}

/** A decision as every read action reports it: the row with its state resolved. */
export interface DecisionView {
  id: string;
  key: string | null;
  questionTitle: string;
  questionBody: string;
  choices: DecisionChoice[];
  /** Index into `choices` of the one the recommendation picks, or null. */
  recommendedChoice: number | null;
  /** The label at `recommendedChoice`, resolved for callers that only want it. */
  recommendedChoiceLabel: string | null;
  recommendedAnswer: string | null;
  /** Ids, not keys: the interviewer's keys never leave the interviewer port. */
  dependsOn: string[];
  introducedBy: DecisionRow["introducedBy"];
  /** Set only for a repo decision: its source, citation and repo statement. */
  repo: RepoOrigin | null;
  state: DerivedDecisionState;
  answer: { text: string | null; kind: DecisionAnswerKind } | null;
  /**
   * A pending supersession proposal, or null. A loose end carrying one is still
   * a loose end: nothing about its answer changes until the user accepts.
   */
  supersession: DecisionSupersession | null;
  /**
   * The interviewer's reason for reading this settled own answer as a
   * deferral, pending the user's acceptance, or null. Nothing about the
   * answer changes while it is pending.
   */
  deferralReason: string | null;
  /**
   * The clean decision statement proposed for this settled own answer,
   * pending the user's acceptance, or null. Nothing about the answer changes
   * while it is pending.
   */
  restatementText: string | null;
  /** The text that statement takes out of the answer, or `""` for typos only. */
  restatementNotes: string | null;
  /** The interviewer's reason for the restatement. */
  restatementReason: string | null;
  /** The settled decision that replaced this one, once the user accepted it. */
  replacedBy: DecisionReplacedBy | null;
  /** The decision whose answer settled this former loose end. */
  settledBy: DecisionSettledBy | null;
  /** An architecturally significant decision, costly to reverse, that the export suggests as an ADR. */
  adrWorthy: boolean;
  /** What follows from the decision, or null. Always present on a flagged decision. */
  consequences: string | null;
  /** What the recommendation gives up, or null when none was stated. */
  giveUp: string | null;
  /** True when the recommendation was stored without its give-up line. */
  costNotStated: boolean;
  /** Derived from the interviewer's judgments, never stored; null for a decision stored without them. */
  attentionLevel: AttentionLevel | null;
  /** Why the level is what it is; null whenever `attentionLevel` is. */
  levelReason: string | null;
  dispositionTarget: DecisionRow["dispositionTarget"];
  settledAt: string | null;
  reopenedAt: string | null;
  withdrawnAt: string | null;
  awaitingPlacementSince: string | null;
  createdAt: string;
}

/** Reads a JSON string column that holds an array of strings. */
export function parseStringArray(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

/**
 * The offered choices of a row: the labels zipped with the rationales stored
 * beside them. A row written before choices carried a rationale holds `[]` in
 * the rationale column, so every choice of it reads with an empty rationale
 * rather than disappearing.
 */
export function parseChoices(row: {
  offeredChoicesJson: string;
  choiceRationalesJson: string;
}): DecisionChoice[] {
  const rationales = parseStringArray(row.choiceRationalesJson);
  return parseStringArray(row.offeredChoicesJson).map((label, index) => ({
    label,
    rationale: rationales[index] ?? "",
  }));
}

/** The label the recommendation picks, when the index points at a choice. */
export function recommendedChoiceLabel(
  choices: readonly DecisionChoice[],
  recommendedChoice: number | null,
): string | null {
  if (recommendedChoice == null) return null;
  return choices[recommendedChoice]?.label ?? null;
}

/**
 * Whether an answer picks the choice labelled exactly
 * {@link LEAVE_IT_TO_THE_BUILDER}: an accepted recommendation whose recommended
 * choice carries it, or an own answer equal to an offered choice that does.
 * Labels compare trimmed and case-sensitively, never by containment. Every
 * other kind is not a pick.
 */
export function picksLeaveItToTheBuilder(
  decision: {
    offeredChoicesJson: string;
    choiceRationalesJson: string;
    recommendedChoice: number | null;
  },
  kind: DecisionAnswerKind,
  answer: string | null,
): boolean {
  const labels = parseChoices(decision).map((choice) => choice.label.trim());
  if (kind === "accepted-recommendation") {
    if (decision.recommendedChoice == null) return false;
    return labels[decision.recommendedChoice] === LEAVE_IT_TO_THE_BUILDER;
  }
  if (kind === "own-answer") {
    return (
      answer?.trim() === LEAVE_IT_TO_THE_BUILDER &&
      labels.includes(LEAVE_IT_TO_THE_BUILDER)
    );
  }
  return false;
}

/** A stored row, reduced to the facts derivation and selection work from. */
export function toTreeDecision(row: DecisionRow): TreeDecision {
  return {
    id: row.id,
    dependsOn: parseStringArray(row.dependsOnJson),
    answerKind: row.answerKind,
    settledAt: row.settledAt,
    reopenedAt: row.reopenedAt,
    withdrawnAt: row.withdrawnAt,
    awaitingPlacementSince: row.awaitingPlacementSince,
  };
}

/** {@link toTreeDecision} over a whole session's rows. */
export function treeFacts(rows: readonly DecisionRow[]): TreeDecision[] {
  return rows.map(toTreeDecision);
}

/** Turns stored rows into the shape read actions return, states included. */
export function describeDecisions(
  rows: readonly DecisionRow[],
): DecisionView[] {
  const states = deriveTreeStates(treeFacts(rows));
  const byId = new Map(rows.map((row) => [row.id, row]));

  return rows.map((row) => {
    const choices = parseChoices(row);
    const supersededBy = row.supersededById
      ? byId.get(row.supersededById)
      : undefined;
    const replacedBy = row.replacedById
      ? byId.get(row.replacedById)
      : undefined;
    const settledBy = row.settledById ? byId.get(row.settledById) : undefined;
    const attentionLevel = deriveAttentionLevel({
      adrWorthy: row.adrWorthy,
      ownerCostly: row.ownerCostly,
      closeCall: row.closeCall,
      pureTaste: row.pureTaste,
    });
    return {
      id: row.id,
      key: row.key,
      questionTitle: row.questionTitle,
      questionBody: row.questionBody,
      choices,
      recommendedChoice: row.recommendedChoice,
      recommendedChoiceLabel: recommendedChoiceLabel(
        choices,
        row.recommendedChoice,
      ),
      recommendedAnswer: row.recommendedAnswer,
      dependsOn: parseStringArray(row.dependsOnJson),
      introducedBy: row.introducedBy,
      repo: repoOrigin(row),
      state: states.get(row.id) ?? "blocked",
      answer: row.answerKind
        ? { text: row.currentAnswer, kind: row.answerKind }
        : null,
      supersession: row.supersededById
        ? {
            kind: isSettlingAnswerKind(row.answerKind)
              ? ("replaces-settled" as const)
              : ("answers-loose-end" as const),
            byId: row.supersededById,
            byKey: supersededBy?.key ?? null,
            byTitle: supersededBy?.questionTitle ?? null,
            answer: row.supersessionAnswer ?? "",
            reason: row.supersessionReason ?? "",
          }
        : null,
      deferralReason: row.deferralReason,
      restatementText: row.restatementText,
      restatementNotes: row.restatementNotes,
      restatementReason: row.restatementReason,
      replacedBy: row.replacedById
        ? {
            id: row.replacedById,
            key: replacedBy?.key ?? null,
            title: replacedBy?.questionTitle ?? null,
            reason: row.replacedReason ?? "",
          }
        : null,
      settledBy: row.settledById
        ? {
            id: row.settledById,
            key: settledBy?.key ?? null,
            title: settledBy?.questionTitle ?? null,
          }
        : null,
      adrWorthy: row.adrWorthy,
      consequences: row.consequences,
      giveUp: row.giveUp,
      costNotStated: row.costNotStated === true,
      attentionLevel,
      levelReason: attentionLevel === null ? null : row.levelReason,
      dispositionTarget: row.dispositionTarget,
      settledAt: row.settledAt,
      reopenedAt: row.reopenedAt,
      withdrawnAt: row.withdrawnAt,
      awaitingPlacementSince: row.awaitingPlacementSince,
      createdAt: row.createdAt,
    };
  });
}

/** Text the interviewer reported, trimmed, or null when nothing is left. */
export function storedText(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t ? t : null;
}

/**
 * The give-up line and attention judgments as a decision row stores them.
 * `costNotStated` marks a recommendation stored without its give-up line,
 * which only the last attempt of a turn lets through.
 */
export function storedAttentionFields(
  reported: RecommendationShown & {
    giveUp: string | null;
    ownerCostly: boolean | null;
    closeCall: boolean | null;
    pureTaste: boolean | null;
    levelReason: string | null;
  },
) {
  return {
    giveUp: storedText(reported.giveUp),
    costNotStated:
      hasRecommendation(reported) && storedText(reported.giveUp) === null,
    ownerCostly: reported.ownerCostly,
    closeCall: reported.closeCall,
    pureTaste: reported.pureTaste,
    levelReason: storedText(reported.levelReason),
  };
}

/** A stored history row, exactly as the table holds it. */
export type DecisionHistoryRow = typeof decisionHistory.$inferSelect;

/**
 * A decision's previous answer, as every read action reports it: the answer
 * itself beside the question exactly as it read when this answer was
 * recorded — a re-ask can reword the question afterward, so the current
 * decision's title is not always what this entry was actually asked under.
 */
export interface PreviousAnswerView {
  text: string | null;
  kind: DecisionAnswerKind | null;
  interviewerReason: string | null;
  /**
   * What an accepted restatement took out of this answer (`""` when nothing),
   * or null for every other entry. App only.
   */
  operatorNotes: string | null;
  recordedAt: string;
  questionTitle: string;
  questionBody: string;
}

/** Turns a stored history row into the shape read actions attach to `previousAnswers`. */
export function describeHistoryEntry(
  row: DecisionHistoryRow,
): PreviousAnswerView {
  return {
    text: row.answer,
    kind: row.answerKind,
    interviewerReason: row.interviewerReason,
    operatorNotes: row.operatorNotes,
    recordedAt: row.recordedAt,
    questionTitle: row.questionTitle,
    questionBody: row.questionBody,
  };
}

/**
 * An existing decision, as validation sees it: derivation's facts, its key,
 * and its question, so a push back's response can be checked against it.
 */
export interface KeyedTreeDecision extends TreeDecision {
  key: string | null;
  title: string;
  body: string;
}

/**
 * A decision the interviewer proposes. `dependsOn` holds keys, not ids. `title`
 * and `body` are optional because most callers of {@link validateProposal}
 * only need the graph shape; they are read when the proposal is a response to
 * a push back, to catch an unchanged re-ask.
 */
export interface ProposedDecision {
  key: string;
  title?: string;
  body?: string;
  dependsOn: readonly string[];
  ask: boolean;
  /** Read only to check `recommendedChoice` against it. */
  choices?: readonly unknown[];
  /** Index into `choices`, which must actually be one of them. */
  recommendedChoice?: number | null;
  /** Checked against `consequences`: a flagged decision needs them. */
  adrWorthy?: boolean;
  consequences?: string | null;
}

/** What the card would show as a recommendation. */
export interface RecommendationShown {
  recommendedChoice: number | null | undefined;
  recommendedAnswer: string | null | undefined;
}

/**
 * Whether the card shows a recommendation: a marked chip, or any
 * `recommendedAnswer` text at all, untrimmed, as the card tests it.
 */
export function hasRecommendation(shown: RecommendationShown): boolean {
  return shown.recommendedChoice != null || Boolean(shown.recommendedAnswer);
}

/** Why a recommendation cannot be stored without its give-up line, or null when it can. */
export function giveUpRejection(
  decision: RecommendationShown & {
    key: string;
    giveUp: string | null | undefined;
  },
): string | null {
  if (!hasRecommendation(decision)) return null;
  if (storedText(decision.giveUp) !== null) return null;
  return `Decision "${decision.key}" has a recommendation but no \`giveUp\`. Say what the recommended choice gives up against the best alternative, or say plainly that it gives up nothing because it beats every alternative on every count.`;
}

/** The attempt-log note on a result the last attempt accepted with give-up gaps. */
export function giveUpGapNote(keys: readonly string[]): string {
  return `Accepted after the last retry, with no give-up line on ${keys.map((key) => `"${key}"`).join(", ")}.`;
}

/** Why a flagged decision cannot be stored without Consequences, or null when it can. */
export function adrWorthyRejection(decision: ProposedDecision): string | null {
  if (!decision.adrWorthy) return null;
  if ((decision.consequences ?? "").trim() !== "") return null;
  return `Decision "${decision.key}" is marked \`adrWorthy\` but has no \`consequences\`. Write one to three sentences on what it commits the system to and what it rules out, or set \`adrWorthy\` to false.`;
}

/**
 * Why a proposed decision's `recommendedChoice` cannot be stored, or null when
 * it can. An index past the end of the choices would mark a chip that does not
 * exist, and an accepted recommendation would then be recorded against nothing.
 */
export function recommendedChoiceRejection(
  decision: ProposedDecision,
): string | null {
  const index = decision.recommendedChoice;
  if (index == null) return null;

  const count = decision.choices?.length ?? 0;
  if (Number.isInteger(index) && index >= 0 && index < count) return null;

  return count === 0
    ? `Decision "${decision.key}" sets \`recommendedChoice\` to ${index} but offers no choices. Offer the choices, or set \`recommendedChoice\` to null.`
    : `Decision "${decision.key}" sets \`recommendedChoice\` to ${index}, which is not one of its ${count} choices. Use an index from 0 to ${count - 1}, or null when the recommendation is none of them.`;
}

/**
 * The interviewer's response to one pushed-back decision, as validation needs
 * it. A `replacementKey` names a decision in the same proposal's
 * `proposedDecisions`.
 */
export interface ProposedPushBackResponse {
  decisionKey: string;
  response: "withdraw" | "replace" | "restructure";
  replacementKey: string | null;
}

export interface ProposalValidation {
  ok: boolean;
  /** Empty when `ok`. Written for the interviewer: it is sent back verbatim. */
  reasons: string[];
}

/** Ids for proposed decisions, which have none yet. Existing ids are UUIDs. */
function proposedId(key: string): string {
  return `proposed:${key}`;
}

/** Reports every key on a cycle in the combined graph, in a stable order. */
function keysOnCycles(
  nodes: ReadonlyMap<string, { label: string; dependsOn: readonly string[] }>,
): string[] {
  const onCycle = new Set<string>();
  const done = new Set<string>();
  const onPath = new Set<string>();

  function visit(id: string, path: string[]): void {
    if (done.has(id)) return;
    if (onPath.has(id)) {
      for (const member of path.slice(path.indexOf(id))) onCycle.add(member);
      return;
    }

    onPath.add(id);
    path.push(id);
    for (const dependencyId of nodes.get(id)?.dependsOn ?? []) {
      if (nodes.has(dependencyId)) visit(dependencyId, path);
    }
    path.pop();
    onPath.delete(id);
    done.add(id);
  }

  for (const id of nodes.keys()) visit(id, []);

  return [...onCycle].map((id) => nodes.get(id)?.label ?? id);
}

/**
 * Whether a proposed round may be stored. A proposal is accepted or rejected
 * whole: partial storage would leave the tree describing a round that was never
 * asked.
 *
 * Refused: a key that already exists or is proposed twice, a dependency link
 * pointing at nothing, a `recommendedChoice` that is not one of the decision's
 * own choices, links that form a cycle, a question marked to be asked
 * that is not on the frontier once the proposal's own new decisions are part
 * of the tree, a pending push back with no response, a response that re-asks
 * the pushed-back decision unchanged, a user-added decision the proposal
 * leaves without a placement, a placement for anything else, and — when
 * `done` is set — a decision that would still belong in the next round, or a
 * proposed or placed decision still marked to be asked.
 *
 * `pushBackResponses` and `userDecisionPlacements` default to empty, so a
 * caller with nothing pending to check against them can omit both; `done`
 * defaults to false, so a caller that never proposes done can omit it too.
 */
export function validateProposal(
  existing: readonly KeyedTreeDecision[],
  proposed: readonly ProposedDecision[],
  extra: {
    pushBackResponses?: readonly ProposedPushBackResponse[];
    userDecisionPlacements?: readonly ProposedDecision[];
    done?: boolean;
  } = {},
): ProposalValidation {
  const pushBackResponses = extra.pushBackResponses ?? [];
  const userDecisionPlacements = extra.userDecisionPlacements ?? [];
  const done = extra.done ?? false;
  const reasons: string[] = [];

  const existingIdByKey = new Map<string, string>();
  const existingByKey = new Map<string, KeyedTreeDecision>();
  for (const decision of existing) {
    if (decision.key == null) continue;
    existingIdByKey.set(decision.key, decision.id);
    existingByKey.set(decision.key, decision);
  }

  const proposedKeys = new Set<string>();
  const duplicated = new Set<string>();
  for (const decision of proposed) {
    if (proposedKeys.has(decision.key)) duplicated.add(decision.key);
    proposedKeys.add(decision.key);
  }
  for (const key of duplicated) {
    reasons.push(`Decision "${key}" was proposed twice in the same round.`);
  }

  for (const decision of proposed) {
    if (existingIdByKey.has(decision.key)) {
      reasons.push(
        `Decision "${decision.key}" is already in the tree. Leave it alone, or answer the existing decision instead of proposing it again.`,
      );
    }
  }

  // A key collision is only the case where the interviewer names the existing
  // decision; it can just as easily re-ask the same question under a fresh
  // key. Catch that by title, normalised, so the tree never grows the same
  // question twice under different keys. A decision this round's push-back
  // responses name may legitimately be replaced by a proposal with the same
  // title, and a withdrawn decision's title is free to reuse, so both are
  // excluded from the comparison set.
  const respondedToKeys = new Set(
    pushBackResponses.map((response) => response.decisionKey),
  );
  const liveExistingTitlesByNormalisedTitle = new Map<string, string>();
  for (const decision of existing) {
    if (decision.key == null) continue;
    if (decision.withdrawnAt != null) continue;
    if (respondedToKeys.has(decision.key)) continue;
    const normalisedTitle = decision.title.trim().toLowerCase();
    if (!liveExistingTitlesByNormalisedTitle.has(normalisedTitle)) {
      liveExistingTitlesByNormalisedTitle.set(normalisedTitle, decision.key);
    }
  }

  const proposedTitlesSeen = new Map<string, string>();
  for (const decision of proposed) {
    if (decision.title == null) continue;
    const normalisedTitle = decision.title.trim().toLowerCase();

    const existingKey =
      liveExistingTitlesByNormalisedTitle.get(normalisedTitle);
    if (existingKey != null) {
      reasons.push(
        `Decision "${decision.key}" asks the same question as "${existingKey}", which is already in the tree. Leave it alone; a blocked question is asked again on its own once what it waits on is answered.`,
      );
    }

    const seenAsKey = proposedTitlesSeen.get(normalisedTitle);
    if (seenAsKey != null) {
      reasons.push(
        `Decision "${decision.key}" asks the same question as "${seenAsKey}", proposed in the same round.`,
      );
    } else {
      proposedTitlesSeen.set(normalisedTitle, decision.key);
    }
  }

  for (const decision of proposed) {
    for (const dependencyKey of decision.dependsOn) {
      if (
        !existingIdByKey.has(dependencyKey) &&
        !proposedKeys.has(dependencyKey)
      ) {
        reasons.push(
          `Decision "${decision.key}" depends on "${dependencyKey}", which is neither an existing decision nor part of this proposal.`,
        );
      }
    }
  }

  for (const placement of userDecisionPlacements) {
    for (const dependencyKey of placement.dependsOn) {
      if (
        !existingIdByKey.has(dependencyKey) &&
        !proposedKeys.has(dependencyKey)
      ) {
        reasons.push(
          `Decision "${placement.key}" depends on "${dependencyKey}", which is neither an existing decision nor part of this proposal.`,
        );
      }
    }
  }

  for (const decision of [...proposed, ...userDecisionPlacements]) {
    const rejection = recommendedChoiceRejection(decision);
    if (rejection) reasons.push(rejection);
    const adrRejection = adrWorthyRejection(decision);
    if (adrRejection) reasons.push(adrRejection);
  }

  // A pending push back or an awaiting placement is a loose end the proposal
  // must close, the same way an unanswered card blocks a round's submission.
  const pendingPushBackKeys = existing
    .filter(
      (decision) =>
        decision.key != null &&
        decision.answerKind === "pushed-back" &&
        decision.withdrawnAt == null,
    )
    .map((decision) => decision.key as string);
  const respondedKeys = new Set(
    pushBackResponses.map((response) => response.decisionKey),
  );
  for (const key of pendingPushBackKeys) {
    if (!respondedKeys.has(key)) {
      reasons.push(
        `Decision "${key}" was pushed back and needs a response in \`pushBackResponses\`: withdraw it, replace it, or restructure the part of the tree it sat in.`,
      );
    }
  }

  const awaitingPlacementKeys = existing
    .filter(
      (decision) =>
        decision.key != null && decision.awaitingPlacementSince != null,
    )
    .map((decision) => decision.key as string);
  const placedKeys = new Set(
    userDecisionPlacements.map((placement) => placement.key),
  );
  for (const key of awaitingPlacementKeys) {
    if (!placedKeys.has(key)) {
      reasons.push(
        `Decision "${key}" was added by the user and needs a placement in \`userDecisionPlacements\`: its dependencies, recommended answer, choices and whether to ask it now.`,
      );
    }
  }
  for (const placement of userDecisionPlacements) {
    if (!awaitingPlacementKeys.includes(placement.key)) {
      reasons.push(
        `"${placement.key}" in \`userDecisionPlacements\` is not a decision awaiting placement.`,
      );
    }
  }

  // Keys and links have to resolve before the graph means anything.
  if (reasons.length > 0) return { ok: false, reasons };

  const resolve = (key: string): string =>
    existingIdByKey.get(key) ?? proposedId(key);

  const placementByKey = new Map(
    userDecisionPlacements.map((placement) => [placement.key, placement]),
  );

  const combined: TreeDecision[] = [
    ...existing.map((decision) => {
      const placement = decision.key
        ? placementByKey.get(decision.key)
        : undefined;
      // A placement is what this validation is checking: simulate it applied,
      // so a placed decision can be judged frontier-ready like any other.
      return placement
        ? {
            ...decision,
            dependsOn: placement.dependsOn.map(resolve),
            awaitingPlacementSince: null,
          }
        : decision;
    }),
    ...proposed.map((decision) => ({
      id: proposedId(decision.key),
      dependsOn: decision.dependsOn.map(resolve),
      answerKind: null,
      settledAt: null,
      reopenedAt: null,
    })),
  ];

  const labelled = new Map(
    combined.map((decision) => [
      decision.id,
      {
        label:
          existing.find((candidate) => candidate.id === decision.id)?.key ??
          decision.id.replace(/^proposed:/, ""),
        dependsOn: decision.dependsOn,
      },
    ]),
  );

  const cycleKeys = keysOnCycles(labelled);
  if (cycleKeys.length > 0) {
    reasons.push(
      `These decisions form a dependency cycle: ${cycleKeys.sort().join(", ")}. Dependencies must point backwards only.`,
    );
    return { ok: false, reasons };
  }

  const states = deriveTreeStates(combined);
  const settledKeys = new Set(
    existing
      .filter(
        (decision) =>
          decision.key != null && states.get(decision.id) === "settled",
      )
      .map((decision) => decision.key as string),
  );

  for (const decision of proposed) {
    if (!decision.ask) continue;
    if (states.get(proposedId(decision.key)) === "frontier") continue;

    const open = decision.dependsOn.filter((key) => !settledKeys.has(key));
    reasons.push(
      `Decision "${decision.key}" is marked to be asked but is not on the frontier: it depends on ${open
        .map((key) => `"${key}"`)
        .join(
          ", ",
        )}, which ${open.length === 1 ? "is" : "are"} not settled. Ask it in a later round, or set ask to false.`,
    );
  }

  for (const placement of userDecisionPlacements) {
    if (!placement.ask) continue;
    const id = existingIdByKey.get(placement.key);
    if (id == null || states.get(id) === "frontier") continue;

    const open = placement.dependsOn.filter((key) => !settledKeys.has(key));
    reasons.push(
      `Decision "${placement.key}" is marked to be asked but is not on the frontier: it depends on ${open
        .map((key) => `"${key}"`)
        .join(
          ", ",
        )}, which ${open.length === 1 ? "is" : "are"} not settled. Ask it in a later round, or set ask to false.`,
    );
  }

  for (const response of pushBackResponses) {
    if (response.response === "withdraw") continue;
    const original = existingByKey.get(response.decisionKey);
    if (!original) continue;

    const candidates = response.replacementKey
      ? proposed.filter((decision) => decision.key === response.replacementKey)
      : proposed;
    const unchanged = candidates.some(
      (decision) =>
        decision.title === original.title && decision.body === original.body,
    );
    if (unchanged) {
      reasons.push(
        `The response to pushed-back decision "${response.decisionKey}" re-asks it unchanged. Withdraw it, replace it with something different, or restructure the part of the tree it sat in.`,
      );
    }
  }

  // A done proposal is only accepted once nothing would be asked: no
  // never-answered or due-for-return decision on the frontier once this
  // proposal lands, and nothing this proposal itself marks to ask.
  if (done) {
    const stillToAsk = combined.filter((decision) => {
      if (decision.answerKind !== null && decision.answerKind !== "deferred") {
        return false;
      }
      return states.get(decision.id) === "frontier";
    });
    if (stillToAsk.length > 0) {
      const labels = stillToAsk
        .map((decision) => labelled.get(decision.id)?.label ?? decision.id)
        .sort();
      reasons.push(
        `The interview is not actually done: ${labels.map((label) => `"${label}"`).join(", ")} would still be asked in a round. Ask them, or leave \`done\` null until they are.`,
      );
    }

    const stillAsking = [
      ...proposed.filter((decision) => decision.ask),
      ...userDecisionPlacements.filter((placement) => placement.ask),
    ];
    if (stillAsking.length > 0) {
      reasons.push(
        `The interview cannot be done while this proposal still asks ${stillAsking
          .map((decision) => `"${decision.key}"`)
          .join(", ")}. Set \`ask\` to false for each, or leave \`done\` null.`,
      );
    }
  }

  return { ok: reasons.length === 0, reasons };
}
