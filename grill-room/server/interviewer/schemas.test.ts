import { describe, expect, it } from "vitest";

import {
  breakIntoTicketsResultSchema,
  CITATION_PATTERN,
  citation,
  handoffScoutContractSchema,
  handoffScoutResultSchema,
  type HandoffScoutResult,
  jsonSchemaFor,
  MAX_HANDOFF_SCOUT_BUILDS_ON,
  MAX_HANDOFF_SCOUT_BUILDS_ON_FILES,
  MAX_HANDOFF_SCOUT_FACTS,
  MAX_HANDOFF_SCOUT_FILES_TO_CHANGE,
  MAX_HANDOFF_SCOUT_REACH,
  MAX_HANDOFF_SCOUT_RULES,
  MAX_HANDOFF_SCOUT_TICKETS,
  MAX_SCOUT_CURRENT_STATE,
  MAX_SCOUT_PROPOSED_DECISIONS,
  MAX_SHARPENING_CARDS,
  proposeRoundResultSchema,
  resultSchemas,
  type ResultInputFor,
  scoutProjectResultSchema,
  staysInsideRepo,
} from "./schemas.js";
import {
  aHandoffScoutResult,
  aScoutProjectResult,
  aSharpenCardsResult,
  aSharpeningCard,
  aSharpenRewriteResult,
  NO_DELEGATION_PROPOSALS,
} from "./test-fixtures.js";

const aStateItem = aScoutProjectResult().currentState[0];
const aProposal = aScoutProjectResult().proposedDecisions[0];

describe("a scout report's citations", () => {
  it.each([
    "src/server.ts:42",
    "docs/adr/0003-queue.md:5-12",
    "CLAUDE.md:1",
    "a folder/with spaces.md:3-3",
    ".claude/rules/worktrees.md:10",
    "a/index.ts:1",
    "ab/x.ts:1",
  ])("accepts %s", (value) => {
    expect(citation.safeParse(value).success).toBe(true);
  });

  it.each([
    ["no line", "src/server.ts"],
    ["an empty line", "src/server.ts:"],
    ["line zero", "src/server.ts:0"],
    ["a word for a line", "src/server.ts:top"],
    ["a column", "src/server.ts:4:2"],
    ["an open range", "src/server.ts:4-"],
    ["a backwards range", "src/server.ts:12-5"],
    ["no path", ":12"],
    ["a home path", "~/.ssh/config:1"],
    ["a drive path", "C:\\repo\\a.ts:1"],
    ["a path out of the repo", "../other/a.ts:1"],
    ["a path stepping out midway", "src/../../a.ts:1"],
    ["surrounding whitespace", " src/a.ts:1"],
    ["two citations in one", "src/a.ts:1, src/b.ts:2"],
  ])("rejects %s", (_label, value) => {
    expect(citation.safeParse(value).success).toBe(false);
  });
});

describe("a citation with one leading slash", () => {
  it.each([
    ["/.claude/rules/worktrees.md:86", true, ".claude/rules/worktrees.md:86"],
    ["/src/server.ts:4-9", true, "src/server.ts:4-9"],
    ["/etc/passwd:1", true, "etc/passwd:1"],
    ["src/server.ts:42", true, "src/server.ts:42"],
    ["//etc/passwd:1", false, undefined],
    ["/../other/a.ts:1", false, undefined],
    ["/~/.ssh/config:1", false, undefined],
    ["/:12", false, undefined],
    [" /src/a.ts:1", false, undefined],
    ["/src/a.ts", false, undefined],
  ])("reads %s as success %s with data %s", (value, success, data) => {
    const result = citation.safeParse(value);

    expect(result.success).toBe(success);
    if (result.success) expect(result.data).toBe(data);
  });

  it("keeps the citation pattern in the command line's schema", () => {
    const plain = { type: "string", pattern: CITATION_PATTERN.source };
    const schema = jsonSchemaFor("scout-project") as {
      properties: {
        currentState: {
          items: { properties: { citations: { items: unknown } } };
        };
        proposedDecisions: { items: { properties: { citation: unknown } } };
      };
    };

    expect(
      schema.properties.currentState.items.properties.citations.items,
    ).toEqual(plain);
    expect(
      schema.properties.proposedDecisions.items.properties.citation,
    ).toEqual(plain);

    const readiness = jsonSchemaFor("assess-readiness") as {
      properties: {
        evidence: { items: { properties: { citation: unknown } } };
      };
    };
    expect(readiness.properties.evidence.items.properties.citation).toEqual({
      anyOf: [plain, { type: "null" }],
    });
  });

  it("types a scripted citation as a string, so a number or null is a compile error", () => {
    const scripted = aScoutProjectResult() as ResultInputFor<"scout-project">;
    // @ts-expect-error a number is not a citation
    scripted.currentState[0]!.citations = [5];
    // @ts-expect-error null is not a citation
    scripted.proposedDecisions[0]!.citation = null;

    const repaired = citation.safeParse("/a.ts:1");
    expect(repaired.success && repaired.data).toBe("a.ts:1");
  });
});

