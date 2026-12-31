import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { useTempGitRepos } from "../test/git-repos.js";
import {
  clampHandoffGroundingCitations,
  isTestFileByName,
  measureReach,
  ReachUnmeasurable,
  reasonsToRefuseHandoffGrounding,
  type GroundedHandoffTicket,
} from "./brief-grounding.js";
import {
  aHandoffScoutResult,
  NO_DELEGATION_PROPOSALS,
} from "./interviewer/test-fixtures.js";
import type { RuleSource } from "./repo-rules.js";
import { checkCitation } from "./scout-report.js";

const repos = useTempGitRepos();

/** Variables that would point git at the repository running the tests instead. */
const INHERITED_REPO_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"];

/** Set one git config key on a real test repo (`user.name`/`.email` are already set by `useTempGitRepos`). */
function setGitConfig(root: string, key: string, value: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of INHERITED_REPO_VARIABLES) delete env[name];
  execFileSync("git", ["-C", root, "config", key, value], {
    env,
    stdio: "ignore",
  });
}

/** The `GroundedHandoffTicket` input for a single, unblocked ticket. */
function aSingleTicket(): GroundedHandoffTicket[] {
  return [{ number: 1, blockedBy: [] }];
}

/** A minimal, otherwise-valid handoff scout result for one ticket that plans no files. */
function aBareResult(): ReturnType<typeof aHandoffScoutResult> {
  return {
    delegationProposals: NO_DELEGATION_PROPOSALS,
    tickets: [
      {
        number: 1,
        filesToChange: [],
        reach: [],
        buildsOnFiles: [],
        facts: [],
        buildsOn: [],
        rules: [],
        twoLensReview: null,
        provedBy: { testPath: "test/fixture.test.ts", command: "npm test" },
      },
    ],
  };
}

/**
 * Runs `reasonsToRefuseHandoffGrounding` for a single ticket that creates
 * `path`, and proves itself with it, so the ignore check is the only one in
 * play.
 */
function refuseSingleCreate(root: string, path: string): Promise<string[]> {
  const result = aBareResult();
  result.tickets[0]!.filesToChange = [{ path, change: "create" }];
  result.tickets[0]!.provedBy.testPath = path;
  return reasonsToRefuseHandoffGrounding(result, {
    projectRoot: root,
    tickets: aSingleTicket(),
  });
}

