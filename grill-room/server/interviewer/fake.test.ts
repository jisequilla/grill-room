import { afterEach, describe, expect, it } from "vitest";

import { specRefusalReasons } from "../../actions/synthesize-spec.js";
import { deriveAttentionLevel } from "../../shared/attention-level.js";
import {
  reasonsToRefuseSharpenCards,
  reasonsToRefuseSharpenRewrite,
} from "../sharpening.js";
import { validateProposal, type KeyedTreeDecision } from "../tree.js";
import { InterviewerError } from "./errors.js";
import {
  explorationReplies,
  explorationSummary,
  explorationTurns,
} from "./fake-exploration.js";
import {
  cannedInterviewTurns,
  createFakeInterviewer,
  consistencySpecMarkdown,
  createScenarioInterviewer,
  FAKE_CLI_METRICS,
  fakeScenarios,
  handoffScoutTurns,
  rateLimitedTurn,
  schemaInvalidTurn,
  treeRuleViolation,
  withResumeFallback,
} from "./fake.js";
import {
  getInterviewer,
  INTERVIEWER_ENV_VAR,
  resetInterviewer,
  scriptInterviewer,
} from "./index.js";
import type {
  AssessReadinessResult,
  ProposeRoundResult,
  SharpenCardsResult,
  SharpenRewriteResult,
} from "./schemas.js";
import {
  aSharpenCardsRequest,
  aSharpenCardsResult,
  aSharpenRewriteRequest,
  aSharpenRewriteResult,
  anAssessReadinessRequest,
  anAssessReadinessResult,
  aFindSupersededRequest,
  aFindSupersededResult,
  aHandoffScoutRequest,
  aHandoffScoutResult,
  aProposeRoundRequest,
  aProposeRoundResult,
  aScoutProjectRequest,
  aScoutProjectResult,
  aSynthesizeSpecRequest,
  aContext,
  anExploreDecisionRequest,
  anExploreSummaryRequest,
} from "./test-fixtures.js";
import type {
  CheckConsistencyRequest,
  ModelCallEnd,
  ModelCallObserver,
} from "./types.js";

afterEach(() => {
  resetInterviewer();
  delete process.env[INTERVIEWER_ENV_VAR];
});

