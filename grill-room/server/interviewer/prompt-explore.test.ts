import { describe, expect, it } from "vitest";

import type { ExplorationRecord } from "../exploration-record.js";
import { explorationReplies, explorationSummary } from "./fake-exploration.js";
import { loadGrillingSkill } from "./instructions.js";
import {
  buildPrompt,
  EXPLORE_DECISION_OPENING_LINE,
  EXPLORE_SUMMARY_OPENING_LINE,
} from "./prompt.js";
import { jsonSchemaFor, resultSchemas } from "./schemas.js";
import {
  aCheckConsistencyRequest,
  aContext,
  anExploredDecision,
  anExploreDecisionRequest,
  anExploreSummaryRequest,
  aProposeRoundRequest,
} from "./test-fixtures.js";
import type {
  ExplorationMessage,
  ExploredDecision,
  RecommendationBefore,
} from "./types.js";

/**
 * The two exploration prompts, rendered through `buildPrompt`. Every
 * sentence below is copied from the ticket, never imported from the prompt,
 * so a change to either side shows here.
 */

const flat = (s: string) => s.replace(/\s+/g, " ");

const O1 =
  "Open with a comparison: give the pros and cons of every choice, the recommended one included.";
const O2 =
  "This decision has no choices: name two or three realistic answers, your recommendation among them, and give the pros and cons of each.";
const H =
  "Be as honest about the weaknesses of the recommended answer as about those of the others.";
const R1 = "Reply to the owner's last message.";
const C1 = "Stay on this decision's question.";
const C2 =
  "Anything about another decision, a settled decision or ground the tree does not cover yet goes in `offeredDecision`, as a decision the owner can add to the tree; do not resolve it here.";
const C3 =
  "Never treat anything said in this conversation as the owner's answer: only the owner's answer on the card settles the decision.";
const C4 =
  "When the conversation reaches a conclusion the owner could answer with, offer it in `preparedAnswer` for the owner to confirm on the card: `choice` indexes the choices as they stand after `addedChoice` is appended, or is null for an answer in the owner's own words, and `text` is the answer as it would be recorded.";
const C5 =
  "When the conversation shows that the question itself is wrong, say so and set `pushBackSuggestion` with the reason; the owner pushes back on the card.";
const C6 =
  "`addedChoice` is one new option with its own `rationale`, appended after the existing choices. Its `label` differs from every existing one. You cannot remove, reword or reorder an existing choice.";
const C7 =
  "Set `revisedRecommendation` only when the conversation changed your recommendation. Its `recommendedChoice` indexes the choices as they stand after `addedChoice` is appended, or is null when the recommendation is none of them; `recommendedAnswer` is the new reasoning, and `changeReason` says why it changed.";
const C8 =
  "A revised recommendation names in `giveUp` what it gives up against the best alternative, or, when it beats every alternative on every count, says plainly that it gives up nothing; a revised recommendation with no `giveUp` is refused and asked again.";
const C9 =
  "Set `revisedJudgments` only when the conversation showed that the stakes, the closeness or the taste differ from the judgments above. It carries all three: `ownerCostly` is true when a wrong pick would cost the owner money, users or trust; `closeCall` is true when reasonable people could pick differently among the choices; `pureTaste` is true when the question is a matter of preference you cannot judge: naming, wording, look. Its `levelReason` is one new line saying whether stakes or closeness drove the level. Do not report a level; the app derives it.";
const C9n =
  "This decision has not been judged yet: set `revisedJudgments` as soon as the conversation gives you grounds to judge it.";
const C10 =
  "`text` is always your message to the owner; every other part you do not use is null.";
const S1 =
  "Summarise the whole conversation for the decision's card and the final record. Report only what the conversation established.";
const S2 =
  "`choices` has one entry per choice, in the card's order, with its `label` exactly as the card shows it, its `pros` and its `cons`; when a choice has no real con, say so rather than leaving it empty.";