describe("reasonsToRefuseHandoffGrounding's ignored-path check", () => {
  it("rejects a create inside an emoji path git ignores, quote and all, under core.quotePath=false", async () => {
    const root = repos.create({ gitignore: "dist/\n" });
    // Pinned rather than left at the host's default: this is the setting
    // under which an emoji is printed raw instead of octal-escaped, which is
    // what the match has to survive without decoding git's echoed pathname
    // at all (the check reads matched/not-matched off line position, per
    // argument, never off that text — see the comment in brief-grounding.ts).
    setGitConfig(root, "core.quotePath", "false");

    const reasons = await refuseSingleCreate(root, 'dist/😀".js');

    expect(reasons).toEqual([
      expect.stringContaining(
        'Ticket 1 marks dist/😀".js as create, but git ignores that path',
      ),
    ]);
  });

  it("rejects a decomposed (NFD) path under an ignored folder", async () => {
    const root = repos.create({ gitignore: "dist/\n" });
    // `git init` on macOS sets this by default; pinned so the test also
    // reproduces the bug on a host where it defaults to false.
    setGitConfig(root, "core.precomposeUnicode", "true");
    // "é" written as "e" + a combining acute accent (U+0301), not the single
    // precomposed code point U+00E9. With `core.precomposeUnicode=true`,
    // `check-ignore` echoes this back precomposed, so a check that compared
    // that echo against this exact string would miss it.
    const nfdPath = "dist/é.js";

    const reasons = await refuseSingleCreate(root, nfdPath);

    expect(reasons).toEqual([
      expect.stringContaining(
        `Ticket 1 marks ${nfdPath} as create, but git ignores that path`,
      ),
    ]);
  });

  it("judges a create of `:/x` as the literal path, not `:/`-magic to `x`", async () => {
    // Rooted so it matches only a literal top-level `x`, never a path with a
    // `:` segment in front of it.
    const root = repos.create({ gitignore: "/x\n" });

    const reasons = await refuseSingleCreate(root, ":/x");

    expect(reasons).toEqual([]);
  });

  it("judges a create of `:(glob)x` as the literal path, not long-form pathspec magic", async () => {
    // Before the `./` prefix, this made `check-ignore` exit 128 ("pathspec
    // magic not supported by this command: 'glob'"), failing the whole
    // batch rather than judging this one path.
    const root = repos.create({ gitignore: "dist/\n" });

    const reasons = await refuseSingleCreate(root, ":(glob)x");

    expect(reasons).toEqual([]);
  });

  it("fails safe on a path containing a lone surrogate", async () => {
    const root = repos.create({ gitignore: "dist/\n" });
    // An unpaired high surrogate: not valid Unicode text, but a plausible
    // shape for a model's malformed JSON to produce. It cannot survive
    // as-is over a child process's argv (neither Node nor git can represent
    // it), so this asserts the ignore check still resolves — inside the
    // ignored `dist/` folder either way — rather than crashing or silently
    // treating it as not ignored.
    const path = "dist/\uD83D.js";

    const reasons = await refuseSingleCreate(root, path);

    expect(reasons).toEqual([
      expect.stringContaining(
        `Ticket 1 marks ${path} as create, but git ignores that path`,
      ),
    ]);
  });

  it("still rejects an ordinary ignored create alongside a `:/`-led one that is not ignored", async () => {
    // `/x` is rooted, so it never matches a path with a `:` segment in
    // front of it — only `:/`-magic's stripping of the leading `:/` would
    // make `:/x` match it.
    const root = repos.create({ gitignore: "dist/\n\n/x\n" });
    const result = aBareResult();
    result.tickets[0]!.filesToChange = [
      { path: "dist/plain.js", change: "create" },
      { path: ":/x", change: "create" },
    ];
    result.tickets[0]!.provedBy.testPath = ":/x";

    const reasons = await reasonsToRefuseHandoffGrounding(result, {
      projectRoot: root,
      tickets: aSingleTicket(),
    });

    expect(reasons).toEqual([
      expect.stringContaining(
        "Ticket 1 marks dist/plain.js as create, but git ignores that path",
      ),
    ]);
  });

  describe.each([
    ["core.quotePath=true", true],
    ["core.quotePath=false", false],
  ] as const)("negation rules under %s", (_label, quotePath) => {
    it("accepts a create a negation re-includes (`keep/*` + `!keep/keep.js`)", async () => {
      const root = repos.create({ gitignore: "keep/*\n!keep/keep.js\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));

      const reasons = await refuseSingleCreate(root, "keep/keep.js");

      expect(reasons).toEqual([]);
    });

    it("accepts a create a negation re-includes (`*.log` + `!important.log`)", async () => {
      const root = repos.create({ gitignore: "*.log\n!important.log\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));

      const reasons = await refuseSingleCreate(root, "important.log");

      expect(reasons).toEqual([]);
    });

    it("still refuses a create whose excluded parent folder a negation cannot re-include (`dist/` + `!dist/keep.js`)", async () => {
      const root = repos.create({ gitignore: "dist/\n!dist/keep.js\n" });
      setGitConfig(root, "core.quotePath", String(quotePath));

      const reasons = await refuseSingleCreate(root, "dist/keep.js");

      expect(reasons).toEqual([
        expect.stringContaining(
          "Ticket 1 marks dist/keep.js as create, but git ignores that path",
        ),
      ]);
    });
  });
});

type ScoutTicket = ReturnType<typeof aHandoffScoutResult>["tickets"][number];

/**
 * One ticket's grounding: `files` as `path: change`, proved by `testPath`
 * (run by `command`), one `createdPath` buildsOn per blocker, each checked by
 * its `check` or, by default, `test -f <createdPath>`.
 */
function aTicket(
  number: number,
  files: Record<string, "create" | "edit">,
  testPath: string | null,
  buildsOn: { blocker: number; createdPath: string; check?: string }[] = [],
  command = "cd backend && go test ./export/...",
): ScoutTicket {
  return {
    number,
    filesToChange: Object.entries(files).map(([path, change]) => ({
      path,
      change,
    })),
    reach: [],
    buildsOnFiles: [],
    facts: [],
    buildsOn: buildsOn.map(({ blocker, createdPath, check }) => ({
      blocker,
      provides: `What ticket ${blocker} creates.`,
      citation: null,
      createdPath,
      editedPath: null,
      symbol: null,
      check: check ?? `test -f ${createdPath}`,
    })),
    rules: [],
    twoLensReview: null,
    provedBy: { testPath, command },
  };
}

const EXPORT = "backend/export/export.go";
const EXPORT_TEST = "backend/export/export_test.go";

describe("reasonsToRefuseHandoffGrounding on a file a blocker creates", () => {
  it("accepts the export split: ticket 1 creates the test file and is proved by it, ticket 3 edits it and is proved by it", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(3, { [EXPORT_TEST]: "edit" }, EXPORT_TEST, [
            { blocker: 1, createdPath: EXPORT },
          ]),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 3, blockedBy: [1] },
        ],
      },
    );

    expect(reasons).toEqual([]);
  });

  it("accepts an edit of a create two blockers up: ticket 5, blocked by 4, which is blocked by 1", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });
    const server = "backend/server/server.go";
    const serverTest = "backend/server/server_test.go";

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(
            4,
            { [server]: "create", [serverTest]: "create" },
            serverTest,
            [{ blocker: 1, createdPath: EXPORT }],
          ),
          aTicket(5, { [EXPORT_TEST]: "edit" }, EXPORT_TEST, [
            { blocker: 4, createdPath: server },
          ]),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 4, blockedBy: [1] },
          { number: 5, blockedBy: [4] },
        ],
      },
    );

    expect(reasons).toEqual([]);
  });

  it("accepts the buildsOn shapes the scout prompt describes for an edit of a blocker's create", async () => {
    // As buildHandoffScoutPrompt tells the scout: one buildsOn entry per
    // ticket in the Blocked by line, never a second one for the same blocker,
    // and none for a blocker further up the chain.
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });
    const server = "backend/server/server.go";
    const serverTest = "backend/server/server_test.go";

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          // Direct blocker whose single entry already names another file it creates.
          // Its check and its proof follow the cd rule: after `cd backend`,
          // paths are relative to backend; the build covers the whole module.
          aTicket(
            3,
            { [EXPORT_TEST]: "edit" },
            EXPORT_TEST,
            [
              {
                blocker: 1,
                createdPath: EXPORT,
                check: "cd backend && grep -n 'func ' export/export.go",
              },
            ],
            "cd backend && go build ./... && go test ./export/...",
          ),
          // Direct blocker whose single entry is the file this ticket edits.
          aTicket(
            4,
            {
              [server]: "create",
              [serverTest]: "create",
              [EXPORT_TEST]: "edit",
            },
            serverTest,
            [{ blocker: 1, createdPath: EXPORT_TEST }],
          ),
          // Ticket 1 is further up the chain: only ticket 4, its direct blocker, has an entry.
          // Its check does not cd, so it names the path from the repository root.
          aTicket(5, { [EXPORT_TEST]: "edit" }, EXPORT_TEST, [
            {
              blocker: 4,
              createdPath: server,
              check: `grep -n 'func ' ${server}`,
            },
          ]),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 3, blockedBy: [1] },
          { number: 4, blockedBy: [1] },
          { number: 5, blockedBy: [4] },
        ],
      },
    );

    expect(reasons).toEqual([]);
  });

  it("accepts the third run's ticket 5 as the prompt now describes it: it edits only server.go, the spec excludes handler tests, testPath is null and a build proves it", async () => {
    const root = repos.create({
      files: { "backend/server/server.go": "package server\n" },
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            3,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          {
            ...aTicket(
              5,
              { "backend/server/server.go": "edit" },
              null,
              [
                {
                  blocker: 3,
                  createdPath: EXPORT,
                  check: "cd backend && grep -n 'func ' export/export.go",
                },
              ],
              "cd backend && go build ./...",
            ),
            facts: [
              {
                statement:
                  "The spec excludes handler tests, so this ticket is proved by building the whole module; server.go is the package the handler joins.",
                citation: "backend/server/server.go:1",
              },
            ],
          },
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 3, blockedBy: [] },
          { number: 5, blockedBy: [3] },
        ],
      },
    );

    expect(reasons).toEqual([]);
  });

  it("seam: a set with no test runner yet, grounded as the prompt describes, is accepted", async () => {
    // As buildHandoffScoutPrompt tells the scout: ticket 1 sets up the runner
    // and is proved by its test command; a later ticket is collected through
    // its blocker, with no collection fact.
    const root = repos.create({
      files: { "README.md": "# Greenfield\n" },
      commit: false,
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { "package.json": "create", "vitest.config.ts": "create" },
            null,
            [],
            "pnpm test",
          ),
          aTicket(
            2,
            { "src/a.test.ts": "create", "src/b.ts": "create" },
            "src/a.test.ts",
            [{ blocker: 1, createdPath: "vitest.config.ts" }],
            "pnpm test src/a.test.ts",
          ),
          aTicket(
            3,
            { "src/c.test.ts": "create" },
            "src/c.test.ts",
            [{ blocker: 2, createdPath: "src/b.ts" }],
            "pnpm test src/c.test.ts",
          ),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 2, blockedBy: [1] },
          { number: 3, blockedBy: [2] },
        ],
      },
    );

    expect(reasons).toEqual([]);
  });

  it("collides two creates that differ only in case, Unicode form or a trailing slash", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });
    const upper = "backend/export/Export_test.go";

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(3, { [upper]: "create" }, upper, [
            { blocker: 1, createdPath: EXPORT },
          ]),
          // Precomposed "é" with a trailing slash, against a decomposed, upper-case "E" + U+0301.
          aTicket(4, { "docs/café/": "create" }, "docs/café/", [
            { blocker: 1, createdPath: EXPORT },
          ]),
          aTicket(5, { "docs/CAFÉ": "create" }, "docs/CAFÉ", [
            { blocker: 1, createdPath: EXPORT },
          ]),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 3, blockedBy: [1] },
          { number: 4, blockedBy: [1] },
          { number: 5, blockedBy: [1] },
        ],
      },
    );

    const doubles = reasons.filter((reason) =>
      reason.includes("only one ticket may create a path"),
    );
    expect(doubles).toEqual([
      `Tickets 1 and 3 both mark ${EXPORT_TEST} (as ${upper} in ticket 3, the same path on a case-insensitive file system) as create; only one ticket may create a path. Ticket 1 comes first (an earlier wave of the Blocked-by graph, or the lower number within a wave), so it keeps the create. Ticket 3 is blocked by ticket 1, so mark ${EXPORT_TEST} as edit in ticket 3: a ticket may edit a file one of its blockers creates.`,
      "Tickets 4 and 5 both mark docs/café/ (as docs/CAFÉ in ticket 5, the same path on a case-insensitive file system) as create; only one ticket may create a path. Ticket 4 comes first (an earlier wave of the Blocked-by graph, or the lower number within a wave), so it keeps the create. Ticket 5 may mark it edit only when it is blocked by ticket 4, directly or through its blockers, and it is not; drop it from ticket 5's filesToChange, or have ticket 5 create a file of its own beside it.",
    ]);
  });

  it("leaves a creator the handoff does not have to the missing-ticket reason", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(9, { [EXPORT_TEST]: "create" }, EXPORT_TEST),
        ],
      },
      { projectRoot: root, tickets: [{ number: 1, blockedBy: [] }] },
    );

    expect(reasons).toEqual([
      "Ticket 9 is not a ticket of this handoff; report only tickets 1.",
    ]);
  });

  it("refuses an edit of a path a ticket that does not block it creates, and says so", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(2, { [EXPORT_TEST]: "edit" }, EXPORT_TEST),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 2, blockedBy: [] },
        ],
      },
    );

    expect(reasons).toEqual([
      `Ticket 2 marks ${EXPORT_TEST} as edit, but no such file exists in the project and none of its blockers creates it; mark it create, name a file that exists, or edit a file one of its blockers (directly or through their own blockers) marks as create. Ticket 1 creates it but does not block ticket 2, so ticket 2 cannot edit it; create a file of its own instead.`,
    ]);
  });

  it("offers editing a blocker's create when an edit target is missing and no ticket creates it", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });
    const result = aBareResult();
    result.tickets[0]!.filesToChange = [
      { path: "src/missing.ts", change: "edit" },
      { path: "src/missing.test.ts", change: "create" },
    ];
    result.tickets[0]!.provedBy.testPath = "src/missing.test.ts";

    const reasons = await reasonsToRefuseHandoffGrounding(result, {
      projectRoot: root,
      tickets: aSingleTicket(),
    });

    expect(reasons).toEqual([
      "Ticket 1 marks src/missing.ts as edit, but no such file exists in the project and none of its blockers creates it; mark it create, name a file that exists, or edit a file one of its blockers (directly or through their own blockers) marks as create.",
    ]);
  });

  it("refuses a path two tickets create, naming both and telling the blocked one to mark it edit", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(3, { [EXPORT_TEST]: "create" }, EXPORT_TEST, [
            { blocker: 1, createdPath: EXPORT },
          ]),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 3, blockedBy: [1] },
        ],
      },
    );

    expect(reasons).toEqual([
      `Tickets 1 and 3 both mark ${EXPORT_TEST} as create; only one ticket may create a path. Ticket 1 comes first (an earlier wave of the Blocked-by graph, or the lower number within a wave), so it keeps the create. Ticket 3 is blocked by ticket 1, so mark ${EXPORT_TEST} as edit in ticket 3: a ticket may edit a file one of its blockers creates.`,
    ]);
  });

  it("orders two creators by wave before number, and says when the later one is not blocked by the first", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });
    const one = "backend/one.go";
    const shared = "backend/shared.go";
    const threeTest = "backend/three_test.go";

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(1, { [one]: "create" }, one),
          aTicket(2, { [shared]: "create" }, shared, [
            { blocker: 1, createdPath: one },
          ]),
          aTicket(3, { [shared]: "create", [threeTest]: "create" }, threeTest),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 2, blockedBy: [1] },
          { number: 3, blockedBy: [] },
        ],
      },
    );

    expect(reasons).toEqual([
      `Tickets 3 and 2 both mark ${shared} as create; only one ticket may create a path. Ticket 3 comes first (an earlier wave of the Blocked-by graph, or the lower number within a wave), so it keeps the create. Ticket 2 may mark it edit only when it is blocked by ticket 3, directly or through its blockers, and it is not; drop it from ticket 2's filesToChange, or have ticket 2 create a file of its own beside it.`,
    ]);
  });
});

