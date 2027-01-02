import type {
  Depth,
  ExplorationMessageAuthor,
  TechnicalLevel,
} from "../../shared/session-constants.js";
import type { ExplorationRecord } from "../exploration-record.js";
import type { HandoffFactPack } from "../handoff-fact-pack.js";
import type { ProjectServerFacts } from "../project-facts.js";
import type { InterviewerErrorCode } from "./errors.js";
import type {
  AssessReadinessResult,
  BreakIntoTicketsResult,
  CheckConsistencyResult,
  ExploreDecisionResult,
  ExploreSummaryResult,
  FindSupersededResult,
  HandoffScoutResult,
  OfferedChoice,
  ProposeRoundResult,
  RequestKind,
  ReviewStaleResult,
  ScoutProjectResult,
  SharpenCardsResult,
  SharpeningDirection,
  SharpenRewriteResult,
  SynthesizeSpecResult,
} from "./schemas.js";

/** Models the interview can run on. These are the command line's `--model` values. */
export type InterviewerModel = "fable" | "opus" | "sonnet";

export const INTERVIEWER_MODELS: readonly InterviewerModel[] = [
  "fable",
  "opus",
  "sonnet",
];

/**
 * How a decision was answered. Only the first two, the dispositions and
 * `repo-established` settle it. `repo-established` is a repo decision the user
 * kept from the scout report: the project's statement is its answer.
 */
export type AnswerKind =
  | "accepted-recommendation"
  | "own-answer"
  | "unknown"
  | "pushed-back"
  | "deferred"
  | "prototype-flagged"
  | "out-of-scope"
  | "open-question"
  | "builders-call"
  | "repo-established";

/** Computed by the app, never by the interviewer. Sent so the model can see the tree. */
export type DecisionState = "settled" | "frontier" | "blocked" | "stale";

export interface DecisionAnswer {
  kind: AnswerKind;
  /** The answer, the reason for a push back, or what a prototype taught. */
  text: string;
}

/** One decision of the design tree, as the app currently holds it. */
export interface DecisionSnapshot {
  key: string;
  title: string;
  body: string;
  /** The choices offered, each with the case for it. */
  choices: OfferedChoice[];
  /** Which of `choices` the recommendation picked, or null when none of them. */
  recommendedChoice: number | null;
  recommendedAnswer: string;
  dependsOn: string[];
  state: DecisionState;
  answer: DecisionAnswer | null;
  /** Earlier answers, kept when the decision was reopened, re-asked or reconfirmed. */
  previousAnswers: DecisionAnswer[];
  introducedBy: "interviewer" | "user" | "repo";
  /** A repo decision's origin; null for every other decision. */
  repo: RepoDecisionOrigin | null;
  /** What an exploration found; set only for the spec and ticket requests, on a decision that has a record. */
  exploration?: ExplorationRecord;
}

/**
 * Where a repo decision came from. `statement` is what the project holds; once
 * the decision is reopened and answered in the interview, it is the repo
 * statement that answer replaced.
 */
export interface RepoDecisionOrigin {
  source: "recorded" | "inferred";
  citation: string;
  statement: string;
}

/** A proposed repo decision the user dropped: context, never enforced. */
export interface DroppedRepoDecision {
  key: string;
  title: string;
  statement: string;
  source: "recorded" | "inferred";
  citation: string;
  reason: string;
}

/**
 * What the session's current scout report says about its project, as every
 * turn reads it: the current state and the proposals the user dropped. Kept
 * decisions are not here; they are in the tree. A stale report is still sent,
 * marked stale with the commit it read.
 */
export interface ProjectContext {
  commitRead: string | null;
  stale: boolean;
  currentState: ScoutProjectResult["currentState"];
  droppedDecisions: DroppedRepoDecision[];
}

/**
 * Everything the interviewer needs about the session, whatever the request kind.
 * The port holds no state and reads no tables: this is its whole view of the world.
 */
