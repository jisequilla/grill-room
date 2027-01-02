import { DEMO_SCENARIO, loadDemoScenario } from "./demo-scenario.js";
import { InterviewerError } from "./errors.js";
import {
  explorationTurns,
  explorePanelFailuresTurns,
  explorePanelTurns,
  exploreResultsTurns,
} from "./fake-exploration.js";
import { observeCall, schemaIssuesReason, type CallResult } from "./observe.js";
import { READINESS_OVERRIDE_SENTENCE } from "./prompt.js";
import { resultSchemas } from "./schemas.js";
import type { RequestKind, ResultFor, ResultInputFor } from "./schemas.js";
import type {
  AssessReadinessRequest,
  BreakIntoTicketsRequest,
  CheckConsistencyRequest,
  CliMetrics,
  ExploreDecisionRequest,
  ExploreSummaryRequest,
  FindSupersededRequest,
  HandoffScoutRequest,
  Interviewer,
  InterviewerRequest,
  InterviewerTurn,
  ModelCallObserver,
  ProposeRoundRequest,
  ReviewStaleRequest,
  ScoutProjectRequest,
  SharpenCardsRequest,
  SharpenRewriteRequest,
  SynthesizeSpecRequest,
} from "./types.js";
import { isExploreRequest, isProjectScoutRequest } from "./types.js";

/** The conversation id the fake hands back when the session has none yet. */
export const FAKE_CONVERSATION_ID = "fake-conversation";

/**
 * The usage the fake reports for every call that produced a result, whatever
 * the scenario, so tests can assert on how it is stored. It never reads a
 * transcript.
 */
export const FAKE_CLI_METRICS: Readonly<CliMetrics> = Object.freeze({
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
  cliTurns: 1,
  cliDurationMs: 10,
  cliApiDurationMs: 10,
  sessionId: FAKE_CONVERSATION_ID,
  toolCalls: {},
});

/** A fresh copy of {@link FAKE_CLI_METRICS}, so no caller can change the constant. */
function fakeMetrics(): CliMetrics {
  return { ...FAKE_CLI_METRICS, toolCalls: {} };
}

interface ScriptedTurnBase {
  /**
   * Resuming the session's conversation fails first, as the real adapter sees
   * it: the observer hears a `resume-fallback` call, then this turn is served
   * as the call of a fresh, primed conversation. `true` uses a default reason;
   * a string is the reason. Only valid for a request that resumes a
   * conversation, as with the real adapter.
   */
  resumeFallback?: true | string;
}

/** A well-formed turn. `result` is typed against the kind's schema, before its defaults apply: the fake parses it as the adapter does. */
export type ScriptedResult = {
  [Kind in RequestKind]: ScriptedTurnBase & {
    kind: Kind;
    result: ResultInputFor<Kind>;
    conversationId?: string;
  };
}[RequestKind];

/** A turn whose output does not match the schema, to exercise the error path. */
export interface ScriptedInvalidResult extends ScriptedTurnBase {
  kind: RequestKind;
  invalidResult: unknown;
  conversationId?: string;
}

/** A turn that fails, to exercise a typed error path. */
export interface ScriptedError extends ScriptedTurnBase {
  kind: RequestKind;
  error: InterviewerError;
}

export type ScriptedTurn =
  | ScriptedResult
  | ScriptedInvalidResult
  | ScriptedError;

const DEFAULT_RESUME_FAILURE =
  "The interviewer turn failed (exit code 1): no conversation found to resume.";

/** A turn the shared subscription pool refuses. Reported as a rate limit, never an interviewer error. */
export function rateLimitedTurn(
  kind: RequestKind,
  message = "The Claude subscription is rate limited right now. This is not an interviewer failure: wait and retry the turn.",
): ScriptedError {
  return { kind, error: new InterviewerError("rate-limited", message) };
}

/** A turn whose call was stopped at its time limit. */
export function timedOutTurn(
  kind: RequestKind,
  message = "The interviewer did not answer within 10 minutes, so the call was stopped.",
): ScriptedError {
  return { kind, error: new InterviewerError("timed-out", message) };
}

/** A turn whose output fails the kind's schema. Anything not matching it will do. */
export function schemaInvalidTurn(
  kind: RequestKind,
  invalidResult: unknown = { unexpected: true },
): ScriptedInvalidResult {
  return { kind, invalidResult };
}

/** The same turn, served only after resuming the conversation failed. */
export function withResumeFallback<Turn extends ScriptedTurn>(
  turn: Turn,
  reason: true | string = true,
): Turn {
  return { ...turn, resumeFallback: reason };
}

type ProposedDecision = ResultFor<"propose-round">["proposedDecisions"][number];

function aProposedDecision(
  key: string,
  overrides: Partial<ProposedDecision> = {},
): ProposedDecision {
  return {
    key,
    title: `Question ${key}?`,
    body: `Why ${key} matters.`,
    choices: [],
    recommendedChoice: null,
    recommendedAnswer: "",
    dependsOn: [],
    ask: true,
    adrWorthy: false,
    consequences: null,
    giveUp: null,
    ownerCostly: null,
    closeCall: null,
    pureTaste: null,
    levelReason: null,
    ...overrides,
  };
}

function aRound(
  proposedDecisions: ProposedDecision[],
  extra: Partial<ResultFor<"propose-round">> = {},
): ResultFor<"propose-round"> {
  return {
    proposedDecisions,
    pushBackResponses: [],
    userDecisionPlacements: [],
    done: null,
    ...extra,
  };
}

/**
 * Round proposals that pass the schema but break one tree rule each, so the
 * app refuses them. Script one as `{ kind: "propose-round", result }`. Each
 * is refused against any tree, except where it names what it needs from it.
 */
export const treeRuleViolation = {
  /** Asks a question that depends on another asked in the same round, so it is not on the frontier. */
  offFrontier: (): ResultFor<"propose-round"> =>
    aRound([
      aProposedDecision("fake-first"),
      aProposedDecision("fake-off-frontier", { dependsOn: ["fake-first"] }),
    ]),
  /** Depends on a key that is neither in the tree nor in the proposal. */
  unknownKey: (
    missingKey = "fake-no-such-decision",
  ): ResultFor<"propose-round"> =>
    aRound([aProposedDecision("fake-dangling", { dependsOn: [missingKey] })]),
  /** Two new decisions that depend on each other. */
  cycle: (): ResultFor<"propose-round"> =>
    aRound([
      aProposedDecision("fake-cycle-a", {
        dependsOn: ["fake-cycle-b"],
        ask: false,
      }),
      aProposedDecision("fake-cycle-b", {
        dependsOn: ["fake-cycle-a"],
        ask: false,
      }),
    ]),
  /** Answers a push back by replacing the decision with the same question, unchanged. */
  unchangedReAsk: (pushedBack: {
    key: string;
    title: string;
    body: string;
  }): ResultFor<"propose-round"> =>
    aRound(
      [
        aProposedDecision("fake-re-ask", {
          title: pushedBack.title,
          body: pushedBack.body,
        }),
      ],
      {
        pushBackResponses: [
          {
            decisionKey: pushedBack.key,
            response: "replace",
            explanation: "Asking it again.",
            replacementKey: "fake-re-ask",
          },
        ],
      },
    ),
  /** Proposes, under a new key, a question already in the tree. */
  duplicateTitle: (existingTitle: string): ResultFor<"propose-round"> =>
    aRound([aProposedDecision("fake-duplicate", { title: existingTitle })]),
};

export interface FakeInterviewer extends Interviewer {
  /** Every request the fake was given, in order. */
  readonly requests: InterviewerRequest[];
  /** Appends turns to the queue mid-test. */
  push(...turns: ScriptedTurn[]): void;
  /** Turns still queued. */
  readonly remaining: number;
}

function isError(turn: ScriptedTurn): turn is ScriptedError {
  return "error" in turn;
}