describe("the scout report schema", () => {
  it("accepts a first-run report", () => {
    expect(
      scoutProjectResultSchema.safeParse(aScoutProjectResult()).success,
    ).toBe(true);
  });

  it("accepts a re-run report with a verdict on each previous decision", () => {
    const report = aScoutProjectResult({
      previousDecisions: [
        { key: "no-message-broker", change: "unchanged", statement: null },
        { key: "one-region", change: "changed", statement: "Two regions now." },
        { key: "cron-jobs", change: "removed", statement: null },
      ],
    });

    expect(scoutProjectResultSchema.safeParse(report).success).toBe(true);
  });

  it(`accepts ${MAX_SCOUT_CURRENT_STATE} current-state items and rejects one more`, () => {
    const atLimit = aScoutProjectResult({
      currentState: Array.from(
        { length: MAX_SCOUT_CURRENT_STATE },
        () => aStateItem,
      ),
    });
    const overLimit = aScoutProjectResult({
      currentState: [...atLimit.currentState, aStateItem],
    });

    expect(scoutProjectResultSchema.safeParse(atLimit).success).toBe(true);
    expect(scoutProjectResultSchema.safeParse(overLimit).success).toBe(false);
  });

  it(`accepts ${MAX_SCOUT_PROPOSED_DECISIONS} proposed decisions and rejects one more`, () => {
    const proposals = Array.from(
      { length: MAX_SCOUT_PROPOSED_DECISIONS + 1 },
      (_, index) => ({ ...aProposal, key: `decision-${index}` }),
    );

    expect(
      scoutProjectResultSchema.safeParse(
        aScoutProjectResult({ proposedDecisions: proposals.slice(0, -1) }),
      ).success,
    ).toBe(true);
    expect(
      scoutProjectResultSchema.safeParse(
        aScoutProjectResult({ proposedDecisions: proposals }),
      ).success,
    ).toBe(false);
  });

  it("rejects a malformed citation on a current-state item", () => {
    const report = aScoutProjectResult({
      currentState: [{ ...aStateItem, citations: ["src/ingest/metrics.ts"] }],
    });

    expect(scoutProjectResultSchema.safeParse(report).success).toBe(false);
  });

  it("rejects a current-state item that cites nothing", () => {
    const report = aScoutProjectResult({
      currentState: [{ ...aStateItem, citations: [] }],
    });

    expect(scoutProjectResultSchema.safeParse(report).success).toBe(false);
  });

  it("rejects a malformed citation on a proposed decision", () => {
    const report = aScoutProjectResult({
      proposedDecisions: [{ ...aProposal, citation: "//abs/adr.md:3" }],
    });

    expect(scoutProjectResultSchema.safeParse(report).success).toBe(false);
  });

  it("reads a proposed decision's leading-slash citation as repo-relative", () => {
    const report = aScoutProjectResult({
      currentState: [{ ...aStateItem, citations: ["/src/a.ts:1"] }],
      proposedDecisions: [{ ...aProposal, citation: "/abs/adr.md:3" }],
    });

    const parsed = scoutProjectResultSchema.safeParse(report);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.proposedDecisions[0]!.citation).toBe("abs/adr.md:3");
      expect(parsed.data.currentState[0]!.citations).toEqual(["src/a.ts:1"]);
    }
  });

  it("rejects a status, source or change outside its set", () => {
    for (const report of [
      {
        ...aScoutProjectResult(),
        currentState: [{ ...aStateItem, status: "done" }],
      },
      {
        ...aScoutProjectResult(),
        proposedDecisions: [{ ...aProposal, source: "guessed" }],
      },
      {
        ...aScoutProjectResult(),
        previousDecisions: [{ key: "a", change: "renamed", statement: null }],
      },
    ]) {
      expect(scoutProjectResultSchema.safeParse(report).success).toBe(false);
    }
  });

  it("rejects fields it does not define, and missing ones", () => {
    const { previousDecisions: _dropped, ...missing } = aScoutProjectResult();

    expect(
      scoutProjectResultSchema.safeParse({ ...aScoutProjectResult(), extra: 1 })
        .success,
    ).toBe(false);
    expect(scoutProjectResultSchema.safeParse(missing).success).toBe(false);
  });

  it("hands the command line the limits and the citation shape", () => {
    const schema = jsonSchemaFor("scout-project") as {
      properties: Record<string, { maxItems?: number; items: unknown }>;
    };

    expect(schema.properties.currentState.maxItems).toBe(
      MAX_SCOUT_CURRENT_STATE,
    );
    expect(schema.properties.proposedDecisions.maxItems).toBe(
      MAX_SCOUT_PROPOSED_DECISIONS,
    );
    expect(JSON.stringify(schema)).toContain('"pattern"');
  });
});

const [aGroundedTicket, aBlockedTicket] = aHandoffScoutResult().tickets;
const aDependency = aBlockedTicket!.buildsOn[0]!;

/** The result with its first ticket replaced by `ticket`. */
function withTicket(ticket: Record<string, unknown>) {
  return {
    delegationProposals: NO_DELEGATION_PROPOSALS,
    tickets: [ticket, aBlockedTicket],
  };
}

/** The result with its blocked ticket's one dependency replaced by `dependency`. */
function withDependency(dependency: Record<string, unknown>) {
  return {
    delegationProposals: NO_DELEGATION_PROPOSALS,
    tickets: [aGroundedTicket, { ...aBlockedTicket, buildsOn: [dependency] }],
  };
}

function accepts(result: unknown): boolean {
  return handoffScoutResultSchema.safeParse(result).success;
}

function contractAccepts(result: unknown): boolean {
  return handoffScoutContractSchema.safeParse(result).success;
}

const aCitedDependency = {
  ...aDependency,
  citation: "src/ingest/metrics.ts:12",
  createdPath: null,
};
const anEditedDependency = {
  ...aDependency,
  createdPath: null,
  editedPath: "src/ingest/metrics.ts",
  symbol: "LAG_ALERT_THRESHOLD",
};

describe("a handoff scout's paths", () => {
  it.each([
    "src/ingest/lag-alert.ts",
    "e2e/scenario.spec.ts",
    ".claude/rules/x.md",
    "a/index.ts",
    "ab/x.ts",
  ])("stay inside the repository: %s", (value) => {
    expect(staysInsideRepo(value)).toBe(true);
  });

  it.each([
    ["an absolute path", "/etc/passwd"],
    ["a home path", "~/.ssh/config"],
    ["a drive path", "C:\\repo\\a.ts"],
    ["a drive path with a forward slash", "C:/x"],
    ["a lowercase drive path", "c:\\x"],
    ["a path out of the repo", "../other/a.ts"],
    ["a path stepping out midway", "src/../../a.ts"],
    ["surrounding whitespace", " src/a.ts"],
  ])("leave it: %s", (_label, value) => {
    expect(staysInsideRepo(value)).toBe(false);
  });
});