export interface InterviewContext {
  /**
   * The session the request belongs to. The real adapter ignores it; the fake
   * uses it to keep one scripted queue per session.
   */
  sessionId: string;
  /** The loose idea the session started from. */
  idea: string;
  title: string | null;
  model: InterviewerModel;
  answeringMode: "whole-round" | "one-at-a-time";
  /** The conversation to resume, or null to start a new one. */
  conversationId: string | null;
  /**
   * An absolute folder the interviewer may read while grilling, or null for the
   * tool-less interview. Set, it is the only path the turn can reach, and it can
   * only be read: see {@link import("./claude-cli.js").DOCS_MODE_TOOLS}.
   */
  docsFolder: string | null;
  /** Every decision in the tree, in the order the app wants them read. */
  decisions: DecisionSnapshot[];
  /**
   * The session's scout report as context, or null when the session has none.
   * Built for every request kind by one function (`projectContextFor` in
   * `server/turn.ts`).
   */
  projectContext: ProjectContext | null;
  /**
   * How deep the session's grill goes, from `sessions.depth`. Absent, the
   * prompt carries no depth section.
   */
  depth?: Depth;
  /**
   * The owner's technical level, read live from their profile. Absent or null,
   * the prompt carries no level section.
   */
  technicalLevel?: TechnicalLevel | null;
}

/** One answer from the round just submitted. A push back arrives as `pushed-back`. */
export interface SubmittedAnswer {
  decisionKey: string;
  kind: AnswerKind;
  text: string;
}

/** A decision the user added, for the interviewer to place in the tree. */
export interface UserAddedDecision {
  key: string;
  title: string;
  body: string;
}

interface RequestBase {
  context: InterviewContext;
  /**
   * Why the app rejected the previous attempt at this same request, when this
   * is a retry. The app enforces the frontier rule, cycles and dangling links;
   * the port only passes the reason back to the model.
   */
  rejectionReason: string | null;
}

export interface ProposeRoundRequest extends RequestBase {
  kind: "propose-round";
  /** The answers of the round just submitted. Empty on the first turn. */
  latestAnswers: SubmittedAnswer[];
  userAddedDecisions: UserAddedDecision[];
}

export interface ReviewStaleRequest extends RequestBase {
  kind: "review-stale";
  /** The decision the user reopened. Its new answer is in the context. */
  reopenedDecisionKey: string;
  /** The stale decisions to rule on, in the order they should be reported. */
  staleDecisionKeys: string[];
}

export interface FindSupersededRequest extends RequestBase {
  kind: "find-superseded";
  /**
   * The loose ends to judge, by key: the ones the user could still answer
   * themselves — unknown, deferred, prototype flagged, or pushed back with no
   * response. A stale or unplaced decision is never one of them; those are the
   * interviewer's to resolve by another route.
   */
  looseEndKeys: string[];
  /**
   * The settled decisions to check for replacement, by key, in tree order:
   * answered for real (an accepted recommendation or the user's own answer),
   * not already replaced, and followed by at least one other such decision
   * that settled later. Empty when there is nothing to check.
   */
  replaceableKeys: string[];
  /**
   * For each replaceable key, the keys of the decisions answered for real that
   * settled strictly after it, in tree order: the only ones that may replace it.
   */
  laterKeys: Record<string, string[]>;
  /**
   * The settled decisions whose answer is the user's own, by key, in tree
   * order, to check for answers that postpone the question rather than decide
   * it: not replaced, and with no supersession, deferral or restatement
   * already pending.
   * Empty when there is nothing to check.
   */
  deferrableKeys: string[];
  /**
   * The own answers to check for text that is not part of the decision (an
   * instruction to the AI, a note to self, a typo), by key, in tree order.
   * Leaves out the own answers whose restatement was dismissed.
   */
  restatableKeys: string[];
}

export interface SynthesizeSpecRequest extends RequestBase {
  kind: "synthesize-spec";
  /** Loose ends the user moved out of scope, for the spec's Out of Scope section. */
  outOfScope: string[];
  /** Loose ends the user kept as named open questions, for Further Notes. */
  openQuestions: string[];
  /**
   * Repo decisions the interview reopened and answered differently, each with
   * the repo statement it replaced. The spec states each as a deliberate
   * change to the project.
   */
  reopenedRepoDecisions: ReopenedRepoDecision[];
  /**
   * The not-ready verdict the owner started the interview past, with what
   * readiness found missing; the spec's Further Notes must say so. Absent or
   * null when the interview started without one.
   */
  readinessOverride?: { missing: string[] } | null;
}

/** A repo decision the interview changed: what the project held, and what it holds now. */
export interface ReopenedRepoDecision {
  key: string;
  title: string;
  source: "recorded" | "inferred";
  citation: string;
  /** The project's statement, which the interview replaced. */
  replacedStatement: string;
  /** The answer the interview settled on instead. */
  answer: string;
}

