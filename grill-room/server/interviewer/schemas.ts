import { z } from "zod";

import {
  MAX_HANDOFF_SCOUT_BUILDS_ON,
  MAX_HANDOFF_SCOUT_TICKETS,
  MAX_TICKETS_IN_FLIGHT,
  MIN_TICKETS_IN_FLIGHT,
  TICKET_KINDS,
} from "../../shared/session-constants.js";

/**
 * Re-exported so every server import of these two caps keeps working from
 * this module; they are defined in `shared/` because
 * `ground-briefs-control.tsx` needs them without pulling zod and this whole
 * schemas module into the output page's browser bundle.
 */
export { MAX_HANDOFF_SCOUT_BUILDS_ON, MAX_HANDOFF_SCOUT_TICKETS };

/**
 * The output schemas of the request kinds. Each one is both the contract
 * the model is constrained by (converted to JSON Schema for the command line)
 * and the validator every result is checked against before it leaves the port.
 * The handoff scout's is the exception: its contract is stricter than its
 * validator, because the app re-checks the extra rules as refusals it can
 * retry (see `handoffScoutContractSchema`).
 *
 * Objects are strict and every property is required; absence is spelled as
 * `null` or an empty array. That keeps the generated JSON Schema in the shape
 * structured output is happiest with, and leaves no "field quietly missing"
 * case for callers to handle.
 */

const decisionKey = z.string().min(1);

/**
 * The shape the model is constrained to: a path, a colon, and a line number or
 * a line range. Kept to plain regex syntax so the structured-output pattern
 * stays portable; the refinements below add what the pattern cannot say.
 */
export const CITATION_PATTERN = /^[^:\n]+:[1-9][0-9]*(-[1-9][0-9]*)?$/;

/**
 * Whether a path is relative to the repository root and cannot step outside
 * it: not absolute, not home-relative, no drive letter, no `..` segment, and
 * no surrounding whitespace.
 */
export function staysInsideRepo(path: string): boolean {
  return (
    path.trim() === path &&
    !path.startsWith("/") &&
    !path.startsWith("~") &&
    !/^[A-Za-z]:[\\/]/.test(path) &&
    !path.split(/[\\/]/).includes("..")
  );
}

/**
 * A repo-relative path with a line number or line range: `path:line` or
 * `path:start-end`. The path may not be absolute or step outside the repo, and
 * a range must not run backwards. Whether the file and lines exist at the
 * commit read is the app's check, not the schema's.
 *
 * One leading `/` is removed before the checks, so `/src/a.ts:1` is read as
 * `src/a.ts:1` rather than refusing the whole report, and the parsed value is
 * the repaired one. Typing the input as a string keeps a number or null out of
 * a scripted result at compile time, and with `io: "output"` only the piped-to
 * schema shows, so the command line's JSON Schema stays the plain pattern.
 */
export const citation = z
  .string()
  .transform((value) => (value.startsWith("/") ? value.slice(1) : value))
  .pipe(
    z
      .string()
      .regex(CITATION_PATTERN, "A citation is `path:line` or `path:start-end`.")
      .refine(
        (value) => staysInsideRepo(value.slice(0, value.lastIndexOf(":"))),
        "A citation's path is relative to the repository root and stays inside it.",
      )
      .refine((value) => {
        const [start, end] = value
          .slice(value.lastIndexOf(":") + 1)
          .split("-")
          .map(Number);
        return end === undefined || start <= end;
      }, "A citation's line range runs from its first line to its last."),
  );

/**
 * One option on offer, and the case for it. The rationale is what makes the
 * alternatives judgeable: without it the user reads a sentence of reasoning for
 * the recommendation and a bare label for everything else, and the only
 * defensible move left is to accept.
 */
export const offeredChoice = z.strictObject({
  /** The short label the chip reads. */
  label: z.string().min(1),
  /** One or two sentences: what this option buys, and what it costs. */
  rationale: z.string(),
});

/** Index into a decision's `choices`, or null when the recommendation is none of them. */
const recommendedChoice = z.number().int().nonnegative().nullable();