describe("the handoff scout schema", () => {
  it("accepts every form of dependency", () => {
    for (const dependency of [
      aDependency,
      aCitedDependency,
      anEditedDependency,
    ]) {
      expect(accepts(withDependency(dependency))).toBe(true);
      expect(contractAccepts(withDependency(dependency))).toBe(true);
    }
  });

  it("reads a dependency stored before the edit form, with no editedPath or symbol", () => {
    const { editedPath: _editedPath, symbol: _symbol, ...stored } = aDependency;
    const parsed = handoffScoutResultSchema.parse(withDependency(stored));

    expect(parsed.tickets[1]!.buildsOn[0]).toMatchObject({
      editedPath: null,
      symbol: null,
    });
  });

  it("a stored grounding without rulesRead parses, the validator accepts rulesRead, and the contract has no rulesRead key", () => {
    const stored = {
      delegationProposals: NO_DELEGATION_PROPOSALS,
      tickets: [aGroundedTicket],
    };
    expect(handoffScoutResultSchema.parse(stored).rulesRead).toBeUndefined();
    expect(
      handoffScoutResultSchema.parse({ ...stored, rulesRead: true }).rulesRead,
    ).toBe(true);
    expect(
      handoffScoutResultSchema.parse({ ...stored, rulesRead: false }).rulesRead,
    ).toBe(false);
    expect(accepts({ ...stored, rulesRead: "yes" })).toBe(false);
    expect(Object.keys(handoffScoutContractSchema.shape)).not.toContain(
      "rulesRead",
    );
    expect(contractAccepts({ ...stored, rulesRead: true })).toBe(false);
  });

  it("reads a grounding stored before reach as an empty reach", () => {
    const { reach: _reach, ...stored } = aGroundedTicket!;
    const parsed = handoffScoutResultSchema.parse({ tickets: [stored] });

    expect(parsed.tickets[0]!.reach).toEqual([]);
  });

  it("requires reach in the contract and leaves its count to the app", () => {
    const { reach: _reach, ...withoutReach } = aGroundedTicket!;
    const reaching = (reach: unknown) => ({
      delegationProposals: NO_DELEGATION_PROPOSALS,
      tickets: [{ ...aGroundedTicket, reach }],
    });

    expect(contractAccepts({ tickets: [withoutReach] })).toBe(false);
    expect(contractAccepts(reaching([{ symbol: "exportFolder" }]))).toBe(true);
    expect(
      contractAccepts(reaching([{ symbol: "exportFolder", files: 37 }])),
    ).toBe(false);
    expect(contractAccepts(reaching([{ symbol: "" }]))).toBe(false);
    expect(
      contractAccepts(
        reaching(
          Array.from({ length: MAX_HANDOFF_SCOUT_REACH + 1 }, () => ({
            symbol: "a",
          })),
        ),
      ),
    ).toBe(false);
    expect(accepts(reaching([{ symbol: "exportFolder", files: 37 }]))).toBe(
      true,
    );
    expect(accepts(reaching([{ symbol: "exportFolder" }]))).toBe(true);
    expect(accepts(reaching([{ symbol: "" }]))).toBe(false);
    expect(accepts(reaching([{ symbol: "a", files: -1 }]))).toBe(false);
  });

  it("accepts an empty grounding, facts and dependencies", () => {
    expect(accepts({ tickets: [] })).toBe(true);
    expect(
      accepts(
        withTicket({
          ...aGroundedTicket,
          facts: [],
          buildsOn: [],
          buildsOnFiles: [],
        }),
      ),
    ).toBe(true);
  });

  it("leaves a dependency's form to the app, which refuses and retries, while the contract holds the model to one", () => {
    for (const dependency of [
      { ...aDependency, citation: "src/ingest/metrics.ts:12" },
      { ...aDependency, createdPath: null },
      { ...anEditedDependency, symbol: null },
      { ...aDependency, symbol: "lagAlert" },
    ]) {
      expect(accepts(withDependency(dependency))).toBe(true);
      expect(contractAccepts(withDependency(dependency))).toBe(false);
    }
  });

  it("leaves paths and citations that leave the repository to the app", () => {
    for (const ticket of [
      {
        ...aGroundedTicket,
        filesToChange: [{ path: "../a.ts", change: "create" }],
      },
      { ...aGroundedTicket, buildsOnFiles: ["/etc/passwd:1"] },
      {
        ...aGroundedTicket,
        provedBy: { testPath: "/tmp/a.test.ts", command: "npm test" },
      },
    ]) {
      expect(accepts(withTicket(ticket))).toBe(true);
    }
  });

  it("holds the model to the citation shape, and leaves it to the app", () => {
    const ticket = {
      ...aGroundedTicket,
      facts: [{ statement: "A fact.", citation: "src/a.ts" }],
    };

    expect(accepts(withTicket(ticket))).toBe(true);
    expect(contractAccepts(withTicket(ticket))).toBe(false);
  });

  it("accepts a ticket that changes no files", () => {
    expect(accepts(withTicket({ ...aGroundedTicket, filesToChange: [] }))).toBe(
      true,
    );
  });

  it("rejects a change that is neither create nor edit", () => {
    expect(
      accepts(
        withTicket({
          ...aGroundedTicket,
          filesToChange: [{ path: "src/a.ts", change: "delete" }],
        }),
      ),
    ).toBe(false);
  });

  it("rejects a ticket number that is not a positive integer", () => {
    for (const number of [0, -1, 1.5]) {
      expect(accepts(withTicket({ ...aGroundedTicket, number }))).toBe(false);
    }
    expect(accepts(withDependency({ ...aDependency, blocker: 0 }))).toBe(false);
  });

  it("rejects empty text where text is required", () => {
    for (const ticket of [
      {
        ...aGroundedTicket,
        facts: [{ statement: "", citation: "src/a.ts:1" }],
      },
      {
        ...aGroundedTicket,
        provedBy: { testPath: "src/a.test.ts", command: "" },
      },
      { ...aGroundedTicket, provedBy: { testPath: "", command: "npm test" } },
    ]) {
      expect(accepts(withTicket(ticket))).toBe(false);
    }
    for (const dependency of [
      { ...aDependency, provides: "" },
      { ...aDependency, check: "" },
      { ...anEditedDependency, symbol: "" },
    ]) {
      expect(accepts(withDependency(dependency))).toBe(false);
    }
  });

  it("holds every list to its bound", () => {
    const files = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        path: `src/file-${index}.ts`,
        change: "create" as const,
      }));
    const citations = (count: number) =>
      Array.from({ length: count }, (_, index) => `src/a.ts:${index + 1}`);
    const facts = (count: number) =>
      citations(count).map((cited) => ({
        statement: "A fact.",
        citation: cited,
      }));
    const dependencies = (count: number) =>
      Array.from({ length: count }, () => aDependency);
    const tickets = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...aGroundedTicket,
        number: index + 1,
      }));

    const cases: [string, number, (count: number) => unknown][] = [
      [
        "filesToChange",
        MAX_HANDOFF_SCOUT_FILES_TO_CHANGE,
        (n) => withTicket({ ...aGroundedTicket, filesToChange: files(n) }),
      ],
      [
        "buildsOnFiles",
        MAX_HANDOFF_SCOUT_BUILDS_ON_FILES,
        (n) => withTicket({ ...aGroundedTicket, buildsOnFiles: citations(n) }),
      ],
      [
        "facts",
        MAX_HANDOFF_SCOUT_FACTS,
        (n) => withTicket({ ...aGroundedTicket, facts: facts(n) }),
      ],
      [
        "buildsOn",
        MAX_HANDOFF_SCOUT_BUILDS_ON,
        (n) => withTicket({ ...aGroundedTicket, buildsOn: dependencies(n) }),
      ],
      ["tickets", MAX_HANDOFF_SCOUT_TICKETS, (n) => ({ tickets: tickets(n) })],
    ];
    for (const [label, limit, build] of cases) {
      expect(accepts(build(limit)), `${label} at its limit`).toBe(true);
      expect(accepts(build(limit + 1)), `${label} over its limit`).toBe(false);
    }
  });

  it("rejects fields it does not define, and missing ones", () => {
    expect(accepts({ ...aHandoffScoutResult(), extra: 1 })).toBe(false);
    expect(accepts(withTicket({ ...aGroundedTicket, extra: 1 }))).toBe(false);
    expect(accepts(withDependency({ ...aDependency, extra: 1 }))).toBe(false);
    expect(accepts({})).toBe(false);
    for (const field of [
      "number",
      "filesToChange",
      "buildsOnFiles",
      "facts",
      "buildsOn",
      "provedBy",
    ]) {
      const { [field]: _dropped, ...missing } = aGroundedTicket as Record<
        string,
        unknown
      >;
      expect(accepts(withTicket(missing)), field).toBe(false);
    }
    for (const field of [
      "blocker",
      "provides",
      "citation",
      "createdPath",
      "check",
    ]) {
      const { [field]: _dropped, ...missing } = aDependency as Record<
        string,
        unknown
      >;
      expect(accepts(withDependency(missing)), field).toBe(false);
    }
  });

  it("hands the command line the limits, the citation shape and the three dependency forms", () => {
    const schema = jsonSchemaFor("handoff-scout") as {
      properties: {
        tickets: {
          maxItems?: number;
          items: {
            properties: Record<
              string,
              {
                maxItems?: number;
                minItems?: number;
                items?: {
                  anyOf?: { properties: Record<string, { type?: string }> }[];
                };
              }
            >;
          };
        };
      };
    };
    const ticket = schema.properties.tickets.items.properties;

    expect(schema.properties.tickets.maxItems).toBe(MAX_HANDOFF_SCOUT_TICKETS);
    expect(ticket.filesToChange!.minItems).toBeUndefined();
    expect(ticket.filesToChange!.maxItems).toBe(
      MAX_HANDOFF_SCOUT_FILES_TO_CHANGE,
    );
    expect(ticket.buildsOnFiles!.maxItems).toBe(
      MAX_HANDOFF_SCOUT_BUILDS_ON_FILES,
    );
    expect(ticket.facts!.maxItems).toBe(MAX_HANDOFF_SCOUT_FACTS);
    expect(ticket.buildsOn!.maxItems).toBe(MAX_HANDOFF_SCOUT_BUILDS_ON);
    expect(JSON.stringify(schema)).toContain('"pattern"');

    const forms = ticket.buildsOn!.items!.anyOf!;
    const setFields = forms.map((form) =>
      ["citation", "createdPath", "editedPath", "symbol"].filter(
        (field) => form.properties[field]!.type !== "null",
      ),
    );
    expect(setFields).toEqual([
      ["citation"],
      ["createdPath"],
      ["editedPath", "symbol"],
    ]);
  });

  it("lets provedBy.testPath be null, never empty, while command stays required text", () => {
    const untested = {
      ...aGroundedTicket,
      provedBy: { testPath: null, command: "go build ./..." },
    };

    expect(accepts(withTicket(untested))).toBe(true);
    expect(contractAccepts(withTicket(untested))).toBe(true);
    expect(
      accepts(
        withTicket({
          ...aGroundedTicket,
          provedBy: { testPath: null, command: null },
        }),
      ),
    ).toBe(false);
    expect(
      accepts(withTicket({ ...aGroundedTicket, provedBy: { testPath: null } })),
    ).toBe(false);
    expect(
      accepts(
        withTicket({
          ...aGroundedTicket,
          provedBy: { command: "go build ./..." },
        }),
      ),
    ).toBe(false);
    // A grounding stored before testPath could be null still reads.
    expect(accepts(aHandoffScoutResult())).toBe(true);
  });

  it("hands the command line a required, nullable testPath and a required command", () => {
    const schema = jsonSchemaFor("handoff-scout") as {
      properties: {
        tickets: {
          items: {
            properties: {
              provedBy: {
                required: string[];
                properties: Record<string, unknown>;
              };
            };
          };
        };
      };
    };
    const provedBy = schema.properties.tickets.items.properties.provedBy;

    expect(provedBy.required).toEqual(["testPath", "command"]);
    expect(provedBy.properties.testPath).toEqual({
      anyOf: [{ type: "string", minLength: 1 }, { type: "null" }],
    });
    expect(provedBy.properties.command).toEqual({
      type: "string",
      minLength: 1,
    });
  });

  it("leaves the project scout's citation rules in its schema", () => {
    const outside = {
      ...aScoutProjectResult(),
      proposedDecisions: [{ ...aProposal, citation: "../elsewhere.md:1" }],
    };

    expect(scoutProjectResultSchema.safeParse(outside).success).toBe(false);
  });
});