const S2b =
  "This decision has no choices: `choices` has one entry for each of the two or three answers the conversation weighed, your recommendation among them, each with its `pros` and its `cons`.";
const S3 =
  "The recommendation changed during this exploration: `recommendationChange` says why, in one or two sentences.";
const S3b =
  "The recommendation did not change: `recommendationChange` is null.";

const C1_TO_C10 = [C1, C2, C3, C4, C5, C6, C7, C8, C9, C10];

const withChoices = anExploredDecision();
const noChoices = anExploredDecision({ choices: [], recommendedChoice: null });
const before: RecommendationBefore = {
  recommendedChoice: 1,
  recommendedAnswer: "Postgres scales.",
  giveUp: null,
};

const P3_MESSAGES: ExplorationMessage[] = [
  {
    author: "interviewer",
    text: "SQLite is simpler; Postgres takes many writers.",
  },
  { author: "owner", text: "Why not Postgres?" },
];
const P4_MESSAGES: ExplorationMessage[] = [
  { author: "interviewer", text: "Zebra crossings first." },
  { author: "owner", text: "Apples cost less." },
  { author: "interviewer", text: "Mangoes, then." },
  { author: "owner", text: "Kiwis last." },
];
const P4_CONVERSATION =
  "## The conversation so far\n\n### You\n\nZebra crossings first.\n\n### The owner\n\nApples cost less.\n\n### You\n\nMangoes, then.\n\n### The owner\n\nKiwis last.\n";

const P5_LINES = [
  "  gives up: Gives up: concurrent writers.",
  "  judgments: costly to reverse no; costly for the owner no; close call yes; pure taste no",
  "  level reason: Close, but cheap to change later.",
];
const P7_LINE =
  "  recommendation before this exploration: Postgres — Postgres scales. (gave up: (not stated))";
const BEFORE_LINE_START = "  recommendation before this exploration:";

function explore(
  decision: ExploredDecision,
  messages: ExplorationMessage[] = [],
  extra: Partial<Parameters<typeof anExploreDecisionRequest>[0]> = {},
): string {
  return buildPrompt(
    anExploreDecisionRequest({
      context: aContext({ decisions: [decision] }),
      decision,
      messages,
      ...extra,
    }),
  );
}

function summary(
  decision: ExploredDecision,
  extra: Partial<Parameters<typeof anExploreSummaryRequest>[0]> = {},
): string {
  return buildPrompt(
    anExploreSummaryRequest({
      context: aContext({ decisions: [decision] }),
      decision,
      ...extra,
    }),
  );
}

function expectSentences(
  prompt: string,
  present: string[],
  absent: string[] = [],
) {
  for (const sentence of present)
    expect(flat(prompt)).toContain(flat(sentence));
  for (const sentence of absent)
    expect(flat(prompt)).not.toContain(flat(sentence));
}

function expectInOrder(prompt: string, sentences: string[]) {
  const positions = sentences.map((sentence) =>
    flat(prompt).indexOf(flat(sentence)),
  );
  for (const position of positions) expect(position).toBeGreaterThanOrEqual(0);
  for (let i = 1; i < positions.length; i++) {
    expect(positions[i]).toBeGreaterThan(positions[i - 1]!);
  }
}

/** The prompt from the task heading to its end, when no retry follows. */
function taskToEnd(prompt: string): string {
  return prompt.slice(prompt.indexOf("## Your task:"));
}

/** The task section as the prompt renders it: the heading, a blank line, one bullet per sentence. */
function taskSection(heading: string, sentences: string[]): string {
  return [
    `## Your task: ${heading}`,
    "",
    ...sentences.map((sentence) => `- ${sentence}`),
  ].join("\n");
}

function beforeLine(prompt: string): string | undefined {
  return prompt.split("\n").find((line) => line.startsWith(BEFORE_LINE_START));
}