export interface BreakIntoTicketsRequest extends RequestBase {
  kind: "break-into-tickets";
  specMarkdown: string;
  /**
   * Whether the session's project repository has no commits yet. Ticket 1
   * then sets up the runner behind `verifyCommand`, and every other ticket
   * depends on it. False for a session with no project.
   */
  greenfield: boolean;
  /** The project's verify command, or null for a session with no project. */
  verifyCommand: string | null;
  /**
   * The project's tracked files, for the tickets turn to name what each ticket
   * touches. Null for a session with no project, or when collecting them failed.
   */
  trackedFiles?: { files: string[]; omitted: number } | null;
  /**
   * The numbers of the spec's user stories, as `userStories` reads them from
   * `specMarkdown`. Empty when the spec numbers none: the prompt then asks
   * for no citations and the story check is skipped.
   */
  userStories: number[];
  /**
   * The keys of the session's citable decisions, which a ticket may list in
   * `implementsDecisions`. Read as empty when absent: the prompt then asks for
   * no citations and the decision check is skipped.
   */
  citableDecisionKeys?: string[];
}

/**
 * One proposed repo decision of the session's current scout report, as the
 * readiness judge reads it: the scout's finding plus the user's disposition.
 */
export interface ScoutReportDecisionForReadiness {
  key: string;
  title: string;
  statement: string;
  source: "recorded" | "inferred";
  citation: string;
  reason: string;
  disposition: "undecided" | "kept" | "dropped";
}

/**
 * The session's current scout report, as the readiness judge reads it: the
 * scout's current-state findings and proposed decisions to draw repo evidence
 * from, the commit it read, and whether it is stale.
 */
export interface ScoutReportForReadiness {
  currentState: ScoutProjectResult["currentState"];
  proposedDecisions: ScoutReportDecisionForReadiness[];
  commitRead: string | null;
  stale: boolean;
}

/**
 * Judge whether the session's idea is ready to be grilled, before its first
 * round. Carries the idea and, when the session has a project and a report,
 * that report to ground the judgment's evidence. The tree is empty, and the
 * turn never joins the interview's conversation.
 */
export interface AssessReadinessRequest extends RequestBase {
  kind: "assess-readiness";
  /** The session's current scout report, or null without a project or report. */
  scoutReport: ScoutReportForReadiness | null;
  /**
   * On a retry, the result the app refused last, as the judge returned it;
   * null on the first attempt. The judge never resumes a conversation, so a
   * retry starts fresh and this is how it sees the answer it is correcting.
   */
  previousResult: AssessReadinessResult | null;
}

/** How the owner answered a sharpening card. Only the first two settle it. */
export type SharpeningAnswerKind =
  | "accepted-recommendation"
  | "own-answer"
  | "unknown";

/** One card of an earlier round, with the owner's answer. */
export interface SharpeningCardForPrompt {
  key: string;
  direction: SharpeningDirection;
  title: string;
  answerKind: SharpeningAnswerKind;
  /** The answer's text; empty for `unknown`. */
  answer: string;
}

/** An earlier, ended round, as the next turns read it. */
export interface SharpeningRoundForPrompt {
  number: number;
  cards: SharpeningCardForPrompt[];
  /**
   * The idea the owner accepted, or null when every answer was `unknown`:
   * nothing was settled, so no rewrite ran and readiness did not judge again.
   */
  acceptedIdea: string | null;
  edited: boolean;
  /** Null when the judgment after acceptance never landed. */
  verdict: "ready" | "not-ready" | null;
  missing: string[];
}

/**
 * Ask a sharpening round's direction cards for a not-ready idea, before round
 * 1. `context.idea` is the current idea, `context.conversationId` is always
 * null, and `context.decisions` is the tree.
 */
export interface SharpenCardsRequest extends RequestBase {
  kind: "sharpen-cards";
  originalIdea: string;
  /** The not-ready verdict this round answers. */
  readiness: AssessReadinessResult;
  rounds: SharpeningRoundForPrompt[];
  /** Every key the tree or an earlier card already uses; a new card must not reuse one. */
  usedKeys: string[];
  previousResult: SharpenCardsResult | null;
}

/**
 * Rewrite a not-ready idea from a sharpening round's answers. `context` reads
 * as for {@link SharpenCardsRequest}.
 */