describe("the scripted fake interviewer", () => {
  it("returns queued results in the order they were scripted", async () => {
    const first = aProposeRoundResult();
    const second = aProposeRoundResult({
      proposedDecisions: [],
      done: { summary: "Everything is settled." },
    });
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: first },
      { kind: "propose-round", result: second },
    ]);

    expect(
      (await interviewer.proposeRound(aProposeRoundRequest())).result,
    ).toEqual(first);
    expect(
      (await interviewer.proposeRound(aProposeRoundRequest())).result,
    ).toEqual(second);
    expect(interviewer.remaining).toBe(0);
  });

  it("records every request it was given, so tests can assert on them", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);
    const request = aProposeRoundRequest({
      latestAnswers: [
        { decisionKey: "shape", kind: "pushed-back", text: "Wrong level." },
      ],
    });

    await interviewer.proposeRound(request);

    expect(interviewer.requests).toEqual([request]);
    expect(interviewer.requests[0]).toMatchObject({
      kind: "propose-round",
      latestAnswers: [{ kind: "pushed-back", text: "Wrong level." }],
    });
  });

  it("hands back the conversation id the session already had", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);

    expect(
      (await interviewer.proposeRound(aProposeRoundRequest())).conversationId,
    ).toBe("fake-conversation");
    expect(
      (
        await interviewer.proposeRound(
          aProposeRoundRequest({
            context: {
              ...aProposeRoundRequest().context,
              conversationId: "session-7",
            },
          }),
        )
      ).conversationId,
    ).toBe("session-7");
  });

  it("turns scripted schema-invalid output into a malformed-output error", async () => {
    const interviewer = createFakeInterviewer([
      {
        kind: "propose-round",
        invalidResult: { proposedDecisions: [{ key: "shape" }] },
      },
    ]);

    await expect(
      interviewer.proposeRound(aProposeRoundRequest()),
    ).rejects.toMatchObject({
      name: "InterviewerError",
      code: "malformed-output",
    });
  });

  it("throws each typed error it is scripted with", async () => {
    for (const code of [
      "cli-missing",
      "not-logged-in",
      "rate-limited",
      "timed-out",
      "failed",
    ] as const) {
      const interviewer = createFakeInterviewer([
        { kind: "propose-round", error: new InterviewerError(code, code) },
      ]);

      await expect(
        interviewer.proposeRound(aProposeRoundRequest()),
      ).rejects.toMatchObject({ code });
    }
  });

  it("reports an empty queue as a fault in the test, not an interviewer error", async () => {
    const interviewer = createFakeInterviewer();

    const error = await interviewer
      .proposeRound(aProposeRoundRequest())
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InterviewerError);
    expect((error as Error).message).toContain("no queued turn");
  });

  it("answers a find-superseded request with no loose ends empty, without taking the next scripted turn", async () => {
    const round = aProposeRoundResult();
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: round },
    ]);

    const checked = await interviewer.findSuperseded(
      aFindSupersededRequest({ looseEndKeys: [], replaceableKeys: ["shape"] }),
    );

    expect(checked.result).toEqual({
      supersessions: [],
      replacements: [],
      restatements: [],
      deferrals: [],
    });
    expect(interviewer.remaining).toBe(1);
    expect(
      (await interviewer.proposeRound(aProposeRoundRequest())).result,
    ).toEqual(round);
  });

  it("answers a consistency check nobody scripted with no findings", async () => {
    const request: CheckConsistencyRequest = {
      kind: "check-consistency",
      context: aProposeRoundRequest().context,
      specMarkdown: "## Solution\n\nA workspace.",
      tickets: [],
      rejectionReason: null,
      previousResult: null,
    };
    const round = aProposeRoundResult();
    const scripted = {
      findings: [
        {
          kind: "open-choice" as const,
          at: {
            artefact: "spec" as const,
            section: "Solution",
            ticket: null,
            quote: "A workspace.",
          },
          against: null,
          question: "Which workspace?",
          decisionKey: null,
        },
      ],
    };
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: round },
      { kind: "check-consistency", result: scripted },
    ]);
    const { observer, ended } = recordingObserver();

    const unscripted = await interviewer.checkConsistency(request, observer);

    expect(unscripted.result).toEqual({ findings: [] });
    expect(ended).toHaveLength(1);
    expect(ended[0].metrics).toEqual(FAKE_CLI_METRICS);
    expect(interviewer.remaining).toBe(2);
    expect(
      (await interviewer.proposeRound(aProposeRoundRequest())).result,
    ).toEqual(round);
    expect((await interviewer.checkConsistency(request)).result).toEqual(
      scripted,
    );
    expect(interviewer.remaining).toBe(0);
    expect((await interviewer.checkConsistency(request)).result).toEqual({
      findings: [],
    });
  });

  it("reports its canned usage for an unscripted find-superseded answer", async () => {
    const interviewer = createFakeInterviewer([]);
    const { observer, ended } = recordingObserver();

    await interviewer.findSuperseded(
      aFindSupersededRequest({ looseEndKeys: [], replaceableKeys: ["shape"] }),
      observer,
    );

    expect(ended).toHaveLength(1);
    expect(ended[0].metrics).toEqual(FAKE_CLI_METRICS);
  });

  it("answers a find-superseded request with no loose ends empty when nothing is left to take", async () => {
    const interviewer = createFakeInterviewer();

    const checked = await interviewer.findSuperseded(
      aFindSupersededRequest({ looseEndKeys: [], replaceableKeys: ["shape"] }),
    );

    expect(checked.result).toEqual({
      supersessions: [],
      replacements: [],
      restatements: [],
      deferrals: [],
    });
    expect(interviewer.requests).toHaveLength(1);
  });

  it("serves a scripted find-superseded turn to a request with no loose ends when it is next", async () => {
    const scripted = aFindSupersededResult({
      supersessions: [],
      replacements: [
        { replacedKey: "shape", byKey: "storage", reason: "Moved." },
      ],
    });
    const interviewer = createFakeInterviewer([
      { kind: "find-superseded", result: scripted },
    ]);

    const checked = await interviewer.findSuperseded(
      aFindSupersededRequest({ looseEndKeys: [], replaceableKeys: ["shape"] }),
    );

    expect(checked.result).toEqual(scripted);
    expect(interviewer.remaining).toBe(0);
  });

  it("still takes the next scripted turn for a find-superseded request with loose ends", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);

    await expect(
      interviewer.findSuperseded(aFindSupersededRequest()),
    ).rejects.toThrow(/"propose-round" but the request was "find-superseded"/);
  });

  it("refuses a queued turn of the wrong kind", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);

    await expect(
      interviewer.synthesizeSpec(aSynthesizeSpecRequest()),
    ).rejects.toThrow(/"propose-round" but the request was "synthesize-spec"/);
  });

  it("serves a scripted readiness judgment", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "assess-readiness", result: anAssessReadinessResult() },
    ]);

    const turn = await interviewer.assessReadiness(anAssessReadinessRequest());

    expect(turn.result).toEqual(anAssessReadinessResult());
    expect(interviewer.requests[0]?.kind).toBe("assess-readiness");
  });

  it("serves a scripted scout report, in a conversation of its own", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "scout-project", result: aScoutProjectResult() },
    ]);
    const request = aScoutProjectRequest({
      context: {
        ...aScoutProjectRequest().context,
        conversationId: "session-7",
      },
    });
    const calls: ModelCallEnd[] = [];

    const turn = await interviewer.scoutProject(request, {
      callEnded: (call) => void calls.push(call),
    });

    expect(turn.result).toEqual(aScoutProjectResult());
    expect(turn.conversationId).not.toBe("session-7");
    expect(calls.map((call) => call.conversation)).toEqual(["new"]);
    expect(interviewer.requests[0]).toMatchObject({
      kind: "scout-project",
      facts: request.facts,
    });
  });

  it("refuses a scripted scout report the schema rejects", async () => {
    const interviewer = createFakeInterviewer([
      schemaInvalidTurn("scout-project", {
        ...aScoutProjectResult(),
        proposedDecisions: [
          {
            ...aScoutProjectResult().proposedDecisions[0],
            citation: "//etc/passwd:1",
          },
        ],
      }),
    ]);

    await expect(
      interviewer.scoutProject(aScoutProjectRequest()),
    ).rejects.toMatchObject({ code: "malformed-output" });
  });

  it("serves a scripted handoff grounding, in a conversation of its own", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "handoff-scout", result: aHandoffScoutResult() },
    ]);
    const request = aHandoffScoutRequest({
      context: {
        ...aHandoffScoutRequest().context,
        conversationId: "session-7",
      },
    });
    const calls: ModelCallEnd[] = [];

    const turn = await interviewer.scoutHandoff(request, {
      callEnded: (call) => void calls.push(call),
    });

    expect(turn.result).toEqual(aHandoffScoutResult());
    expect(turn.conversationId).not.toBe("session-7");
    expect(calls.map((call) => call.conversation)).toEqual(["new"]);
    expect(interviewer.requests[0]).toMatchObject({
      kind: "handoff-scout",
      tickets: request.tickets,
    });
  });

  it("serves the handoff-scout scenario's grounding for a session", async () => {
    const interviewer = createScenarioInterviewer();
    const request = aHandoffScoutRequest();
    interviewer.useScenario(request.context.sessionId, "handoff-scout");

    const turn = await interviewer.scoutHandoff(request);

    const scripted = handoffScoutTurns();
    expect(scripted).toHaveLength(1);
    expect(scripted[0]).toMatchObject({
      kind: "handoff-scout",
      result: turn.result,
    });
    expect(turn.result.tickets.map((ticket) => ticket.number)).toEqual([1, 2]);
    expect(interviewer.remainingFor(request.context.sessionId)).toBe(0);
  });

  it("refuses a scripted handoff grounding the schema rejects", async () => {
    const [first, second] = aHandoffScoutResult().tickets;
    const interviewer = createFakeInterviewer([
      schemaInvalidTurn("handoff-scout", {
        tickets: [
          first,
          {
            ...second,
            filesToChange: [{ path: "src/a.ts", change: "delete" }],
          },
        ],
      }),
    ]);

    await expect(
      interviewer.scoutHandoff(aHandoffScoutRequest()),
    ).rejects.toMatchObject({ code: "malformed-output" });
  });

  it("accepts turns appended after it was created", async () => {
    const interviewer = createFakeInterviewer();
    interviewer.push({ kind: "propose-round", result: aProposeRoundResult() });

    await expect(
      interviewer.proposeRound(aProposeRoundRequest()),
    ).resolves.toMatchObject({ result: aProposeRoundResult() });
  });

  it("serves a complete canned interview that passes validation", async () => {
    const interviewer = createFakeInterviewer(cannedInterviewTurns());

    // Round 1's turn is refused once, for a tree-rule violation, before the
    // retry that succeeds — see `cannedInterviewTurns()`.
    const refused = await interviewer.proposeRound(aProposeRoundRequest());
    expect(refused.result.proposedDecisions[0]?.dependsOn).toContain(
      "fake-no-such-decision",
    );

    const round = await interviewer.proposeRound(aProposeRoundRequest());
    expect(round.result.proposedDecisions).toHaveLength(2);

    const done = await interviewer.proposeRound(aProposeRoundRequest());
    const superseded = await interviewer.findSuperseded(
      aFindSupersededRequest(),
    );
    const spec = await interviewer.synthesizeSpec(aSynthesizeSpecRequest());

    expect(done.result.done?.summary).toContain("Settled");
    expect(superseded.result.supersessions).toEqual([]);
    expect(spec.result.markdown).toContain("## Problem Statement");
  });
});