/** The conversation a request resumes. A scout or an exploration never resumes one, as with the real adapter. */
function conversationOf(request: InterviewerRequest): string | null {
  return isProjectScoutRequest(request) || isExploreRequest(request)
    ? null
    : request.context.conversationId;
}

/**
 * A named script for the fake: the turns a session is served, in order, and
 * how long each answer takes. The delay runs inside the model call, so the
 * attempt log shows the call running for that long.
 */
export interface Scenario {
  turns: ScriptedTurn[];
  delayMs?: number;
}

/** The scenario a session gets when none was chosen for it. */
export const DEFAULT_SCENARIO = "canned-interview";

/**
 * The recorded demo session (see `demo-scenario.ts`), loaded once from
 * `e2e/fixtures/demo-recording.jsonl` when that fixture is present.
 * `loadDemoScenario` returns null rather than throwing when it is missing,
 * so a build that does not ship `e2e/` boots normally with one fewer
 * scenario rather than failing.
 */
const demoScenario = loadDemoScenario();

/**
 * Every scenario the fake can serve, by name. A plain map: add a scenario by
 * adding an entry. The app's fake builds each session's queue from here.
 */
export const fakeScenarios: Record<string, Scenario> = {
  [DEFAULT_SCENARIO]: { turns: cannedInterviewTurns() },
  "readiness-ready": { turns: readinessReadyTurns() },
  "readiness-not-ready": { turns: readinessNotReadyTurns() },
  "readiness-not-ready-grill": { turns: readinessNotReadyGrillTurns() },
  sharpening: { turns: sharpeningTurns() },
  "sharpening-stop": { turns: sharpeningStopTurns() },
  "reopen-stale-review": { turns: reopenStaleReviewTurns() },
  supersession: { turns: supersessionTurns() },
  replacement: { turns: replacementTurns() },
  deferral: { turns: deferralTurns() },
  restatement: { turns: restatementTurns() },
  "refusal-then-success": { turns: refusalThenSuccessTurns() },
  // Long enough to see the turn running before it fails, and again before the
  // manual retry succeeds — with enough margin that a slow machine (several
  // worktrees' browsers running at once) still catches the running state
  // before it lands, rather than racing the workspace's 500 ms poll.
  "rate-limit-then-retry": { turns: rateLimitThenRetryTurns(), delayMs: 5_000 },
  // No delay: the browser test reads the notices right after the retry, before
  // one raised by the failure could have gone away.
  "timed-out-then-retry": { turns: timedOutThenRetryTurns() },
  "attention-levels": { turns: attentionLevelsTurns() },
  "scout-project": { turns: scoutProjectTurns() },
  "scout-project-readiness": { turns: scoutProjectReadinessTurns() },
  "handoff-scout": { turns: handoffScoutTurns() },
  "gate-ticket": { turns: gateTicketTurns() },
  "uncovered-story": { turns: uncoveredStoryTurns() },
  "long-chain": { turns: longChainTurns() },
  "unproduced-inputs": { turns: unproducedInputsTurns() },
  "consistency-findings": { turns: consistencyFindingsTurns() },
  "consistency-check-rate-limited": {
    turns: consistencyCheckRateLimitedTurns(),
  },
  exploration: { turns: explorationTurns() },
  // Long enough to reload the page while the interviewer writes.
  "explore-panel": { turns: explorePanelTurns(), delayMs: 5_000 },
  "explore-panel-failures": {
    turns: explorePanelFailuresTurns(rateLimitedTurn),
    delayMs: 1_000,
  },
  "explore-results": { turns: exploreResultsTurns(), delayMs: 1_000 },
  ...(demoScenario ? { [DEMO_SCENARIO]: demoScenario } : {}),
};

/** Whether the registry has a scenario of that name. */
export function isFakeScenario(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(fakeScenarios, name);
}

/**
 * The fake the app serves when it is selected by environment variable: one
 * queue per session, so sessions never consume each other's turns.
 */
export interface ScenarioInterviewer extends Interviewer {
  /** Every request the fake was given, across every session, in order. */
  readonly requests: InterviewerRequest[];
  /**
   * Serves the session from the named scenario, from the start, replacing any
   * queue the session already has. Throws for a name not in the registry.
   */
  useScenario(sessionId: string, name: string): void;
  /** Turns still queued for the session, or null before its queue exists. */
  remainingFor(sessionId: string): number | null;
}