const P1 = () => explore(withChoices);
const P3 = () => explore(withChoices, P3_MESSAGES);
const P8 = (decision: ExploredDecision = withChoices) =>
  explore(decision, [], { rejectionReason: "Choice 5 does not exist." });
const P8s = (decision: ExploredDecision = withChoices) =>
  summary(decision, { rejectionReason: "Choice 5 does not exist." });
const P9 = () => summary(withChoices, { messages: P4_MESSAGES });

describe("the explore prompts", () => {
  it("opens with the ticket's exact lines", () => {
    expect(EXPLORE_DECISION_OPENING_LINE).toBe(
      "You are exploring one decision of a grilling interview with its owner inside the Grill Room app, before they answer it. The design tree comes first, then the decision being explored, then the conversation so far, then your task.",
    );
    expect(EXPLORE_SUMMARY_OPENING_LINE).toBe(
      "You are summarising, inside the Grill Room app, an exploration of one decision of a grilling interview. The design tree comes first, then the decision, then the whole conversation, then your task.",
    );
  });

  it("P1: an opening with choices compares them, after the tree and the decision", () => {
    const prompt = P1();
    expect(prompt.startsWith(`${EXPLORE_DECISION_OPENING_LINE}\n`)).toBe(true);
    expect(
      prompt.startsWith(
        `${EXPLORE_DECISION_OPENING_LINE}\n\n## The session\n\n`,
      ),
    ).toBe(true);
    expectSentences(prompt, [O1, H, ...C1_TO_C10], [O2, R1, S1]);
    expect(prompt).toContain(
      "  answer: none yet\n\n## The decision being explored\n\n- [storage] (frontier",
    );
    expect(prompt).not.toContain("## The conversation so far");
    expect(prompt.endsWith(C10)).toBe(true);
    expect(taskToEnd(prompt)).toBe(
      taskSection("open the exploration", [O1, H, ...C1_TO_C10]),
    );
  });

  it("P1a: the decision shows once in the tree and once in its own section", () => {
    const prompt = P1();
    const line =
      "- [storage] (frontier, added by interviewer) Where does the data live?";
    expect(prompt.split(line).length - 1).toBe(2);
    expect(prompt).not.toContain("this is the first round");
  });

  it("P2: an opening with no choices names answers to compare", () => {
    expectSentences(explore(noChoices), [O2, H, ...C1_TO_C10], [O1]);
  });

  it("P2b: the no-choices branch follows the choices, not the recommended index", () => {
    expectSentences(
      explore({ ...withChoices, recommendedChoice: null }),
      [O1],
      [O2],
    );
  });

  it("P3: a reply carries the reply rules and none of the opening ones", () => {
    expectSentences(P3(), [R1, ...C1_TO_C10], [O1, O2, H, S1]);
    expect(taskToEnd(P3())).toBe(
      taskSection("reply to the owner", [R1, ...C1_TO_C10]),
    );
  });

  it("P3a: a reply on a decision with no choices does not ask for an opening", () => {
    expectSentences(explore(noChoices, P3_MESSAGES), [R1], [O1, O2, H]);
  });

  it("P4: the conversation keeps its order and its authors", () => {
    expect(explore(withChoices, P4_MESSAGES)).toContain(P4_CONVERSATION);
  });

  it("P4b: a message keeps its inner blank lines but not its trailing ones", () => {
    const prompt = explore(withChoices, [
      { author: "interviewer", text: "Zebra crossings first." },
      { author: "owner", text: "Line one.\n\n\nLine two.\n" },
    ]);
    expect(prompt).toContain(
      "### The owner\n\nLine one.\n\n\nLine two.\n\n## Your task: reply to the owner",
    );
    expect(prompt).not.toContain("Line two.\n\n\n");
  });

  it("P4c: a message line starting with # is embedded as is", () => {
    const prompt = explore(withChoices, [
      { author: "interviewer", text: "Zebra crossings first." },
      { author: "owner", text: "# Not a heading\nbody" },
    ]);
    expect(prompt).toContain("### The owner\n\n# Not a heading\nbody\n");
  });

  it("P5: the decision section adds the give-up line, the judgments and the level reason", () => {
    const prompt = P1();
    for (const line of P5_LINES) expect(prompt).toContain(line);
    expect(prompt).not.toContain("recommendation before this exploration");
  });

  it("P5a: a judged decision is not told it is unjudged", () => {
    expectSentences(P1(), [], [C9n]);
  });

  it("P5b: one blank line before the opening's task heading", () => {
    expect(P1()).toContain(
      "  level reason: Close, but cheap to change later.\n\n## Your task: open the exploration",
    );
  });

  it("P5c: one blank line before and after the conversation heading", () => {
    expect(explore(withChoices, P4_MESSAGES)).toContain(
      "  level reason: Close, but cheap to change later.\n\n## The conversation so far\n\n### You\n\nZebra crossings first.\n\n### The owner\n\nApples cost less.\n\n### You\n\nMangoes, then.\n\n### The owner\n\nKiwis last.\n\n## Your task: reply to the owner",
    );
  });

  it("P6: null judgments read as not judged, never as no", () => {
    const prompt = explore({
      ...withChoices,
      giveUp: null,
      ownerCostly: null,
      closeCall: null,
      pureTaste: null,
      levelReason: null,
    });
    expect(prompt).toContain("  gives up: (not stated)");
    expect(prompt).toContain(
      "  judgments: costly to reverse no; costly for the owner not judged; close call not judged; pure taste not judged",
    );
    expect(prompt).toContain("  level reason: (none)");
  });

  it("P6b: an unjudged decision is told to judge", () => {
    const prompt = explore({
      ...withChoices,
      giveUp: null,
      ownerCostly: null,
      closeCall: null,
      pureTaste: null,
      levelReason: null,
    });
    expectSentences(prompt, [C9n]);
  });

  it("P6d: an empty text reads as not stated", () => {
    const prompt = explore({
      ...withChoices,
      giveUp: "",
      levelReason: "",
      previousRecommendation: { ...before, giveUp: "" },
    });
    expect(prompt).toContain("  gives up: (not stated)");
    expect(prompt).toContain("  level reason: (none)");
    expect(prompt).toContain("(gave up: (not stated))");
    expect(prompt).not.toContain("  gives up: \n");
    expect(prompt).not.toContain("  level reason: \n");
    expect(prompt).not.toContain("(gave up: )");
  });

  it.each(["ownerCostly", "closeCall", "pureTaste"] as const)(
    "P6c: one null judgment (%s) is enough to be told to judge",
    (judgment) => {
      const decision: ExploredDecision = {
        ...withChoices,
        ownerCostly: false,
        closeCall: false,
        pureTaste: false,
        [judgment]: null,
      };
      expectSentences(explore(decision), [C9n]);
    },
  );

  it.each([
    [
      "adrWorthy",
      "costly to reverse yes; costly for the owner no; close call no; pure taste no",
    ],
    [
      "ownerCostly",
      "costly to reverse no; costly for the owner yes; close call no; pure taste no",
    ],
    [
      "closeCall",
      "costly to reverse no; costly for the owner no; close call yes; pure taste no",
    ],
    [
      "pureTaste",
      "costly to reverse no; costly for the owner no; close call no; pure taste yes",
    ],
  ] as const)(
    "P6a: %s true shows yes in its own place only",
    (judgment, rest) => {
      const decision: ExploredDecision = {
        ...withChoices,
        adrWorthy: false,
        ownerCostly: false,
        closeCall: false,
        pureTaste: false,
        [judgment]: true,
      };
      expect(explore(decision)).toContain(`  judgments: ${rest}`);
    },
  );

  it("P7: the earlier recommendation is shown with its label", () => {
    expect(
      explore({ ...withChoices, previousRecommendation: before }),
    ).toContain(P7_LINE);
  });

  it("P7d: an earlier recommendation of the first choice is shown with its label", () => {
    expect(
      explore({
        ...withChoices,
        previousRecommendation: { ...before, recommendedChoice: 0 },
      }),
    ).toContain(
      "  recommendation before this exploration: SQLite file — Postgres scales. (gave up: (not stated))",
    );
  });

  it("P7a: the earlier give-up line is shown as it was", () => {
    expect(
      explore({
        ...withChoices,
        previousRecommendation: {
          ...before,
          giveUp: "Gives up: one writer at a time.",
        },
      }),
    ).toContain(
      "  recommendation before this exploration: Postgres — Postgres scales. (gave up: Gives up: one writer at a time.)",
    );
  });

  it("P7b: an earlier recommendation of none of the choices has no label", () => {
    const prompt = explore({
      ...withChoices,
      previousRecommendation: { ...before, recommendedChoice: null },
    });
    expect(prompt).toContain(
      "  recommendation before this exploration: Postgres scales. (gave up: (not stated))",
    );
    expect(beforeLine(prompt)).not.toContain(" — ");
  });

  it("P7c: an out-of-range earlier index has no label", () => {
    const prompt = explore({
      ...withChoices,
      previousRecommendation: { ...before, recommendedChoice: 5 },
    });
    expect(prompt).toContain(
      "  recommendation before this exploration: Postgres scales. (gave up: (not stated))",
    );
    expect(prompt).not.toContain("undefined");
    expect(beforeLine(prompt)).not.toContain(" — ");
  });

  it("P8: a retried reply carries the rejection", () => {
    const prompt = P8();
    expect(prompt).toContain("## Your previous answer was rejected");
    expect(prompt).toContain("Choice 5 does not exist.");
  });

  it("P8a: a retried reply carries the refused reply", () => {
    const prompt = explore(withChoices, [], {
      rejectionReason: "Choice 5 does not exist.",
      previousResult: explorationReplies.addedChoice(),
    });
    expect(prompt).toContain(
      "Your previous answer, exactly as the app received it:",
    );
    expect(prompt).toContain(
      JSON.stringify(explorationReplies.addedChoice(), null, 2),
    );
  });

  it("P5s: the summary's decision section has the same extra lines", () => {
    const prompt = summary(withChoices);
    for (const line of P5_LINES) expect(prompt).toContain(line);
  });

  it("P7s: the summary shows the earlier recommendation", () => {
    expect(
      summary({ ...withChoices, previousRecommendation: before }),
    ).toContain(P7_LINE);
  });

  it("P8s: a retried summary carries the rejection", () => {
    const prompt = P8s();
    expect(prompt).toContain("## Your previous answer was rejected");
    expect(prompt).toContain("Choice 5 does not exist.");
  });

  it("P8as: a retried summary carries the refused summary", () => {
    const prompt = summary(withChoices, {
      rejectionReason: "Choice 5 does not exist.",
      previousResult: explorationSummary(),
    });
    expect(prompt).toContain(
      "Your previous answer, exactly as the app received it:",
    );
    expect(prompt).toContain(JSON.stringify(explorationSummary(), null, 2));
  });

  it("P8b: the task's last line is followed directly by the retry section", () => {
    const retry =
      /null\.\n\n## Your previous answer was rejected\n\nChoice 5 does not exist\./;
    expect(P8()).toMatch(retry);
    expect(P8s()).toMatch(retry);
  });

  it("P8c: no prompt has three line breaks in a row", () => {
    for (const prompt of [P1(), P3(), P8(), P8s(), P9()]) {
      expect(prompt).not.toContain("\n\n\n");
    }
  });

  it("P8d: C10 ends the task, after C9n", () => {
    const prompt = P8({ ...withChoices, ownerCostly: null });
    expect(prompt).toMatch(
      /is null\.\n\n## Your previous answer was rejected\n/,
    );
    expect(flat(prompt).indexOf(flat(C9n))).toBeGreaterThanOrEqual(0);
    expect(flat(prompt).indexOf(flat(C9n))).toBeLessThan(
      flat(prompt).indexOf(flat(C10)),
    );
  });

  it("P8e: S3 ends the summary's task", () => {
    expect(P8s({ ...withChoices, previousRecommendation: before })).toMatch(
      /in one or two sentences\.\n\n## Your previous answer was rejected\n/,
    );
  });

  it("P9: the summary of an unchanged recommendation", () => {
    const prompt = P9();
    expect(prompt.startsWith(`${EXPLORE_SUMMARY_OPENING_LINE}\n`)).toBe(true);
    expect(
      prompt.startsWith(
        `${EXPLORE_SUMMARY_OPENING_LINE}\n\n## The session\n\n`,
      ),
    ).toBe(true);
    expectSentences(prompt, [S1, S2, S3b], [S2b, S3, C1, C9]);
    expect(prompt).toContain(P4_CONVERSATION);
    expect(prompt).toContain(
      "  answer: none yet\n\n## The decision being explored\n\n- [storage] (frontier",
    );
    expect(prompt.endsWith(S3b)).toBe(true);
    expect(taskToEnd(prompt)).toBe(
      taskSection("summarise the exploration", [S1, S2, S3b]),
    );
  });

  it("P9a: the summary of a changed recommendation", () => {
    expectSentences(
      summary({ ...withChoices, previousRecommendation: before }),
      [S2, S3],
      [S2b, S3b],
    );
  });

  it("P10: the summary of a decision with no choices", () => {
    const prompt = summary({ ...noChoices, previousRecommendation: before });
    expectSentences(prompt, [S1, S2b, S3], [S2, S3b]);
    expect(prompt).toContain(
      "  recommendation before this exploration: Postgres scales. (gave up: (not stated))",
    );
  });

  it("P10a: no choices and no change", () => {
    expectSentences(summary(noChoices), [S2b, S3b], [S2, S3]);
  });

  it("P10b: the summary's no-choices branch follows the choices, not the recommended index", () => {
    expectSentences(
      summary({ ...withChoices, recommendedChoice: null }),
      [S2],
      [S2b],
    );
  });

  it("P10c: one blank line after the task heading", () => {
    expect(P1()).toMatch(
      /## Your task: open the exploration\n\n(- )?Open with a comparison/,
    );
    expect(P9()).toMatch(
      /## Your task: summarise the exploration\n\n(- )?Summarise the whole conversation/,
    );
  });

  it("P10d: the task sentences come in the ticket's order", () => {
    expectInOrder(P1(), [O1, H, C1, C2, C3, C4, C5, C6, C7, C8, C9, C10]);
    expectInOrder(P3(), [R1, C1, C2, C3, C4, C5, C6, C7, C8, C9, C10]);
    expectInOrder(P9(), [S1, S2, S3b]);
    expectInOrder(summary({ ...noChoices, previousRecommendation: before }), [
      S1,
      S2b,
      S3,
    ]);
  });

  it("P11: a summary with no messages says so", () => {
    expect(summary(withChoices, { messages: [] })).toContain(
      "## The conversation so far\n\n(no messages)\n\n## Your task: summarise the exploration",
    );
  });

  it("P12: neither prompt carries the grilling skill", () => {
    for (const prompt of [P1(), P3(), P9()]) {
      expect(prompt).not.toContain(loadGrillingSkill().trimEnd());
    }
  });

  it("P13: neither prompt carries the depth or the technical level", () => {
    const context = aContext({
      decisions: [withChoices],
      depth: "proof-of-concept",
      technicalLevel: "not-technical",
    });
    const prompts = [
      buildPrompt(anExploreDecisionRequest({ context })),
      buildPrompt(anExploreSummaryRequest({ context, messages: P4_MESSAGES })),
    ];
    for (const prompt of prompts) {
      expect(prompt).not.toContain("## How deep to grill");
      expect(prompt).not.toContain("## The owner's technical level");
    }
  });

  it("P14: neither prompt carries the answering mode", () => {
    for (const prompt of [P1(), P9()]) {
      expect(prompt).not.toContain("Answering mode:");
      expect(prompt).toContain(
        "## The session\n\nTitle: Grill Room\n\nThe idea being grilled, in the user's words:",
      );
    }
  });

  it("P15: the other kinds keep their answering mode line", () => {
    expect(buildPrompt(aProposeRoundRequest())).toContain(
      "Answering mode: whole round — ask the entire frontier at once",
    );
    expect(
      buildPrompt(
        aProposeRoundRequest({
          context: aContext({ answeringMode: "one-at-a-time" }),
        }),
      ),
    ).toContain(
      "Answering mode: one question at a time — propose at most one decision with `ask` true",
    );
    expect(buildPrompt(aCheckConsistencyRequest())).toContain(
      "Answering mode: whole round — ask the entire frontier at once",
    );
  });
});