/** A decision the interviewer proposes adding to the tree. */
const proposedDecision = z.strictObject({
  /** Stable key, unique within the session. The app links decisions by it. */
  key: decisionKey,
  title: z.string().min(1),
  body: z.string(),
  /** Offered choices, or empty when the question is open. */
  choices: z.array(offeredChoice),
  /**
   * Which of `choices` the recommendation picks, as an index, or null when the
   * question is open-ended or the recommendation is none of them. The app marks
   * the chip from this, and records a click on it as accepting the
   * recommendation rather than as the user's own answer.
   */
  recommendedChoice,
  /** The recommendation's reasoning. It explains the pick; it does not restate it. */
  recommendedAnswer: z.string(),
  /** Keys of the decisions this one hangs off. */
  dependsOn: z.array(decisionKey),
  /** True to ask it in this round, false to add it to the tree as blocked. */
  ask: z.boolean(),
  /** True for an architecturally significant decision that is costly to reverse: the export suggests an ADR for it. */
  adrWorthy: z.boolean().default(false),
  /** One to three sentences: what the decision commits the system to, and what it rules out or makes harder. Null when adrWorthy is false. */
  consequences: z.string().nullable().default(null),
  /** What the recommended choice gives up against the best alternative, or that it gives up nothing. */
  giveUp: z.string().nullable().default(null),
  /** True when a wrong pick would cost the owner money, users or trust, judged apart from `adrWorthy`. */
  ownerCostly: z.boolean().nullable().default(null),
  /** True when reasonable people could pick differently among the choices. */
  closeCall: z.boolean().nullable().default(null),
  /** True when the question is a matter of preference the interviewer cannot judge: naming, wording, look. */
  pureTaste: z.boolean().nullable().default(null),
  /** One line saying whether stakes or closeness drove the level the app derives. */
  levelReason: z.string().nullable().default(null),
});

/** One offered choice, as every layer of the app passes it around. */
export type OfferedChoice = z.infer<typeof offeredChoice>;

export const proposeRoundResultSchema = z.strictObject({
  proposedDecisions: z.array(proposedDecision),
  /** One entry per decision the user pushed back on, in the same round. */
  pushBackResponses: z.array(
    z.strictObject({
      decisionKey,
      response: z.enum(["withdraw", "replace", "restructure"]),
      explanation: z.string(),
      /** Key of the proposed decision that replaces it, when there is one. */
      replacementKey: decisionKey.nullable(),
    }),
  ),
  /** Where each decision the user added belongs in the tree. */
  userDecisionPlacements: z.array(proposedDecision),
  /** Set only when the interviewer believes the interview is finished. */
  done: z.strictObject({ summary: z.string().min(1) }).nullable(),
});

export const reviewStaleResultSchema = z.strictObject({
  reviews: z.array(
    z.strictObject({
      decisionKey,
      /** `reconfirm` keeps the old answer; `re-ask` returns it to the tree. */
      verdict: z.enum(["reconfirm", "re-ask"]),
      reason: z.string(),
      /** The updated question, set only when the verdict is `re-ask`. */
      title: z.string().nullable(),
      body: z.string().nullable(),
      choices: z.array(offeredChoice),
      recommendedChoice,
      recommendedAnswer: z.string().nullable(),
      /** What the recommended choice gives up against the best alternative, or that it gives up nothing. */
      giveUp: z.string().nullable().default(null),
      /** True when a wrong pick would cost the owner money, users or trust, judged apart from `adrWorthy`. */
      ownerCostly: z.boolean().nullable().default(null),
      /** True when reasonable people could pick differently among the choices. */
      closeCall: z.boolean().nullable().default(null),
      /** True when the question is a matter of preference the interviewer cannot judge: naming, wording, look. */
      pureTaste: z.boolean().nullable().default(null),
      /** One line saying whether stakes or closeness drove the level the app derives. */
      levelReason: z.string().nullable().default(null),
    }),
  ),
});

/**
 * Loose ends a later settled decision turns out to have answered, settled
 * decisions a later one replaced, own answers that defer rather than decide,
 * and own answers that hold more than the decision.
 *
 * Any list may be absent from a recorded result, and reads as empty. At
 * most one entry per loose end or replaced decision, and only when genuine:
 * the result is a set of proposals the user accepts or rejects one by one, so
 * an over-eager entry costs the user the same work it was meant to save.
 */