/**
 * One ticket blocked by ticket 1, its single `buildsOn` entry a citation form
 * naming `citation` verbatim (no other validation applied), proved by
 * `README.md`.
 */
function aCitationBuildsOnTicket(citation: string): ScoutTicket {
  return {
    number: 2,
    filesToChange: [],
    reach: [],
    buildsOnFiles: [],
    facts: [],
    buildsOn: [
      {
        blocker: 1,
        provides: "What ticket 1 already wrote.",
        citation,
        createdPath: null,
        editedPath: null,
        symbol: null,
        check: "true",
      },
    ],
    rules: [],
    twoLensReview: null,
    provedBy: { testPath: null, command: "true" },
  };
}

describe("reasonsToRefuseHandoffGrounding's buildsOn citation syntax check", () => {
  /** Ticket 1, unblocked, planning no files, proved by its command alone. */
  function blockerTicket(): ScoutTicket {
    return aTicket(1, {}, null, [], "true");
  }

  const TICKETS: GroundedHandoffTicket[] = [
    { number: 1, blockedBy: [] },
    { number: 2, blockedBy: [1] },
  ];

  it("refuses a buildsOn citation with a `..` segment, even when the path it resolves to exists", async () => {
    // src/x/../a.ts resolves to src/a.ts, which exists — so checkCitation's
    // own resolve-then-compare check would accept it; the syntax check must
    // catch the `..` on shape alone, before that happens.
    const root = repos.create({
      files: { "src/a.ts": "export const a = 1;\n" },
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [blockerTicket(), aCitationBuildsOnTicket("src/x/../a.ts:1")],
      },
      { projectRoot: root, tickets: TICKETS },
    );

    expect(reasons).toEqual([
      `Ticket 2's buildsOn on ticket 1 cites "src/x/../a.ts:1", whose path is not relative to the project root or steps outside it; cite a path with no leading /, ~ or drive letter and no .. segment.`,
    ]);
  });

  it("refuses an absolute buildsOn citation", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [blockerTicket(), aCitationBuildsOnTicket("/abs/a.ts:1")],
      },
      { projectRoot: root, tickets: TICKETS },
    );

    expect(reasons).toEqual(
      expect.arrayContaining([
        `Ticket 2's buildsOn on ticket 1 cites "/abs/a.ts:1", whose path is not relative to the project root or steps outside it; cite a path with no leading /, ~ or drive letter and no .. segment.`,
      ]),
    );
  });

  it("refuses a buildsOn citation whose line range runs backwards", async () => {
    const root = repos.create({
      files: { "README.md": "# Marathon\nSecond line\n" },
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [blockerTicket(), aCitationBuildsOnTicket("README.md:2-1")],
      },
      { projectRoot: root, tickets: TICKETS },
    );

    expect(reasons).toEqual(
      expect.arrayContaining([
        `Ticket 2's buildsOn on ticket 1 cites "README.md:2-1", whose line range ends before it starts; cite a range from its first line to its last.`,
      ]),
    );
  });

  it("accepts a valid buildsOn citation", async () => {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [blockerTicket(), aCitationBuildsOnTicket("README.md:1")],
      },
      { projectRoot: root, tickets: TICKETS },
    );

    expect(reasons).toEqual([]);
  });
});

describe("leading-slash handoff citations", () => {
  it("refuses a leading-slash buildsOnFiles citation", async () => {
    const root = repos.create({
      files: { "src/a.ts": "export const a = 1;\n" },
    });
    const ticket = aTicket(1, {}, null, [], "true");
    ticket.buildsOnFiles = ["/src/a.ts:1"];

    const reasons = await reasonsToRefuseHandoffGrounding(
      { delegationProposals: NO_DELEGATION_PROPOSALS, tickets: [ticket] },
      { projectRoot: root, tickets: [{ number: 1, blockedBy: [] }] },
    );

    expect(reasons).toEqual([
      'Citation "/src/a.ts:1" points outside the project; cite a path relative to the project root.',
    ]);
  });

  it("refuses a leading-slash facts citation", async () => {
    const root = repos.create({
      files: { "src/a.ts": "export const a = 1;\n" },
    });
    const ticket = aTicket(1, {}, null, [], "true");
    ticket.facts = [{ statement: "A fact.", citation: "/src/a.ts:1" }];

    const reasons = await reasonsToRefuseHandoffGrounding(
      { delegationProposals: NO_DELEGATION_PROPOSALS, tickets: [ticket] },
      { projectRoot: root, tickets: [{ number: 1, blockedBy: [] }] },
    );

    expect(reasons).toEqual([
      'Citation "/src/a.ts:1" points outside the project; cite a path relative to the project root.',
    ]);
  });
});