describe("the fake interviewer's specs", () => {
  it("pass the spec check, the consistency fixture and the canned turn alike", () => {
    const canned = cannedInterviewTurns().find(
      (turn) => turn.kind === "synthesize-spec",
    );

    expect(specRefusalReasons(consistencySpecMarkdown())).toEqual([]);
    expect(
      canned !== undefined &&
        "result" in canned &&
        "markdown" in canned.result &&
        specRefusalReasons(canned.result.markdown),
    ).toEqual([]);
  });

  it("the readiness-not-ready-grill scenario's spec passes the check with an override", () => {
    const turns = fakeScenarios["readiness-not-ready-grill"]!.turns;
    const spec = turns.find((turn) => turn.kind === "synthesize-spec");

    expect(turns[0]?.kind).toBe("assess-readiness");
    expect(
      spec !== undefined && "result" in spec && "markdown" in spec.result,
    ).toBe(true);
    const markdown = (spec as { result: { markdown: string } }).result.markdown;
    expect(specRefusalReasons(markdown, { readinessOverride: true })).toEqual(
      [],
    );
    expect(markdown).toContain(
      "- A single buildable thing, not a method for deciding one",
    );
  });

  it("serves scripted sharpening turns", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "sharpen-cards", result: aSharpenCardsResult() },
      { kind: "sharpen-rewrite", result: aSharpenRewriteResult() },
    ]);

    const cards = await interviewer.sharpenCards(aSharpenCardsRequest());
    const rewrite = await interviewer.sharpenRewrite(aSharpenRewriteRequest());

    expect(cards.result).toEqual(aSharpenCardsResult());
    expect(rewrite.result).toEqual(aSharpenRewriteResult());
    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "sharpen-cards",
      "sharpen-rewrite",
    ]);
  });

  it("the sharpening scenarios script their turns in order", () => {
    const kinds = (name: string) =>
      fakeScenarios[name]!.turns.map((turn) => turn.kind);

    expect(kinds("sharpening")).toEqual([
      "assess-readiness",
      "sharpen-cards",
      "sharpen-rewrite",
      "assess-readiness",
      "sharpen-cards",
      "sharpen-rewrite",
      "assess-readiness",
      "propose-round",
    ]);
    expect(kinds("sharpening-stop")).toEqual([
      "assess-readiness",
      "sharpen-cards",
    ]);

    const turns = fakeScenarios.sharpening!.turns;
    const resultAt = (index: number): unknown =>
      (turns[index] as { result: unknown }).result;
    const judgment = (index: number) => {
      const result = resultAt(index) as AssessReadinessResult;
      return { verdict: result.verdict, missing: result.missing };
    };
    const cardShapes = (index: number) =>
      (resultAt(index) as SharpenCardsResult).cards.map((card) => ({
        key: card.key,
        direction: card.direction,
        recommendedChoice: card.recommendedChoice,
        choices: card.choices.length,
      }));

    expect(judgment(0).verdict).toBe("not-ready");
    expect(judgment(3)).toEqual({
      verdict: "not-ready",
      missing: ["What a finished first version contains"],
    });
    expect(judgment(6).verdict).toBe("ready");
    expect(cardShapes(1)).toEqual([
      {
        key: "sharpen-what",
        direction: "what",
        recommendedChoice: 0,
        choices: 2,
      },
      {
        key: "sharpen-who",
        direction: "who",
        recommendedChoice: 0,
        choices: 2,
      },
      {
        key: "sharpen-outcome",
        direction: "outcome",
        recommendedChoice: 0,
        choices: 2,
      },
    ]);
    expect(cardShapes(4)).toEqual([
      {
        key: "sharpen-scope",
        direction: "constraint",
        recommendedChoice: 0,
        choices: 2,
      },
    ]);
    expect(
      (
        fakeScenarios["sharpening-stop"]!.turns[0] as {
          result: AssessReadinessResult;
        }
      ).result.verdict,
    ).toBe("not-ready");
    expect(fakeScenarios["sharpening-stop"]!.turns[1]).toEqual(turns[1]);

    const round = fakeScenarios.sharpening!.turns[7]!;
    expect(round.kind === "propose-round" && "result" in round).toBe(true);
    const decisions = (round as { result: ProposeRoundResult }).result
      .proposedDecisions;
    expect(decisions).toHaveLength(1);
    expect(decisions[0]!.dependsOn).toEqual(["sharpen-what"]);
    expect(decisions[0]!.ask).toBe(true);
  });

  it("the sharpening scenario's results pass the sharpening checks", () => {
    const turns = fakeScenarios.sharpening!.turns;
    const resultOf = (index: number): unknown => {
      const turn = turns[index]!;
      expect("result" in turn).toBe(true);
      return (turn as { result: unknown }).result;
    };
    const firstCards = resultOf(1) as SharpenCardsResult;
    const firstRewrite = resultOf(2) as SharpenRewriteResult;
    const secondCards = resultOf(4) as SharpenCardsResult;
    const secondRewrite = resultOf(5) as SharpenRewriteResult;
    const startingIdea = "Decide how to evaluate eight repos.";

    expect(
      reasonsToRefuseSharpenCards(firstCards, {
        usedKeys: [],
        firstRound: true,
      }),
    ).toEqual([]);
    expect(
      reasonsToRefuseSharpenCards(secondCards, {
        usedKeys: firstCards.cards.map((card) => card.key),
        firstRound: false,
      }),
    ).toEqual([]);
    expect(
      reasonsToRefuseSharpenRewrite(firstRewrite, {
        currentIdea: startingIdea,
        answers: [
          { key: "sharpen-what", kind: "accepted-recommendation" },
          { key: "sharpen-who", kind: "accepted-recommendation" },
          { key: "sharpen-outcome", kind: "unknown" },
        ],
      }),
    ).toEqual([]);
    expect(
      reasonsToRefuseSharpenRewrite(secondRewrite, {
        currentIdea: firstRewrite.idea,
        answers: [{ key: "sharpen-scope", kind: "accepted-recommendation" }],
      }),
    ).toEqual([]);
  });
});