export const findSupersededResultSchema = z.strictObject({
  supersessions: z
    .array(
      z.strictObject({
        /** The loose end, by key. One of the keys the request listed. */
        looseEndKey: decisionKey,
        /** The settled decision that answers it. Must already be settled. */
        answeredByKey: decisionKey,
        /** The answer to record on the loose end, in the loose end's own terms. */
        answer: z.string().min(1),
        /** Which settled decision answers it, and why that answer covers it. */
        reason: z.string(),
      }),
    )
    .default([]),
  /**
   * Settled decisions a decision that settled later changed, narrowed or
   * reversed. Proposals too: the earlier decision keeps its answer until the
   * user accepts, and even then only gains a link to what replaced it.
   */
  replacements: z
    .array(
      z.strictObject({
        /** The earlier decision, by key. One of the keys the request listed. */
        replacedKey: decisionKey,
        /** The decision that settled later and replaced it. */
        byKey: decisionKey,
        /** What the later decision changes. */
        reason: z.string().min(1),
      }),
    )
    .default([]),
  /**
   * The user's own answers that do not decide their question but postpone it
   * until something else is known. Proposals as well: the answer stays
   * settled until the user accepts, which turns it into a deferred loose end.
   */
  deferrals: z
    .array(
      z.strictObject({
        /** The decision, by key. One of the deferrable keys the request listed. */
        key: decisionKey,
        /** What the answer waits on. */
        reason: z.string().min(1),
      }),
    )
    .default([]),
  /**
   * The user's own answers that hold more than the decision: an instruction
   * or question to the AI, a note to self, an obvious typo. Proposals too: the
   * answer stays as written until the user accepts the clean statement.
   */
  restatements: z
    .array(
      z.strictObject({
        /** The decision, by key. One of the restatable keys the request listed. */
        key: decisionKey,
        /** The decision in the owner's words, typos fixed, nothing added. */
        statement: z.string().trim().min(1),
        /** The text removed, verbatim, or "" when only typos were fixed. */
        operatorNotes: z.string(),
        /** What was removed or fixed. */
        reason: z.string().min(1),
      }),
    )
    .default([]),
});

export const synthesizeSpecResultSchema = z.strictObject({
  /** The whole spec as markdown, following the to-spec template. */
  markdown: z.string().min(1),
});

export const breakIntoTicketsResultSchema = z.strictObject({
  tickets: z.array(
    z.strictObject({
      number: z.number().int().positive(),
      slug: z.string().min(1),
      title: z.string().min(1),
      body: z.string(),
      /** Numbers of the tickets that must land first. */
      blockedBy: z.array(z.number().int().positive()),
      /**
       * `gate` for a prerequisite outside the code, which has no builder.
       * Defaults so a result that predates gates still parses.
       */
      kind: z.enum(TICKET_KINDS).default("build"),
      /** What a gate waits for, in one line; null for a build ticket. */
      waitsFor: z.string().nullable().default(null),
      /** Numbers of the spec's user stories this ticket builds. */
      implements: z.array(z.number().int().positive()).default([]),
      /** Keys of the settled decisions this ticket builds, as the decision list shows them. */
      implementsDecisions: z.array(decisionKey).default([]),
      /**
       * What this ticket reads, each item with its source: a ticket number
       * that produces it, "repo" for something the repository has today, or
       * null when nothing provides it.
       */
      consumes: z
        .array(
          z.strictObject({
            item: z.string().min(1),
            from: z.union([
              z.number().int().positive(),
              z.literal("repo"),
              z.null(),
            ]),
          }),
        )
        .default([]),
      /** What this ticket creates or writes that another ticket may consume. */
      produces: z.array(z.string().min(1)).default([]),
    }),
  ),
});

/**
 * One item of a readiness judgment's evidence: a fact drawn from the idea's
 * own words, or from the session's scout report. A repo item carries the
 * citation it was read at; an idea item carries none.
 */
export const assessReadinessEvidenceItem = z.strictObject({
  text: z.string().min(1),
  source: z.enum(["idea", "repo"]),
  citation: citation.nullable(),
});

export type AssessReadinessEvidenceItem = z.infer<
  typeof assessReadinessEvidenceItem
>;

/**
 * Whether an idea is ready to be grilled, judged before the first round.
 *
 * The verdict rule is stated to the model and checked by the app: ready needs
 * at least one evidence item, an objective that is not process, and at most
 * {@link MAX_READY_UNKNOWNS} unknowns. The app derives nothing else from it.
 */