/** Where a scripted fake takes each request's turn from. */
interface TurnSource {
  /** Removes and returns the next turn for the request, if there is one. */
  take(request: InterviewerRequest): ScriptedTurn | undefined;
  /** Returns the next turn for the request without removing it. */
  peek(request: InterviewerRequest): ScriptedTurn | undefined;
  /** Names the queue the request was served from, for fault messages. */
  queueName(request: InterviewerRequest): string;
  /** How long to wait before answering the request. */
  delayMs(request: InterviewerRequest): number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The scripted fake. It returns queued results in order, records what it was
 * asked, and validates every scripted payload against the same schema the real
 * adapter uses, so a fake turn can never be a shape the real one could not
 * produce. Running out of queued turns, or being asked for a kind the next
 * queued turn does not match, is a fault in the test rather than an interviewer
 * error, and is reported as a plain error.
 *
 * Given an observer, it reports each scripted turn as the real adapter would:
 * one call, or a `resume-fallback` call followed by the turn's own call when
 * the turn is scripted with `resumeFallback`.
 *
 * Every session shares the one queue. The app's fake, which keeps a queue per
 * session, is {@link createScenarioInterviewer}.
 */
export function createFakeInterviewer(
  turns: ScriptedTurn[] = [],
): FakeInterviewer {
  const queue = [...turns];
  const requests: InterviewerRequest[] = [];
  const interviewer = createScriptedInterviewer(requests, {
    take: () => queue.shift(),
    peek: () => queue[0],
    queueName: () => "queued turn",
    delayMs: () => 0,
  });

  return {
    ...interviewer,
    requests,
    get remaining() {
      return queue.length;
    },
    push(...more: ScriptedTurn[]) {
      queue.push(...more);
    },
  };
}

/**
 * The fake with one queue per session, keyed by the session id every request
 * carries. A session's queue is built from the scenario chosen for it, or from
 * `defaultScenario` on its first request when none was. A fault in one
 * session's script fails only that session's request.
 */
export function createScenarioInterviewer(
  registry: Record<string, Scenario> = fakeScenarios,
  defaultScenario: string = DEFAULT_SCENARIO,
): ScenarioInterviewer {
  const sessions = new Map<
    string,
    { queue: ScriptedTurn[]; delayMs: number }
  >();
  const requests: InterviewerRequest[] = [];

  function scenarioNamed(name: string): Scenario {
    if (!Object.prototype.hasOwnProperty.call(registry, name)) {
      throw new Error(
        `Fake interviewer: no scenario named "${name}". Known: ${Object.keys(registry).join(", ")}.`,
      );
    }
    return registry[name]!;
  }

  function start(sessionId: string, name: string) {
    const scenario = scenarioNamed(name);
    const state = {
      queue: [...scenario.turns],
      delayMs: scenario.delayMs ?? 0,
    };
    sessions.set(sessionId, state);
    return state;
  }

  function sessionOf(request: InterviewerRequest) {
    const { sessionId } = request.context;
    return sessions.get(sessionId) ?? start(sessionId, defaultScenario);
  }

  const interviewer = createScriptedInterviewer(requests, {
    take: (request) => sessionOf(request).queue.shift(),
    peek: (request) => sessionOf(request).queue[0],
    queueName: (request) =>
      `scripted turn of session "${request.context.sessionId}"`,
    delayMs: (request) => sessionOf(request).delayMs,
  });

  return {
    ...interviewer,
    requests,
    useScenario(sessionId, name) {
      start(sessionId, name);
    },
    remainingFor(sessionId) {
      return sessions.get(sessionId)?.queue.length ?? null;
    },
  };
}

/**
 * A request no script asked for, answered empty without taking anything from
 * the queue, so scripts written (or recorded) before its check existed stay
 * in step; a script that does queue a turn of that kind next still gets it.
 *
 * - A `find-superseded` request with no loose ends — only settled decisions
 *   to check for replacement or deferral. A done proposal asks one whenever
 *   two decisions settled at different times, or any decision settled with
 *   the user's own answer.
 * - A `check-consistency` request. Every successful breakdown asks one.
 */
function answersWithoutScript(
  request: InterviewerRequest,
  next: ScriptedTurn | undefined,
): boolean {
  if (request.kind === "check-consistency") {
    return next?.kind !== "check-consistency";
  }
  return (
    request.kind === "find-superseded" &&
    request.looseEndKeys.length === 0 &&
    next?.kind !== "find-superseded"
  );
}

/** The empty answer to a request {@link answersWithoutScript} answers. */
function unscriptedResult(request: InterviewerRequest): unknown {
  return request.kind === "check-consistency"
    ? { findings: [] }
    : { supersessions: [], replacements: [], deferrals: [], restatements: [] };
}

function createScriptedInterviewer(
  requests: InterviewerRequest[],
  source: TurnSource,
): Interviewer {
  // Like the real adapter, the payload is validated against
  // `resultSchemas[request.kind]`, which is what makes the cast at each method
  // below sound.
  async function serve(
    next: ScriptedTurn,
    request: InterviewerRequest,
    fellBack: boolean,
  ): Promise<CallResult<unknown>> {
    const delay = source.delayMs(request);
    if (delay > 0) await sleep(delay);

    if (isError(next)) throw next.error;

    const payload = "result" in next ? next.result : next.invalidResult;
    const rawOutput = JSON.stringify(payload ?? null);
    const parsed = resultSchemas[request.kind].safeParse(payload);
    if (!parsed.success) {
      throw new InterviewerError(
        "malformed-output",
        "The interviewer returned a result that does not match the expected shape.",
        JSON.stringify(parsed.error.issues).slice(0, 2000),
        {
          rawOutput,
          reason: schemaIssuesReason(parsed.error.issues),
          metrics: fakeMetrics(),
        },
      );
    }

    return {
      turn: {
        result: parsed.data,
        // A fallback is a fresh conversation, so it never keeps the old id.
        conversationId:
          next.conversationId ??
          (fellBack ? null : conversationOf(request)) ??
          FAKE_CONVERSATION_ID,
      },
      rawOutput,
      metrics: fakeMetrics(),
    };
  }

  async function turn(
    request: InterviewerRequest,
    observer: ModelCallObserver | undefined,
  ): Promise<InterviewerTurn<unknown>> {
    requests.push(request);

    if (answersWithoutScript(request, source.peek(request))) {
      const resumes = conversationOf(request) != null;
      const result = unscriptedResult(request);
      return observeCall(
        observer,
        {
          requestKind: request.kind,
          call: 1,
          conversation: resumes ? "resumed" : "new",
        },
        async () => ({
          turn: {
            result,
            conversationId: conversationOf(request) ?? FAKE_CONVERSATION_ID,
          },
          rawOutput: JSON.stringify(result),
          metrics: fakeMetrics(),
        }),
      );
    }

    const next = source.take(request);
    const queueName = source.queueName(request);
    if (!next) {
      throw new Error(
        `Fake interviewer: no ${queueName} for a "${request.kind}" request (${requests.length} requests so far). Script one.`,
      );
    }
    if (next.kind !== request.kind) {
      throw new Error(
        `Fake interviewer: next ${queueName} is "${next.kind}" but the request was "${request.kind}".`,
      );
    }

    const resumes = conversationOf(request) != null;
    if (next.resumeFallback && !resumes) {
      throw new Error(
        `Fake interviewer: the queued "${next.kind}" turn scripts a resume fallback, but the request has no conversation to resume.`,
      );
    }

    if (next.resumeFallback) {
      const lost = new InterviewerError(
        "failed",
        next.resumeFallback === true
          ? DEFAULT_RESUME_FAILURE
          : next.resumeFallback,
      );
      try {
        await observeCall(
          observer,
          { requestKind: request.kind, call: 1, conversation: "resumed" },
          () => Promise.reject(lost),
          () => true,
        );
      } catch (error) {
        if (error !== lost) throw error;
      }
      return observeCall(
        observer,
        {
          requestKind: request.kind,
          call: 2,
          conversation: "primed-after-resume",
        },
        () => serve(next, request, true),
      );
    }

    return observeCall(
      observer,
      {
        requestKind: request.kind,
        call: 1,
        conversation: resumes ? "resumed" : "new",
      },
      () => serve(next, request, false),
    );
  }

  return {
    proposeRound: (
      request: ProposeRoundRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"propose-round">>
      >,
    reviewStale: (request: ReviewStaleRequest, observer?: ModelCallObserver) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"review-stale">>
      >,
    findSuperseded: (
      request: FindSupersededRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"find-superseded">>
      >,
    synthesizeSpec: (
      request: SynthesizeSpecRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"synthesize-spec">>
      >,
    breakIntoTickets: (
      request: BreakIntoTicketsRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"break-into-tickets">>
      >,
    assessReadiness: (
      request: AssessReadinessRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"assess-readiness">>
      >,
    scoutProject: (
      request: ScoutProjectRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"scout-project">>
      >,
    scoutHandoff: (
      request: HandoffScoutRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"handoff-scout">>
      >,
    checkConsistency: (
      request: CheckConsistencyRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"check-consistency">>
      >,
    sharpenCards: (
      request: SharpenCardsRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"sharpen-cards">>
      >,
    sharpenRewrite: (
      request: SharpenRewriteRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"sharpen-rewrite">>
      >,
    exploreDecision: (
      request: ExploreDecisionRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"explore-decision">>
      >,
    summarizeExploration: (
      request: ExploreSummaryRequest,
      observer?: ModelCallObserver,
    ) =>
      turn(request, observer) as Promise<
        InterviewerTurn<ResultFor<"explore-summary">>
      >,
  };
}

/**
 * A judged idea, ready to be grilled: one idea-sourced evidence item, a
 * concrete objective that is not a process, and few enough unknowns. What
 * `readiness-ready` schedules for a session's one `assess-readiness`
 * request — the readiness scenarios run without a project, so nothing here
 * needs a citation.
 */
export function readinessReadyTurns(): ScriptedTurn[] {
  return [
    {
      kind: "assess-readiness",
      result: {
        evidence: [
          {
            text: "The idea names marathon runners preparing for a 16-week training block.",
            source: "idea",
            citation: null,
          },
        ],
        objective: "A tracker for a 16-week marathon training plan.",
        objectiveIsProcess: false,
        expectedOutcome: "A plan the runner can follow week by week.",
        unknowns: ["Whether it needs to sync across devices"],
        verdict: "ready",
        missing: [],
      },
    },
  ];
}

/**
 * A judged idea that is not ready: no evidence, no objective beyond a process
 * to run. What `readiness-not-ready` schedules for the same one
 * `assess-readiness` request.
 */
export function readinessNotReadyTurns(): ScriptedTurn[] {
  return [
    {
      kind: "assess-readiness",
      result: {
        evidence: [],
        objective: null,
        objectiveIsProcess: true,
        expectedOutcome: null,
        unknowns: [
          "What would actually get built",
          "Who the comparison is even for",
        ],
        verdict: "not-ready",
        missing: ["A single buildable thing, not a method for deciding one"],
      },
    },
  ];
}

/** The first sharpening round's cards: one per direction the first round must ask. */
function firstSharpeningCards(): ScriptedTurn {
  return {
    kind: "sharpen-cards",
    result: {
      cards: [
        {
          key: "sharpen-what",
          direction: "what",
          title: "What gets built?",
          body: "The idea names a method, not a thing.",
          choices: [
            {
              label: "A scoring sheet for the repos",
              rationale: "Concrete and small; leaves the method to the sheet.",
            },
            {
              label: "A written evaluation method",
              rationale: "Keeps it a process, which readiness refused.",
            },
          ],
          recommendedChoice: 0,
          recommendedAnswer:
            "A sheet is a thing that can be built and grilled.",
        },
        {
          key: "sharpen-who",
          direction: "who",
          title: "Who uses it?",
          body: "The idea does not say who reads the result.",
          choices: [
            {
              label: "The owner alone",
              rationale: "One reader, so the sheet can stay plain.",
            },
            {
              label: "The whole team",
              rationale: "Needs agreement on the scoring first.",
            },
          ],
          recommendedChoice: 0,
          recommendedAnswer: "The owner is the one deciding.",
        },
        {
          key: "sharpen-outcome",
          direction: "outcome",
          title: "What exists when it is done?",
          body: "The idea names no result.",
          choices: [
            {
              label: "A ranked list of the eight repos",
              rationale: "A clear end, but it ranks on one axis.",
            },
            {
              label: "A shortlist of three",
              rationale: "Less work, loses the order of the rest.",
            },
          ],
          recommendedChoice: 0,
          recommendedAnswer: "A ranking is what the owner can act on.",
        },
      ],
    },
  };
}

/**
 * A not-ready idea sharpened over two rounds until readiness judges it ready,
 * then the first round of the interview. What `sharpening` schedules, for a
 * session whose idea is `Decide how to evaluate eight repos.`:
 *
 * 1. {@link readinessNotReadyTurns}' judgment;
 * 2. round 1's cards, `sharpen-what`, `sharpen-who` and `sharpen-outcome`;
 * 3. round 1's rewrite. The owner accepts the recommendation on
 *    `sharpen-what` and `sharpen-who` and answers `I don't know` on
 *    `sharpen-outcome`, so `uses` names the first two only;
 * 4. a judgment that is still not ready;
 * 5. round 2's card, `sharpen-scope`;
 * 6. round 2's rewrite. The owner accepts the recommendation on
 *    `sharpen-scope`, so `uses` names it;
 * 7. {@link readinessReadyTurns}' judgment;
 * 8. the interview's first round, one decision hanging off `sharpen-what`.
 */
export function sharpeningTurns(): ScriptedTurn[] {
  return [
    ...readinessNotReadyTurns(),
    firstSharpeningCards(),
    {
      kind: "sharpen-rewrite",
      result: {
        idea: "Build a scoring sheet I fill in myself to compare eight repos.",
        uses: [
          {
            cardKey: "sharpen-what",
            how: "The idea now names a scoring sheet as the thing to build.",
          },
          {
            cardKey: "sharpen-who",
            how: "The idea says the owner fills it in alone.",
          },
        ],
        note: "Named a scoring sheet and who fills it in.",
      },
    },
    {
      kind: "assess-readiness",
      result: {
        evidence: [
          {
            text: "a scoring sheet I fill in myself",
            source: "idea",
            citation: null,
          },
        ],
        objective: "A scoring sheet for eight repos.",
        objectiveIsProcess: false,
        expectedOutcome: null,
        unknowns: ["What the sheet scores"],
        verdict: "not-ready",
        missing: ["What a finished first version contains"],
      },
    },
    {
      kind: "sharpen-cards",
      result: {
        cards: [
          {
            key: "sharpen-scope",
            direction: "constraint",
            title: "What does the first version hold?",
            body: "Readiness still misses what a finished first version contains.",
            choices: [
              {
                label: "Five criteria scored one to five",
                rationale: "Small enough to finish; may miss a criterion.",
              },
              {
                label: "Open-ended notes per repo",
                rationale: "Flexible, but nothing to rank on.",
              },
            ],
            recommendedChoice: 0,
            recommendedAnswer: "Fixed criteria make the sheet finishable.",
          },
        ],
      },
    },
    {
      kind: "sharpen-rewrite",
      result: {
        idea: "Build a scoring sheet I fill in myself that scores eight repos on five criteria, one to five each.",
        uses: [
          {
            cardKey: "sharpen-scope",
            how: "The idea now says the first version scores five criteria.",
          },
        ],
        note: "Said what the first version scores.",
      },
    },
    ...readinessReadyTurns(),
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("sheet-format", {
          title: "Where does the sheet live?",
          body: "The scoring sheet needs a home.",
          dependsOn: ["sharpen-what"],
        }),
      ]),
    },
  ];
}

/**
 * A not-ready idea whose owner stops sharpening after round 1's cards are
 * asked. What `sharpening-stop` schedules, for the same idea as
 * {@link sharpeningTurns}: {@link readinessNotReadyTurns}' judgment, then
 * round 1's cards (`sharpen-what`, `sharpen-who`, `sharpen-outcome`), and
 * nothing after: it expects no answers, since no rewrite is asked for.
 */
export function sharpeningStopTurns(): ScriptedTurn[] {
  return [...readinessNotReadyTurns(), firstSharpeningCards()];
}

/**
 * {@link readinessNotReadyTurns}, then the owner grills the idea anyway:
 * {@link cannedInterviewTurns}, its spec's Further Notes saying the idea was
 * grilled past the verdict, with what readiness found missing. What
 * `readiness-not-ready-grill` schedules.
 */
export function readinessNotReadyGrillTurns(): ScriptedTurn[] {
  const [judged] = readinessNotReadyTurns();
  const missing =
    judged && "result" in judged && "missing" in judged.result
      ? judged.result.missing
      : [];
  return [
    ...readinessNotReadyTurns(),
    ...cannedInterviewTurns().map((turn): ScriptedTurn => {
      if (turn.kind !== "synthesize-spec" || !("result" in turn)) return turn;
      const markdown = turn.result.markdown.replace(
        "## Further Notes\n",
        [
          "## Further Notes",
          "",
          READINESS_OVERRIDE_SENTENCE,
          "",
          ...missing.map((item) => `- ${item}`),
          "",
        ].join("\n"),
      );
      return { kind: "synthesize-spec", result: { markdown } };
    }),
  ];
}

/**
 * A round of one root decision, then a round of two more depending on it,
 * then nothing left to propose. Shared with {@link reopenStaleReviewTurns}:
 * this much of the tree has to exist and settle before reopening the root
 * means anything.
 */
function aSettledRootAndTwoDependents(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("shape", {
          title: "What shape should this take?",
          body: "The first thing to settle.",
        }),
      ]),
    },
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("storage", {
          title: "Where does the data live?",
          body: "Storage follows from the shape.",
          dependsOn: ["shape"],
        }),
        aProposedDecision("sync", {
          title: "How does it sync?",
          body: "Sync follows from the shape too.",
          dependsOn: ["shape"],
        }),
      ]),
    },
    { kind: "propose-round", result: aRound([]) },
  ];
}

/**
 * A round, then a reopen of its root decision whose two dependents go stale:
 * one is reconfirmed, the other is re-asked with an updated question. What
 * `reopen-stale-review` schedules, in the order a session hits it: two rounds
 * to settle the tree, an empty proposal once nothing more is pending, the
 * reopened root answered again, the review itself, and one more empty
 * proposal once the re-asked decision has rejoined the tree on its own.
 */
export function reopenStaleReviewTurns(): ScriptedTurn[] {
  return [
    ...aSettledRootAndTwoDependents(),
    {
      kind: "review-stale",
      result: {
        reviews: [
          {
            decisionKey: "storage",
            verdict: "reconfirm",
            reason: "Storage still follows from the shape either way.",
            title: null,
            body: null,
            choices: [],
            recommendedChoice: null,
            recommendedAnswer: null,
          },
          {
            decisionKey: "sync",
            verdict: "re-ask",
            reason: "A single page syncs differently than a workspace.",
            title: "How does a single page stay current?",
            body: "The old answer assumed a workspace shape.",
            choices: [
              {
                label: "Poll",
                rationale: "Simple, costs a delay before the page catches up.",
              },
              {
                label: "Push",
                rationale: "Immediate, costs a channel to keep open.",
              },
            ],
            recommendedChoice: 1,
            recommendedAnswer: "Push, so the page never shows stale data.",
            giveUp: "Gives up: a channel kept open for every page.",
          },
        ],
      },
    },
    { kind: "propose-round", result: aRound([]) },
  ];
}

/**
 * A round of two independent decisions, a done proposal once one of them
 * settles and the other is left as a loose end, and the supersession check
 * that runs as the done proposal's second half. What `supersession`
 * schedules: the round, the empty done proposal, then `find-superseded`
 * naming the loose end and the decision that already answers it.
 */
export function supersessionTurns(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("shape", {
          title: "What shape should this take?",
          body: "The first thing to settle.",
        }),
        aProposedDecision("storage", {
          title: "Where does the data live?",
          body: "Storage is worth naming, even before it is settled.",
        }),
      ]),
    },
    {
      kind: "propose-round",
      result: aRound([], {
        done: {
          summary: "The shape is settled; nothing else is left to ask.",
        },
      }),
    },
    {
      kind: "find-superseded",
      result: {
        supersessions: [
          {
            looseEndKey: "storage",
            answeredByKey: "shape",
            answer: "On disk, inside the workspace shape.",
            reason:
              "The shape decision already commits to data living on disk.",
          },
        ],
        replacements: [],
        restatements: [],
        deferrals: [],
      },
    },
  ];
}

