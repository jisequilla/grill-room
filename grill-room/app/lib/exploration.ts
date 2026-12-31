/**
 * What the workspace shows of an exploration, as pure functions of what the
 * server reports and of what this tab has asked for.
 */
import type { TurnStatus } from "@/lib/decisions";

type RoundResult = AgentNativeActionRegistry["get-current-round"]["result"];

/** A decision's exploration, or null when it was never explored. */
export type Exploration =
  AgentNativeActionRegistry["get-exploration"]["result"]["exploration"];

/** The decision whose exploration is open, or null. */
export type OpenDecision = RoundResult["openExplorationDecision"];

export type ExplorationState =
  | NonNullable<Exploration>["state"]
  | null
  | undefined;

/** A request of this tab that has not settled yet. */
export type ExplorationRequest = { decisionId: string } & (
  | {
      kind: "start";
      /** Whether the card was never explored, so the interviewer has an opening to write. */
      first: boolean;
    }
  | {
      kind: "send";
      text: string;
      /** How many messages the conversation had when Send was pressed. */
      after: number;
    }
  | { kind: "retry" }
  | { kind: "finish"; withoutSummary: boolean }
);

/** How this tab's last request ended, when it did not succeed. */
export interface ExplorationProblem {
  decisionId: string;
  during: ExplorationRequest["kind"];
  /** The app would not take the request, as opposed to the request failing. */
  refused: boolean;
  /** Whether the error carried a code. A lost connection carries none. */
  coded: boolean;
  /** Whether the owner's message is not in the conversation. Only ever true of a send. */
  unsent: boolean;
  message: string;
}

const EXPLORING_KINDS: readonly (string | null)[] = [
  "explore-decision",
  "explore-summary",
];

/**
 * Whether the turn at hand is an exploration's: the server says so, or it names
 * no turn and this tab has an exploration request pending.
 */
export function isExploringTurn(
  runningTurnKind: string | null,
  requestPending: boolean,
): boolean {
  return runningTurnKind === null
    ? requestPending
    : EXPLORING_KINDS.includes(runningTurnKind);
}

/**
 * Whether the exploration has to be read once more: its turn has just ended,
 * and the last reading of it can be older than what the turn wrote.
 */
export function explorationReadDue(
  before: string | null,
  now: string | null,
): boolean {
  return EXPLORING_KINDS.includes(before) && !EXPLORING_KINDS.includes(now);
}

const REFUSAL_CODES: readonly string[] = [
  "turn-in-progress",
  "turn-failed",
  "batch-in-progress",
  "exploration-not-open",
  "exploration-open-elsewhere",
  "already-answered",
  "not_in_open_round",
  "no-reply-owed",
  "summary-not-failed",
  "empty_message",
  "decision-not-found",
];

/** Whether an error code says the request was refused rather than that it failed. */
export function isRefusal(code: string | undefined): boolean {
  return code !== undefined && REFUSAL_CODES.includes(code);
}

/** What a round card shows of its exploration. */
export type CardExploration =
  | { show: "nothing" }
  | { show: "marker"; finishDisabled: boolean }
  | {
      show: "button";
      again: boolean;
      disabled: boolean;
      /** The title of the decision whose exploration has to be finished first. */
      finishFirst: string | null;
    };

export function cardExploration({
  decisionId,
  explorationState,
  answered,
  openDecision,
  turnStatus,
  requestPending,
  panelDecisionId,
}: {
  decisionId: string;
  explorationState: ExplorationState;
  answered: boolean;
  openDecision: OpenDecision;
  turnStatus: TurnStatus;
  requestPending: boolean;
  /** The decision the panel is open on, or null while it is closed. */
  panelDecisionId: string | null;
}): CardExploration {
  const busy = turnStatus === "working" || requestPending;
  if (explorationState === "open") {
    return panelDecisionId === decisionId
      ? { show: "nothing" }
      : { show: "marker", finishDisabled: busy };
  }
  if (answered) return { show: "nothing" };
  return {
    show: "button",
    again: explorationState === "done",
    disabled: openDecision !== null || busy,
    finishFirst: openDecision?.title ?? null,
  };
}

/** Why the round cannot be submitted because of an exploration, or null when none holds it. */
export type SubmitHold =
  | { reason: "finish"; title: string }
  | { reason: "opening" }
  | { reason: "ending" };