export const assessReadinessResultSchema = z.strictObject({
  /** Concrete facts the idea or the scout report states, sourced and cited. */
  evidence: z.array(assessReadinessEvidenceItem),
  /** The single buildable thing the idea is after, or null when it names none. */
  objective: z.string().min(1).nullable(),
  /** True when the objective is a process: evaluate, decide how, compare, define a method. */
  objectiveIsProcess: z.boolean(),
  /** What exists once the objective is done, or null when the idea does not say. */
  expectedOutcome: z.string().min(1).nullable(),
  /** The open questions the idea raises that the interview would have to settle. */
  unknowns: z.array(z.string().min(1)),
  verdict: z.enum(["ready", "not-ready"]),
  /** What the idea needs before it is worth grilling. Empty when nothing is missing. */
  missing: z.array(z.string().min(1)),
});

/** A ready verdict tolerates at most this many unknowns. */
export const MAX_READY_UNKNOWNS = 5;

/** The unknowns a `ready` verdict may carry at a proof of concept. */
export const MAX_READY_UNKNOWNS_PROOF_OF_CONCEPT = 8;

/** A sharpening round asks at most this many direction cards. */
export const MAX_SHARPENING_CARDS = 4;

/** A sharpened idea, trimmed, is at most this many characters. */
export const MAX_SHARPENED_IDEA_LENGTH = 2000;

/** What a direction card steers: the thing to build, who it is for, what exists when done, or a limit. */
export const SHARPENING_DIRECTIONS = [
  "what",
  "who",
  "outcome",
  "constraint",
] as const;

export type SharpeningDirection = (typeof SHARPENING_DIRECTIONS)[number];

/** The directions the first sharpening round must each ask at least one card for, in the order they are named. */
export const FIRST_ROUND_SHARPENING_DIRECTIONS: readonly SharpeningDirection[] =
  ["what", "who", "outcome"];

/** One direction card of a sharpening round: a question whose answer steers the rewrite. */
const sharpeningCard = z.strictObject({
  key: decisionKey,
  direction: z.enum(SHARPENING_DIRECTIONS),
  title: z.string().min(1),
  body: z.string(),
  choices: z.array(offeredChoice),
  recommendedChoice,
  recommendedAnswer: z.string(),
});

/** A sharpening round's direction cards. */
export const sharpenCardsResultSchema = z.strictObject({
  cards: z.array(sharpeningCard).min(1).max(MAX_SHARPENING_CARDS),
});

/** The idea rewritten from a sharpening round's answers, and how it uses each settling answer. */
export const sharpenRewriteResultSchema = z.strictObject({
  idea: z.string().min(1),
  uses: z.array(
    z.strictObject({ cardKey: decisionKey, how: z.string().min(1) }),
  ),
  note: z.string(),
});

/** A scout report lists at most this many current-state items. */
export const MAX_SCOUT_CURRENT_STATE = 25;

/** A scout report proposes at most this many repo decisions. */
export const MAX_SCOUT_PROPOSED_DECISIONS = 15;

/**
 * What a scout found reading a project for one idea. Every item cites where it
 * lives. `previousDecisions` is empty on a first run and holds one entry per
 * decision of the previous report on a re-run; the app checks that coverage,
 * the uniqueness of keys, and every citation against the repo.
 */
export const scoutProjectResultSchema = z.strictObject({
  /** What already exists relative to the idea. */
  currentState: z
    .array(
      z.strictObject({
        status: z.enum(["built", "partial", "gap"]),
        summary: z.string().min(1),
        citations: z.array(citation).min(1),
      }),
    )
    .max(MAX_SCOUT_CURRENT_STATE),
  /** Choices the project has already made that bear on the idea. */
  proposedDecisions: z
    .array(
      z.strictObject({
        /** Stable across re-runs for the same decision. */
        key: decisionKey,
        title: z.string().min(1),
        /** The decision, stated as the project holds it. */
        statement: z.string().min(1),
        /** Written down (ADR, agent instructions, rules) or read from code or configuration. */
        source: z.enum(["recorded", "inferred"]),
        citation,
        /** One line: why it matters for this idea. */
        reason: z.string().min(1),
      }),
    )
    .max(MAX_SCOUT_PROPOSED_DECISIONS),
  /** On a re-run, how each decision of the previous report fared. */
  previousDecisions: z.array(
    z.strictObject({
      key: decisionKey,
      change: z.enum(["unchanged", "changed", "removed"]),
      /** The decision as the repo now holds it, when it changed; otherwise null. */
      statement: z.string().min(1).nullable(),
    }),
  ),
});