describe("reasonsToRefuseHandoffGrounding on a check or command whose path ignores its own cd", () => {
  /** The third run's tickets 3 and 4: 3 creates the export and its test, 4 extends the test. */
  async function refuseTicket4(
    check: string,
    command = "cd backend && go test ./export/... -v",
  ): Promise<string[]> {
    const root = repos.create({ files: { "README.md": "# Marathon\n" } });
    return reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            3,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(
            4,
            { [EXPORT_TEST]: "edit" },
            EXPORT_TEST,
            [{ blocker: 3, createdPath: EXPORT_TEST, check }],
            command,
          ),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 3, blockedBy: [] },
          { number: 4, blockedBy: [3] },
        ],
      },
    );
  }

  it("refuses the third run's check, naming the ticket, the blocker and the path", async () => {
    const reasons = await refuseTicket4(
      "cd backend && go test ./export/... && grep -n 'func Test' backend/export/export_test.go",
    );

    expect(reasons).toEqual([
      "Ticket 4's buildsOn check on ticket 3 runs `cd backend` and then names backend/export/export_test.go; after `cd backend`, paths are relative to backend, so it would look for backend/backend/export/export_test.go. Write it as export/export_test.go, or run the command from the repository root without the cd.",
    ]);
  });

  it.each([
    [
      "a leading ./ and a trailing slash on the folder",
      "cd ./backend/ && grep -n x backend/export/export.go",
    ],
    ["a ; instead of &&", "cd backend; grep -n x backend/export/export.go"],
    ["a quoted path", "cd backend && grep -n x 'backend/export/export.go'"],
    [
      "a ./ in front of the path",
      "cd backend && grep -n x ./backend/export/export.go",
    ],
  ])("refuses it with %s", async (_label, check) => {
    const reasons = await refuseTicket4(check);

    expect(reasons).toEqual([
      expect.stringContaining(
        "Ticket 4's buildsOn check on ticket 3 runs `cd backend` and then names backend/export/export.go; after `cd backend`, paths are relative to backend",
      ),
    ]);
  });

  it.each([
    [
      "a cd whose paths are relative to it",
      "cd backend && go test ./export/...",
    ],
    ["a root path with no cd", "grep -n x backend/export/export.go"],
    ["a word that holds the folder only mid-word", "cd a && ls b/a/x"],
    [
      "a root path after a second cd back to the root",
      "cd backend && go vet ./export/... && cd .. && grep -n x backend/export/export.go",
    ],
  ])("accepts %s", async (_label, check) => {
    expect(await refuseTicket4(check)).toEqual([]);
  });

  it.each([
    [
      "Django's mysite/mysite/",
      "mysite",
      "mysite/mysite/settings.py",
      "cd mysite && grep -n INSTALLED_APPS mysite/settings.py",
    ],
    [
      "a package named like its folder",
      "api",
      "api/api/tests/test_export.py",
      "cd api && pytest api/tests/test_export.py",
    ],
  ])(
    "accepts a path after cd when the project really nests the folder: %s",
    async (_label, dir, nested, command) => {
      const root = repos.create({ files: { [nested]: "x = 1\n" } });

      const reasons = await reasonsToRefuseHandoffGrounding(
        {
          delegationProposals: NO_DELEGATION_PROPOSALS,
          tickets: [
            aTicket(
              1,
              { [`${dir}/new_test.py`]: "create" },
              `${dir}/new_test.py`,
              [],
              command,
            ),
          ],
        },
        { projectRoot: root, tickets: aSingleTicket() },
      );

      expect(reasons).toEqual([]);
    },
  );

  it("still refuses the third run's check in a project with a backend/ folder but no backend/backend/", async () => {
    const root = repos.create({
      files: { "backend/go.mod": "module backend\n" },
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            3,
            { [EXPORT]: "create", [EXPORT_TEST]: "create" },
            EXPORT_TEST,
          ),
          aTicket(4, { [EXPORT_TEST]: "edit" }, EXPORT_TEST, [
            {
              blocker: 3,
              createdPath: EXPORT_TEST,
              check:
                "cd backend && go test ./export/... && grep -n 'func Test' backend/export/export_test.go",
            },
          ]),
        ],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 3, blockedBy: [] },
          { number: 4, blockedBy: [3] },
        ],
      },
    );

    expect(reasons).toEqual([
      expect.stringContaining(
        "Ticket 4's buildsOn check on ticket 3 runs `cd backend` and then names backend/export/export_test.go",
      ),
    ]);
  });

  it("suggests the folder itself for a bare <dir>/, never an empty path", async () => {
    const reasons = await refuseTicket4("cd backend && ls backend/");

    expect(reasons).toEqual([
      "Ticket 4's buildsOn check on ticket 3 runs `cd backend` and then names backend/; after `cd backend`, paths are relative to backend, so it would look for backend/backend/. Write it as . (the folder the cd moved into), or run the command from the repository root without the cd.",
    ]);
  });

  it("applies the same rule to provedBy.command", async () => {
    const reasons = await refuseTicket4(
      "test -f backend/export/export_test.go",
      "cd backend && go test ./export/... && grep -n 'func Test' backend/export/export_test.go",
    );

    expect(reasons).toEqual([
      "Ticket 4's provedBy.command runs `cd backend` and then names backend/export/export_test.go; after `cd backend`, paths are relative to backend, so it would look for backend/backend/export/export_test.go. Write it as export/export_test.go, or run the command from the repository root without the cd.",
    ]);
  });
});

describe("reasonsToRefuseHandoffGrounding on what counts as a proof", () => {
  it("refuses the third run's ticket 1: proved by the openapi.yaml it edits, with a parse that passes today", async () => {
    const root = repos.create({
      files: { "api/openapi.yaml": "openapi: 3.0.3\n" },
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { "api/openapi.yaml": "edit" },
            "api/openapi.yaml",
            [],
            "cd frontend && npx openapi-typescript ../api/openapi.yaml -o /dev/null",
          ),
        ],
      },
      { projectRoot: root, tickets: aSingleTicket() },
    );

    expect(reasons).toEqual([
      "Ticket 1 is proved by api/openapi.yaml, a file it edits that is not a test by its name (a source file named *_test.*, *_spec.*, *.test.*, *.spec.* or test_*, or one under a __tests__/, test/, tests/, Tests/, *.Tests/ or spec/ folder), so it would pass before the change as well as after. The proof must be a test, or a command that fails on the current commit (a build, or a grep for what the ticket adds), with a test path the ticket creates or edits; when the spec rules out tests for this kind of change, set testPath to null and give that command alone.",
    ]);
  });

  it("accepts a null testPath on a ticket that changes files, and still applies the cd rule to its command", async () => {
    const root = repos.create({
      files: { "backend/server/server.go": "package server\n" },
    });
    const accepted = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { "backend/server/server.go": "edit" },
            null,
            [],
            "cd backend && go build ./...",
          ),
        ],
      },
      { projectRoot: root, tickets: aSingleTicket() },
    );
    const refused = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [
          aTicket(
            1,
            { "backend/server/server.go": "edit" },
            null,
            [],
            "cd backend && grep -n Export backend/server/server.go",
          ),
        ],
      },
      { projectRoot: root, tickets: aSingleTicket() },
    );

    expect(accepted).toEqual([]);
    expect(refused).toEqual([
      expect.stringContaining(
        "Ticket 1's provedBy.command runs `cd backend` and then names backend/server/server.go",
      ),
    ]);
  });

  it.each([
    [
      "a _test.go it creates",
      { [EXPORT]: "create", [EXPORT_TEST]: "create" },
      EXPORT_TEST,
    ],
    [
      "a foo.spec.ts it edits",
      { "src/foo.ts": "edit", "src/foo.spec.ts": "edit" },
      "src/foo.spec.ts",
    ],
    [
      "a file under tests/ it edits",
      { "app/export.py": "edit", "tests/helpers.py": "edit" },
      "tests/helpers.py",
    ],
    [
      "a non-test file it creates",
      { "backend/export/check.go": "create" },
      "backend/export/check.go",
    ],
  ] as const)("accepts %s", async (_label, files, testPath) => {
    const root = repos.create({
      files: {
        "src/foo.ts": "export const foo = 1;\n",
        "src/foo.spec.ts": "import { foo } from './foo';\n",
        "app/export.py": "def export(): pass\n",
        "tests/helpers.py": "def helper(): pass\n",
      },
    });

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [aTicket(1, { ...files }, testPath)],
      },
      { projectRoot: root, tickets: aSingleTicket() },
    );

    expect(reasons).toEqual([]);
  });
});