describe("break-into-tickets: kind and waitsFor default, and the CLI schema requires them", () => {
  it("parses a ticket with neither field as a build that waits for nothing", () => {
    const parsed = breakIntoTicketsResultSchema.parse({
      tickets: [
        {
          number: 1,
          slug: "a-ticket",
          title: "A ticket",
          body: "",
          blockedBy: [],
        },
      ],
    });

    expect(parsed.tickets[0]).toMatchObject({ kind: "build", waitsFor: null });
  });

  it("parses a gate with what it waits for", () => {
    const parsed = breakIntoTicketsResultSchema.parse({
      tickets: [
        {
          number: 1,
          slug: "payment-account",
          title: "Payment account is live",
          body: "",
          blockedBy: [],
          kind: "gate",
          waitsFor:
            "A live account on the payment platform, with API keys issued.",
        },
      ],
    });

    expect(parsed.tickets[0]).toMatchObject({
      kind: "gate",
      waitsFor: "A live account on the payment platform, with API keys issued.",
    });
  });

  it("lists both as required properties of a ticket in the schema the command line receives", () => {
    const schema = jsonSchemaFor("break-into-tickets") as {
      properties: {
        tickets: {
          items: { required: string[]; properties: Record<string, unknown> };
        };
      };
    };
    const ticket = schema.properties.tickets.items;

    expect(ticket.required).toEqual(
      expect.arrayContaining(["kind", "waitsFor"]),
    );
    expect(ticket.properties.kind).toMatchObject({ enum: ["build", "gate"] });
  });
});