export interface SharpenRewriteRequest extends RequestBase {
  kind: "sharpen-rewrite";
  originalIdea: string;
  readiness: AssessReadinessResult;
  rounds: SharpeningRoundForPrompt[];
  /** This round's cards and answers, in card order. At least one is settling: a round answered all `unknown` never asks for a rewrite (gr-3jt9.2). */
  answers: {
    key: string;
    title: string;
    kind: SharpeningAnswerKind;
    text: string;
  }[];
  previousResult: SharpenRewriteResult | null;
}

export type { ProjectServerFacts };

/** A repo decision from the previous scout report, as the user left it. */
export interface PreviousRepoDecision {
  key: string;
  title: string;
  statement: string;
  source: "recorded" | "inferred";
  citation: string;
  /** Whether the user kept it, dropped it, or has not ruled on it yet. */
  disposition: "kept" | "dropped" | "proposed";
}

/**
 * Read a project for one idea, before the interview starts. The scout reads
 * the context's idea and title and nothing else from it: it always runs on
 * {@link SCOUT_MODEL} whatever the context's model, never resumes the context's
 * conversation, and reads {@link ScoutProjectRequest.projectRoot}, never the
 * context's docs folder.
 */
export interface ScoutProjectRequest extends RequestBase {
  kind: "scout-project";
  /** The absolute root of the project: the only folder the scout can read. */
  projectRoot: string;
  facts: ProjectServerFacts;
  /** The previous report's decisions on a re-run; empty on a first run. */
  previousDecisions: PreviousRepoDecision[];
  /**
   * On a retry, the result the app refused last, as the scout returned it;
   * null on the first attempt. The scout never resumes a conversation, so a
   * retry starts fresh and this is how it sees the answer it is correcting.
   */
  previousResult: ScoutProjectResult | null;
}

/** The model every scout runs on. The session's model lock does not apply. */
export const SCOUT_MODEL: InterviewerModel = "sonnet";

/** One ticket of the handoff a handoff scout grounds. */
export interface HandoffScoutTicket {
  number: number;
  title: string;
  body: string;
  /** Numbers of the tickets that must land first. */
  blockedBy: number[];
}

/**
 * Ground every brief of a session's handoff in the project's code, in one
 * turn. Like {@link ScoutProjectRequest}, it always runs on
 * {@link SCOUT_MODEL} whatever the context's model, never resumes the
 * context's conversation, and reads {@link HandoffScoutRequest.projectRoot},
 * never the context's docs folder. From the context it reads only the idea
 * and title.
 */
export interface HandoffScoutRequest extends RequestBase {
  kind: "handoff-scout";
  /** The absolute root of the project: the only folder the scout can read. */
  projectRoot: string;
  facts: ProjectServerFacts;
  /** Tracked files, root documents and the verify command, collected by the server for this turn. */
  factPack: HandoffFactPack;
  /** The session's spec, which defines the work with the tickets. */
  specMarkdown: string;
  /** Every ticket of the handoff, in number order. */
  tickets: HandoffScoutTicket[];
  /**
   * On a retry, the result the app refused last, as the scout returned it;
   * null on the first attempt. The scout never resumes a conversation, so a
   * retry starts fresh and this is how it sees the answer it is correcting.
   */
  previousResult: HandoffScoutResult | null;
}

/** One ticket as a consistency check reads it: its words, and a gate's wait. */
export interface ConsistencyTicket {
  number: number;
  title: string;
  body: string;
  kind: "build" | "gate";
  /** A gate's one line; null for a build ticket. */
  waitsFor: string | null;
}

/**
 * Find what a spec and its tickets leave a builder to decide alone, in one
 * call over both. Runs on the session's model, in a conversation of its own
 * (`context.conversationId` is always null) and with no tools
 * (`context.docsFolder` is always null): everything it judges is in the
 * prompt.
 */
export interface CheckConsistencyRequest extends RequestBase {
  kind: "check-consistency";
  specMarkdown: string;
  /** Every ticket, in number order. */
  tickets: ConsistencyTicket[];
  /**
   * On a retry, the result the app refused last; null on the first attempt.
   * The check never resumes a conversation, so a retry starts fresh and this
   * is how it sees the answer it is correcting.
   */
  previousResult: CheckConsistencyResult | null;
}

/** One message of an exploration, as stored in `gr_exploration_messages`. */
export interface ExplorationMessage {
  author: ExplorationMessageAuthor;
  text: string;
}

/** The recommendation as the owner first saw it (`decisions.previousRecommendationJson`). */
export interface RecommendationBefore {
  recommendedChoice: number | null;
  recommendedAnswer: string;
  giveUp: string | null;
}