describe("isTestFileByName", () => {
  it.each([
    "backend/export/export_test.go",
    "src/a.test.ts",
    "src/a.test.tsx",
    "web/a.spec.js",
    "pkg/test_export.py",
    "pkg/export_test.py",
    "src/__tests__/a.ts",
    "tests/helpers.py",
    "src/test/java/ExportIT.java",
    "spec/models/user_spec.rb",
    "app/spec/support/helpers.rb",
    "Tests/FooTests/FooTests.swift",
    "MyApp.Tests/UnitTest1.cs",
    "lib/foo_test.exs",
  ])("counts %s as a test", (candidate) => {
    expect(isTestFileByName(candidate)).toBe(true);
  });

  it.each([
    "api/openapi.yaml",
    "backend/generated/api/api.gen.go",
    "frontend/src/api/schema.d.ts",
    "src/latest/a.ts",
    "src/contest.ts",
    "pkg/attest_export.py",
    "docker-compose.test.yml",
    "src/test/resources/application.yml",
    "tests/fixtures/export.json",
  ])("does not count %s as a test", (candidate) => {
    expect(isTestFileByName(candidate)).toBe(false);
  });
});

/** The bare one-ticket result with `reach` declared on its ticket. */
function aResultReaching(
  reach: { symbol: string }[],
  filesToChange: { path: string; change: "create" | "edit" }[] = [],
): ReturnType<typeof aHandoffScoutResult> {
  const result = aBareResult();
  return {
    delegationProposals: NO_DELEGATION_PROPOSALS,
    tickets: [
      {
        ...result.tickets[0]!,
        filesToChange,
        reach,
        provedBy: { testPath: null, command: "npm test" },
      },
    ],
  };
}

const EXPORT_FOLDER_FILES: Record<string, string> = {
  "src/a.ts": "export const exportFolder = 1;\n",
  "src/b.ts": "import { exportFolder } from './a';\n",
  "src/c.ts": "console.log(exportFolder);\n",
};

describe("measureReach", () => {
  it("measureReach counts tracked files only", async () => {
    const root = repos.create({
      files: { ...EXPORT_FOLDER_FILES, "src/d.ts": "exportFolderTwo\n" },
    });

    expect(await measureReach(root, "exportFolder")).toBe(3);
    expect(await measureReach(root, "noSuchSymbol")).toBe(0);
  });

  it("does not count a file the repository does not track", async () => {
    const root = repos.create({
      files: { "src/a.ts": "const exportFolder = 1;\n" },
      gitignore: "ignored.ts\n",
    });
    writeFileSync(path.join(root, "ignored.ts"), "exportFolder\n");
    writeFileSync(path.join(root, "untracked.ts"), "exportFolder\n");

    expect(await measureReach(root, "exportFolder")).toBe(1);
  });

  it("throws ReachUnmeasurable where it cannot search", async () => {
    const folder = repos.plainFolder({ "a.ts": "exportFolder\n" });

    const failure = await measureReach(folder, "exportFolder").catch(
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ReachUnmeasurable);
    expect((failure as ReachUnmeasurable).exitCode).not.toBe(0);
    expect((failure as ReachUnmeasurable).stderr).not.toBe("");
  });

  it("turns an unmeasurable reach into a refusal reason in the check", async () => {
    const folder = repos.plainFolder({ "a.ts": "exportFolder\n" });

    const reasons = await reasonsToRefuseHandoffGrounding(
      aResultReaching([{ symbol: "exportFolder" }]),
      {
        projectRoot: folder,
        tickets: aSingleTicket(),
      },
    );

    expect(reasons).toEqual([
      expect.stringMatching(
        /^Ticket 1's reach `exportFolder` could not be checked: git grep exited \d+\.$/,
      ),
    ]);
  });
});

const RULE_FIXTURE_FILES: Record<string, string> = {
  "CLAUDE.md": "# Rules\nAlways test.\nNever skip.\n",
  ".claude/rules/versioning.md": [
    "---",
    'paths: ["web/**/*"]',
    "---",
    "Bump the version.",
    "Update the env example.",
    "Keep the changelog.",
    "Tag the release.",
    "Done.",
    "",
  ].join("\n"),
  "web/package.json": "{}\n",
  "web/.env.example": "A=1\n",
  "src/a.ts": "export {};\n",
  "docs/rules.md": "# Docs\n",
};

type RuleTicket = ReturnType<typeof aHandoffScoutResult>["tickets"][number];

/** A one-ticket result changing `files`, with `tweak` applied to the ticket and the proposals. */
function aRuleClaim(
  files: string[],
  tweak: (
    ticket: RuleTicket,
    result: ReturnType<typeof aHandoffScoutResult>,
  ) => void = () => {},
): ReturnType<typeof aHandoffScoutResult> {
  const result = aBareResult();
  const ticket = result.tickets[0]!;
  ticket.filesToChange = files.map((file) => ({
    path: file,
    change: "edit" as const,
  }));
  ticket.provedBy = { testPath: null, command: "npm test" };
  tweak(ticket, result);
  return result;
}

const VERSIONING = ".claude/rules/versioning.md";
const BOTH_SOURCES = "`CLAUDE.md`, `.claude/rules/versioning.md`";
const notInSource = (citation: string) =>
  `Ticket 1's rule citation "${citation}" is not in one of the repository's rule sources; cite a line of ${BOTH_SOURCES}.`;
const noEntryFor = (files: string) =>
  `Ticket 1 changes ${files}, which ${VERSIONING}'s paths: globs match, but its rules has no entry citing ${VERSIONING}; read it and give one entry, with requiredFiles: [] if it requires no files of this ticket.`;
const rule = (citation: string, requiredFiles: string[] = []) => ({
  citation,
  statement: "A rule.",
  requiredFiles,
});