/** Every key of every `properties` object, at any depth of a JSON Schema. */
function propertyNames(
  schema: unknown,
  names = new Set<string>(),
): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) propertyNames(item, names);
  } else if (schema && typeof schema === "object") {
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && value && typeof value === "object") {
        for (const name of Object.keys(value)) names.add(name);
      }
      propertyNames(value, names);
    }
  }
  return names;
}

function backticked(sentence: string): string[] {
  return [...sentence.matchAll(/`([A-Za-z]+)`/g)].map((match) => match[1]!);
}

describe("the explore seam", () => {
  it("every reply shape the explore prompts describe parses", () => {
    const decide = resultSchemas["explore-decision"];
    const summarise = resultSchemas["explore-summary"];

    const scripted = Object.values(explorationReplies).map((reply) => reply());
    const unscripted = [
      // X8: every part at once.
      {
        ...explorationReplies.opening(),
        addedChoice: {
          label: "A JSON file",
          rationale: "Simplest; no queries.",
        },
        revisedRecommendation: {
          recommendedChoice: 2,
          recommendedAnswer: "The JSON file is enough here.",
          giveUp: "Gives up: ad hoc queries.",
          changeReason: "The owner needs no queries.",
        },
        revisedJudgments: {
          ownerCostly: true,
          closeCall: true,
          pureTaste: false,
          levelReason: "Costly for the owner and a close call.",
        },
        preparedAnswer: { choice: 1, text: "Postgres" },
        pushBackSuggestion: {
          reason: "Storage is decided by the hosting card.",
        },
        offeredDecision: { title: "Who backs up the data?", body: "" },
      },
      // A recommendation of none of the choices, giving up nothing.
      {
        ...explorationReplies.opening(),
        revisedRecommendation: {
          recommendedChoice: null,
          recommendedAnswer: "Keep the sessions in memory.",
          giveUp:
            "Gives up nothing: it beats every alternative on every count.",
          changeReason: "Nothing needs to survive a restart.",
        },
      },
      // X13: no give-up line stated.
      {
        ...explorationReplies.opening(),
        revisedRecommendation: {
          recommendedChoice: 2,
          recommendedAnswer: "The JSON file is enough here.",
          giveUp: null,
          changeReason: "The owner needs no queries.",
        },
      },
      // An answer in the owner's own words.
      {
        ...explorationReplies.opening(),
        preparedAnswer: {
          choice: null,
          text: "A file now, Postgres if a second writer appears.",
        },
      },
    ];
    for (const reply of [...scripted, ...unscripted]) {
      const parsed = decide.safeParse(reply);
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(reply);
    }

    const x19 = {
      choices: [
        { label: "SQLite file", pros: "No server.", cons: "One writer." },
        { label: "Postgres", pros: "Many writers.", cons: "A server to run." },
        { label: "A JSON file", pros: "Simplest.", cons: "No queries." },
      ],
      recommendationChange: "The owner needs no queries, so the JSON file won.",
    };
    for (const result of [explorationSummary(), x19]) {
      const parsed = summarise.safeParse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.data).toEqual(result);
    }

    const decideNames = [...propertyNames(jsonSchemaFor("explore-decision"))];
    for (const sentence of [C2, C4, C5, C6, C7, C8, C9, C9n, C10]) {
      for (const name of backticked(sentence))
        expect(decideNames).toContain(name);
    }
    const summaryNames = [...propertyNames(jsonSchemaFor("explore-summary"))];
    for (const sentence of [S2, S2b, S3, S3b]) {
      for (const name of backticked(sentence))
        expect(summaryNames).toContain(name);
    }
  });
});