/**
 * A settled decision that a later one replaces. Round 1 asks `storage`, which
 * the user settles by accepting its recommendation; round 2 asks
 * `storage-location`, whose answer changes it; then the done proposal, and the
 * check that follows it, which proposes `storage-location` as replacing
 * `storage`. What `replacement` schedules.
 */
export function replacementTurns(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("storage", {
          title: "Where does the data live?",
          body: "Storage is worth settling before anything reads it.",
          choices: [
            {
              label: "On disk",
              rationale: "Simple, and one machine is enough.",
            },
            {
              label: "In the cloud",
              rationale: "Shared, and costs an account.",
            },
          ],
          recommendedChoice: 0,
          recommendedAnswer: "On disk, in a local database.",
          giveUp: "Gives up: reaching the data from a second machine.",
        }),
      ]),
    },
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("storage-location", {
          title: "Which disk does the data live on?",
          body: "Now that storage is settled, where exactly.",
          dependsOn: ["storage"],
          recommendedAnswer: "A synced cloud folder, so it follows the user.",
          giveUp: "Gives up: working without the sync service.",
        }),
      ]),
    },
    {
      kind: "propose-round",
      result: aRound([], {
        done: {
          summary: "Storage and where it lives are settled.",
        },
      }),
    },
    {
      kind: "find-superseded",
      result: {
        supersessions: [],
        replacements: [
          {
            replacedKey: "storage",
            byKey: "storage-location",
            reason:
              "The data lives in a synced cloud folder, not only on the local disk.",
          },
        ],
        restatements: [],
        deferrals: [],
      },
    },
  ];
}