const aRule = {
  citation: ".claude/rules/versioning.md:3-8",
  statement: "A change under web/ bumps VERSION.",
  requiredFiles: ["web/package.json"],
};

const allProposals = {
  maxTicketsInFlight: { value: 3, citation: "CLAUDE.md:12" },
  pruneCommand: { command: "just prune-worktrees", citation: "CLAUDE.md:30" },
  reviewRule: { citation: ".claude/rules/worktrees.md:5-9" },
  preflight: { citation: ".claude/rules/worktrees.md:20" },
};

function withRules(
  rules: unknown[],
  twoLensReview: unknown = null,
  delegationProposals: unknown = NO_DELEGATION_PROPOSALS,
) {
  return {
    delegationProposals,
    tickets: [{ ...aGroundedTicket, rules, twoLensReview }, aBlockedTicket],
  };
}

describe("the handoff scout schema: rules, two-lens flag and delegation proposals", () => {
  it("reads a stored grounding with none of the new fields, with empty rules and null flags and proposals", () => {
    const {
      rules: _rules,
      twoLensReview: _flag,
      ...oldTicket
    } = aGroundedTicket!;
    const { rules: _r2, twoLensReview: _f2, ...oldBlocked } = aBlockedTicket!;
    const parsed = handoffScoutResultSchema.parse({
      tickets: [oldTicket, oldBlocked],
    });

    for (const ticket of parsed.tickets) {
      expect(ticket.rules).toEqual([]);
      expect(ticket.twoLensReview).toBeNull();
    }
    expect(parsed.delegationProposals).toEqual({
      maxTicketsInFlight: null,
      pruneCommand: null,
      reviewRule: null,
      preflight: null,
    });
  });

  it("accepts a rule with required files", () => {
    expect(accepts(withRules([aRule]))).toBe(true);
  });

  it("accepts a rule with requiredFiles: []", () => {
    expect(accepts(withRules([{ ...aRule, requiredFiles: [] }]))).toBe(true);
  });

  it("refuses maxTicketsInFlight out of range", () => {
    expect(
      accepts(
        withRules([], null, {
          ...allProposals,
          maxTicketsInFlight: { value: 11, citation: "a.md:1" },
        }),
      ),
    ).toBe(false);
    expect(
      accepts(
        withRules([], null, {
          ...allProposals,
          maxTicketsInFlight: { value: 0, citation: "a.md:1" },
        }),
      ),
    ).toBe(false);
  });

  it("refuses a rule entry with an extra key", () => {
    expect(accepts(withRules([{ ...aRule, extra: 1 }]))).toBe(false);
  });

  it("fills the missing proposal slots with null when only one is given", () => {
    const parsed = handoffScoutResultSchema.parse(
      withRules([], null, { maxTicketsInFlight: null }),
    );

    expect(parsed.delegationProposals).toEqual({
      maxTicketsInFlight: null,
      pruneCommand: null,
      reviewRule: null,
      preflight: null,
    });
  });

  it("requires every new field in the contract", () => {
    const { rules: _rules, ...withoutRules } = aGroundedTicket!;
    const { twoLensReview: _flag, ...withoutFlag } = aGroundedTicket!;
    const { delegationProposals: _dp, ...withoutProposals } = withRules([]);

    expect(
      contractAccepts({
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [withoutRules, aBlockedTicket],
      }),
    ).toBe(false);
    expect(
      contractAccepts({
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [withoutFlag, aBlockedTicket],
      }),
    ).toBe(false);
    expect(contractAccepts(withoutProposals)).toBe(false);
    expect(contractAccepts(withRules([aRule]))).toBe(true);
  });

  it("holds the contract's rule list to its cap and its citations to the citation pattern", () => {
    expect(
      contractAccepts(
        withRules(Array.from({ length: MAX_HANDOFF_SCOUT_RULES }, () => aRule)),
      ),
    ).toBe(true);
    expect(
      contractAccepts(
        withRules(
          Array.from({ length: MAX_HANDOFF_SCOUT_RULES + 1 }, () => aRule),
        ),
      ),
    ).toBe(false);
    expect(
      contractAccepts(
        withRules([{ ...aRule, citation: "the versioning rule" }]),
      ),
    ).toBe(false);
  });

  it("seam: every rules, two-lens and proposal shape the handoff prompt describes passes the contract and the validator", () => {
    const shapes = [
      withRules([aRule]),
      withRules([{ ...aRule, requiredFiles: [] }]),
      withRules([], null),
      withRules([], { citation: ".claude/rules/worktrees.md:40" }),
      withRules([], null, NO_DELEGATION_PROPOSALS),
      withRules([], null, allProposals),
    ];

    for (const shape of shapes) {
      expect(contractAccepts(shape)).toBe(true);
      expect(accepts(shape)).toBe(true);
    }
  });

  it("types each delegation proposal slot, so a consumer reads it without a cast", () => {
    const proposals = aHandoffScoutResult().delegationProposals;
    const inFlight: number | undefined = proposals.maxTicketsInFlight?.value;
    const prune: string | undefined = proposals.pruneCommand?.command;
    const rule: string | undefined = proposals.reviewRule?.citation;
    // @ts-expect-error a number is not a prune slot
    const bad: HandoffScoutResult["delegationProposals"]["pruneCommand"] = 42;
    expect([inFlight, prune, rule, bad]).toBeDefined();
  });
});