describe("choosing the interviewer", () => {
  it("returns the fake the test scripted", () => {
    const interviewer = scriptInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);

    expect(getInterviewer()).toBe(interviewer);
  });

  it("serves the canned interview when configuration selects the fake", async () => {
    process.env[INTERVIEWER_ENV_VAR] = "fake";
    resetInterviewer();

    // Round 1's turn is refused once before the retry that succeeds — see
    // `cannedInterviewTurns()`.
    await getInterviewer().proposeRound(aProposeRoundRequest());
    const turn = await getInterviewer().proposeRound(aProposeRoundRequest());

    expect(turn.result.proposedDecisions).toHaveLength(2);
    // The same instance is reused, so the queue advances across calls.
    expect(getInterviewer()).toBe(getInterviewer());
  });
});

function recordingObserver() {
  const ended: ModelCallEnd[] = [];
  const events: string[] = [];
  const observer: ModelCallObserver = {
    callStarted: (call) => {
      events.push(`start ${call.call} ${call.conversation}`);
    },
    callEnded: (call) => {
      events.push(`end ${call.call} ${call.outcome.kind}`);
      ended.push(call);
    },
  };
  return { observer, ended, events };
}

const resumingRequest = aProposeRoundRequest({
  context: { ...aProposeRoundRequest().context, conversationId: "session-7" },
});