/**
 * An own answer that defers its question instead of deciding it. Round 1 asks
 * two independent decisions; the user answers `hold-period` with an own answer
 * that waits on something else and `first-service` for real. Then the done
 * proposal, and the check that follows it, which flags `hold-period` as a
 * deferral. The last turn is the round "Continue interview" asks for once the
 * user accepts: it proposes nothing new, so the round it opens holds only the
 * deferred decision, asked again. What `deferral` schedules.
 */
export function deferralTurns(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("hold-period", {
          title: "How long is a payout held before release?",
          body: "A hold protects against disputes, and delays the seller.",
          recommendedAnswer: "48 hours.",
          giveUp: "Gives up: paying sellers the same day.",
        }),
        aProposedDecision("first-service", {
          title: "Which service launches first?",
          body: "One service first keeps the launch small.",
          recommendedAnswer: "Dog walking.",
          giveUp: "Gives up: the larger market of house sitting.",
        }),
      ]),
    },
    {
      kind: "propose-round",
      result: aRound([], {
        done: {
          summary: "The hold period and the first service are settled.",
        },
      }),
    },
    {
      kind: "find-superseded",
      result: {
        supersessions: [],
        replacements: [],
        restatements: [],
        deferrals: [
          {
            key: "hold-period",
            reason:
              "The answer waits on dispute handling instead of choosing a hold period.",
          },
        ],
      },
    },
    { kind: "propose-round", result: aRound([]) },
  ];
}

/**
 * An own answer that holds more than the decision. Round 1 asks two
 * independent decisions; the user answers `payment-provider` with a typo and a
 * note to the AI, and `first-service` cleanly. Then the done proposal, and the
 * check that follows it, which proposes a clean statement for
 * `payment-provider` and keeps the note aside. What `restatement` schedules.
 */
export function restatementTurns(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("payment-provider", {
          title: "Which payment provider handles payouts?",
          body: "The provider sets the fees and how fast sellers are paid.",
          recommendedAnswer: "Stripe.",
          giveUp: "Gives up: the lower fees of a smaller provider.",
        }),
        aProposedDecision("first-service", {
          title: "Which service launches first?",
          body: "One service first keeps the launch small.",
          recommendedAnswer: "Dog walking.",
          giveUp: "Gives up: the larger market of house sitting.",
        }),
      ]),
    },
    {
      kind: "propose-round",
      result: aRound([], {
        done: {
          summary: "The payment provider and the first service are settled.",
        },
      }),
    },
    {
      kind: "find-superseded",
      result: {
        supersessions: [],
        replacements: [],
        deferrals: [],
        restatements: [
          {
            key: "payment-provider",
            statement: "Stripe.",
            operatorNotes: "Claude, double-check the fee table.",
            reason:
              "Fixed the spelling of Stripe and took out a note addressed to the AI.",
          },
        ],
      },
    },
  ];
}

/**
 * A round proposal refused once for a tree-rule violation (a dependency
 * cycle, which is invalid against any tree, empty or not), then accepted.
 * What `refusal-then-success` schedules: the retry is automatic, inside the
 * one turn `askUntilAccepted` runs, so the attempt log shows the refusal and
 * the success as two attempts of the same turn.
 */
/**
 * {@link cannedInterviewTurns} with its breakdown replaced by one holding a
 * gate: ticket 1 builds the workspace, ticket 2 is a gate on a payment
 * account, and ticket 3 waits for both. What `gate-ticket` schedules.
 */
export function gateTicketTurns(): ScriptedTurn[] {
  const turns = cannedInterviewTurns();
  return [
    ...turns.slice(0, -1),
    {
      kind: "break-into-tickets",
      result: {
        tickets: [
          {
            number: 1,
            slug: "build-the-workspace",
            title: "Build the workspace",
            body: "Build the workspace shell.",
            blockedBy: [],
            kind: "build",
            waitsFor: null,
            implements: [1],
            implementsDecisions: [],
          },
          {
            number: 2,
            slug: "payment-account",
            title: "Payment account is live",
            body: "The owner opens the account; it is in place once API keys are issued.",
            blockedBy: [],
            kind: "gate",
            waitsFor:
              "A live account on the payment platform, with API keys issued.",
            implements: [],
            implementsDecisions: [],
          },
          {
            number: 3,
            slug: "store-on-disk",
            title: "Store the data on disk",
            body: "Persist the workspace's data.",
            blockedBy: [1, 2],
            kind: "build",
            waitsFor: null,
            implements: [],
            implementsDecisions: [],
          },
        ],
      },
    },
  ];
}