describe("a decision's exploration record in the tree", () => {
  const record = {
    weighed: [
      {
        label: "SQLite file",
        pros: "No server to run.",
        cons: "One writer at a time.",
      },
    ],
    recommendationChange: null,
  };
  const WEIGHED_LINES = [
    "  explored before it was answered:",
    "    - SQLite file; for: No server to run.; against: One writer at a time.",
  ];
  const CHANGE_LINE =
    "  recommendation changed while exploring: A sync job writes too.";

  /** The decision's whole block in the tree, answered, with what follows its answer line. */
  function block(
    exploration: ExplorationRecord,
    previousAnswers: ExploredDecision["previousAnswers"] = [],
  ): string {
    const decision = anExploredDecision({
      state: "settled",
      answer: { kind: "own-answer", text: "A file" },
      previousAnswers,
      exploration,
    });
    const prompt = buildPrompt(
      aProposeRoundRequest({
        context: aContext({ decisions: [decision] }),
      }),
    );
    const start = prompt.indexOf("- [storage] (");
    return prompt.slice(start, prompt.indexOf("\n\n", start));
  }

  function expected(...lines: string[]): string {
    return [
      "- [storage] (settled, added by interviewer) Where does the data live?",
      "  question: The app stores one owner's sessions.",
      "  choices:",
      "    0. SQLite file (you recommended this one) — No server to run; one writer at a time.",
      "    1. Postgres — Many writers; a server to run.",
      "  your recommendation was: One owner writes at a time, so a file is enough.",
      "  depends on: nothing",
      "  answer (own-answer): A file",
      ...lines,
    ].join("\n");
  }

  it("P1: a weighed record prints the first block only", () => {
    expect(block(record)).toBe(expected(...WEIGHED_LINES));
  });

  it("P2: a change alone prints the second line only", () => {
    expect(
      block({
        weighed: [],
        recommendationChange: { reason: "A sync job writes too." },
      }),
    ).toBe(expected(CHANGE_LINE));
  });

  it("P3: a change with no reason reads yes", () => {
    expect(block({ weighed: [], recommendationChange: { reason: null } })).toBe(
      expected("  recommendation changed while exploring: yes"),
    );
  });

  it("P4: line breaks and runs of spaces in any part stay on one line", () => {
    const broken = (name: string) => `  ${name}\n  broken    up  `;
    expect(
      block({
        weighed: [{ label: broken("L"), pros: broken("P"), cons: broken("C") }],
        recommendationChange: { reason: broken("R") },
      }),
    ).toBe(
      expected(
        "  explored before it was answered:",
        "    - L broken up; for: P broken up; against: C broken up",
        "  recommendation changed while exploring: R broken up",
      ),
    );
  });

  it("P6: the record comes before the previous answers", () => {
    expect(
      block(
        {
          ...record,
          recommendationChange: { reason: "A sync job writes too." },
        },
        [{ kind: "own-answer", text: "Postgres" }],
      ),
    ).toBe(
      expected(
        ...WEIGHED_LINES,
        CHANGE_LINE,
        "  previously (own-answer): Postgres",
      ),
    );
  });
});