describe("scripting every outcome of a model call", () => {
  it("reports a clean success as one call with the raw output", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);
    const { observer, ended, events } = recordingObserver();

    await interviewer.proposeRound(aProposeRoundRequest(), observer);

    expect(events).toEqual(["start 1 new", "end 1 success"]);
    expect(ended[0].outcome).toEqual({
      kind: "success",
      rawOutput: JSON.stringify(aProposeRoundResult()),
    });
  });

  it("reports a resumed conversation as resumed", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);
    const { observer, events } = recordingObserver();

    await interviewer.proposeRound(resumingRequest, observer);

    expect(events).toEqual(["start 1 resumed", "end 1 success"]);
  });

  it("scripts schema-invalid output, with its raw output and a one-line reason", async () => {
    const interviewer = createFakeInterviewer([
      schemaInvalidTurn("propose-round", { proposedDecisions: "nope" }),
    ]);
    const { observer, ended } = recordingObserver();

    await expect(
      interviewer.proposeRound(aProposeRoundRequest(), observer),
    ).rejects.toMatchObject({ code: "malformed-output" });
    expect(ended[0].outcome).toMatchObject({
      kind: "schema-invalid",
      rawOutput: JSON.stringify({ proposedDecisions: "nope" }),
      reason: expect.stringContaining("Schema mismatch"),
    });
  });

  it("scripts a rate limit, distinct from an interviewer error", async () => {
    const interviewer = createFakeInterviewer([
      rateLimitedTurn("propose-round"),
    ]);
    const { observer, ended } = recordingObserver();

    await expect(
      interviewer.proposeRound(aProposeRoundRequest(), observer),
    ).rejects.toMatchObject({ code: "rate-limited" });
    expect(ended.map((call) => call.outcome.kind)).toEqual(["rate-limited"]);
  });

  it("reports any other scripted error as an error, carrying its code", async () => {
    const interviewer = createFakeInterviewer([
      {
        kind: "propose-round",
        error: new InterviewerError("not-logged-in", "Log in."),
      },
    ]);
    const { observer, ended } = recordingObserver();

    await interviewer
      .proposeRound(aProposeRoundRequest(), observer)
      .catch(() => undefined);

    expect(ended[0].outcome).toEqual({
      kind: "error",
      code: "not-logged-in",
      reason: "Log in.",
    });
  });

  it("scripts a resume fallback as a call of its own, before the turn it serves", async () => {
    const interviewer = createFakeInterviewer([
      withResumeFallback({
        kind: "propose-round",
        result: aProposeRoundResult(),
      }),
    ]);
    const { observer, ended, events } = recordingObserver();

    const turn = await interviewer.proposeRound(resumingRequest, observer);

    expect(events).toEqual([
      "start 1 resumed",
      "end 1 resume-fallback",
      "start 2 primed-after-resume",
      "end 2 success",
    ]);
    expect(ended[0].outcome.kind).toBe("resume-fallback");
    // The fallback is a fresh conversation, not the one that could not resume.
    expect(turn.conversationId).toBe("fake-conversation");
  });

  it("scripts a resume fallback followed by any other outcome", async () => {
    const interviewer = createFakeInterviewer([
      withResumeFallback(rateLimitedTurn("propose-round"), "Session is gone."),
    ]);
    const { observer, ended } = recordingObserver();

    await expect(
      interviewer.proposeRound(resumingRequest, observer),
    ).rejects.toMatchObject({ code: "rate-limited" });
    expect(ended.map((call) => call.outcome)).toEqual([
      { kind: "resume-fallback", reason: "Session is gone." },
      expect.objectContaining({ kind: "rate-limited" }),
    ]);
  });

  it("serves a resume fallback without an observer exactly like the turn itself", async () => {
    const interviewer = createFakeInterviewer([
      withResumeFallback({
        kind: "propose-round",
        result: aProposeRoundResult(),
      }),
    ]);

    await expect(
      interviewer.proposeRound(resumingRequest),
    ).resolves.toMatchObject({ result: aProposeRoundResult() });
  });

  it("refuses a resume fallback for a request that resumes nothing, as a fault in the test", async () => {
    const interviewer = createFakeInterviewer([
      withResumeFallback({
        kind: "propose-round",
        result: aProposeRoundResult(),
      }),
    ]);

    const error = await interviewer
      .proposeRound(aProposeRoundRequest())
      .catch((thrown: unknown) => thrown);

    expect(error).not.toBeInstanceOf(InterviewerError);
    expect((error as Error).message).toContain("no conversation to resume");
  });
});