/**
 * {@link cannedInterviewTurns} with its breakdown replaced by three identical
 * ones that cite no user story, so the spec's story 1 stays uncovered: the
 * first two are refused and the third is accepted on the last attempt. What
 * `uncovered-story` schedules.
 */
export function uncoveredStoryTurns(): ScriptedTurn[] {
  const turns = cannedInterviewTurns();
  const breakdown: ScriptedTurn = {
    kind: "break-into-tickets",
    result: {
      tickets: [
        {
          number: 1,
          slug: "build-the-workspace",
          title: "Build the workspace",
          body: "Build the workspace shell.",
          blockedBy: [],
          implements: [],
          implementsDecisions: [],
        },
        {
          number: 2,
          slug: "store-on-disk",
          title: "Store the data on disk",
          body: "Persist the workspace's data.",
          blockedBy: [1],
          implements: [],
          implementsDecisions: [],
        },
      ],
    },
  };
  return [...turns.slice(0, -1), breakdown, breakdown, breakdown];
}

/**
 * {@link cannedInterviewTurns} with its breakdown replaced by two: the first
 * chains six build tickets one after another, which is sent back as a long
 * chain, and the retry lets tickets 3 to 6 each wait only for ticket 2, which
 * is accepted. What `long-chain` schedules.
 */
export function longChainTurns(): ScriptedTurn[] {
  const titles: [string, string][] = [
    ["build-the-workspace", "The workspace"],
    ["store-on-disk", "Storing on disk"],
    ["list-items", "Listing items"],
    ["edit-items", "Editing items"],
    ["delete-items", "Deleting items"],
    ["export-items", "Exporting items"],
  ];
  const breakdown = (
    blockedBy: (number: number) => number[],
  ): ScriptedTurn => ({
    kind: "break-into-tickets",
    result: {
      tickets: titles.map(([slug, title], index) => ({
        number: index + 1,
        slug,
        title,
        body: `Build ${title.toLowerCase()}.`,
        blockedBy: blockedBy(index + 1),
        kind: "build" as const,
        waitsFor: null,
        implements: index === 0 ? [1] : [],
        implementsDecisions: [],
      })),
    },
  });
  return [
    ...cannedInterviewTurns().slice(0, -1),
    breakdown((number) => (number === 1 ? [] : [number - 1])),
    breakdown((number) => (number === 1 ? [] : number === 2 ? [1] : [2])),
  ];
}

/**
 * {@link cannedInterviewTurns} with its breakdown replaced by two, each with
 * one ticket that consumes an item no ticket and nothing in the repository
 * provides: the first is sent back for it, and the retry, with the same gap,
 * is accepted and stores it. What `unproduced-inputs` schedules.
 */
export function unproducedInputsTurns(): ScriptedTurn[] {
  const breakdown = (): ScriptedTurn => ({
    kind: "break-into-tickets",
    result: {
      tickets: [
        {
          number: 1,
          slug: "build-the-workspace",
          title: "The workspace",
          body: "Build the workspace.",
          blockedBy: [],
          kind: "build" as const,
          waitsFor: null,
          implements: [1],
          implementsDecisions: [],
          consumes: [],
          produces: [],
        },
        {
          number: 2,
          slug: "show-spans",
          title: "Showing spans",
          body: "Show the spans on the workspace.",
          blockedBy: [1],
          kind: "build" as const,
          waitsFor: null,
          implements: [],
          implementsDecisions: [],
          consumes: [{ item: "spans writer", from: null }],
          produces: [],
        },
      ],
    },
  });
  return [...cannedInterviewTurns().slice(0, -1), breakdown(), breakdown()];
}

/**
 * The spec `consistency-findings` synthesizes: one statement of each kind a
 * consistency check reports, in the words of the reviews that asked for the
 * check. Shared with the tests.
 */
export function consistencySpecMarkdown(): string {
  return [
    "## Summary",
    "",
    "- One person can run a grilling session on their own computer.",
    "- The app works as a local web page.",
    "- There is no payment or money model.",
    "- Sessions turn an idea into settled decisions.",
    "- Anything not listed here is out of scope.",
    "",
    "## Problem Statement",
    "",
    "Benchmark runs lose their data before anyone reads the results.",
    "",
    "## Solution",
    "",
    "A run store that keeps benchmark data, bookings and payments for the monitor.",
    "",
    "## User Stories",
    "",
    "1. As an operator, I want run data kept until the benchmark ends, so that I can compare runs.",
    "2. As a guest, I want to pay for a booking, so that it is confirmed.",
    "",
    "## Implementation Decisions",
    "",
    "- Run data must outlast the benchmark horizon.",
    "- Retention is a placeholder for a later ticket.",
    "- A run whose run_id starts with `wf_` gets a root span.",
    "- Unpaid accepted bookings follow a defined timeout.",
    "",
    "## Testing Decisions",
    "",
    "- Behaviour is tested at the action boundary.",
    "",
    "## Out of Scope",
    "",
    "- Anything not decided above.",
    "",
    "## Further Notes",
    "",
    "- This spec came from the fake interviewer.",
  ].join("\n");
}

/** The four tickets `consistency-findings` breaks its spec into. */
export function consistencyTickets(): ResultFor<"break-into-tickets">["tickets"] {
  const ticket = (
    number: number,
    slug: string,
    title: string,
    body: string,
    blockedBy: number[],
    stories: number[],
  ) => ({
    number,
    slug,
    title,
    body,
    blockedBy,
    implements: stories,
    implementsDecisions: [],
    consumes: [],
    produces: [],
    kind: "build" as const,
    waitsFor: null,
  });
  return [
    ticket(
      1,
      "fill-in-retention",
      "Fill in the retention policy",
      "Fill in Retention: delete run data once it is older than the retention window.",
      [],
      [1],
    ),
    ticket(
      2,
      "poll-hook-events",
      "Poll the hook events",
      "Poll the hook log. Polling is capped at N x cadence.",
      [1],
      [],
    ),
    ticket(
      3,
      "take-booking-payments",
      "Take booking payments",
      "Use Checkout or Payment Element for the booking payment.",
      [],
      [2],
    ),
    ticket(
      4,
      "deploy-to-staging",
      "Deploy the service",
      "The service is deployable to a staging environment.",
      [1, 2, 3],
      [],
    ),
  ];
}

/** The seven findings the accepted check of `consistency-findings` reports, one of each kind and a second threshold. */
export function consistencyFindingsResult(): ResultFor<"check-consistency"> {
  const spec = (quote: string) => ({
    artefact: "spec" as const,
    section: "Implementation Decisions",
    ticket: null,
    quote,
  });
  const ticket = (number: number, quote: string) => ({
    artefact: "ticket" as const,
    section: null,
    ticket: number,
    quote,
  });
  return {
    findings: [
      {
        kind: "unquantified-threshold",
        at: spec("must outlast the benchmark horizon"),
        against: null,
        question: "How long after the benchmark ends must run data be kept?",
        decisionKey: "storage",
      },
      {
        kind: "unquantified-threshold",
        at: ticket(2, "capped at N x cadence"),
        against: null,
        question: "What is N, the number of cadences polling is capped at?",
        decisionKey: null,
      },
      {
        kind: "one-case-rule",
        at: spec("A run whose run_id starts with `wf_` gets a root span."),
        against: null,
        question: "Which root span does a run driven by hand get?",
        decisionKey: null,
      },
      {
        kind: "spec-ticket-contradiction",
        at: spec("Retention is a placeholder for a later ticket."),
        against: ticket(1, "Fill in Retention"),
        question:
          "Does ticket 1 fill in Retention now, or is it left as a placeholder for a later ticket?",
        decisionKey: null,
      },
      {
        kind: "open-choice",
        at: ticket(3, "Checkout or Payment Element"),
        against: null,
        question:
          "Which does the booking payment use: Checkout or Payment Element?",
        decisionKey: null,
      },
      {
        kind: "undefaulted-value",
        at: spec("follow a defined timeout"),
        against: null,
        question:
          "How long can an accepted booking stay unpaid before it times out?",
        decisionKey: null,
      },
      {
        kind: "unnamed-target",
        at: ticket(4, "deployable to a staging environment"),
        against: null,
        question: "Which host is the staging environment?",
        decisionKey: null,
      },
    ],
  };
}