describe("the round contract: ADR-worthy flag and Consequences", () => {
  const entry = {
    key: "storage",
    title: "Where is data stored?",
    body: "",
    choices: [],
    recommendedChoice: null,
    recommendedAnswer: "",
    dependsOn: [],
    ask: true,
  };

  it("a round reply without adrWorthy or consequences parses as unflagged", () => {
    const parsed = proposeRoundResultSchema.parse({
      proposedDecisions: [entry],
      pushBackResponses: [],
      userDecisionPlacements: [{ ...entry, key: "added" }],
      done: null,
    });

    for (const decision of [
      ...parsed.proposedDecisions,
      ...parsed.userDecisionPlacements,
    ]) {
      expect(decision).toMatchObject({ adrWorthy: false, consequences: null });
    }
  });

  it("the round contract requires adrWorthy and consequences", () => {
    const schema = jsonSchemaFor("propose-round") as {
      properties: Record<
        "proposedDecisions" | "userDecisionPlacements",
        {
          items: {
            required: string[];
            properties: { consequences: { type: unknown } };
          };
        }
      >;
    };

    for (const list of [
      schema.properties.proposedDecisions,
      schema.properties.userDecisionPlacements,
    ]) {
      expect(list.items.required).toEqual(
        expect.arrayContaining(["adrWorthy", "consequences"]),
      );
      expect(list.items.properties.consequences.type).toEqual([
        "string",
        "null",
      ]);
    }
  });
});

describe("propose-round and review-stale: give-up and attention fields", () => {
  const FIELDS = [
    "giveUp",
    "ownerCostly",
    "closeCall",
    "pureTaste",
    "levelReason",
  ];
  const NOTHING =
    "Gives up nothing: it beats every alternative on every count.";
  const entry = {
    key: "storage",
    title: "Where is data stored?",
    body: "",
    choices: [],
    recommendedChoice: null,
    recommendedAnswer: "",
    dependsOn: [],
    ask: true,
  };
  const review = {
    decisionKey: "storage",
    verdict: "re-ask" as const,
    reason: "It changed.",
    title: "Where now?",
    body: null,
    choices: [],
    recommendedChoice: null,
    recommendedAnswer: null,
  };
  const allNull = {
    giveUp: null,
    ownerCostly: null,
    closeCall: null,
    pureTaste: null,
    levelReason: null,
  };
  const judged = {
    giveUp: NOTHING,
    ownerCostly: true,
    closeCall: false,
    pureTaste: false,
    levelReason: "High stakes, clear answer.",
  };

  it("the contracts list the five as required properties of a decision and of a review", () => {
    const round = jsonSchemaFor("propose-round") as {
      properties: Record<
        "proposedDecisions" | "userDecisionPlacements",
        { items: { required: string[] } }
      >;
    };
    for (const list of [
      round.properties.proposedDecisions,
      round.properties.userDecisionPlacements,
    ]) {
      expect(list.items.required).toEqual(expect.arrayContaining(FIELDS));
    }
    const stale = jsonSchemaFor("review-stale") as {
      properties: { reviews: { items: { required: string[] } } };
    };
    expect(stale.properties.reviews.items.required).toEqual(
      expect.arrayContaining(FIELDS),
    );
  });

  it("a result without them parses with each null", () => {
    const round = resultSchemas["propose-round"].parse({
      proposedDecisions: [entry],
      pushBackResponses: [],
      userDecisionPlacements: [{ ...entry, key: "added" }],
      done: null,
    });
    for (const decision of [
      ...round.proposedDecisions,
      ...round.userDecisionPlacements,
    ]) {
      expect(pickFields(decision)).toEqual(allNull);
    }
    const stale = resultSchemas["review-stale"].parse({ reviews: [review] });
    expect(pickFields(stale.reviews[0]!)).toEqual(allNull);
  });

  it("a result with a give-up line of nothing given up parses unchanged", () => {
    const round = resultSchemas["propose-round"].parse({
      proposedDecisions: [{ ...entry, ...judged }],
      pushBackResponses: [],
      userDecisionPlacements: [{ ...entry, key: "added", ...judged }],
      done: null,
    });
    for (const decision of [
      ...round.proposedDecisions,
      ...round.userDecisionPlacements,
    ]) {
      expect(pickFields(decision)).toEqual(judged);
    }
    const stale = resultSchemas["review-stale"].parse({
      reviews: [{ ...review, ...judged }],
    });
    expect(pickFields(stale.reviews[0]!)).toEqual(judged);
  });

  function pickFields(value: Record<string, unknown>) {
    return Object.fromEntries(FIELDS.map((field) => [field, value[field]]));
  }
});

describe("break-into-tickets: implementsDecisions", () => {
  it("the breakdown contract requires implementsDecisions", () => {
    const schema = jsonSchemaFor("break-into-tickets") as {
      properties: { tickets: { items: { required: string[] } } };
    };

    expect(schema.properties.tickets.items.required).toContain(
      "implementsDecisions",
    );
  });

  it("defaults implementsDecisions to empty for a reply that predates it", () => {
    const parsed = breakIntoTicketsResultSchema.parse({
      tickets: [
        { number: 1, slug: "one", title: "One", body: "", blockedBy: [] },
      ],
    });

    expect(parsed.tickets[0]!.implementsDecisions).toEqual([]);
  });
});

describe("break-into-tickets: consumes and produces", () => {
  it("the breakdown contract requires consumes and produces", () => {
    const schema = jsonSchemaFor("break-into-tickets") as {
      properties: { tickets: { items: { required: string[] } } };
    };

    expect(schema.properties.tickets.items.required).toEqual(
      expect.arrayContaining(["consumes", "produces"]),
    );
  });

  it("defaults consumes and produces to empty for a reply that predates them", () => {
    const parsed = breakIntoTicketsResultSchema.parse({
      tickets: [
        { number: 1, slug: "one", title: "One", body: "", blockedBy: [] },
      ],
    });

    expect(parsed.tickets[0]!.consumes).toEqual([]);
    expect(parsed.tickets[0]!.produces).toEqual([]);
  });

  it.each([
    ["a ticket number", 2],
    ["repo", "repo"],
    ["null", null],
  ])("accepts %s as a source", (_, from) => {
    const parsed = breakIntoTicketsResultSchema.parse({
      tickets: [
        {
          number: 1,
          slug: "one",
          title: "One",
          body: "",
          blockedBy: [],
          consumes: [{ item: "a table", from }],
          produces: ["a field"],
        },
      ],
    });

    expect(parsed.tickets[0]!.consumes).toEqual([{ item: "a table", from }]);
  });

  it.each([["elsewhere"], [0], [1.5]])("refuses %j as a source", (from) => {
    expect(() =>
      breakIntoTicketsResultSchema.parse({
        tickets: [
          {
            number: 1,
            slug: "one",
            title: "One",
            body: "",
            blockedBy: [],
            consumes: [{ item: "a table", from }],
          },
        ],
      }),
    ).toThrow();
  });
});