/** A grounded ticket creates or edits at most this many files. */
export const MAX_HANDOFF_SCOUT_FILES_TO_CHANGE = 20;

/** A grounded ticket declares a reach for at most this many symbols. */
export const MAX_HANDOFF_SCOUT_REACH = 3;

/** A grounded ticket reports at most this many applicable rules. */
export const MAX_HANDOFF_SCOUT_RULES = 20;

/** One rule reports at most this many required files. */
export const MAX_HANDOFF_SCOUT_RULE_FILES = 20;

/** A grounded ticket builds on at most this many existing files. */
export const MAX_HANDOFF_SCOUT_BUILDS_ON_FILES = 20;

/** A grounded ticket carries at most this many cited facts. */
export const MAX_HANDOFF_SCOUT_FACTS = 15;

/*
 * The handoff scout's result has two schemas.
 *
 * The contract (`handoffScoutContractSchema`) is what the model is
 * constrained by: citations carry their pattern, and each `buildsOn` entry is
 * one of its three forms. `z.toJSONSchema` keeps both; it drops every
 * `.refine`, so the contract has none.
 *
 * The validator (`handoffScoutResultSchema`) checks only the shape. Every rule
 * beyond the shape lives in the app's rejection check
 * (`reasonsToRefuseHandoffGrounding` in `server/brief-grounding.ts`), which
 * sends a result that breaks one back to the scout with the reason. A rule
 * enforced here would end the turn as `malformed-output`, with no retry.
 */

const handoffText = z.string().min(1);

const buildsOnCommon = {
  /** The number of the blocking ticket. */
  blocker: z.number().int().positive(),
  /** What this ticket needs from it: a file, a symbol, a table. */
  provides: handoffText,
  /** The command or test that proves the dependency before work starts. */
  check: handoffText,
};

/**
 * What a ticket needs from one of the tickets it waits on, in one of three
 * forms: where it already lives in the code (`citation`), the path the
 * blocker will create (`createdPath`), or the `symbol` the blocker adds to a
 * file it edits (`editedPath`). The app checks that exactly one form is set.
 *
 * `editedPath` and `symbol` default to null so a grounding stored before the
 * edit form existed still reads.
 */
const handoffBuildsOn = z.strictObject({
  ...buildsOnCommon,
  citation: handoffText.nullable(),
  createdPath: handoffText.nullable(),
  editedPath: handoffText.nullable().default(null),
  /** What the blocker adds to `editedPath`: a function, a route, a table, a field. */
  symbol: handoffText.nullable().default(null),
});

/** The three `buildsOn` forms, as the model is constrained to them. */
const handoffBuildsOnForms = z.union([
  z.strictObject({
    ...buildsOnCommon,
    citation: z.string().regex(CITATION_PATTERN),
    createdPath: z.null(),
    editedPath: z.null(),
    symbol: z.null(),
  }),
  z.strictObject({
    ...buildsOnCommon,
    citation: z.null(),
    createdPath: handoffText,
    editedPath: z.null(),
    symbol: z.null(),
  }),
  z.strictObject({
    ...buildsOnCommon,
    citation: z.null(),
    createdPath: z.null(),
    editedPath: handoffText,
    symbol: handoffText,
  }),
]);

/** One ticket's grounding, as a handoff scout reports it. */
function groundedTicket<
  Citation extends z.ZodType,
  BuildsOn extends z.ZodType,
  Reach extends z.ZodType,
  Rules extends z.ZodType,
  TwoLens extends z.ZodType,