describe("scripting proposals that break a tree rule", () => {
  /** A tree of one settled decision and one the user pushed back on. */
  const existing: KeyedTreeDecision[] = [
    {
      id: "id-shape",
      key: "shape",
      title: "What shape should this take?",
      body: "The first thing to settle.",
      dependsOn: [],
      answerKind: "own-answer",
      settledAt: "2026-01-01T00:00:00.000Z",
      reopenedAt: null,
    },
    {
      id: "id-storage",
      key: "storage",
      title: "Where does the data live?",
      body: "Storage follows from the shape.",
      dependsOn: ["id-shape"],
      answerKind: "pushed-back",
      settledAt: null,
      reopenedAt: null,
    },
  ];

  /** The reasons the app gives for refusing a proposal against that tree. */
  function refusals(result: ProposeRoundResult): string[] {
    const withPushBackAnswered =
      result.pushBackResponses.length > 0
        ? result
        : {
            ...result,
            pushBackResponses: [
              {
                decisionKey: "storage",
                response: "withdraw" as const,
                explanation: "Not needed.",
                replacementKey: null,
              },
            ],
          };
    return validateProposal(existing, withPushBackAnswered.proposedDecisions, {
      pushBackResponses: withPushBackAnswered.pushBackResponses,
      userDecisionPlacements: withPushBackAnswered.userDecisionPlacements,
      done: withPushBackAnswered.done != null,
    }).reasons;
  }

  it.each([
    [
      "off-frontier question",
      treeRuleViolation.offFrontier(),
      /not on the frontier/,
    ],
    [
      "unknown key",
      treeRuleViolation.unknownKey(),
      /neither an existing decision/,
    ],
    ["cycle", treeRuleViolation.cycle(), /dependency cycle/],
    [
      "unchanged re-ask",
      treeRuleViolation.unchangedReAsk({
        key: "storage",
        title: "Where does the data live?",
        body: "Storage follows from the shape.",
      }),
      /re-asks it unchanged/,
    ],
    [
      "duplicate title",
      treeRuleViolation.duplicateTitle("What shape should this take?"),
      /asks the same question/,
    ],
  ])("scripts an %s the app refuses", async (_rule, result, reason) => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result },
    ]);

    const turn = await interviewer.proposeRound(aProposeRoundRequest());

    expect(refusals(turn.result).join(" ")).toMatch(reason);
  });

  it("scripts refusals followed by a success, in sequence", async () => {
    const interviewer = createFakeInterviewer([
      { kind: "propose-round", result: treeRuleViolation.cycle() },
      { kind: "propose-round", result: treeRuleViolation.unknownKey() },
      { kind: "propose-round", result: aProposeRoundResult() },
    ]);
    const { observer, ended } = recordingObserver();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await interviewer.proposeRound(aProposeRoundRequest(), observer);
    }

    // Every one is a successful model call: refusing it is the app's call.
    expect(ended.map((call) => call.outcome.kind)).toEqual([
      "success",
      "success",
      "success",
    ]);
    expect(interviewer.remaining).toBe(0);
  });
});

describe("the fake's recommendations and their give-up lines", () => {
  it("every recommendation a scenario scripts carries a give-up line", () => {
    type Entry = {
      key?: string;
      decisionKey?: string;
      verdict?: string;
      recommendedChoice?: number | null;
      recommendedAnswer?: string | null;
      giveUp?: string | null;
    };
    const recommends = (entry: Entry) =>
      entry.recommendedChoice != null || Boolean(entry.recommendedAnswer);
    const hasLine = (entry: Entry) => (entry.giveUp ?? "").trim() !== "";

    const missing: string[] = [];
    for (const [name, scenario] of Object.entries(fakeScenarios)) {
      scenario.turns.forEach((turn, index) => {
        if (!("result" in turn)) return;
        if (turn.kind === "propose-round") {
          const result = turn.result as {
            proposedDecisions: Entry[];
            userDecisionPlacements: Entry[];
          };
          for (const entry of [
            ...result.proposedDecisions,
            ...result.userDecisionPlacements,
          ]) {
            if (recommends(entry) && !hasLine(entry))
              missing.push(`${name}[${index}] ${entry.key}`);
          }
        }
        if (turn.kind === "review-stale") {
          const result = turn.result as { reviews: Entry[] };
          for (const entry of result.reviews) {
            if (
              entry.verdict === "re-ask" &&
              recommends(entry) &&
              !hasLine(entry)
            ) {
              missing.push(`${name}[${index}] ${entry.decisionKey}`);
            }
          }
        }
      });
    }

    expect(missing).toEqual([]);
  });
});