describe("sharpening result schemas", () => {
  const cards = (payload: unknown) =>
    resultSchemas["sharpen-cards"].safeParse(payload).success;
  const rewrite = (payload: unknown) =>
    resultSchemas["sharpen-rewrite"].safeParse(payload).success;

  it("row 1: accepts one valid card", () => {
    expect(
      cards({ cards: [aSharpeningCard("what", { direction: "what" })] }),
    ).toBe(true);
  });

  it("row 2: refuses no cards", () => {
    expect(cards({ cards: [] })).toBe(false);
  });

  it("row 3: refuses one card more than the maximum", () => {
    expect(MAX_SHARPENING_CARDS).toBe(4);
    const five = ["a", "b", "c", "d", "e"].map((key) => aSharpeningCard(key));
    expect(cards({ cards: five })).toBe(false);
    expect(cards({ cards: five.slice(0, 4) })).toBe(true);
  });

  it("row 4: refuses a direction outside the four", () => {
    expect(
      cards({ cards: [{ ...aSharpeningCard("why"), direction: "why" }] }),
    ).toBe(false);
  });

  it("row 5: refuses an empty rewritten idea", () => {
    expect(rewrite(aSharpenRewriteResult({ idea: "" }))).toBe(false);
  });

  it("row 6: refuses an extra field on the rewrite and on a use", () => {
    expect(rewrite(aSharpenRewriteResult())).toBe(true);
    expect(rewrite({ ...aSharpenRewriteResult(), extra: 1 })).toBe(false);
    expect(
      rewrite(
        aSharpenRewriteResult({
          uses: [{ cardKey: "what", how: "Names it.", extra: 1 } as never],
        }),
      ),
    ).toBe(false);
  });

  it("row 6b: refuses a card with an empty title", () => {
    expect(cards({ cards: [aSharpeningCard("what", { title: "" })] })).toBe(
      false,
    );
  });

  it("row 6c: refuses a use with an empty how", () => {
    expect(
      rewrite(aSharpenRewriteResult({ uses: [{ cardKey: "what", how: "" }] })),
    ).toBe(false);
  });

  it("row 6d: refuses a use with an empty card key", () => {
    expect(
      rewrite(
        aSharpenRewriteResult({ uses: [{ cardKey: "", how: "Names it." }] }),
      ),
    ).toBe(false);
  });

  it("row 6e: refuses an extra field on a card", () => {
    expect(cards({ cards: [{ ...aSharpeningCard("what"), extra: 1 }] })).toBe(
      false,
    );
  });

  it("row 6f: refuses a card with an empty key", () => {
    expect(cards({ cards: [aSharpeningCard("")] })).toBe(false);
  });

  it("row 6g: refuses an extra field on the cards result", () => {
    expect(cards(aSharpenCardsResult())).toBe(true);
    expect(cards({ ...aSharpenCardsResult(), extra: 1 })).toBe(false);
  });
});