>(
  citation: Citation,
  buildsOn: BuildsOn,
  reach: Reach,
  rules: Rules,
  twoLensReview: TwoLens,
) {
  return z.strictObject({
    /** The ticket's number, as the request listed it. */
    number: z.number().int().positive(),
    /**
     * The files the ticket may create or edit, each relative to the
     * repository root. Empty for a ticket that changes no files, such as a
     * spike run against a real project.
     */
    filesToChange: z
      .array(
        z.strictObject({
          path: handoffText,
          change: z.enum(["create", "edit"]),
        }),
      )
      .max(MAX_HANDOFF_SCOUT_FILES_TO_CHANGE),
    /**
     * Symbols the ticket renames, removes or reshapes: every tracked file
     * `git grep` finds for one is the ticket's to edit. The app fills in
     * `files`, the count it measured; the model never sets it.
     */
    reach,
    /** The repository rules that apply to this ticket, each with the files it requires. */
    rules,
    /** The rule line that gives this ticket two review lenses, or null. */
    twoLensReview,
    /** The existing code the ticket builds on, cited. */
    buildsOnFiles: z.array(citation).max(MAX_HANDOFF_SCOUT_BUILDS_ON_FILES),
    /** Verified facts about the code the ticket touches, each cited. */
    facts: z
      .array(z.strictObject({ statement: handoffText, citation }))
      .max(MAX_HANDOFF_SCOUT_FACTS),
    /** One entry per ticket this one waits on; empty when it waits on none. */
    buildsOn: z.array(buildsOn).max(MAX_HANDOFF_SCOUT_BUILDS_ON),
    /**
     * The test to add or extend, and the command that proves the ticket. The
     * test is one of the ticket's own files to change, unless it has none.
     * `testPath` is null when the spec rules out tests for the ticket's kind
     * of change: `command` alone proves it, a build or a grep over the
     * ticket's own files. It is also null for the ticket that sets up the
     * test runner in a project with none: its test command proves it. A
     * grounding stored before this always has a string.
     */
    provedBy: z.strictObject({
      testPath: handoffText.nullable(),
      command: handoffText,
    }),
  });
}

const handoffReachContract = z
  .array(z.strictObject({ symbol: handoffText }))
  .max(MAX_HANDOFF_SCOUT_REACH);

const handoffReachResult = z
  .array(
    z.strictObject({
      symbol: handoffText,
      files: z.number().int().nonnegative().optional(),
    }),
  )
  .max(MAX_HANDOFF_SCOUT_REACH)
  .default([]);

const handoffRuleContract = z
  .array(
    z.strictObject({
      citation: z.string().regex(CITATION_PATTERN),
      statement: handoffText,
      requiredFiles: z.array(handoffText).max(MAX_HANDOFF_SCOUT_RULE_FILES),
    }),
  )
  .max(MAX_HANDOFF_SCOUT_RULES);

const handoffRuleResult = z
  .array(
    z.strictObject({
      citation: handoffText,
      statement: handoffText,
      requiredFiles: z.array(handoffText).max(MAX_HANDOFF_SCOUT_RULE_FILES),
    }),
  )
  .max(MAX_HANDOFF_SCOUT_RULES)
  .default([]);

const handoffTwoLensContract = z
  .strictObject({ citation: z.string().regex(CITATION_PATTERN) })
  .nullable();

const handoffTwoLensResult = z
  .strictObject({ citation: handoffText })
  .nullable()
  .default(null);

function proposalShapes<Citation extends z.ZodType>(citation: Citation) {
  return {
    maxTicketsInFlight: z.strictObject({
      value: z
        .number()
        .int()
        .min(MIN_TICKETS_IN_FLIGHT)
        .max(MAX_TICKETS_IN_FLIGHT),
      citation,
    }),
    pruneCommand: z.strictObject({ command: handoffText, citation }),
    reviewRule: z.strictObject({ citation }),
    preflight: z.strictObject({ citation }),
  };
}

const contractProposalShapes = proposalShapes(
  z.string().regex(CITATION_PATTERN),
);

const delegationProposalsContract = z.strictObject({
  maxTicketsInFlight: contractProposalShapes.maxTicketsInFlight.nullable(),
  pruneCommand: contractProposalShapes.pruneCommand.nullable(),
  reviewRule: contractProposalShapes.reviewRule.nullable(),
  preflight: contractProposalShapes.preflight.nullable(),
});

const NO_PROPOSALS = {
  maxTicketsInFlight: null,
  pruneCommand: null,
  reviewRule: null,
  preflight: null,
};

const resultProposalShapes = proposalShapes(handoffText);