describe("the fake's exploration turns", () => {
  it("serves scripted exploration turns", async () => {
    const scripted = explorationTurns().slice(1);
    const interviewer = createFakeInterviewer(scripted);

    const results: unknown[] = [];
    for (let reply = 0; reply < 8; reply += 1) {
      results.push(
        (await interviewer.exploreDecision(anExploreDecisionRequest())).result,
      );
    }
    results.push(
      (await interviewer.summarizeExploration(anExploreSummaryRequest()))
        .result,
    );

    expect(results).toEqual(
      scripted.map((turn) => (turn as { result: unknown }).result),
    );
    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      ...Array<string>(8).fill("explore-decision"),
      "explore-summary",
    ]);
  });

  it("the exploration scenario scripts its turns in order", () => {
    const turns = fakeScenarios.exploration!.turns;

    for (const scripted of [turns, explorationTurns()]) {
      expect(scripted.map((turn) => turn.kind)).toEqual([
        "propose-round",
        ...Array<string>(8).fill("explore-decision"),
        "explore-summary",
      ]);
    }
    // The registry's copy is built when `fake.ts` loads; the function builds a fresh one.
    for (const first of [turns[0], explorationTurns()[0]]) {
      const round = (first as { result: ProposeRoundResult }).result;
      expect(round.pushBackResponses).toEqual([]);
      expect(round.userDecisionPlacements).toEqual([]);
      expect(round.done).toBeNull();
      expect(round.proposedDecisions).toEqual([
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
      ]);
    }
  });

  /** What a scenario serves, in order: each result's text, or the kind of its error. */
  const served = (name: string) =>
    fakeScenarios[name]!.turns.slice(1).map((turn) => {
      if ("error" in turn) return [turn.kind, turn.error.code];
      const { result } = turn as { result: unknown };
      return [turn.kind, result];
    });

  it("the explore-panel scenarios open on storage and tone", () => {
    for (const name of [
      "explore-panel",
      "explore-panel-failures",
      "explore-results",
    ]) {
      const [round] = fakeScenarios[name]!.turns;
      const { proposedDecisions } = (round as { result: ProposeRoundResult })
        .result;
      const exploration = explorationTurns()[0] as {
        result: ProposeRoundResult;
      };
      expect(proposedDecisions).toEqual([
        ...exploration.result.proposedDecisions,
        expect.objectContaining({
          key: "tone",
          title: "How blunt?",
          choices: [],
          recommendedAnswer: "Blunt",
          giveUp: "Gives up: a gentle voice.",
          ownerCostly: null,
          closeCall: null,
          pureTaste: null,
          levelReason: null,
        }),
      ]);
    }
  });

  it("explore-panel serves an opening, a reply and a summary, slowly enough to reload", () => {
    expect(fakeScenarios["explore-panel"]!.delayMs).toBe(5_000);
    expect(served("explore-panel")).toEqual([
      ["explore-decision", explorationReplies.opening()],
      ["explore-decision", explorationReplies.plain()],
      ["explore-summary", explorationSummary()],
    ]);
  });

  it("explore-panel-failures fails the opening and the reply once, and the summary twice", () => {
    expect(fakeScenarios["explore-panel-failures"]!.delayMs).toBe(1_000);
    expect(served("explore-panel-failures")).toEqual([
      ["explore-decision", "rate-limited"],
      ["explore-decision", explorationReplies.opening()],
      ["explore-decision", "rate-limited"],
      ["explore-decision", explorationReplies.plain()],
      ["explore-summary", "rate-limited"],
      ["explore-summary", "rate-limited"],
    ]);
  });

  it("explore-results serves an opening, a reply that changes the card, a summary, a push-back suggestion and the summary again", () => {
    expect(fakeScenarios["explore-results"]?.delayMs).toBe(1_000);
    expect(served("explore-results")).toEqual([
      ["explore-decision", explorationReplies.opening()],
      [
        "explore-decision",
        {
          ...explorationReplies.revisedRecommendation(),
          addedChoice: {
            label: "A JSON file",
            rationale: "Simplest; no queries.",
          },
          revisedJudgments: {
            ownerCostly: true,
            closeCall: true,
            pureTaste: false,
            levelReason: "Costly for the owner and a close call.",
          },
          preparedAnswer: { choice: 1, text: "Postgres" },
          offeredDecision: {
            title: "Who backs up the data?",
            body: "A nightly copy, or none.",
          },
        },
      ],
      ["explore-summary", explorationSummary()],
      ["explore-decision", explorationReplies.pushBackSuggestion()],
      ["explore-summary", explorationSummary()],
    ]);
  });

  const PARTS = [
    "addedChoice",
    "revisedRecommendation",
    "revisedJudgments",
    "preparedAnswer",
    "pushBackSuggestion",
    "offeredDecision",
  ] as const;

  it.each([
    [
      "opening",
      null,
      "SQLite file: no server to run, but one writer at a time. Postgres: many writers, but a server to run. One owner writes at a time, so the file is enough.",
      null,
    ],
    [
      "plain",
      null,
      "A second writer would only come with a second owner.",
      null,
    ],
    [
      "addedChoice",
      "addedChoice",
      "There is a third option worth weighing.",
      { label: "A JSON file", rationale: "Simplest; no queries." },
    ],
    [
      "revisedRecommendation",
      "revisedRecommendation",
      "With the sync job writing too, Postgres is the better pick.",
      {
        recommendedChoice: 1,
        recommendedAnswer: "Two writers at once rule out the file.",
        giveUp: "Gives up: a server-free setup.",
        changeReason: "The owner said a sync job writes alongside them.",
      },
    ],
    [
      "revisedJudgments",
      "revisedJudgments",
      "Losing data would cost the owner their users' trust.",
      {
        ownerCostly: true,
        closeCall: true,
        pureTaste: false,
        levelReason: "Costly for the owner and a close call.",
      },
    ],
    [
      "preparedAnswer",
      "preparedAnswer",
      "That settles it, if you agree.",
      { choice: 1, text: "Postgres" },
    ],
    [
      "pushBackSuggestion",
      "pushBackSuggestion",
      "This may be the wrong question.",
      { reason: "Storage is decided by the hosting card." },
    ],
    [
      "offeredDecision",
      "offeredDecision",
      "Backups are a question of their own.",
      { title: "Who backs up the data?", body: "" },
    ],
  ] as const)(
    "the scripted %s reply sets only its own part, with its scripted contents",
    (name, part, text, contents) => {
      const reply = explorationReplies[name]();

      expect(reply.text).toBe(text);
      for (const other of PARTS) {
        if (other !== part) expect(reply[other]).toBeNull();
      }
      if (part !== null) expect(reply[part]).toEqual(contents);
    },
  );

  it("the scripted revised recommendation names Postgres, with a give-up line", () => {
    const revised =
      explorationReplies.revisedRecommendation().revisedRecommendation!;
    const choices = explorationTurns()[0]!;

    expect(revised.recommendedChoice).toBe(1);
    expect(
      (choices as { result: ProposeRoundResult }).result.proposedDecisions[0]!
        .choices[1]!.label,
    ).toBe("Postgres");
    expect(revised.giveUp?.trim()).toBeTruthy();
  });

  it("the scripted summary has one entry per choice, the added one last, and a change", () => {
    expect(explorationSummary()).toEqual({
      choices: [
        {
          label: "SQLite file",
          pros: "No server to run.",
          cons: "One writer at a time.",
        },
        { label: "Postgres", pros: "Many writers.", cons: "A server to run." },
        { label: "A JSON file", pros: "Simplest.", cons: "No queries." },
      ],
      recommendationChange:
        "A sync job writes alongside the owner, so Postgres replaced the file.",
    });
  });

  it.each([
    [
      "explore-decision",
      () =>
        createFakeInterviewer([
          withResumeFallback({
            kind: "explore-decision",
            result: explorationReplies.opening(),
          }),
        ]).exploreDecision(
          anExploreDecisionRequest({
            context: { ...aContext(), conversationId: "session-7" },
          }),
        ),
    ],
    [
      "explore-summary",
      () =>
        createFakeInterviewer([
          withResumeFallback({
            kind: "explore-summary",
            result: explorationSummary(),
          }),
        ]).summarizeExploration(
          anExploreSummaryRequest({
            context: { ...aContext(), conversationId: "session-7" },
          }),
        ),
    ],
  ] as const)(
    "never resumes a conversation for an exploration (%s)",
    async (_kind, run) => {
      const error = await run().catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(InterviewerError);
      expect((error as Error).message).toContain("no conversation to resume");
    },
  );
});

describe("the attention-levels scenario", () => {
  it("the attention-levels scenario derives one card per level and one with none", () => {
    const turns = fakeScenarios["attention-levels"]!.turns;
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    if (turn.kind !== "propose-round" || !("result" in turn)) {
      throw new Error("expected one scripted propose-round result");
    }
    const levels = (turn.result as ProposeRoundResult).proposedDecisions.map(
      ({ adrWorthy, ownerCostly, closeCall, pureTaste }) =>
        deriveAttentionLevel({ adrWorthy, ownerCostly, closeCall, pureTaste }),
    );
    expect(levels).toEqual([
      "confirm",
      null,
      "your-taste",
      "quick-look",
      "think-it-through",
    ]);
  });
});