describe("reasonsToRefuseHandoffGrounding on rule claims", () => {
  async function refusals(
    result: ReturnType<typeof aHandoffScoutResult>,
    options: { ruleSources?: RuleSource[] } = {},
  ): Promise<string[]> {
    const root = repos.create({ files: RULE_FIXTURE_FILES });
    return reasonsToRefuseHandoffGrounding(result, {
      projectRoot: root,
      tickets: aSingleTicket(),
      ...options,
    });
  }

  it("accepts silence on a ticket no glob matches", async () => {
    expect(await refusals(aRuleClaim(["src/a.ts"]))).toEqual([]);
  });

  it("refuses silence on a glob-matched source (R5)", async () => {
    expect(await refusals(aRuleClaim(["web/package.json"]))).toEqual([
      noEntryFor("`web/package.json`"),
    ]);
  });

  it("refuses silence on a dot-file the glob matches (R5)", async () => {
    expect(await refusals(aRuleClaim(["web/.env.example"]))).toEqual([
      noEntryFor("`web/.env.example`"),
    ]);
  });

  it("accepts an entry with required files", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3-5`, ["web/package.json"])];
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("accepts an entry with no required files", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`)];
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("accepts an entry for an unconditional source beside the glob-matched one", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`), rule("CLAUDE.md:2")];
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("matches only filesToChange, never buildsOnFiles", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.buildsOnFiles = ["web/package.json:1"];
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("refuses a glob-matched source cited by a ticket it does not match (R3)", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`)];
    });
    expect(await refusals(claim)).toEqual([
      `Ticket 1 cites ${VERSIONING}, whose paths: globs (\`web/**/*\`) match none of its filesToChange; drop that entry, or cite a rule that applies to this ticket.`,
    ]);
  });

  it("refuses a citation in a file that is not a rule source (R1)", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`), rule("docs/rules.md:1")];
    });
    expect(await refusals(claim)).toEqual([notInSource("docs/rules.md:1")]);
  });

  it("refuses a line past the file's end (R2) and does not count it as silence", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:40`)];
    });
    expect(await refusals(claim)).toEqual([
      `Citation "${VERSIONING}:40" cites line 40, but ${VERSIONING} has 8 lines.`,
    ]);
  });

  it("refuses a rule source cited without a line (R2), in checkCitation's words", async () => {
    const root = repos.create({ files: RULE_FIXTURE_FILES });
    const problem = checkCitation(root, "CLAUDE.md");
    expect(problem).not.toBeNull();
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.rules = [rule("CLAUDE.md")];
    });
    expect(await refusals(claim)).toEqual([problem]);
  });

  it("refuses a non-source cited without a line (R1)", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.rules = [rule("docs/rules.md")];
    });
    expect(await refusals(claim)).toEqual([notInSource("docs/rules.md")]);
  });

  const notAFile = (citation: string, file: string) =>
    `Ticket 1's rule ${citation} requires ${file}, which is not a file in the repository; list existing files, relative to the root. A rule that requires creating a new file cannot be claimed yet.`;

  it("refuses a required file that does not exist (R4)", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`, ["web/missing.json"])];
    });
    expect(await refusals(claim)).toEqual([
      notAFile(`${VERSIONING}:3`, "web/missing.json"),
    ]);
  });

  it("refuses a required file outside the root (R4)", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`, ["../outside.json"])];
    });
    expect(await refusals(claim)).toEqual([
      notAFile(`${VERSIONING}:3`, "../outside.json"),
    ]);
  });

  it("refuses a required file that is a folder (R4)", async () => {
    const claim = aRuleClaim(["web/package.json"], (ticket) => {
      ticket.rules = [rule(`${VERSIONING}:3`, ["web"])];
    });
    expect(await refusals(claim)).toEqual([notAFile(`${VERSIONING}:3`, "web")]);
  });

  it("checks required files even for an unconditional source (R4)", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.rules = [rule("CLAUDE.md:2", ["nope.ts"])];
    });
    expect(await refusals(claim)).toEqual([notAFile("CLAUDE.md:2", "nope.ts")]);
  });

  it("refuses a twoLensReview citation outside the rule sources (R1)", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.twoLensReview = { citation: "README.md:1" };
    });
    expect(await refusals(claim)).toEqual([
      `Ticket 1's twoLensReview citation "README.md:1" is not in one of the repository's rule sources; cite a line of ${BOTH_SOURCES}, or set twoLensReview to null.`,
    ]);
  });

  it("accepts a twoLensReview citation into a rule source", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.twoLensReview = { citation: "CLAUDE.md:2" };
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("refuses a proposal citing a line past the file's end (R2)", async () => {
    const claim = aRuleClaim(["src/a.ts"], (_ticket, result) => {
      result.delegationProposals = {
        ...NO_DELEGATION_PROPOSALS,
        pruneCommand: { command: "just prune", citation: "CLAUDE.md:9" },
      };
    });
    expect(await refusals(claim)).toEqual([
      `Citation "CLAUDE.md:9" cites line 9, but CLAUDE.md has 3 lines.`,
    ]);
  });

  it("refuses a proposal citing a non-source (R1), naming the slot", async () => {
    const claim = aRuleClaim(["src/a.ts"], (_ticket, result) => {
      result.delegationProposals = {
        ...NO_DELEGATION_PROPOSALS,
        preflight: { citation: "docs/rules.md:1" },
        reviewRule: { citation: "docs/rules.md:1" },
      };
    });
    expect(await refusals(claim)).toEqual([
      `The delegationProposals.reviewRule citation "docs/rules.md:1" is not in one of the repository's rule sources; cite a line of ${BOTH_SOURCES}, or set reviewRule to null.`,
      `The delegationProposals.preflight citation "docs/rules.md:1" is not in one of the repository's rule sources; cite a line of ${BOTH_SOURCES}, or set preflight to null.`,
    ]);
  });

  it("does not apply R3 to a proposal citing a glob-matched source", async () => {
    const claim = aRuleClaim(["src/a.ts"], (_ticket, result) => {
      result.delegationProposals = {
        ...NO_DELEGATION_PROPOSALS,
        maxTicketsInFlight: { value: 2, citation: `${VERSIONING}:2` },
      };
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("words R1 for a repository with no rule sources", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.rules = [rule("CLAUDE.md:1")];
    });
    expect(await refusals(claim, { ruleSources: [] })).toEqual([
      `Ticket 1's rule citation "CLAUDE.md:1" is not in one of the repository's rule sources; the repository has no rule sources, so leave rules empty, twoLensReview null and every delegationProposals slot null.`,
    ]);
  });

  it("does not apply R3 to a twoLensReview citing a glob-matched source", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.twoLensReview = { citation: `${VERSIONING}:2` };
    });
    expect(await refusals(claim)).toEqual([]);
  });

  it("words R1 for a twoLensReview in a repository with no rule sources", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.twoLensReview = { citation: "CLAUDE.md:1" };
    });
    expect(await refusals(claim, { ruleSources: [] })).toEqual([
      `Ticket 1's twoLensReview citation "CLAUDE.md:1" is not in one of the repository's rule sources; the repository has no rule sources, so leave rules empty, twoLensReview null and every delegationProposals slot null.`,
    ]);
  });

  it("words R1 for a proposal in a repository with no rule sources", async () => {
    const claim = aRuleClaim(["src/a.ts"], (_ticket, result) => {
      result.delegationProposals = {
        ...NO_DELEGATION_PROPOSALS,
        reviewRule: { citation: "CLAUDE.md:1" },
      };
    });
    expect(await refusals(claim, { ruleSources: [] })).toEqual([
      `The delegationProposals.reviewRule citation "CLAUDE.md:1" is not in one of the repository's rule sources; the repository has no rule sources, so leave rules empty, twoLensReview null and every delegationProposals slot null.`,
    ]);
  });

  it("reports each failing claim on its own, even with the same citation", async () => {
    const claim = aRuleClaim(["src/a.ts"], (ticket) => {
      ticket.rules = [rule("docs/rules.md:1"), rule("docs/rules.md:1")];
    });
    expect(await refusals(claim)).toEqual([
      notInSource("docs/rules.md:1"),
      notInSource("docs/rules.md:1"),
    ]);
  });

  it("checks rule claims against the rule sources it is given, not the disk", async () => {
    const claim = () =>
      aRuleClaim(["web/package.json"], (ticket) => {
        ticket.rules = [rule(`${VERSIONING}:3`)];
      });
    const given: RuleSource[] = [
      { path: "CLAUDE.md", globs: null, lineCount: 3 },
    ];

    const refused = await refusals(claim(), { ruleSources: given });
    const collected = await refusals(claim());

    expect(refused).toEqual([
      `Ticket 1's rule citation "${VERSIONING}:3" is not in one of the repository's rule sources; cite a line of \`CLAUDE.md\`.`,
    ]);
    expect(collected).toEqual([]);
  });

  it("seam: every rules, two-lens and proposal shape the handoff prompt describes passes the rule checks", async () => {
    const shapes: [
      string,
      string[],
      (
        ticket: RuleTicket,
        result: ReturnType<typeof aHandoffScoutResult>,
      ) => void,
    ][] = [
      [
        "a rule with required files",
        ["web/package.json"],
        (t) => {
          t.rules = [rule(`${VERSIONING}:3-5`, ["web/package.json"])];
        },
      ],
      [
        "a rule with requiredFiles empty",
        ["web/package.json"],
        (t) => {
          t.rules = [rule(`${VERSIONING}:3`)];
        },
      ],
      [
        "twoLensReview null",
        ["src/a.ts"],
        (t) => {
          t.twoLensReview = null;
        },
      ],
      [
        "twoLensReview set",
        ["src/a.ts"],
        (t) => {
          t.twoLensReview = { citation: "CLAUDE.md:2" };
        },
      ],
      [
        "proposals all null",
        ["src/a.ts"],
        (_t, r) => {
          r.delegationProposals = NO_DELEGATION_PROPOSALS;
        },
      ],
      [
        "proposals all set",
        ["src/a.ts"],
        (_t, r) => {
          r.delegationProposals = {
            maxTicketsInFlight: { value: 3, citation: "CLAUDE.md:1" },
            pruneCommand: { command: "just prune", citation: "CLAUDE.md:2" },
            reviewRule: { citation: "CLAUDE.md:2-3" },
            preflight: { citation: `${VERSIONING}:4` },
          };
        },
      ],
    ];
    for (const [name, files, tweak] of shapes) {
      expect(await refusals(aRuleClaim(files, tweak)), name).toEqual([]);
    }
  });
});