const delegationProposalsResult = z
  .strictObject({
    maxTicketsInFlight: resultProposalShapes.maxTicketsInFlight
      .nullable()
      .default(null),
    pruneCommand: resultProposalShapes.pruneCommand.nullable().default(null),
    reviewRule: resultProposalShapes.reviewRule.nullable().default(null),
    preflight: resultProposalShapes.preflight.nullable().default(null),
  })
  .default(NO_PROPOSALS);

/**
 * What a handoff scout found reading a project for every ticket of one
 * handoff, one entry per ticket by number: the validator. It bounds the lists
 * and checks the shapes; the app checks everything else, including that every
 * ticket appears exactly once, that each dependency names a real blocker in
 * exactly one form, that the proving test is one of the ticket's own files,
 * and every citation and path against the repository.
 */
export const handoffScoutResultSchema = z.strictObject({
  tickets: z
    .array(
      groundedTicket(
        handoffText,
        handoffBuildsOn,
        handoffReachResult,
        handoffRuleResult,
        handoffTwoLensResult,
      ),
    )
    .max(MAX_HANDOFF_SCOUT_TICKETS),
  delegationProposals: delegationProposalsResult,
  /** Set by the server on every stored grounding; the model never sends it. */
  rulesRead: z.boolean().optional(),
});

/** The handoff scout's result as the model is constrained to it: the contract. */
export const handoffScoutContractSchema = z.strictObject({
  tickets: z
    .array(
      groundedTicket(
        z.string().regex(CITATION_PATTERN),
        handoffBuildsOnForms,
        handoffReachContract,
        handoffRuleContract,
        handoffTwoLensContract,
      ),
    )
    .max(MAX_HANDOFF_SCOUT_TICKETS),
  delegationProposals: delegationProposalsContract,
});

/**
 * The six kinds of statement a consistency check reports: each leaves a
 * builder something to decide alone.
 */
export const CONSISTENCY_KINDS = [
  "unquantified-threshold",
  "one-case-rule",
  "spec-ticket-contradiction",
  "open-choice",
  "undefaulted-value",
  "unnamed-target",
] as const;

export type ConsistencyKind = (typeof CONSISTENCY_KINDS)[number];

/** A consistency check reports at most this many findings. */
export const MAX_CONSISTENCY_FINDINGS = 20;

/** Where a finding's words are: a spec section by its heading, or a ticket by its number. */
const consistencyPlace = z.strictObject({
  artefact: z.enum(["spec", "ticket"]),
  /** The spec section's heading as written after "## "; null for a ticket. */
  section: z.string().min(1).nullable(),
  /** The ticket's number; null for the spec. */
  ticket: z.number().int().positive().nullable(),
  /** The words, copied exactly from that place. */
  quote: z.string().min(1),
});

/**
 * What a consistency check found in a spec and its tickets: the statements a
 * builder would have to decide alone, each with one question for the owner.
 * The schema checks only the shape. Every other rule (the quote is where the
 * finding says, the kind's fields agree, the question is a question) lives in
 * `consistencyReasons` in `server/consistency.ts`, so a breach is sent back
 * with a reason rather than ending the turn as `malformed-output`.
 */
export const checkConsistencyResultSchema = z.strictObject({
  findings: z
    .array(
      z.strictObject({
        kind: z.enum(CONSISTENCY_KINDS),
        at: consistencyPlace,
        /** The other side of a spec-ticket-contradiction; null for every other kind. */
        against: consistencyPlace.nullable(),
        /** One question for the owner, ending with "?". */
        question: z.string().min(1),
        /** The settled decision the text came from, or null. */
        decisionKey: decisionKey.nullable(),
      }),
    )
    .max(MAX_CONSISTENCY_FINDINGS),
});

/** A recommendation an exploration revised. */
const revisedRecommendation = z.strictObject({
  /** Index into the choices as they stand after this reply's `addedChoice` is appended, or null when the recommendation is none of them. */
  recommendedChoice,
  /** The new reasoning. */
  recommendedAnswer: z.string().min(1),
  /** What the new recommendation gives up against the best alternative, or that it gives up nothing; null when the interviewer states neither. */
  giveUp: z.string().nullable(),
  /** Why the recommendation changed. */
  changeReason: z.string().min(1),
});

/** The three judgments and the line behind the level, restated together. */
const revisedJudgments = z.strictObject({
  ownerCostly: z.boolean(),
  closeCall: z.boolean(),
  pureTaste: z.boolean(),
  levelReason: z.string().min(1),
});