/** The decision being explored, as it stands now: a snapshot plus what the snapshot does not carry. */
export interface ExploredDecision extends DecisionSnapshot {
  /** `decisions.adrWorthy`: costly to reverse. Half of "high stakes" with `ownerCostly`; an exploration does not revise it. */
  adrWorthy: boolean;
  giveUp: string | null;
  ownerCostly: boolean | null;
  closeCall: boolean | null;
  pureTaste: boolean | null;
  levelReason: string | null;
  /** Set once an exploration has revised the recommendation; null otherwise. */
  previousRecommendation: RecommendationBefore | null;
}

/**
 * Open an exploration of one unanswered decision, or reply to the owner's
 * last message in it. Runs on the session's model (`context.model`), in a
 * conversation of its own whatever `context.conversationId` says: the prompt
 * carries the whole exploration, and resuming the interview's conversation
 * would write the debate into its history. The returned `conversationId` is
 * therefore not the session's, and callers must not store it on the session.
 * The read tools follow `context.docsFolder`, as for `propose-round`.
 */
export interface ExploreDecisionRequest extends RequestBase {
  kind: "explore-decision";
  decision: ExploredDecision;
  /** The conversation so far, in order. Empty: open the exploration. Otherwise the last message is the owner's. */
  messages: ExplorationMessage[];
  /** On a retry, the reply the app refused last; null on the first attempt. The turn never resumes a conversation, so this is how it sees the answer it is correcting. */
  previousResult: ExploreDecisionResult | null;
}

/**
 * Summarise a finished exploration for the decision's card and the final
 * record. Like {@link ExploreDecisionRequest}, it runs on the session's model
 * (`context.model`) in a conversation of its own, never resuming
 * `context.conversationId`, so its returned `conversationId` must not be
 * stored on the session; the read tools follow `context.docsFolder`.
 */
export interface ExploreSummaryRequest extends RequestBase {
  kind: "explore-summary";
  decision: ExploredDecision;
  /** The whole conversation, in order. */
  messages: ExplorationMessage[];
  /** On a retry, the summary the app refused last; null on the first attempt. */
  previousResult: ExploreSummaryResult | null;
}

/** A request that reads a whole project: sonnet, read-only, a conversation of its own. */
export type ProjectScoutRequest = ScoutProjectRequest | HandoffScoutRequest;

export type InterviewerRequest =
  | ProposeRoundRequest
  | ReviewStaleRequest
  | FindSupersededRequest
  | SynthesizeSpecRequest
  | BreakIntoTicketsRequest
  | AssessReadinessRequest
  | ScoutProjectRequest
  | HandoffScoutRequest
  | CheckConsistencyRequest
  | SharpenCardsRequest
  | SharpenRewriteRequest
  | ExploreDecisionRequest
  | ExploreSummaryRequest;

/** Whether a request reads a whole project, as the project and handoff scouts do. */
export function isProjectScoutRequest(
  request: InterviewerRequest,
): request is ProjectScoutRequest {
  return request.kind === "scout-project" || request.kind === "handoff-scout";
}

/** Whether a request belongs to an exploration of one decision, which never resumes a conversation. */
export function isExploreRequest(
  request: InterviewerRequest,
): request is ExploreDecisionRequest | ExploreSummaryRequest {
  return (
    request.kind === "explore-decision" || request.kind === "explore-summary"
  );
}

/** A request narrowed to one kind, for generic code over every kind. */
export type RequestFor<Kind extends RequestKind> = Extract<
  InterviewerRequest,
  { kind: Kind }
>;

export interface InterviewerTurn<Result> {
  result: Result;
  /** Store this on the session and pass it back as `conversationId` next turn. */
  conversationId: string;
}

/**
 * How one model call ended. Every call ends in exactly one of these, and none
 * is ever folded into another:
 *
 * - `success`: the output passed the schema. Whether the app then accepts it
 *   is the app's call, not the port's.
 * - `schema-invalid`: the model answered, but not in the request's shape (not
 *   JSON, no conversation id, or failing the schema). The port rejects the
 *   method with `malformed-output`.
 * - `rate-limited`: the shared subscription pool is exhausted. Never an
 *   interviewer error. The port rejects the method with `rate-limited`.
 * - `resume-fallback`: resuming the conversation failed, so the port starts a
 *   fresh, primed one. Another call always follows within the same method call.
 * - `error`: anything else, a call stopped at its time limit (`timed-out`)
 *   included. The port rejects the method with this code.
 */