describe("reasonsToRefuseHandoffGrounding on a reach", () => {
  const notOneIdentifier = (symbol: string) =>
    `Ticket 1's reach \`${symbol}\` is not one identifier; give a single name such as \`exportFolder\`.`;
  const noTrackedFile = (symbol: string) =>
    `Ticket 1 declares a reach for \`${symbol}\`, which no tracked file contains; a reach is for a symbol that exists in the repository today. Spell it as the code does, or drop the reach.`;
  const twice = (symbol: string) =>
    `Ticket 1 declares the reach \`${symbol}\` twice.`;

  it.each([
    { name: "an empty reach", reach: [], expected: [] },
    {
      name: "a symbol in many committed files",
      reach: ["exportFolder"],
      expected: [],
    },
    {
      name: "a symbol with a space",
      reach: ["export Folder"],
      expected: [notOneIdentifier("export Folder")],
    },
    {
      name: "a dotted symbol",
      reach: ["a.b"],
      expected: [notOneIdentifier("a.b")],
    },
    {
      name: "a dollar symbol",
      reach: ["$foo"],
      expected: [notOneIdentifier("$foo")],
    },
    {
      name: "an option-looking symbol",
      reach: ["-O"],
      expected: [notOneIdentifier("-O")],
    },
    {
      name: "a symbol no file holds",
      reach: ["exportFoldr"],
      expected: [noTrackedFile("exportFoldr")],
    },
    {
      name: "a repeated symbol",
      reach: ["exportFolder", "exportFolder"],
      expected: [twice("exportFolder")],
    },
    {
      name: "an invalid symbol twice",
      reach: ["a b", "a b"],
      expected: [notOneIdentifier("a b"), notOneIdentifier("a b")],
    },
    {
      name: "invalid twice, then a symbol no file holds three times",
      reach: ["a b", "a b", "exportFoldr", "exportFoldr", "exportFoldr"],
      expected: [
        notOneIdentifier("a b"),
        notOneIdentifier("a b"),
        noTrackedFile("exportFoldr"),
        twice("exportFoldr"),
      ],
    },
  ])(
    "gives $name exactly the reasons of the table",
    async ({ reach, expected }) => {
      const root = repos.create({ files: EXPORT_FOLDER_FILES });

      const reasons = await reasonsToRefuseHandoffGrounding(
        aResultReaching(reach.map((symbol) => ({ symbol }))),
        { projectRoot: root, tickets: aSingleTicket() },
      );

      expect(reasons).toEqual(expected);
    },
  );

  it("refuses a symbol only an untracked or ignored file holds", async () => {
    const root = repos.create({
      files: { "src/a.ts": "x\n" },
      gitignore: "ignored.ts\n",
    });
    writeFileSync(path.join(root, "ignored.ts"), "onlyIgnored\n");
    writeFileSync(path.join(root, "untracked.ts"), "onlyUntracked\n");

    const reasons = await reasonsToRefuseHandoffGrounding(
      aResultReaching([{ symbol: "onlyIgnored" }, { symbol: "onlyUntracked" }]),
      { projectRoot: root, tickets: aSingleTicket() },
    );

    expect(reasons).toEqual([
      noTrackedFile("onlyIgnored"),
      noTrackedFile("onlyUntracked"),
    ]);
  });

  it("checks each ticket's reach on its own and numbers its reasons by ticket", async () => {
    const root = repos.create({ files: EXPORT_FOLDER_FILES });
    const first = aResultReaching([{ symbol: "exportFolder" }]).tickets[0]!;
    const result = {
      delegationProposals: NO_DELEGATION_PROPOSALS,
      tickets: [
        first,
        {
          ...first,
          number: 2,
          reach: [{ symbol: "exportFolder" }, { symbol: "a b" }],
        },
      ],
    };

    const reasons = await reasonsToRefuseHandoffGrounding(result, {
      projectRoot: root,
      tickets: [
        { number: 1, blockedBy: [] },
        { number: 2, blockedBy: [] },
      ],
    });

    expect(reasons).toEqual([
      "Ticket 2's reach `a b` is not one identifier; give a single name such as `exportFolder`.",
    ]);
  });

  describe("on the second of two tickets", () => {
    const BOTH_TICKETS = [
      { number: 1, blockedBy: [] },
      { number: 2, blockedBy: [] },
    ];

    function refuseSecondTicketReaching(
      projectRoot: string,
      reach: string[],
    ): Promise<string[]> {
      const first = aResultReaching([{ symbol: "exportFolder" }]).tickets[0]!;
      return reasonsToRefuseHandoffGrounding(
        {
          delegationProposals: NO_DELEGATION_PROPOSALS,
          tickets: [
            first,
            { ...first, number: 2, reach: reach.map((symbol) => ({ symbol })) },
          ],
        },
        { projectRoot, tickets: BOTH_TICKETS },
      );
    }

    it("numbers the twice reason by ticket 2", async () => {
      const root = repos.create({ files: EXPORT_FOLDER_FILES });

      const reasons = await refuseSecondTicketReaching(root, [
        "exportFolder",
        "exportFolder",
      ]);

      expect(reasons).toEqual([
        "Ticket 2 declares the reach `exportFolder` twice.",
      ]);
    });

    it("numbers the no-tracked-file reason by ticket 2", async () => {
      const root = repos.create({ files: EXPORT_FOLDER_FILES });

      const reasons = await refuseSecondTicketReaching(root, ["exportFoldr"]);

      expect(reasons).toEqual([
        "Ticket 2 declares a reach for `exportFoldr`, which no tracked file contains; a reach is for a symbol that exists in the repository today. Spell it as the code does, or drop the reach.",
      ]);
    });

    it("numbers the could-not-check reason by ticket 2", async () => {
      const folder = repos.plainFolder({ "a.ts": "exportFolder\n" });
      const first = aResultReaching([]).tickets[0]!;

      const reasons = await reasonsToRefuseHandoffGrounding(
        {
          delegationProposals: NO_DELEGATION_PROPOSALS,
          tickets: [
            first,
            { ...first, number: 2, reach: [{ symbol: "exportFolder" }] },
          ],
        },
        { projectRoot: folder, tickets: BOTH_TICKETS },
      );

      expect(reasons).toEqual([
        "Ticket 2's reach `exportFolder` could not be checked: git grep exited 128.",
      ]);
    });
  });

  it("lets two tickets both reach one symbol without a twice reason", async () => {
    const root = repos.create({ files: EXPORT_FOLDER_FILES });
    const first = aResultReaching([{ symbol: "exportFolder" }]).tickets[0]!;

    const reasons = await reasonsToRefuseHandoffGrounding(
      {
        delegationProposals: NO_DELEGATION_PROPOSALS,
        tickets: [first, { ...first, number: 2 }],
      },
      {
        projectRoot: root,
        tickets: [
          { number: 1, blockedBy: [] },
          { number: 2, blockedBy: [] },
        ],
      },
    );

    expect(reasons).toEqual([]);
  });

  it("does not search for an invalid entry", async () => {
    const folder = repos.plainFolder();

    const reasons = await reasonsToRefuseHandoffGrounding(
      aResultReaching([{ symbol: "a b" }]),
      {
        projectRoot: folder,
        tickets: aSingleTicket(),
      },
    );

    expect(reasons).toEqual([notOneIdentifier("a b")]);
  });
});