export function submitHold({
  openDecision,
  runningTurnKind,
  requestKind,
}: {
  openDecision: OpenDecision;
  runningTurnKind: string | null;
  requestKind: ExplorationRequest["kind"] | null;
}): SubmitHold | null {
  if (openDecision) return { reason: "finish", title: openDecision.title };
  if (runningTurnKind === "explore-decision" || requestKind === "start") {
    return { reason: "opening" };
  }
  return isExploringTurn(runningTurnKind, requestKind !== null)
    ? { reason: "ending" }
    : null;
}

export interface ConversationMessage {
  key: string;
  author: NonNullable<Exploration>["messages"][number]["author"];
  text: string;
}

/** Whether the conversation holds the message a send request carries. */
export function messageSaved(
  exploration: Exploration | undefined,
  { text, after }: { text: string; after: number },
): boolean {
  return (exploration?.messages ?? [])
    .slice(after)
    .some(
      (message) => message.author === "owner" && message.text === text.trim(),
    );
}

/** The conversation, with the message being sent at its end until the saved one arrives. */
export function conversation(
  exploration: Exploration | undefined,
  request: ExplorationRequest | null,
): ConversationMessage[] {
  const saved = (exploration?.messages ?? []).map(({ seq, author, text }) => ({
    key: String(seq),
    author,
    text,
  }));
  if (request?.kind !== "send" || messageSaved(exploration, request)) {
    return saved;
  }
  return [
    ...saved,
    { key: String(request.after), author: "owner", text: request.text.trim() },
  ];
}

/** What the panel shows around the conversation. */
export interface ExplorePanelView {
  waiting: "reply" | "summary" | null;
  /** Whether to say that the interviewer did not answer the last message. */
  unanswered: boolean;
  problem: string | null;
  /** The request `Try again` makes, or null when it is not offered. */
  tryAgain: "start" | "retry" | "finish" | null;
  endWithoutSummary: boolean;
  controls: "none" | "disabled" | "enabled";
}

const PLAIN: ExplorePanelView = {
  waiting: null,
  unanswered: false,
  problem: null,
  tryAgain: null,
  endWithoutSummary: false,
  controls: "disabled",
};

/** The first state that applies, in the order the branches are written. */
export function explorePanelView({
  exploration,
  turnStatus,
  runningTurnKind,
  request,
  problem,
}: {
  /** Undefined until it has been read. */
  exploration: Exploration | undefined;
  turnStatus: TurnStatus;
  runningTurnKind: string | null;
  request: ExplorationRequest | null;
  problem: ExplorationProblem | null;
}): ExplorePanelView {
  if (!exploration && problem?.refused) {
    return { ...PLAIN, problem: problem.message, controls: "none" };
  }

  if (isExploringTurn(runningTurnKind, request !== null)) {
    return {
      ...PLAIN,
      waiting: awaitedAnswer(runningTurnKind, request),
      controls: exploration ? "disabled" : "none",
    };
  }

  // A refusal, or a message that was never sent, takes nothing away from the
  // exploration: it is said on top of whatever state applies.
  const notice =
    problem && (problem.refused || problem.unsent) ? problem.message : null;
  if (turnStatus !== "idle") {
    return {
      ...PLAIN,
      problem: notice,
      controls: exploration === undefined ? "none" : "disabled",
    };
  }

  const failed = problem && notice === null ? problem : null;
  if (failed?.during === "start" && exploration?.state !== "open") {
    return {
      ...PLAIN,
      problem: failed.message,
      tryAgain: "start",
      controls: "none",
    };
  }
  if (exploration?.state !== "open") {
    return { ...PLAIN, problem: notice, controls: "none" };
  }
  if (failed?.during === "finish") {
    return {
      ...PLAIN,
      problem: failed.message,
      tryAgain: "finish",
      endWithoutSummary: failed.coded,
      controls: "enabled",
    };
  }
  if (exploration.replyOwed) {
    return {
      ...PLAIN,
      unanswered: true,
      problem: failed?.during === "start" ? null : (problem?.message ?? null),
      tryAgain: "retry",
      controls: "enabled",
    };
  }
  return { ...PLAIN, problem: notice, controls: "enabled" };
}

/**
 * What the interviewer is writing. Null for the two requests it takes no part
 * in: opening a finished exploration again, and ending one without a summary.
 */
function awaitedAnswer(
  runningTurnKind: string | null,
  request: ExplorationRequest | null,
): ExplorePanelView["waiting"] {
  if (runningTurnKind === "explore-summary") return "summary";
  if (runningTurnKind === "explore-decision") return "reply";
  if (request?.kind === "finish") {
    return request.withoutSummary ? null : "summary";
  }
  return request?.kind === "start" && !request.first ? null : "reply";
}