export type ModelCallOutcome =
  | { kind: "success"; rawOutput: string }
  | { kind: "schema-invalid"; rawOutput: string; reason: string }
  | { kind: "rate-limited"; reason: string }
  | { kind: "resume-fallback"; reason: string }
  | {
      kind: "error";
      code: Exclude<InterviewerErrorCode, "rate-limited" | "malformed-output">;
      reason: string;
    };

/** Tool calls one attempt made, counted by tool name: `{ "Read": 3, "Grep": 1 }`. */
export type ToolCallCounts = Record<string, number>;

/**
 * One model call's usage, read from the command line's JSON result, and the
 * tools it called, counted from its session transcript. Each field is null
 * when the value was missing or of the wrong type; a missing value never
 * fails the turn.
 */
export interface CliMetrics {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  costUsd: number | null;
  /** The command line's own turn count (`num_turns`), not the app's turn. */
  cliTurns: number | null;
  cliDurationMs: number | null;
  cliApiDurationMs: number | null;
  sessionId: string | null;
  /** Null when the transcript could not be read, `{}` when no tool was called. */
  toolCalls: ToolCallCounts | null;
}

export type ModelCallOutcomeKind = ModelCallOutcome["kind"];

/**
 * Which conversation a call ran in: a new one, the session's resumed one, or
 * the fresh, primed one started after resuming failed.
 */
export type ModelCallConversation = "new" | "resumed" | "primed-after-resume";

/** A model call as it starts. */
export interface ModelCallStart {
  requestKind: RequestKind;
  /** 1-based position among the calls of one port method call. */
  call: number;
  conversation: ModelCallConversation;
  startedAt: Date;
}

/** A model call as it ends. */
export interface ModelCallEnd extends ModelCallStart {
  endedAt: Date;
  durationMs: number;
  outcome: ModelCallOutcome;
  /**
   * What the call cost and did, whatever its outcome, when it produced a
   * parseable command line result. Absent when it did not: the process
   * failed, timed out, or printed something that is not JSON.
   */
  metrics?: CliMetrics;
}

/**
 * Told when each model call starts and ends, in order, so a caller can record
 * attempts as they happen. One port method call makes one model call, or two
 * when a resume falls back to a fresh conversation. Every `callStarted` is
 * followed by exactly one `callEnded`, before the next call starts and before
 * the method settles. A returned promise is awaited; a throw or rejection
 * from the observer fails the method with that error.
 */
export interface ModelCallObserver {
  callStarted?(call: ModelCallStart): void | Promise<void>;
  callEnded?(call: ModelCallEnd): void | Promise<void>;
}

/**
 * The interviewer port. The only place the app talks to Claude.
 *
 * Every method either resolves with a schema-valid result or rejects with an
 * {@link import("./errors.js").InterviewerError}. The port guarantees nothing
 * beyond schema validity: the frontier rule, cycles and dangling dependency
 * links are the app's to enforce on the result.
 *
 * Each method takes an optional {@link ModelCallObserver}, which is told the
 * outcome of every model call the method makes. Without one, nothing changes.
 */
export interface Interviewer {
  proposeRound(
    request: ProposeRoundRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<ProposeRoundResult>>;
  reviewStale(
    request: ReviewStaleRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<ReviewStaleResult>>;
  findSuperseded(
    request: FindSupersededRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<FindSupersededResult>>;
  synthesizeSpec(
    request: SynthesizeSpecRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<SynthesizeSpecResult>>;
  breakIntoTickets(
    request: BreakIntoTicketsRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<BreakIntoTicketsResult>>;
  assessReadiness(
    request: AssessReadinessRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<AssessReadinessResult>>;
  scoutProject(
    request: ScoutProjectRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<ScoutProjectResult>>;
  scoutHandoff(
    request: HandoffScoutRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<HandoffScoutResult>>;
  checkConsistency(
    request: CheckConsistencyRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<CheckConsistencyResult>>;
  sharpenCards(
    request: SharpenCardsRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<SharpenCardsResult>>;
  sharpenRewrite(
    request: SharpenRewriteRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<SharpenRewriteResult>>;
  exploreDecision(
    request: ExploreDecisionRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<ExploreDecisionResult>>;
  summarizeExploration(
    request: ExploreSummaryRequest,
    observer?: ModelCallObserver,
  ): Promise<InterviewerTurn<ExploreSummaryResult>>;
}