/**
 * One interviewer message of an exploration, and what it offers to change.
 * No part removes, rewords or reorders a choice. Whether an index is in range
 * needs the decision's choices, so the server checks it, not this schema.
 */
export const exploreDecisionResultSchema = z.strictObject({
  /** The interviewer's message to the owner. */
  text: z.string().min(1),
  addedChoice: offeredChoice.nullable(),
  revisedRecommendation: revisedRecommendation.nullable(),
  revisedJudgments: revisedJudgments.nullable(),
  /** `choice` indexes the choices as they stand after this reply's `addedChoice` is appended, or is null for an answer in the owner's own words. */
  preparedAnswer: z
    .strictObject({ choice: recommendedChoice, text: z.string().min(1) })
    .nullable(),
  pushBackSuggestion: z.strictObject({ reason: z.string().min(1) }).nullable(),
  offeredDecision: z
    .strictObject({ title: z.string().min(1), body: z.string() })
    .nullable(),
});

/** What an exploration established, for the decision's card and the final record. */
export const exploreSummaryResultSchema = z.strictObject({
  choices: z
    .array(
      z.strictObject({
        label: z.string().min(1),
        pros: z.string().min(1),
        cons: z.string().min(1),
      }),
    )
    .min(1),
  /** Why the recommendation changed during the exploration; null when it did not. */
  recommendationChange: z.string().min(1).nullable(),
});

export const resultSchemas = {
  "propose-round": proposeRoundResultSchema,
  "review-stale": reviewStaleResultSchema,
  "find-superseded": findSupersededResultSchema,
  "synthesize-spec": synthesizeSpecResultSchema,
  "break-into-tickets": breakIntoTicketsResultSchema,
  "assess-readiness": assessReadinessResultSchema,
  "scout-project": scoutProjectResultSchema,
  "handoff-scout": handoffScoutResultSchema,
  "check-consistency": checkConsistencyResultSchema,
  "sharpen-cards": sharpenCardsResultSchema,
  "sharpen-rewrite": sharpenRewriteResultSchema,
  "explore-decision": exploreDecisionResultSchema,
  "explore-summary": exploreSummaryResultSchema,
} as const;

export type RequestKind = keyof typeof resultSchemas;

export type ResultFor<Kind extends RequestKind> = z.infer<
  (typeof resultSchemas)[Kind]
>;

/** What a result may look like before parsing: a field with a default may be left out. */
export type ResultInputFor<Kind extends RequestKind> = z.input<
  (typeof resultSchemas)[Kind]
>;

export type ProposeRoundResult = ResultFor<"propose-round">;
export type ReviewStaleResult = ResultFor<"review-stale">;
export type FindSupersededResult = ResultFor<"find-superseded">;
export type SynthesizeSpecResult = ResultFor<"synthesize-spec">;
export type BreakIntoTicketsResult = ResultFor<"break-into-tickets">;
export type AssessReadinessResult = ResultFor<"assess-readiness">;
export type ScoutProjectResult = ResultFor<"scout-project">;
export type HandoffScoutResult = ResultFor<"handoff-scout">;
export type CheckConsistencyResult = ResultFor<"check-consistency">;
export type SharpenCardsResult = ResultFor<"sharpen-cards">;
export type SharpenRewriteResult = ResultFor<"sharpen-rewrite">;
export type ExploreDecisionResult = ResultFor<"explore-decision">;
export type ExploreSummaryResult = ResultFor<"explore-summary">;
export type ConsistencyFinding = CheckConsistencyResult["findings"][number];
export type ConsistencyPlace = ConsistencyFinding["at"];

/**
 * The schemas the model is constrained by, where they are stricter than the
 * validator: their extra rules are re-checked by the app as refusals.
 */
const contractSchemas: Partial<Record<RequestKind, z.ZodType>> = {
  "handoff-scout": handoffScoutContractSchema,
};

/** The JSON Schema handed to the command line's `--json-schema` flag. */
export function jsonSchemaFor(kind: RequestKind): Record<string, unknown> {
  return z.toJSONSchema(contractSchemas[kind] ?? resultSchemas[kind], {
    target: "draft-7",
    io: "output",
  }) as Record<string, unknown>;
}