/**
 * The canned interview, with a spec and four tickets that leave six kinds of
 * question open, and the check that follows the breakdown: refused once for a
 * misquote in its first finding, then accepted with seven findings. What
 * `consistency-findings` schedules.
 */
export function consistencyFindingsTurns(): ScriptedTurn[] {
  const accepted = consistencyFindingsResult();
  const [first, ...rest] = accepted.findings;
  const misquoted: ResultFor<"check-consistency"> = {
    findings: [
      {
        ...first!,
        at: { ...first!.at, quote: "must outlast the benchmark horizons" },
      },
      ...rest,
    ],
  };
  return [
    ...cannedInterviewTurns().map((turn): ScriptedTurn => {
      if (turn.kind === "synthesize-spec") {
        return {
          kind: "synthesize-spec",
          result: { markdown: consistencySpecMarkdown() },
        };
      }
      if (turn.kind === "break-into-tickets") {
        return {
          kind: "break-into-tickets",
          result: { tickets: consistencyTickets() },
        };
      }
      return turn;
    }),
    { kind: "check-consistency", result: misquoted },
    { kind: "check-consistency", result: accepted },
  ];
}

/**
 * `consistency-findings` with the check that follows the breakdown rate
 * limited: the tickets are stored and the session is left idle with the
 * check's note. A port error stops the retry loop, so one turn is enough.
 * What `consistency-check-rate-limited` schedules.
 */
export function consistencyCheckRateLimitedTurns(): ScriptedTurn[] {
  return [
    ...consistencyFindingsTurns().filter(
      (turn) => turn.kind !== "check-consistency",
    ),
    rateLimitedTurn("check-consistency"),
  ];
}

export function refusalThenSuccessTurns(): ScriptedTurn[] {
  return [
    { kind: "propose-round", result: treeRuleViolation.cycle() },
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("shape", {
          title: "What shape should this take?",
          body: "The first thing to settle.",
        }),
      ]),
    },
  ];
}

/**
 * A round proposal that is rate limited — which stops the turn outright,
 * unlike a tree-rule refusal — then accepted on a manual retry: a second,
 * separate call to the same action. What `rate-limit-then-retry` schedules;
 * the scenario's `delayMs`, set on its registry entry rather than here, is
 * what keeps each attempt's turn running long enough to see.
 */
export function rateLimitThenRetryTurns(): ScriptedTurn[] {
  return [
    rateLimitedTurn("propose-round"),
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("shape", {
          title: "What shape should this take?",
          body: "The first thing to settle.",
        }),
      ]),
    },
  ];
}

/**
 * A round proposal whose call is stopped at its time limit, then accepted on a
 * manual retry. What `timed-out-then-retry` schedules.
 */
export function timedOutThenRetryTurns(): ScriptedTurn[] {
  return [
    timedOutTurn("propose-round"),
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("shape", {
          title: "What shape should this take?",
          body: "The first thing to settle.",
        }),
      ]),
    },
  ];
}

/**
 * One round of five cards, one per attention level and one with none, in an
 * order that does not group them by level: Confirm, none, Your taste, Quick
 * look, Think it through. Every card with a recommendation carries a give-up
 * line; the unlevelled one has no recommendation. What `attention-levels`
 * schedules.
 */
export function attentionLevelsTurns(): ScriptedTurn[] {
  return [
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("pricing", {
          title: "How is it priced?",
          recommendedAnswer: "Charge per seat.",
          ownerCostly: true,
          closeCall: false,
          pureTaste: false,
          levelReason: "High stakes, clear answer.",
          giveUp: "The free tier's reach.",
        }),
        aProposedDecision("legacy", {
          title: "Where does a first draft live?",
        }),
        aProposedDecision("name", {
          title: "What is it called?",
          choices: [
            { label: "Grill Room", rationale: "Says what it does." },
            { label: "Hot Seat", rationale: "Shorter." },
          ],
          recommendedChoice: 0,
          recommendedAnswer: "Grill Room says what it does.",
          ownerCostly: false,
          closeCall: false,
          pureTaste: true,
          levelReason: "Pure taste, and cheap to change.",
          giveUp:
            "Gives up nothing: it beats every alternative on every count.",
        }),
        aProposedDecision("retention", {
          title: "How long are exports kept?",
          recommendedAnswer: "Keep them for 30 days.",
          ownerCostly: false,
          closeCall: true,
          pureTaste: false,
          levelReason: "Close, but cheap to change later.",
          giveUp: "Old exports vanish after 30 days.",
        }),
        aProposedDecision("storage", {
          title: "Where does the data live?",
          recommendedAnswer: "In Postgres.",
          ownerCostly: true,
          closeCall: true,
          pureTaste: false,
          levelReason: "Costly for you if wrong, and a close call.",
          giveUp: "Offline use.",
        }),
      ]),
    },
  ];
}

/**
 * A first scout report: one current-state item and two proposed repo
 * decisions. Cites `src/ingest/metrics.ts` and `docs/adr/0003-queue.md` — the
 * same paths and line counts the shared `aScoutProjectResult` test fixture
 * cites — plus `CLAUDE.md`, which the same fixture repos carry (see
 * `scout-project.test.ts`'s `aFixtureRepo`). What `scout-project` schedules,
 * for a session's one `scout-project` request.
 */
export function scoutProjectTurns(): ScriptedTurn[] {
  return [
    {
      kind: "scout-project",
      result: {
        currentState: [
          {
            status: "partial",
            summary: "Ingest lag is measured but never alerted on.",
            citations: ["src/ingest/metrics.ts:12-30"],
          },
        ],
        proposedDecisions: [
          {
            key: "no-message-broker",
            title: "No message broker",
            statement:
              "Ingest runs on a Postgres-backed queue, not a message broker.",
            source: "recorded",
            citation: "docs/adr/0003-queue.md:5-9",
            reason:
              "An alert on ingest lag reads the queue this decision chose.",
          },
          {
            key: "agent-instructions-exist",
            title: "The repo already documents agent conventions",
            statement:
              "CLAUDE.md exists at the repo root and is read by every agent that works here.",
            source: "inferred",
            citation: "CLAUDE.md:1",
            reason: "A scouted feature should follow the same conventions.",
          },
        ],
        previousDecisions: [],
      },
    },
  ];
}

/**
 * A grounding of a two-ticket handoff: ticket 1 adds an ingest-lag alert
 * module beside the metrics it reads and edits `metrics.ts` to export the
 * threshold the alert fires on, and ticket 2, blocked by 1, wires that
 * threshold into the metrics module and proves it with a test of its own.
 * Ticket 2's one `buildsOn` entry uses the `editedPath` + `symbol` form — what
 * ticket 1 adds to a file it edits, rather than a file it creates — so the
 * "adds `<symbol>` to `<editedPath>`" line in `## Builds on`
 * (`server/handoff.ts`'s `buildsOnSection`) has a scripted scenario that
 * renders it; `e2e/smoke.spec.ts` asserts on it. Cites the same fixture paths
 * as {@link scoutProjectTurns}. What `handoff-scout` schedules, for a
 * session's one `handoff-scout` request.
 */