describe("the reach seam", () => {
  it("accepts the reach the scout prompt describes for a rename", async () => {
    // As buildHandoffScoutPrompt tells the scout: a ticket that renames
    // something existing declares its symbol, lists one file it edits, and
    // does not list the other uses.
    const root = repos.create({ files: EXPORT_FOLDER_FILES });

    const reasons = await reasonsToRefuseHandoffGrounding(
      aResultReaching(
        [{ symbol: "exportFolder" }],
        [{ path: "src/a.ts", change: "edit" }],
      ),
      { projectRoot: root, tickets: aSingleTicket() },
    );

    expect(reasons).toEqual([]);
  });
});

describe("reasonsToRefuseHandoffGrounding on a root document the fact pack showed", () => {
  it("accepts an edit of, and a fact citing, a root document the fact pack showed", async () => {
    const root = repos.create({
      files: { "CLAUDE.md": "# Agent instructions\nBe brief.\n" },
    });
    const result = aBareResult();
    result.tickets[0]!.filesToChange = [
      { path: "CLAUDE.md", change: "edit" },
      { path: "test/fixture.test.ts", change: "create" },
    ];
    result.tickets[0]!.facts = [
      {
        statement: "The agent instructions ask for brevity.",
        citation: "CLAUDE.md:2",
      },
    ];

    const reasons = await reasonsToRefuseHandoffGrounding(result, {
      projectRoot: root,
      tickets: aSingleTicket(),
    });

    expect(reasons).toEqual([]);
  });
});

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

describe("clampHandoffGroundingCitations", () => {
  it("clampHandoffGroundingCitations returns a new result and leaves a frozen input untouched", () => {
    const root = repos.create({
      files: {
        "src/ingest/metrics.ts":
          Array.from({ length: 30 }, () => "x").join("\n") + "\n",
        "docs/adr/0003-queue.md":
          Array.from({ length: 9 }, () => "x").join("\n") + "\n",
      },
    });
    const result = aHandoffScoutResult();
    const ticket = result.tickets[1]!;
    ticket.buildsOnFiles = ["src/ingest/metrics.ts:25-99"];
    ticket.facts = [
      { statement: "Ingest lag.", citation: "src/ingest/metrics.ts:12-40" },
    ];
    ticket.buildsOn[0] = {
      ...ticket.buildsOn[0]!,
      citation: "docs/adr/0003-queue.md:5-10",
    };
    deepFreeze(result);

    const clamped = clampHandoffGroundingCitations(result, root);

    expect(clamped).not.toBe(result);
    const stored = clamped.tickets[1]!;
    expect(stored.buildsOnFiles).toEqual(["src/ingest/metrics.ts:25-30"]);
    expect(stored.facts[0]!.citation).toBe("src/ingest/metrics.ts:12-30");
    expect(stored.buildsOn[0]!.citation).toBe("docs/adr/0003-queue.md:5-9");
    expect(result.tickets[1]!.buildsOnFiles).toEqual([
      "src/ingest/metrics.ts:25-99",
    ]);
  });

  it("clamps rule, two-lens and proposal citations", () => {
    const root = repos.create({ files: RULE_FIXTURE_FILES });
    const result = aBareResult();
    result.tickets[0]!.rules = [
      {
        citation: ".claude/rules/versioning.md:6-20",
        statement: "Bump.",
        requiredFiles: [],
      },
    ];
    result.tickets[0]!.twoLensReview = null;
    result.delegationProposals = {
      ...NO_DELEGATION_PROPOSALS,
      reviewRule: { citation: "CLAUDE.md:2-9" },
    };
    deepFreeze(result);

    const clamped = clampHandoffGroundingCitations(result, root);

    expect(clamped.tickets[0]!.rules[0]!.citation).toBe(
      ".claude/rules/versioning.md:6-8",
    );
    expect(clamped.tickets[0]!.twoLensReview).toBeNull();
    expect(clamped.delegationProposals.reviewRule).toEqual({
      citation: "CLAUDE.md:2-3",
    });
    expect(clamped.delegationProposals.pruneCommand).toBeNull();
    expect(result.tickets[0]!.rules[0]!.citation).toBe(
      ".claude/rules/versioning.md:6-20",
    );
    expect(result.delegationProposals.reviewRule).toEqual({
      citation: "CLAUDE.md:2-9",
    });
  });

  it("clamps every delegationProposals slot's citation", () => {
    const root = repos.create({ files: RULE_FIXTURE_FILES });
    const result = aBareResult();
    result.delegationProposals = {
      maxTicketsInFlight: { value: 2, citation: "CLAUDE.md:2-9" },
      pruneCommand: { command: "just prune", citation: "CLAUDE.md:3-9" },
      preflight: { citation: ".claude/rules/versioning.md:6-20" },
      reviewRule: { citation: "CLAUDE.md:1-9" },
    };
    deepFreeze(result);

    const clamped = clampHandoffGroundingCitations(result, root);

    expect(clamped.delegationProposals).toEqual({
      maxTicketsInFlight: { value: 2, citation: "CLAUDE.md:2-3" },
      pruneCommand: { command: "just prune", citation: "CLAUDE.md:3" },
      preflight: { citation: ".claude/rules/versioning.md:6-8" },
      reviewRule: { citation: "CLAUDE.md:1-3" },
    });
  });

  it("clamps a two-lens citation past the file's end", () => {
    const root = repos.create({ files: RULE_FIXTURE_FILES });
    const result = aBareResult();
    result.tickets[0]!.twoLensReview = { citation: "CLAUDE.md:3-9" };

    const clamped = clampHandoffGroundingCitations(result, root);

    expect(clamped.tickets[0]!.twoLensReview).toEqual({
      citation: "CLAUDE.md:3",
    });
  });
});