describe("explore-decision and explore-summary contracts", () => {
  const reply = resultSchemas["explore-decision"];
  const summary = resultSchemas["explore-summary"];

  type Json = Record<string, unknown>;

  function aReply(part: Json = {}): Json {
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

  const addedChoice = {
    label: "A JSON file",
    rationale: "Simplest; no queries.",
  };
  const revisedRecommendation = {
    recommendedChoice: 2,
    recommendedAnswer: "The JSON file is enough here.",
    giveUp: "Gives up: ad hoc queries.",
    changeReason: "The owner needs no queries.",
  };
  const revisedJudgments = {
    ownerCostly: true,
    closeCall: true,
    pureTaste: false,
    levelReason: "Costly for the owner and a close call.",
  };
  const preparedAnswer = { choice: 1, text: "Postgres" };
  const pushBackSuggestion = {
    reason: "Storage is decided by the hosting card.",
  };
  const offeredDecision = { title: "Who backs up the data?", body: "" };

  const PARTS: Json = {
    addedChoice,
    revisedRecommendation,
    revisedJudgments,
    preparedAnswer,
    pushBackSuggestion,
    offeredDecision,
  };

  function aSummary(): {
    choices: Json[];
    recommendationChange: string | null;
  } {
    return {
      choices: [
        { label: "SQLite file", pros: "No server.", cons: "One writer." },
        { label: "Postgres", pros: "Many writers.", cons: "A server to run." },
      ],
      recommendationChange: null,
    };
  }

  /** `aSummary()` with its first choice replaced. */
  function withFirstChoice(choice: Json): Json {
    const input = aSummary();
    return { ...input, choices: [choice, ...input.choices.slice(1)] };
  }

  const X19 = {
    choices: [
      { label: "SQLite file", pros: "No server.", cons: "One writer." },
      { label: "Postgres", pros: "Many writers.", cons: "A server to run." },
      { label: "A JSON file", pros: "Simplest.", cons: "No queries." },
    ],
    recommendationChange: "The owner needs no queries, so the JSON file won.",
  };

  function parsesUnchanged(
    schema: typeof reply | typeof summary,
    input: unknown,
  ) {
    const parsed = schema.safeParse(input);
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual(input);
  }

  function without(input: Json, key: string): Json {
    const copy = { ...input };
    delete copy[key];
    return copy;
  }

  it("X1: a text-only reply parses", () => parsesUnchanged(reply, aReply()));
  it("X2: a reply adding a choice parses", () =>
    parsesUnchanged(reply, aReply({ addedChoice })));
  it("X3: a reply revising the recommendation parses", () =>
    parsesUnchanged(reply, aReply({ revisedRecommendation })));
  it("X4: a reply revising the judgments parses", () =>
    parsesUnchanged(reply, aReply({ revisedJudgments })));
  it("X5: a reply preparing an answer parses", () =>
    parsesUnchanged(reply, aReply({ preparedAnswer })));
  it("X6: a reply suggesting a push back parses", () =>
    parsesUnchanged(reply, aReply({ pushBackSuggestion })));
  it("X7: a reply offering a decision parses", () =>
    parsesUnchanged(reply, aReply({ offeredDecision })));
  it("X8: a reply with every part at once parses", () =>
    parsesUnchanged(reply, aReply(PARTS)));

  it("X9: a reply cannot remove a choice", () => {
    expect(reply.safeParse(aReply({ removeChoice: 0 })).success).toBe(false);
  });
  it("X10: a reply cannot reword a choice", () => {
    expect(
      reply.safeParse(aReply({ rewordChoice: { index: 0, label: "SQLite" } }))
        .success,
    ).toBe(false);
  });
  it("X11: a reply cannot replace the choices", () => {
    expect(
      reply.safeParse(
        aReply({ choices: [{ label: "Postgres", rationale: "" }] }),
      ).success,
    ).toBe(false);
  });

  it.each([
    ...Object.entries(PARTS).map(
      ([key, value]) =>
        [
          key,
          () =>
            reply.safeParse(
              aReply({ [key]: { ...(value as Json), extra: 1 } }),
            ),
        ] as const,
    ),
    [
      "the first summary choice",
      () =>
        summary.safeParse(
          withFirstChoice({ ...aSummary().choices[0], extra: 1 }),
        ),
    ] as const,
  ])("X12: an extra key inside %s is refused", (_part, parse) => {
    expect(parse().success).toBe(false);
  });

  it("X13: a revised recommendation may state no give-up line", () =>
    parsesUnchanged(
      reply,
      aReply({
        revisedRecommendation: { ...revisedRecommendation, giveUp: null },
      }),
    ));

  it.each(["ownerCostly", "closeCall", "pureTaste", "levelReason"])(
    "X14: revised judgments with %s null are refused",
    (field) => {
      expect(
        reply.safeParse(
          aReply({ revisedJudgments: { ...revisedJudgments, [field]: null } }),
        ).success,
      ).toBe(false);
    },
  );

  it.each(Object.keys(PARTS))(
    "X15: a reply without the %s key is refused",
    (key) => {
      expect(reply.safeParse(without(aReply(), key)).success).toBe(false);
    },
  );

  it.each([
    ["text", () => reply.safeParse(aReply({ text: "" }))],
    [
      "addedChoice.label",
      () =>
        reply.safeParse(aReply({ addedChoice: { ...addedChoice, label: "" } })),
    ],
    [
      "revisedRecommendation.recommendedAnswer",
      () =>
        reply.safeParse(
          aReply({
            revisedRecommendation: {
              ...revisedRecommendation,
              recommendedAnswer: "",
            },
          }),
        ),
    ],
    [
      "revisedRecommendation.changeReason",
      () =>
        reply.safeParse(
          aReply({
            revisedRecommendation: {
              ...revisedRecommendation,
              changeReason: "",
            },
          }),
        ),
    ],
    [
      "revisedJudgments.levelReason",
      () =>
        reply.safeParse(
          aReply({
            revisedJudgments: { ...revisedJudgments, levelReason: "" },
          }),
        ),
    ],
    [
      "preparedAnswer.text",
      () =>
        reply.safeParse(
          aReply({ preparedAnswer: { ...preparedAnswer, text: "" } }),
        ),
    ],
    [
      "pushBackSuggestion.reason",
      () => reply.safeParse(aReply({ pushBackSuggestion: { reason: "" } })),
    ],
    [
      "offeredDecision.title",
      () =>
        reply.safeParse(
          aReply({ offeredDecision: { ...offeredDecision, title: "" } }),
        ),
    ],
    ...(["label", "pros", "cons"] as const).map(
      (field) =>
        [
          `summary choices[0].${field}`,
          () =>
            summary.safeParse(
              withFirstChoice({ ...aSummary().choices[0], [field]: "" }),
            ),
        ] as const,
    ),
    [
      "recommendationChange",
      () => summary.safeParse({ ...X19, recommendationChange: "" }),
    ],
  ] as const)("X16: an empty %s is refused", (_field, parse) => {
    expect(parse().success).toBe(false);
  });

  it("X17: a reply without text is refused", () => {
    expect(reply.safeParse(without(aReply(), "text")).success).toBe(false);
  });

  it("X18: a summary of the two choices parses", () =>
    parsesUnchanged(summary, aSummary()));
  it("X19: a summary of three answers with a change parses", () =>
    parsesUnchanged(summary, X19));

  it("X20: a summary with no choices is refused", () => {
    expect(summary.safeParse({ ...aSummary(), choices: [] }).success).toBe(
      false,
    );
  });
  it("X21: a summary with an extra key is refused", () => {
    expect(summary.safeParse({ ...aSummary(), transcript: "…" }).success).toBe(
      false,
    );
  });
  it("X22: a summary without recommendationChange is refused", () => {
    expect(
      summary.safeParse(without(aSummary(), "recommendationChange")).success,
    ).toBe(false);
  });
  it("X23: a revised recommendation without the giveUp key is refused", () => {
    expect(
      reply.safeParse(
        aReply({
          revisedRecommendation: without(revisedRecommendation, "giveUp"),
        }),
      ).success,
    ).toBe(false);
  });

  it.each(["pros", "cons"])(
    "X24: a summary choice without %s is refused",
    (field) => {
      expect(
        summary.safeParse(
          withFirstChoice(without(aSummary().choices[0]!, field)),
        ).success,
      ).toBe(false);
    },
  );

  it("X25: an empty give-up line on a revision parses", () =>
    parsesUnchanged(
      reply,
      aReply({
        revisedRecommendation: { ...revisedRecommendation, giveUp: "" },
      }),
    ));

  it.each([
    ["revisedRecommendation.recommendedChoice", -1],
    ["revisedRecommendation.recommendedChoice", 1.5],
    ["preparedAnswer.choice", -1],
    ["preparedAnswer.choice", 1.5],
  ] as const)("X26: %s of %s is refused", (field, value) => {
    const input =
      field === "preparedAnswer.choice"
        ? aReply({ preparedAnswer: { ...preparedAnswer, choice: value } })
        : aReply({
            revisedRecommendation: {
              ...revisedRecommendation,
              recommendedChoice: value,
            },
          });
    expect(reply.safeParse(input).success).toBe(false);
  });

  it("the explore contracts require every part and allow no other key", () => {
    const decide = jsonSchemaFor("explore-decision");
    expect(decide.required).toEqual([
      "text",
      "addedChoice",
      "revisedRecommendation",
      "revisedJudgments",
      "preparedAnswer",
      "pushBackSuggestion",
      "offeredDecision",
    ]);
    expect(decide.additionalProperties).toBe(false);
    const summarise = jsonSchemaFor("explore-summary");
    expect(summarise.required).toEqual(["choices", "recommendationChange"]);
    expect(summarise.additionalProperties).toBe(false);
  });
});