export function handoffScoutTurns(): ScriptedTurn[] {
  return [
    {
      kind: "handoff-scout",
      result: {
        tickets: [
          {
            number: 1,
            filesToChange: [
              { path: "src/ingest/lag-alert.ts", change: "create" },
              { path: "src/ingest/lag-alert.test.ts", change: "create" },
              { path: "src/ingest/metrics.ts", change: "edit" },
            ],
            reach: [],
            buildsOnFiles: ["src/ingest/metrics.ts:12-30"],
            facts: [
              {
                statement: "Ingest lag is measured in src/ingest/metrics.ts.",
                citation: "src/ingest/metrics.ts:12-30",
              },
            ],
            buildsOn: [],
            rules: [],
            twoLensReview: null,
            provedBy: {
              testPath: "src/ingest/lag-alert.test.ts",
              command: "npm test -- lag-alert",
            },
          },
          {
            number: 2,
            filesToChange: [
              { path: "src/ingest/metrics.ts", change: "edit" },
              { path: "src/ingest/metrics.test.ts", change: "create" },
            ],
            reach: [],
            buildsOnFiles: ["docs/adr/0003-queue.md:5-9"],
            facts: [
              {
                statement: "Ingest runs on a Postgres-backed queue.",
                citation: "docs/adr/0003-queue.md:5-9",
              },
            ],
            buildsOn: [
              {
                blocker: 1,
                provides: "The lag alert threshold metrics.ts now exports.",
                citation: null,
                createdPath: null,
                editedPath: "src/ingest/metrics.ts",
                symbol: "LAG_ALERT_THRESHOLD_MS",
                check: "grep -n LAG_ALERT_THRESHOLD_MS src/ingest/metrics.ts",
              },
            ],
            rules: [],
            twoLensReview: null,
            provedBy: {
              testPath: "src/ingest/metrics.test.ts",
              command: "npm test -- metrics",
            },
          },
        ],
        delegationProposals: {
          maxTicketsInFlight: null,
          pruneCommand: null,
          reviewRule: null,
          preflight: null,
        },
      },
    },
  ];
}

/**
 * The scout-project flow through the UI, start to first round: the same
 * scout report {@link scoutProjectTurns} schedules, followed by the
 * readiness judge it grounds (evidence, an objective and a ready verdict
 * that pass `reasonsToRefuseReadiness`), then a first round that proposes a
 * decision unrelated to either repo proposal — so a test can keep one of the
 * scout's proposals and confirm the round never re-asks it.
 * `e2e/project-scout.spec.ts` is the one thing that schedules this; a
 * separate scenario from `scout-project` so `scenarios.test.ts`'s
 * `remainingFor(session.id)` assertion (exactly one `scout-project` request)
 * never has to change.
 */
export function scoutProjectReadinessTurns(): ScriptedTurn[] {
  return [
    ...scoutProjectTurns(),
    {
      kind: "assess-readiness",
      result: {
        evidence: [
          {
            text: "The idea names ingest lag as the alert target.",
            source: "idea",
            citation: null,
          },
        ],
        objective: "Alert when ingest lag crosses a threshold.",
        objectiveIsProcess: false,
        expectedOutcome: "An alert fires before ingest falls too far behind.",
        unknowns: [],
        verdict: "ready",
        missing: [],
      },
    },
    {
      kind: "propose-round",
      result: aRound([
        aProposedDecision("alert-trigger", {
          title: "What should trigger the alert?",
          body: "The threshold that fires a page.",
        }),
      ]),
    },
  ];
}

/**
 * A minimal complete interview: a first round proposal the app refuses for a
 * tree-rule violation, retried and accepted as one round of two questions,
 * then a proposal that we are done, the supersession check that follows it,
 * then a spec and its tickets. It is what the fake serves when it is selected
 * by environment variable rather than scripted by a test, so the browser
 * smoke test has an interview to walk through — including a turn with more
 * than one attempt, so the attempt log has something to show.
 */
export function cannedInterviewTurns(): ScriptedTurn[] {
  return [
    // Refused: depends on a decision that exists neither in the tree (empty,
    // this being the first round) nor in the proposal itself. Retried by the
    // same `askUntilAccepted` loop that serves the real interviewer, with the
    // next queued turn below the one it succeeds with.
    {
      kind: "propose-round",
      result: treeRuleViolation.unknownKey(),
    },
    {
      kind: "propose-round",
      result: {
        proposedDecisions: [
          {
            key: "shape",
            title: "What shape should this take?",
            body: "The first thing to settle is the overall shape.",
            choices: [
              {
                label: "A single page",
                rationale:
                  "Everything in one scroll, nothing to navigate. Cheapest to build, but the tree and the round compete for the same space.",
              },
              {
                label: "A workspace",
                rationale:
                  "Round, tree and history each get their own column. More layout to get right, and the whole shape of the session stays visible.",
              },
            ],
            recommendedChoice: 1,
            recommendedAnswer:
              "The workspace, because seeing the tree beside the question is the thing a chat window cannot do.",
            giveUp: "Gives up: the single page's simpler layout.",
            dependsOn: [],
            ask: true,
          },
          {
            key: "storage",
            title: "Where does the data live?",
            body: "Storage follows from the shape.",
            choices: [
              {
                label: "In memory",
                rationale:
                  "No schema, no migrations, instant reads. A reload loses the session, which is fatal for an interview that runs for an hour.",
              },
              {
                label: "On disk",
                rationale:
                  "Survives a reload and a restart, and the session can be read back by other tools. Costs a schema and migrations from day one.",
              },
            ],
            recommendedChoice: 1,
            recommendedAnswer:
              "On disk: an interview that cannot survive a reload is not one anybody will finish.",
            giveUp: "Gives up: a schema-free start with instant reads.",
            dependsOn: [],
            ask: true,
          },
        ],
        pushBackResponses: [],
        userDecisionPlacements: [],
        done: null,
      },
    },
    {
      kind: "propose-round",
      result: {
        proposedDecisions: [],
        pushBackResponses: [],
        userDecisionPlacements: [],
        done: {
          summary:
            "Settled: the shape is a workspace, and its data lives on disk.",
        },
      },
    },
    {
      // The done proposal's second half. The canned session's one loose end is
      // not answered anywhere else in the tree, so nothing is superseded and
      // the user resolves it by hand, exactly as before this turn existed.
      kind: "find-superseded",
      result: {
        supersessions: [],
        replacements: [],
        deferrals: [],
        restatements: [],
      },
    },
    {
      kind: "synthesize-spec",
      result: {
        markdown: [
          "## Summary",
          "",
          "- One person can run a grilling session on their own computer.",
          "- The app works as a local web page.",
          "- There is no payment or money model.",
          "- Sessions turn an idea into settled decisions.",
          "- Anything not listed here is out of scope.",
          "",
          "## Problem Statement",
          "",
          "A canned spec, produced by the fake interviewer.",
          "",
          "## Solution",
          "",
          "A workspace whose data lives on disk.",
          "",
          "## User Stories",
          "",
          "1. As a user, I want a workspace, so that I can see the whole shape of what I am deciding.",
          "",
          "## Implementation Decisions",
          "",
          "- The shape is a workspace.",
          "- The data lives on disk.",
          "",
          "## Testing Decisions",
          "",
          "- Behaviour is tested at the action boundary.",
          "",
          "## Out of Scope",
          "",
          "- Anything not decided above.",
          "",
          "## Further Notes",
          "",
          "- This spec came from the fake interviewer.",
        ].join("\n"),
      },
    },
    {
      kind: "break-into-tickets",
      result: {
        tickets: [
          {
            number: 1,
            slug: "build-the-workspace",
            title: "Build the workspace",
            body: "Build the workspace shell.",
            blockedBy: [],
            implements: [1],
            implementsDecisions: [],
          },
          {
            number: 2,
            slug: "store-on-disk",
            title: "Store the data on disk",
            body: "Persist the workspace's data.",
            blockedBy: [1],
            implements: [],
            implementsDecisions: [],
          },
        ],
      },
    },
  ];
}
