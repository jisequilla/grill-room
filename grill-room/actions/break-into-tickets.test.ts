import { rmSync } from "node:fs";

import { eq, sql } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it } from "vitest";

import { renderTicketFile } from "../server/export.js";
import {
  createFakeInterviewer,
  longChainTurns,
  rateLimitedTurn,
  unproducedInputsTurns,
} from "../server/interviewer/fake.js";
import {
  type BreakIntoTicketsRequest,
  MAX_HANDOFF_SCOUT_TICKETS,
  resetInterviewer,
  scriptInterviewer,
  type ScriptedTurn,
  setInterviewer,
} from "../server/interviewer/index.js";
import { buildPrompt } from "../server/interviewer/prompt.js";
import {
  type InputGap,
  type ProposedTicket,
  unproducedNote,
  unproducedReason,
  validateTicketSet,
} from "../server/tickets.js";
import { findLatestTurn } from "../server/turn-records.js";
import { MAX_TURN_RETRIES } from "../server/turn.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import { seedExploration } from "../test/exploration.js";
import { useTempGitRepos } from "../test/git-repos.js";
import breakIntoTickets from "./break-into-tickets.js";
import createSession from "./create-session.js";
import getSession from "./get-session.js";
import getSpec from "./get-spec.js";
import getTurn from "./get-turn.js";
import listConsistencyFindings from "./list-consistency-findings.js";
import listTickets from "./list-tickets.js";
import registerProject from "./register-project.js";
import synthesizeSpec, { withDepthSentence } from "./synthesize-spec.js";

function aSession() {
  return createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
  });
}

async function confirm(sessionId: string) {
  await getDb()
    .update(schema.sessions)
    .set({ state: "confirmed" })
    .where(eq(schema.sessions.id, sessionId));
}

const GOOD_SPEC_MARKDOWN = [
  "## Summary",
  "",
  "- Summary point 1.",
  "- Summary point 2.",
  "- Summary point 3.",
  "- Summary point 4.",
  "- Summary point 5.",
  "",
  "## Problem Statement",
  "",
  "A settled idea.",
  "",
  "## Solution",
  "",
  "A workspace.",
  "",
  "## User Stories",
  "",
  "1. As a user, I want a workspace, so that I can see what I am deciding.",
  "",
  "## Implementation Decisions",
  "",
  "- The shape is a workspace.",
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
  "- None.",
].join("\n");

/** A session confirmed and carrying a current spec, ready to break into tickets. */
async function aConfirmedSessionWithSpec(
  markdown: string = GOOD_SPEC_MARKDOWN,
): Promise<string> {
  const session = await aSession();
  await confirm(session.id);
  scriptInterviewer([{ kind: "synthesize-spec", result: { markdown } }]);
  await synthesizeSpec.run({ sessionId: session.id });
  return session.id;
}

/** Inserts a decision row directly, bypassing the interviewer and any round. */
async function insertDecision(
  sessionId: string,
  overrides: Partial<typeof schema.decisions.$inferInsert> & {
    id: string;
    key: string;
    questionTitle: string;
  },
) {
  const now = new Date().toISOString();
  await getDb()
    .insert(schema.decisions)
    .values({
      sessionId,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    });
}

function ticketsTurn(
  tickets: {
    number: number;
    slug: string;
    title?: string;
    body?: string;
    blockedBy?: number[];
    kind?: "build" | "gate";
    waitsFor?: string | null;
    implements?: number[];
    implementsDecisions?: string[];
    consumes?: { item: string; from: number | "repo" | null }[];
    produces?: string[];
  }[],
): ScriptedTurn {
  return {
    kind: "break-into-tickets",
    result: {
      tickets: tickets.map((ticket) => ({
        title: `Ticket ${ticket.number}`,
        body: `Do the work of ticket ${ticket.number}.`,
        blockedBy: [],
        // GOOD_SPEC_MARKDOWN numbers one story: every build ticket builds it.
        implements: ticket.kind === "gate" ? [] : [1],
        implementsDecisions: [],
        ...ticket,
      })),
    },
  };
}

const oneGoodTicket = ticketsTurn([{ number: 1, slug: "build-the-workspace" }]);

const twoGoodTickets = ticketsTurn([
  { number: 1, slug: "build-the-workspace" },
  { number: 2, slug: "store-on-disk", blockedBy: [1] },
]);

const G1 = (number: number) =>
  `Ticket ${number} is a gate, so its \`waitsFor\` must say in one line what it waits for.`;
const G2 = (number: number) =>
  `Ticket ${number} is a build ticket, so its \`waitsFor\` must be null. Only a gate waits for something outside the code.`;
const G3 = (number: number) =>
  `Ticket ${number} is a gate that no ticket lists in \`blockedBy\`. A gate exists to hold back the tickets that need it: list it in their \`blockedBy\`.`;

function rejectionOf(request: unknown): string {
  return (request as BreakIntoTicketsRequest).rejectionReason ?? "";
}

describe("break-into-tickets", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses a session that is not confirmed", async () => {
    const session = await aSession();

    await expect(
      breakIntoTickets.run({ sessionId: session.id }),
    ).rejects.toThrow(/Only a confirmed session can be broken into tickets/);
  });

  it("refuses while a turn is working", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    await getDb()
      .update(schema.sessions)
      .set({ turnStatus: "working", turnStartedAt: new Date().toISOString() })
      .where(eq(schema.sessions.id, sessionId));

    await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
      /interviewer is working/,
    );
  });

  it("refuses when no spec has been synthesized yet", async () => {
    const session = await aSession();
    await confirm(session.id);

    await expect(
      breakIntoTickets.run({ sessionId: session.id }),
    ).rejects.toThrow(/no spec yet/);
  });

  it("refuses when the spec is not current", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    await getDb()
      .update(schema.specs)
      .set({ current: false })
      .where(eq(schema.specs.sessionId, sessionId));

    await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
      /spec is out of date/,
    );
  });

  it("sends an explored decision with its record and the other without", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    await insertDecision(sessionId, {
      id: "d-storage",
      key: "storage",
      questionTitle: "Where does the data live?",
      offeredChoicesJson: JSON.stringify(["SQLite", "Postgres", "Files"]),
      choiceRationalesJson: JSON.stringify(["One file.", "Scales.", "Plain."]),
      choicesAddedByExplorationJson: "[2]",
      answerKind: "own-answer",
      currentAnswer: "SQLite",
      settledAt: new Date().toISOString(),
    });
    await insertDecision(sessionId, {
      id: "d-tone",
      key: "tone",
      questionTitle: "How blunt?",
      answerKind: "own-answer",
      currentAnswer: "Blunt",
      settledAt: new Date().toISOString(),
    });
    await seedExploration({
      sessionId,
      decisionId: "d-storage",
      state: "done",
      summary: {
        choices: [{ label: "Files", pros: "No server", cons: "No queries" }],
        recommendationChange: null,
      },
    });
    const interviewer = scriptInterviewer([oneGoodTicket]);

    await breakIntoTickets.run({ sessionId });

    const [storage, tone] = ["storage", "tone"].map((key) =>
      interviewer.requests[0]!.context.decisions.find(
        (decision) => decision.key === key,
      ),
    );
    expect(storage!.exploration).toEqual({
      weighed: [{ label: "Files", pros: "No server", cons: "No queries" }],
      recommendationChange: null,
    });
    expect(tone).not.toHaveProperty("exploration");
  });

  it("sends the spec's markdown in the request", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([oneGoodTicket]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests[0]).toMatchObject({
      kind: "break-into-tickets",
      specMarkdown: withDepthSentence(
        GOOD_SPEC_MARKDOWN,
        "first-working-version",
      ),
    });
  });

  it("stores the tickets a well-formed result proposes", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([twoGoodTickets]);

    const { tickets, ticketsCurrent } = await breakIntoTickets.run({
      sessionId,
    });

    expect(tickets.map((ticket) => [ticket.number, ticket.slug])).toEqual([
      [1, "build-the-workspace"],
      [2, "store-on-disk"],
    ]);
    expect(tickets[1]?.blockedBy).toEqual([1]);
    expect(ticketsCurrent).toBe(true);
  });

  describe("ticket set validation", () => {
    it("rejects a duplicate ticket number", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([
          { number: 1, slug: "one" },
          { number: 1, slug: "one-again" },
        ]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("used more than once"),
      });
    });

    it("rejects numbers that leave a gap", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([
          { number: 1, slug: "one" },
          { number: 3, slug: "three" },
        ]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("no gaps"),
      });
    });

    it("rejects a slug that is not lowercase letters, digits and hyphens", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([{ number: 1, slug: "Build The Thing!" }]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("must be lowercase"),
      });
    });

    it("rejects a slug used by more than one ticket", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([
          { number: 1, slug: "same-slug" },
          { number: 2, slug: "same-slug" },
        ]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          '"same-slug" is used by more than one',
        ),
      });
    });

    it("rejects a blockedBy entry that names no ticket in the set", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([{ number: 1, slug: "one", blockedBy: [99] }]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining(
          "not a ticket number in this set",
        ),
      });
    });

    it("rejects a ticket that blocks itself", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([{ number: 1, slug: "one", blockedBy: [1] }]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("cannot block itself"),
      });
    });

    it("rejects a blockedBy cycle", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([
        ticketsTurn([
          { number: 1, slug: "one", blockedBy: [2] },
          { number: 2, slug: "two", blockedBy: [1] },
        ]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[1]).toMatchObject({
        rejectionReason: expect.stringContaining("blocking cycle"),
      });
    });

    it("gives up after exhausting retries and records a failed turn", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const bad = ticketsTurn([{ number: 1, slug: "one", blockedBy: [1] }]);
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
        /does not validate 3 times/,
      );

      expect(interviewer.requests).toHaveLength(3);
      expect((await listTickets.run({ sessionId })).tickets).toEqual([]);
      expect(await getSession.run({ id: sessionId })).toMatchObject({
        turnStatus: "failed",
        turnErrorCode: "invalid-tickets",
      });
    });
  });

  describe("regeneration and build records", () => {
    it("replaces existing tickets when none carry a build record", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      scriptInterviewer([oneGoodTicket]);
      await breakIntoTickets.run({ sessionId });

      scriptInterviewer([twoGoodTickets]);
      const { tickets } = await breakIntoTickets.run({ sessionId });

      expect(tickets.map((ticket) => ticket.slug)).toEqual([
        "build-the-workspace",
        "store-on-disk",
      ]);
    });

    it("refuses to replace a ticket that carries a build record", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      scriptInterviewer([oneGoodTicket]);
      const { tickets } = await breakIntoTickets.run({ sessionId });
      const now = new Date().toISOString();
      await getDb().insert(schema.buildRecords).values({
        id: "build-1",
        ticketId: tickets[0]!.id,
        model: "sonnet",
        firstAttemptPassed: true,
        createdAt: now,
        updatedAt: now,
      });

      scriptInterviewer([twoGoodTickets]);

      await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
        /would delete 1 build record/,
      );
      expect((await listTickets.run({ sessionId })).tickets).toHaveLength(1);
    });

    it("replaces tickets and their build records when force is set", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      scriptInterviewer([oneGoodTicket]);
      const { tickets } = await breakIntoTickets.run({ sessionId });
      const now = new Date().toISOString();
      await getDb().insert(schema.buildRecords).values({
        id: "build-1",
        ticketId: tickets[0]!.id,
        model: "sonnet",
        firstAttemptPassed: true,
        createdAt: now,
        updatedAt: now,
      });

      scriptInterviewer([twoGoodTickets]);
      const { tickets: replaced } = await breakIntoTickets.run({
        sessionId,
        force: true,
      });

      expect(replaced.map((ticket) => ticket.slug)).toEqual([
        "build-the-workspace",
        "store-on-disk",
      ]);
      expect(await getDb().select().from(schema.buildRecords)).toEqual([]);
    });
  });

  describe("turn records", () => {
    it("records a clean breakdown as one successful attempt, on the session's model, linked to the spec", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const session = await getSession.run({ id: sessionId });
      scriptInterviewer([oneGoodTicket]);

      await breakIntoTickets.run({ sessionId });

      const latest = await findLatestTurn({
        sessionId,
        turnKind: "break-into-tickets",
      });
      expect(latest).not.toBeNull();
      const turn = await getTurn.run({ turnId: latest!.id });
      expect(turn).toMatchObject({
        sessionId,
        turnKind: "break-into-tickets",
        model: session.model,
        outcome: "succeeded",
      });
      expect(turn.runs).toHaveLength(1);
      expect(turn.runs[0]!.attempts).toEqual([
        expect.objectContaining({ attemptNumber: 1, kind: "success" }),
      ]);
      expect((await getSpec.run({ sessionId })).spec?.ticketsTurnId).toBe(
        turn.id,
      );
    });

    it("records a cyclic blockedBy proposal as a refusal, then the accepted retry as a success", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      scriptInterviewer([
        ticketsTurn([
          { number: 1, slug: "one", blockedBy: [2] },
          { number: 2, slug: "two", blockedBy: [1] },
        ]),
        oneGoodTicket,
      ]);

      await breakIntoTickets.run({ sessionId });

      const latest = await findLatestTurn({
        sessionId,
        turnKind: "break-into-tickets",
      });
      expect(latest).not.toBeNull();
      expect(latest!.outcome).toBe("succeeded");
      expect(latest!.runs[0]!.attempts.map((attempt) => attempt.kind)).toEqual([
        "tree-rule-refusal",
        "success",
      ]);
      expect(latest!.runs[0]!.attempts[0]!.reason).toContain("blocking cycle");
    });
  });
});

describe("break-into-tickets in a repository with no commits yet", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  const repos = useTempGitRepos();

  /** A confirmed session with a current spec, in a real project whose repository has commits or not. */
  async function aSessionInProject(options: {
    commit: boolean;
    verifyCommand?: string;
    files?: Record<string, string>;
    removeRoot?: boolean;
  }): Promise<string> {
    const root = repos.create({ commit: options.commit, files: options.files });
    const project = await registerProject.run({
      root,
      verifyCommand: options.verifyCommand ?? "pnpm test",
      workingExportFolder: ".scratch",
    });
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
      projectId: project.id,
    });
    await confirm(session.id);
    scriptInterviewer([
      { kind: "synthesize-spec", result: { markdown: GOOD_SPEC_MARKDOWN } },
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    if (options.removeRoot) rmSync(root, { recursive: true, force: true });
    return session.id;
  }

  type Row = {
    number: number;
    slug: string;
    body?: string;
    blockedBy?: number[];
    kind?: "build" | "gate";
    waitsFor?: string | null;
  };

  /** A set shaped as the greenfield section asks: ticket 1 names the command, every other ticket waits for it. */
  function aGreenfieldSet(verifyCommand: string): ScriptedTurn {
    return ticketsTurn([
      {
        number: 1,
        slug: "set-up",
        body: `Set up the runner. Acceptance: \`${verifyCommand}\` passes.`,
      },
      { number: 2, slug: "build", blockedBy: [1] },
    ]);
  }

  function rejectionOf(request: unknown): string {
    return (request as BreakIntoTicketsRequest).rejectionReason ?? "";
  }

  describe("the request", () => {
    it("carries greenfield and the verify command for a repository without commits", async () => {
      const sessionId = await aSessionInProject({
        commit: false,
        verifyCommand: "just verify",
      });
      const interviewer = scriptInterviewer([aGreenfieldSet("just verify")]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[0]).toMatchObject({
        kind: "break-into-tickets",
        greenfield: true,
        verifyCommand: "just verify",
      });
    });

    it("carries greenfield false and the verify command for a repository with commits", async () => {
      const sessionId = await aSessionInProject({
        commit: true,
        verifyCommand: "just verify",
      });
      const interviewer = scriptInterviewer([oneGoodTicket]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[0]).toMatchObject({
        kind: "break-into-tickets",
        greenfield: false,
        verifyCommand: "just verify",
      });
    });

    it("sends the tickets turn the project's tracked files", async () => {
      const sessionId = await aSessionInProject({
        commit: true,
        files: { "src/ingest/metrics.ts": "export const a = 1;\n" },
      });
      const interviewer = scriptInterviewer([oneGoodTicket]);

      await breakIntoTickets.run({ sessionId });

      const request = interviewer.requests[0] as BreakIntoTicketsRequest;
      expect(request.trackedFiles?.files).toContain("src/ingest/metrics.ts");
      expect(request.trackedFiles?.omitted).toBe(0);
    });

    it("leaves both of the session's last export folders out of the tracked files", async () => {
      const sessionId = await aSessionInProject({
        commit: true,
        files: {
          "src/ingest/metrics.ts": "export const a = 1;\n",
          "docs/specs/grill-room/spec.md": "# Spec\n",
          "docs/specs/grill-room/decisions.md": "# Decisions\n",
          ".scratch/grill-room/HANDOFF.md": "# Handoff\n",
          ".scratch/grill-room/issues/01-a.md": "# 01 A\n",
        },
      });
      await getDb()
        .update(schema.sessions)
        .set({
          lastDurableExportFolder: "docs/specs/grill-room",
          lastWorkingExportFolder: ".scratch/grill-room",
        })
        .where(eq(schema.sessions.id, sessionId));
      const interviewer = scriptInterviewer([oneGoodTicket]);

      await breakIntoTickets.run({ sessionId });

      const request = interviewer.requests[0] as BreakIntoTicketsRequest;
      expect(request.trackedFiles?.files).toEqual([
        "README.md",
        "src/ingest/metrics.ts",
      ]);
    });

    it("sends no tracked files for a session without a project", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([oneGoodTicket]);

      await breakIntoTickets.run({ sessionId });

      expect(
        (interviewer.requests[0] as BreakIntoTicketsRequest).trackedFiles,
      ).toBeNull();
    });

    it("sends no tracked files when collecting them fails", async () => {
      const sessionId = await aSessionInProject({
        commit: true,
        verifyCommand: "just verify",
        removeRoot: true,
      });
      const interviewer = scriptInterviewer([aGreenfieldSet("just verify")]);

      await breakIntoTickets.run({ sessionId });

      const request = interviewer.requests[0] as BreakIntoTicketsRequest;
      expect(request.trackedFiles).toBeNull();
      expect(request.greenfield).toBe(true);
      const stored = await listTickets.run({ sessionId });
      expect(stored.tickets).toHaveLength(2);
    });

    it("carries greenfield false and no verify command for a session with no project", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const interviewer = scriptInterviewer([oneGoodTicket]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests[0]).toMatchObject({
        kind: "break-into-tickets",
        greenfield: false,
        verifyCommand: null,
      });
    });
  });

  describe("the ticket set", () => {
    const NAMES_IT = "Set up the runner so that `pnpm test` passes.";
    const LACKS_IT = "Set up the runner.";
    const dependsOnFirst = (number: number) =>
      `Ticket ${number} does not depend on ticket 1.`;
    const DOES_NOT_NAME = "Ticket 1 does not name the verify command.";

    it.each<[string, string, Row[]]>([
      [
        "1 names the command, 2 blocked by 1, 3 blocked by 2",
        "pnpm test",
        [
          { number: 1, slug: "one", body: NAMES_IT },
          { number: 2, slug: "two", blockedBy: [1] },
          { number: 3, slug: "three", blockedBy: [2] },
        ],
      ],
      [
        "1 names the command, alone",
        "pnpm test",
        [{ number: 1, slug: "one", body: NAMES_IT }],
      ],
      [
        "a command with a backtick: 1 does not name it, 2 blocked by 1",
        "echo `date`",
        [
          { number: 1, slug: "one", body: LACKS_IT },
          { number: 2, slug: "two", blockedBy: [1] },
        ],
      ],
      [
        "a command with a backtick: ticket 1 alone, not naming it",
        "echo `date`",
        [{ number: 1, slug: "one", body: LACKS_IT }],
      ],
    ])("accepts %s", async (_, verifyCommand, rows) => {
      const sessionId = await aSessionInProject({
        commit: false,
        verifyCommand,
      });
      const interviewer = scriptInterviewer([ticketsTurn(rows)]);

      const { tickets } = await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests).toHaveLength(2);
      expect(tickets.map((ticket) => ticket.number)).toEqual(
        rows.map((row) => row.number),
      );
    });

    const GREENFIELD_REJECTIONS: [string, string, Row[], string[], string[]][] =
      [
        [
          "3 not blocked by anything",
          "pnpm test",
          [
            { number: 1, slug: "one", body: NAMES_IT },
            { number: 2, slug: "two", blockedBy: [1] },
            { number: 3, slug: "three" },
          ],
          [dependsOnFirst(3)],
          [dependsOnFirst(2), DOES_NOT_NAME],
        ],
        [
          "1 lacks the command",
          "pnpm test",
          [
            { number: 1, slug: "one", body: LACKS_IT },
            { number: 2, slug: "two", blockedBy: [1] },
          ],
          [DOES_NOT_NAME],
          [dependsOnFirst(2)],
        ],
        [
          "verify `test`: 1 says test, but not as inline code",
          "test",
          [
            {
              number: 1,
              slug: "one",
              body: "This is not a test of the runner",
            },
          ],
          [DOES_NOT_NAME],
          [],
        ],
        [
          "a command with a backtick: 2 not blocked by 1",
          "echo `date`",
          [
            { number: 1, slug: "one", body: LACKS_IT },
            { number: 2, slug: "two" },
          ],
          [dependsOnFirst(2)],
          [DOES_NOT_NAME],
        ],
      ];

    it.each(GREENFIELD_REJECTIONS)(
      "rejects %s, and asks again",
      async (_, verifyCommand, rows, expected, notExpected) => {
        const sessionId = await aSessionInProject({
          commit: false,
          verifyCommand,
        });
        const interviewer = scriptInterviewer([
          ticketsTurn(rows),
          aGreenfieldSet(verifyCommand),
        ]);

        await breakIntoTickets.run({ sessionId });

        expect(interviewer.requests).toHaveLength(3);
        const reason = rejectionOf(interviewer.requests[1]);
        for (const text of expected) expect(reason).toContain(text);
        for (const text of notExpected) expect(reason).not.toContain(text);
      },
    );

    it.each(GREENFIELD_REJECTIONS)(
      "accepts %s in a repository with commits",
      async (_, verifyCommand, rows) => {
        const sessionId = await aSessionInProject({
          commit: true,
          verifyCommand,
        });
        const interviewer = scriptInterviewer([ticketsTurn(rows)]);

        await breakIntoTickets.run({ sessionId });

        expect(interviewer.requests).toHaveLength(2);
      },
    );

    it("gives a set with a duplicate number only today's reasons, greenfield or not", async () => {
      const rows: Row[] = [
        { number: 1, slug: "one", body: NAMES_IT },
        { number: 1, slug: "one-again" },
        { number: 3, slug: "three" },
      ];
      const reasonFor = async (commit: boolean) => {
        const sessionId = await aSessionInProject({ commit });
        const interviewer = scriptInterviewer([
          ticketsTurn(rows),
          aGreenfieldSet("pnpm test"),
        ]);
        await breakIntoTickets.run({ sessionId });
        return rejectionOf(interviewer.requests[1]);
      };

      const greenfield = await reasonFor(false);

      expect(greenfield).toBe(
        "Ticket number 1 is used more than once. Every ticket needs its own number. Ticket numbers must run from 1 to 3 with no gaps. Missing: 2.",
      );
      expect(greenfield).toBe(await reasonFor(true));
    });

    it("gives a cyclic set only the cycle reason", async () => {
      const sessionId = await aSessionInProject({ commit: false });
      const interviewer = scriptInterviewer([
        ticketsTurn([
          { number: 1, slug: "one", body: LACKS_IT },
          { number: 2, slug: "two", blockedBy: [3] },
          { number: 3, slug: "three", blockedBy: [2] },
        ]),
        aGreenfieldSet("pnpm test"),
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(rejectionOf(interviewer.requests[1])).toBe(
        "These tickets form a blocking cycle: 2, 3.",
      );
    });

    it("gives up after exhausting retries and records a failed turn", async () => {
      const sessionId = await aSessionInProject({ commit: false });
      const bad = ticketsTurn([
        { number: 1, slug: "one", body: NAMES_IT },
        { number: 2, slug: "two" },
      ]);
      const interviewer = scriptInterviewer([bad, bad, bad]);

      await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
        /does not validate 3 times\. Last reason: Ticket 2 does not depend on ticket 1/,
      );

      expect(interviewer.requests).toHaveLength(3);
      expect((await listTickets.run({ sessionId })).tickets).toEqual([]);
      expect(await getSession.run({ id: sessionId })).toMatchObject({
        turnStatus: "failed",
        turnErrorCode: "invalid-tickets",
      });
    });
  });

  describe("gates", () => {
    const NAMES_IT = "Set up the runner so that `pnpm test` passes.";
    const ACCOUNT = "An account";
    const G4 =
      "Ticket 1 is a gate. This repository has no commits yet, so ticket 1 must be a build ticket that sets up the verify command.";
    const dependsOnFirst = (number: number) =>
      `Ticket ${number} does not depend on ticket 1. This repository has no commits yet and ticket 1 sets up the verify command, so every other ticket must list 1 in its \`blockedBy\`, directly or through another ticket's \`blockedBy\`.`;

    it.each<[string, Row[]]>([
      [
        "1 build names it; 2 gate, no blockedBy; 3 build ←[1, 2] (a gate need not reach ticket 1)",
        [
          { number: 1, slug: "one", body: NAMES_IT },
          { number: 2, slug: "two", kind: "gate", waitsFor: ACCOUNT },
          { number: 3, slug: "three", blockedBy: [1, 2] },
        ],
      ],
      [
        "1 build names it; 2 gate ←[1]; 3 build ←[2] (3 reaches 1 through the gate)",
        [
          { number: 1, slug: "one", body: NAMES_IT },
          {
            number: 2,
            slug: "two",
            kind: "gate",
            waitsFor: ACCOUNT,
            blockedBy: [1],
          },
          { number: 3, slug: "three", blockedBy: [2] },
        ],
      ],
    ])("accepts %s", async (_, rows) => {
      const sessionId = await aSessionInProject({ commit: false });
      const interviewer = scriptInterviewer([ticketsTurn(rows)]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests).toHaveLength(2);
    });

    it.each<[string, Row[], string]>([
      [
        "1 gate; 2 build ←[1]",
        [
          {
            number: 1,
            slug: "one",
            kind: "gate",
            waitsFor: ACCOUNT,
            body: NAMES_IT,
          },
          { number: 2, slug: "two", blockedBy: [1] },
        ],
        G4,
      ],
      [
        "1 gate; 2 build ←[1]; 3 build, no blockedBy (G4, then the reach loop)",
        [
          { number: 1, slug: "one", kind: "gate", waitsFor: ACCOUNT },
          { number: 2, slug: "two", blockedBy: [1] },
          { number: 3, slug: "three" },
        ],
        `${G4} ${dependsOnFirst(3)}`,
      ],
      [
        "1 build names it; 2 gate; 3 build ←[2] (only 3 is refused)",
        [
          { number: 1, slug: "one", body: NAMES_IT },
          { number: 2, slug: "two", kind: "gate", waitsFor: ACCOUNT },
          { number: 3, slug: "three", blockedBy: [2] },
        ],
        dependsOnFirst(3),
      ],
    ])("rejects %s, and asks again", async (_, rows, expected) => {
      const sessionId = await aSessionInProject({ commit: false });
      const interviewer = scriptInterviewer([
        ticketsTurn(rows),
        aGreenfieldSet("pnpm test"),
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests).toHaveLength(3);
      expect(rejectionOf(interviewer.requests[1])).toBe(expected);
    });
  });

  describe("seam: a set shaped as the prompt section describes passes the check", () => {
    it.each(["pnpm test", "echo `date`"])(
      "verify command %s",
      async (verifyCommand) => {
        const sessionId = await aSessionInProject({
          commit: false,
          verifyCommand,
        });
        const first = scriptInterviewer([aGreenfieldSet(verifyCommand)]);
        await breakIntoTickets.run({ sessionId });
        const prompt = buildPrompt(
          first.requests[0] as BreakIntoTicketsRequest,
        );

        // Follow the section's words: ticket 1 names the command in the inline
        // form the section writes (none when it asks for none), and the others
        // wait for ticket 1, one of them only through another ticket.
        expect(prompt).toContain("## This repository has no commits yet");
        const inlineForm =
          /written as inline\ncode: (.*)\.\n/.exec(prompt)?.[1] ?? null;
        expect(inlineForm === null).toBe(verifyCommand.includes("`"));
        const shaped = ticketsTurn([
          {
            number: 1,
            slug: "set-up-the-runner",
            body: `Set up the project and its test runner.${inlineForm ? ` Acceptance: ${inlineForm} passes from the repository root.` : ""}`,
          },
          { number: 2, slug: "build-the-workspace", blockedBy: [1] },
          { number: 3, slug: "store-on-disk", blockedBy: [2] },
        ]);
        const second = scriptInterviewer([shaped]);

        await breakIntoTickets.run({ sessionId });

        expect(second.requests).toHaveLength(2);
        expect(
          (await listTickets.run({ sessionId })).tickets.map(
            (ticket) => ticket.slug,
          ),
        ).toEqual([
          "set-up-the-runner",
          "build-the-workspace",
          "store-on-disk",
        ]);
      },
    );
  });
});

describe("gates", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  type Row = Parameters<typeof ticketsTurn>[0][number];

  const ACCOUNT =
    "A live account on the payment platform, with API keys issued.";

  it.each<[string, Row[]]>([
    [
      "1 build; 2 gate; 3 build ←[1, 2]",
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", kind: "gate", waitsFor: ACCOUNT },
        { number: 3, slug: "three", blockedBy: [1, 2] },
      ],
    ],
    [
      "1 build; 2 gate ←[1] (Part 1 is used); 3 build ←[2]",
      [
        { number: 1, slug: "one" },
        {
          number: 2,
          slug: "two",
          kind: "gate",
          waitsFor: "Part 1 is used.",
          blockedBy: [1],
        },
        { number: 3, slug: "three", blockedBy: [2] },
      ],
    ],
    [
      "1 build; 2 gate; 3 gate ←[2]; 4 build ←[3] (a gate may block a gate)",
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", kind: "gate", waitsFor: ACCOUNT },
        {
          number: 3,
          slug: "three",
          kind: "gate",
          waitsFor: "The partner agreement is signed.",
          blockedBy: [2],
        },
        { number: 4, slug: "four", blockedBy: [3] },
      ],
    ],
    [
      "every ticket a build, no kind in the result",
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", blockedBy: [1] },
      ],
    ],
    [
      'a build with waitsFor ""',
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", kind: "build", waitsFor: "" },
      ],
    ],
    [
      'a build with waitsFor "  "',
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", kind: "build", waitsFor: "  " },
      ],
    ],
  ])("accepts %s", async (_, rows) => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([ticketsTurn(rows)]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(2);
    expect(tickets.map((ticket) => ticket.number)).toEqual(
      rows.map((row) => row.number),
    );
  });

  const gateAt3 = (waitsFor: string | null): Row[] => [
    { number: 1, slug: "one" },
    { number: 2, slug: "two" },
    { number: 3, slug: "three", kind: "gate", waitsFor },
    { number: 4, slug: "four", blockedBy: [3] },
  ];

  it.each<[string, Row[], string]>([
    ["G1: a gate whose waitsFor is null", gateAt3(null), G1(3)],
    ['G1: a gate whose waitsFor is ""', gateAt3(""), G1(3)],
    ['G1: a gate whose waitsFor is "  "', gateAt3("  "), G1(3)],
    [
      "G1: a gate whose waitsFor holds a line feed",
      gateAt3("An account\nand a card"),
      G1(3),
    ],
    [
      "G1: a gate whose waitsFor holds a carriage return",
      gateAt3("An account\rand a card"),
      G1(3),
    ],
    [
      'G2: a build whose waitsFor is "An account"',
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", kind: "build", waitsFor: "An account" },
      ],
      G2(2),
    ],
    [
      "G3: a gate no ticket lists in blockedBy",
      [
        { number: 1, slug: "one" },
        { number: 2, slug: "two", blockedBy: [1] },
        { number: 3, slug: "three", kind: "gate", waitsFor: ACCOUNT },
      ],
      G3(3),
    ],
    [
      "every gate rule at once, by rule and then by number",
      [
        { number: 1, slug: "one", kind: "gate", waitsFor: null },
        { number: 2, slug: "two", kind: "build", waitsFor: "An account" },
        { number: 3, slug: "three", kind: "gate", waitsFor: "" },
        {
          number: 4,
          slug: "four",
          kind: "build",
          waitsFor: "A card",
          blockedBy: [3],
        },
      ],
      [G1(1), G1(3), G2(2), G2(4), G3(1)].join(" "),
    ],
    [
      "a link error and a gate rule: the link reason first",
      [
        { number: 1, slug: "one", blockedBy: [9] },
        { number: 2, slug: "two", kind: "gate", waitsFor: ACCOUNT },
      ],
      `Ticket 1 is blocked by 9, which is not a ticket number in this set. ${G3(2)}`,
    ],
    [
      "a cycle and a gate rule: the gate reason, and no cycle check",
      [
        { number: 1, slug: "one", blockedBy: [2] },
        { number: 2, slug: "two", blockedBy: [1] },
        { number: 3, slug: "three", kind: "gate", waitsFor: ACCOUNT },
      ],
      G3(3),
    ],
  ])("rejects %s, and asks again", async (_, rows, expected) => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([ticketsTurn(rows), oneGoodTicket]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(expected);
  });
});

describe("seam: gates shaped as the prompt describes pass the check", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  const repos = useTempGitRepos();

  type Row = Parameters<typeof ticketsTurn>[0][number];

  async function aSessionInProject(commit: boolean): Promise<string> {
    const root = repos.create({ commit });
    const project = await registerProject.run({
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
    });
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
      projectId: project.id,
    });
    await confirm(session.id);
    scriptInterviewer([
      { kind: "synthesize-spec", result: { markdown: GOOD_SPEC_MARKDOWN } },
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    return session.id;
  }

  function shapedRows(): Row[] {
    return [
      {
        number: 1,
        slug: "set-up-the-workspace",
        body: "Set up the workspace and its test runner. Acceptance: `pnpm test` passes.",
        kind: "build",
        waitsFor: null,
      },
      {
        number: 2,
        slug: "payment-account",
        body: "The owner opens the account; it is in place once API keys are issued.",
        kind: "gate",
        waitsFor:
          "A live account on the payment platform, with API keys issued.",
      },
      {
        number: 3,
        slug: "take-payments",
        kind: "build",
        waitsFor: null,
        blockedBy: [1, 2],
      },
      {
        number: 4,
        slug: "part-one-used",
        body: "The owner uses part one on one real export; it is in place once that export is reviewed.",
        kind: "gate",
        waitsFor: "Part one used on one real export first.",
        blockedBy: [3],
      },
      {
        number: 5,
        slug: "part-two",
        kind: "build",
        waitsFor: null,
        blockedBy: [4],
      },
    ];
  }

  it.each([
    ["in a repository with commits", true],
    ["in a repository with no commits yet", false],
  ])("%s", async (_, commit) => {
    const sessionId = await aSessionInProject(commit);
    const first = scriptInterviewer([
      ticketsTurn([
        {
          number: 1,
          slug: "set-up",
          body: "Set up the runner so that `pnpm test` passes.",
        },
      ]),
    ]);
    await breakIntoTickets.run({ sessionId });
    const prompt = buildPrompt(first.requests[0] as BreakIntoTicketsRequest);

    // Follow the paragraph's words: the kinds it names, a one-line
    // `waitsFor`, an external gate listed in the `blockedBy` of the ticket
    // that needs it, a spec gate listing the built work it waits for, and
    // every build ticket waiting for nothing.
    const gateKind = /with `kind` "([a-z]+)", a one-line `waitsFor`/.exec(
      prompt,
    )?.[1];
    const buildKind =
      /Every other ticket has `kind`\n"([a-z]+)" and `waitsFor` null\./.exec(
        prompt,
      )?.[1];
    expect(gateKind).toBe("gate");
    expect(buildKind).toBe("build");
    expect(prompt.includes("## This repository has no commits yet")).toBe(
      !commit,
    );
    expect(prompt).toContain(
      "Every gate must be in the `blockedBy` of at least one other ticket: a gate\nthat holds back no ticket is refused.",
    );

    const rows = shapedRows();
    expect(
      rows
        .filter((row) => row.kind === "gate")
        .every((gate) =>
          rows.some(
            (other) =>
              other.number !== gate.number &&
              (other.blockedBy ?? []).includes(gate.number),
          ),
        ),
    ).toBe(true);

    const shaped = ticketsTurn(rows);
    const second = scriptInterviewer([shaped]);

    await breakIntoTickets.run({ sessionId });

    expect(second.requests).toHaveLength(2);
    expect(
      (await listTickets.run({ sessionId })).tickets.map((ticket) => [
        ticket.number,
        ticket.kind,
      ]),
    ).toEqual([
      [1, "build"],
      [2, "gate"],
      [3, "build"],
      [4, "gate"],
      [5, "build"],
    ]);
  });

  it.each([
    ["in a repository with commits", true],
    ["in a repository with no commits yet", false],
  ])(
    "refuses a gate no ticket lists, with G3's reason, %s",
    async (_, commit) => {
      const sessionId = await aSessionInProject(commit);
      const rows = shapedRows();
      const unlisted = rows.map((row) =>
        row.number === 5 ? { ...row, blockedBy: [3] } : row,
      );

      const interviewer = scriptInterviewer([
        ticketsTurn(unlisted),
        ticketsTurn(rows),
      ]);

      await breakIntoTickets.run({ sessionId });

      expect(interviewer.requests).toHaveLength(3);
      expect(rejectionOf(interviewer.requests[1])).toBe(G3(4));
    },
  );
});

describe("list-tickets", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("reports each ticket's kind and waitsFor", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([
      ticketsTurn([
        { number: 1, slug: "one", kind: "build", waitsFor: "  " },
        {
          number: 2,
          slug: "two",
          kind: "gate",
          waitsFor:
            "  A live account on the payment platform, with API keys issued.  ",
        },
        { number: 3, slug: "three", blockedBy: [1, 2] },
      ]),
    ]);

    await breakIntoTickets.run({ sessionId });
    const { tickets, waves } = await listTickets.run({ sessionId });

    expect(
      tickets.map((ticket) => [ticket.number, ticket.kind, ticket.waitsFor]),
    ).toEqual([
      [1, "build", null],
      [
        2,
        "gate",
        "A live account on the payment platform, with API keys issued.",
      ],
      [3, "build", null],
    ]);
    expect(waves).toEqual([[1, 2], [3]]);
  });

  it("reports each ticket's implements", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([
      ticketsTurn([
        { number: 1, slug: "one", implements: [1, 1] },
        { number: 2, slug: "two", implements: [] },
        { number: 3, slug: "three" },
      ]),
    ]);
    await breakIntoTickets.run({ sessionId });

    const listed = await listTickets.run({ sessionId });
    expect(
      listed.tickets.map((ticket) => [ticket.number, ticket.implements]),
    ).toEqual([
      [1, [1]],
      [2, []],
      [3, [1]],
    ]);

    await getDb()
      .update(schema.tickets)
      .set({ implementsJson: null })
      .where(eq(schema.tickets.id, listed.tickets[0]!.id));
    expect(
      (await listTickets.run({ sessionId })).tickets.map(
        (ticket) => ticket.implements,
      ),
    ).toEqual([null, [], [1]]);
  });

  it("throws for a session id that does not exist", async () => {
    await expect(listTickets.run({ sessionId: "missing" })).rejects.toThrow(
      "Session not found: missing",
    );
  });

  it("returns an empty list and ticketsCurrent false before any tickets are generated", async () => {
    const sessionId = await aConfirmedSessionWithSpec();

    expect(await listTickets.run({ sessionId })).toEqual({
      tickets: [],
      unresolvedInputs: [],
      ticketsCurrent: false,
      waves: [],
    });
  });

  it("orders tickets by number and resolves blockedBy to ticket numbers", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([
      ticketsTurn([
        { number: 2, slug: "second", blockedBy: [1] },
        { number: 1, slug: "first" },
      ]),
    ]);

    await breakIntoTickets.run({ sessionId });
    const { tickets, ticketsCurrent } = await listTickets.run({ sessionId });

    expect(tickets.map((ticket) => ticket.number)).toEqual([1, 2]);
    expect(tickets[0]?.blockedBy).toEqual([]);
    expect(tickets[1]?.blockedBy).toEqual([1]);
    expect(tickets.every((ticket) => ticket.status === "ready")).toBe(true);
    expect(ticketsCurrent).toBe(true);
  });

  it("exposes the wave order derived from blockedBy", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([
      ticketsTurn([
        { number: 1, slug: "one" },
        { number: 2, slug: "two", blockedBy: [1] },
        { number: 3, slug: "three", blockedBy: [1] },
        { number: 4, slug: "four", blockedBy: [2, 3] },
      ]),
    ]);

    await breakIntoTickets.run({ sessionId });
    const { waves } = await listTickets.run({ sessionId });

    expect(waves).toEqual([[1], [2, 3], [4]]);
  });

  it("returns identical waves across repeated calls", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([twoGoodTickets]);
    await breakIntoTickets.run({ sessionId });

    const first = await listTickets.run({ sessionId });
    const second = await listTickets.run({ sessionId });

    expect(first.waves).toEqual(second.waves);
    expect(first.waves).toEqual([[1], [2]]);
  });
});

/** A spec that numbers user stories 1 to `count`. */
function aSpecWithStories(count: number): string {
  return GOOD_SPEC_MARKDOWN.replace(
    "1. As a user, I want a workspace, so that I can see what I am deciding.",
    Array.from(
      { length: count },
      (_, index) => `${index + 1}. As a user, I want part ${index + 1}.`,
    ).join("\n"),
  );
}

const NO_STORIES_SPEC = GOOD_SPEC_MARKDOWN.replace(
  "1. As a user, I want a workspace, so that I can see what I am deciding.",
  "- As a user, I want a workspace.",
);

describe("user stories", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  type Row = Parameters<typeof ticketsTurn>[0][number];

  const ALL = Array.from({ length: 62 }, (_, index) => index + 1);
  const ACCOUNT =
    "A live account on the payment platform, with API keys issued.";
  const SOFT_TAIL =
    "in no ticket's `implements`. Every user story must be implemented by at least one ticket: add its number to the ticket that builds it, or add a ticket for it.";

  function rejectionOf(request: unknown): string {
    return (request as BreakIntoTicketsRequest).rejectionReason ?? "";
  }

  /** Ticket 1 builds every story; ticket 2 is a gate ticket 3 waits for. */
  const covering = (
    overrides: {
      two?: Partial<Row>;
      three?: Partial<Row>;
      one?: Partial<Row>;
    } = {},
  ): Row[] => [
    { number: 1, slug: "one", implements: ALL, ...overrides.one },
    {
      number: 2,
      slug: "two",
      kind: "gate",
      waitsFor: ACCOUNT,
      ...overrides.two,
    },
    {
      number: 3,
      slug: "three",
      blockedBy: [2],
      implements: [],
      ...overrides.three,
    },
  ];

  it("carries the spec's story numbers in the request", async () => {
    const withStory = await aConfirmedSessionWithSpec();
    const first = scriptInterviewer([oneGoodTicket]);
    await breakIntoTickets.run({ sessionId: withStory });
    expect(first.requests[0]).toMatchObject({ userStories: [1] });

    const without = await aConfirmedSessionWithSpec(NO_STORIES_SPEC);
    const second = scriptInterviewer([oneGoodTicket]);
    await breakIntoTickets.run({ sessionId: without });
    expect(second.requests[0]).toMatchObject({ userStories: [] });
  });

  it.each<[string, Row[], [number, number[]][]]>([
    [
      "a build ticket citing [4, 4], stored [4]",
      covering({ three: { implements: [4, 4] } }),
      [
        [1, ALL],
        [2, []],
        [3, [4]],
      ],
    ],
    [
      "a build ticket citing no story",
      covering({ three: { implements: [] } }),
      [
        [1, ALL],
        [2, []],
        [3, []],
      ],
    ],
  ])("accepts %s", async (_, rows, stored) => {
    const sessionId = await aConfirmedSessionWithSpec(aSpecWithStories(62));
    const interviewer = scriptInterviewer([ticketsTurn(rows)]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(2);
    expect(tickets.map((ticket) => [ticket.number, ticket.implements])).toEqual(
      stored,
    );
  });

  it.each<[string, Row[], string]>([
    [
      "a build ticket citing story 70",
      covering({ three: { implements: [70] } }),
      "Ticket 3 implements user story 70, which the spec does not have. The spec's user stories are 1-62.",
    ],
    [
      "a build ticket citing stories 2, 63, 64 and 70",
      covering({ three: { implements: [2, 63, 64, 70] } }),
      "Ticket 3 implements user stories 63-64, 70, which the spec does not have. The spec's user stories are 1-62.",
    ],
    [
      "a gate citing story 5",
      covering({ two: { implements: [5] } }),
      "Ticket 2 is a gate, so it implements no user story. Leave its `implements` empty.",
    ],
    [
      "a gate citing story 70",
      covering({ two: { implements: [70] } }),
      "Ticket 2 is a gate, so it implements no user story. Leave its `implements` empty.",
    ],
    [
      "story 4 in no build ticket's implements",
      covering({ one: { implements: ALL.filter((n) => n !== 4) } }),
      `User story 4 is ${SOFT_TAIL}`,
    ],
    [
      "stories 4, 9, 10 and 11 in no build ticket's implements",
      covering({
        one: { implements: ALL.filter((n) => ![4, 9, 10, 11].includes(n)) },
      }),
      `User stories 4, 9-11 are ${SOFT_TAIL}`,
    ],
    [
      "story 4 cited only by a gate",
      covering({
        one: { implements: ALL.filter((n) => n !== 4) },
        two: { implements: [4] },
      }),
      `Ticket 2 is a gate, so it implements no user story. Leave its \`implements\` empty. User story 4 is ${SOFT_TAIL}`,
    ],
  ])("rejects %s, and asks again", async (_, rows, expected) => {
    const sessionId = await aConfirmedSessionWithSpec(aSpecWithStories(62));
    const interviewer = scriptInterviewer([
      ticketsTurn(rows),
      ticketsTurn(covering()),
    ]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(expected);
  });

  it("stores a ticket's implements deduplicated and ascending", async () => {
    const sessionId = await aConfirmedSessionWithSpec(aSpecWithStories(3));
    const interviewer = scriptInterviewer([
      ticketsTurn([
        { number: 1, slug: "one", implements: [3, 1, 3] },
        { number: 2, slug: "two", implements: [2] },
      ]),
    ]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(2);
    expect(tickets.map((ticket) => ticket.implements)).toEqual([[1, 3], [2]]);
  });

  it("puts the story reasons after the ticket set's own reasons", async () => {
    const sessionId = await aConfirmedSessionWithSpec(aSpecWithStories(62));
    const interviewer = scriptInterviewer([
      ticketsTurn(covering({ one: { blockedBy: [9], implements: [70] } })),
      ticketsTurn(covering()),
    ]);

    await breakIntoTickets.run({ sessionId });

    expect(rejectionOf(interviewer.requests[1])).toBe(
      `Ticket 1 is blocked by 9, which is not a ticket number in this set. Ticket 1 implements user story 70, which the spec does not have. The spec's user stories are 1-62. User stories 1-62 are ${SOFT_TAIL}`,
    );
  });

  it("accepts the last attempt with stories still uncovered, and notes it", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const uncovered = ticketsTurn([{ number: 1, slug: "one", implements: [] }]);
    const interviewer = scriptInterviewer(
      Array.from({ length: MAX_TURN_RETRIES + 1 }, () => uncovered),
    );

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(MAX_TURN_RETRIES + 2);
    expect(tickets.map((ticket) => [ticket.slug, ticket.implements])).toEqual([
      ["one", []],
    ]);
    const turn = await findLatestTurn({
      sessionId,
      turnKind: "break-into-tickets",
    });
    expect(turn?.outcome).toBe("succeeded");
    const attempts = turn!.runs[0]!.attempts;
    expect(attempts.map((attempt) => attempt.kind)).toEqual([
      "tree-rule-refusal",
      "tree-rule-refusal",
      "success",
    ]);
    expect(attempts[attempts.length - 1]).toMatchObject({
      kind: "success",
      reason:
        "Accepted after the last retry, with user story 1 in no ticket's implements.",
    });
  });

  it("notes several stories still uncovered on the last attempt as ranges", async () => {
    const sessionId = await aConfirmedSessionWithSpec(aSpecWithStories(11));
    const uncovered = ticketsTurn([
      { number: 1, slug: "one", implements: [1, 2, 3, 5, 6, 7, 8] },
    ]);
    scriptInterviewer(
      Array.from({ length: MAX_TURN_RETRIES + 1 }, () => uncovered),
    );

    await breakIntoTickets.run({ sessionId });

    const turn = await findLatestTurn({
      sessionId,
      turnKind: "break-into-tickets",
    });
    const attempts = turn!.runs[0]!.attempts;
    expect(attempts[attempts.length - 1]).toMatchObject({
      kind: "success",
      reason:
        "Accepted after the last retry, with user stories 4, 9-11 in no ticket's implements.",
    });
  });

  it("still refuses a wrong citation on the last attempt", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const wrong = ticketsTurn([
      { number: 1, slug: "one", implements: [1, 70] },
    ]);
    const interviewer = scriptInterviewer(
      Array.from({ length: MAX_TURN_RETRIES + 1 }, () => wrong),
    );

    await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
      /does not validate 3 times\. Last reason: Ticket 1 implements user story 70, which the spec does not have\. The spec's user stories are 1\.$/,
    );

    expect(interviewer.requests).toHaveLength(MAX_TURN_RETRIES + 1);
    expect((await listTickets.run({ sessionId })).tickets).toEqual([]);
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "failed",
      turnErrorCode: "invalid-tickets",
    });
  });

  it("a spec with no numbered stories skips the check and stores implements empty", async () => {
    const sessionId = await aConfirmedSessionWithSpec(NO_STORIES_SPEC);
    const interviewer = scriptInterviewer([
      ticketsTurn([
        { number: 1, slug: "one", implements: [70, 3] },
        {
          number: 2,
          slug: "two",
          kind: "gate",
          waitsFor: ACCOUNT,
          implements: [5],
        },
        { number: 3, slug: "three", blockedBy: [2], implements: [] },
      ]),
    ]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(2);
    expect(tickets.map((ticket) => ticket.implements)).toEqual([[], [], []]);
    const prompt = buildPrompt(
      interviewer.requests[0] as BreakIntoTicketsRequest,
    );
    expect(prompt).not.toContain("## User stories");
    expect(prompt).not.toContain("implements");
  });
});

describe("seam: a set shaped as the user stories section describes passes the check", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  const repos = useTempGitRepos();

  it.each([
    ["in a repository with commits", true],
    ["in a repository with no commits yet", false],
  ])("%s", async (_, commit) => {
    const root = repos.create({ commit });
    const project = await registerProject.run({
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
    });
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
      projectId: project.id,
    });
    await confirm(session.id);
    scriptInterviewer([
      { kind: "synthesize-spec", result: { markdown: aSpecWithStories(3) } },
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    const sessionId = session.id;

    const first = scriptInterviewer([
      ticketsTurn([
        {
          number: 1,
          slug: "set-up",
          body: "Set up the runner so that `pnpm test` passes.",
          implements: [1, 2, 3],
        },
      ]),
    ]);
    await breakIntoTickets.run({ sessionId });
    const prompt = buildPrompt(first.requests[0] as BreakIntoTicketsRequest);

    // Read the numbers the section names, then follow its words: a setup
    // ticket and a gate cite nothing, and every story is in some build
    // ticket's `implements`.
    const listed = /^The spec numbers its user stories: (.*)\.$/m.exec(
      prompt,
    )?.[1];
    expect(listed).toBeDefined();
    const stories = listed!.split(", ").flatMap((piece) => {
      const [from, to] = piece.split("-").map(Number);
      return Array.from(
        { length: (to ?? from!) - from! + 1 },
        (_, index) => from! + index,
      );
    });
    expect(stories).toEqual([1, 2, 3]);
    expect(prompt.includes("## This repository has no commits yet")).toBe(
      !commit,
    );

    const shaped = ticketsTurn([
      {
        number: 1,
        slug: "set-up-the-project",
        body: "Set up the project and its test runner. Acceptance: `pnpm test` passes.",
        implements: [],
      },
      {
        number: 2,
        slug: "build-the-workspace",
        blockedBy: [1],
        implements: stories.slice(0, 2),
      },
      {
        number: 3,
        slug: "store-on-disk",
        blockedBy: [1, 4],
        implements: stories.slice(2),
      },
      {
        number: 4,
        slug: "payment-account",
        body: "The owner opens the account; it is in place once API keys are issued.",
        kind: "gate",
        waitsFor:
          "A live account on the payment platform, with API keys issued.",
        implements: [],
      },
    ]);
    const second = scriptInterviewer([shaped]);

    await breakIntoTickets.run({ sessionId });

    expect(second.requests).toHaveLength(2);
    expect(
      (await listTickets.run({ sessionId })).tickets.map((ticket) => [
        ticket.number,
        ticket.implements,
      ]),
    ).toEqual([
      [1, []],
      [2, [1, 2]],
      [3, [3]],
      [4, []],
    ]);
  });
});

describe("the longest chain", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  type Row = Parameters<typeof ticketsTurn>[0][number];

  function rejectionOf(request: unknown): string {
    return (request as BreakIntoTicketsRequest).rejectionReason ?? "";
  }

  const SLUGS = ["one", "two", "three", "four", "five", "six"];
  /** Six build tickets, each waiting for `blockedBy(number)`. */
  const six = (blockedBy: (number: number) => number[]): Row[] =>
    SLUGS.map((slug, index) => ({
      number: index + 1,
      slug,
      blockedBy: blockedBy(index + 1),
    }));

  const LONG = six((number) => (number === 1 ? [] : [number - 1]));
  const FLAT = six((number) => (number === 1 ? [] : [1]));
  const LONG_WITH_H = six((number) => (number === 1 ? [9] : [number - 1]));
  const FLAT_WITH_H = six((number) => (number === 1 ? [9] : [1]));
  const CYCLE = six((number) => (number === 1 ? [6] : [number - 1]));

  const H =
    "Ticket 1 is blocked by 9, which is not a ticket number in this set.";
  const CHAIN =
    "The longest chain of tickets that must be built one after another is 6 build tickets (1 → 2 → 3 → 4 → 5 → 6), in a set of 6 build tickets; keep it to 4 or fewer. List a ticket in `blockedBy` only when it uses that ticket's output, and give a file that many tickets change its own early ticket, so more tickets can be built side by side.";
  const NOTE =
    "Accepted with the longest chain at 6 build tickets (1 → 2 → 3 → 4 → 5 → 6), over the limit of 4 for a set of 6 build tickets.";

  it.each<[string, Row[][], string[], Row[], string | null]>([
    [
      "1: L (refused with the chain reason; 2 is asked)",
      [LONG, FLAT],
      [CHAIN],
      FLAT,
      null,
    ],
    ["1: L; 2: L", [LONG, LONG], [CHAIN], LONG, NOTE],
    ["1: L; 2: flat", [LONG, FLAT], [CHAIN], FLAT, null],
    ["1: H and L", [LONG_WITH_H, FLAT], [`${H} ${CHAIN}`], FLAT, null],
    [
      "1: H and L; 2: H and L",
      [LONG_WITH_H, LONG_WITH_H, FLAT],
      [`${H} ${CHAIN}`, H],
      FLAT,
      null,
    ],
    ["1: H; 2: L; 3: L", [FLAT_WITH_H, LONG, LONG], [H, CHAIN], LONG, NOTE],
    [
      "1: H, short chain; 2: H, short chain; 3: no H, L for the first time",
      [FLAT_WITH_H, FLAT_WITH_H, LONG],
      [H, H],
      LONG,
      NOTE,
    ],
    ["1: flat", [FLAT], [], FLAT, null],
  ])("%s", async (_, attempts, rejections, stored, note) => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer(
      attempts.map((rows) => ticketsTurn(rows)),
    );

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(attempts.length + 1);
    expect(interviewer.requests.slice(1, -1).map(rejectionOf)).toEqual(
      rejections,
    );
    expect(tickets.map((ticket) => ticket.blockedBy)).toEqual(
      stored.map((row) => row.blockedBy),
    );
    const turn = await findLatestTurn({
      sessionId,
      turnKind: "break-into-tickets",
    });
    const recorded = turn!.runs[0]!.attempts;
    const last = recorded[recorded.length - 1]!;
    expect(last.kind).toBe("success");
    if (note === null) {
      expect(String(last.reason ?? "")).not.toContain("longest chain");
    } else {
      expect(last.reason).toBe(note);
    }
  });

  it("a cycle: refused as today, and the chain check adds nothing", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([
      ticketsTurn(CYCLE),
      ticketsTurn(FLAT),
    ]);
    const expected = validateTicketSet(
      (ticketsTurn(CYCLE) as { result: { tickets: ProposedTicket[] } }).result
        .tickets,
      null,
    ).reasons.join(" ");

    await breakIntoTickets.run({ sessionId });

    expect(expected).toMatch(/cycle/);
    expect(rejectionOf(interviewer.requests[1])).toBe(expected);
  });

  it("notes uncovered stories and a long chain in one note", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const uncoveredLong = ticketsTurn(
      LONG.map((row) => ({ ...row, implements: [] })),
    );
    scriptInterviewer(
      Array.from({ length: MAX_TURN_RETRIES + 1 }, () => uncoveredLong),
    );

    await breakIntoTickets.run({ sessionId });

    const turn = await findLatestTurn({
      sessionId,
      turnKind: "break-into-tickets",
    });
    const attempts = turn!.runs[0]!.attempts;
    expect(attempts[attempts.length - 1]).toMatchObject({
      kind: "success",
      reason: `Accepted after the last retry, with user story 1 in no ticket's implements. ${NOTE}`,
    });
  });

  it("the long-chain scenario is sent back once and its flatter retry is stored", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer(longChainTurns().slice(-2));

    const result = await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(CHAIN);
    expect(
      result.tickets.map((ticket) => [
        ticket.number,
        ticket.slug,
        ticket.blockedBy,
      ]),
    ).toEqual([
      [1, "build-the-workspace", []],
      [2, "store-on-disk", [1]],
      [3, "list-items", [2]],
      [4, "edit-items", [2]],
      [5, "delete-items", [2]],
      [6, "export-items", [2]],
    ]);
    expect(result.waves).toEqual([[1], [2], [3, 4, 5, 6]]);
  });
});

describe("seam: a set shaped as the chain paragraph describes is accepted at once", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  const repos = useTempGitRepos();

  const CHAIN_PARAGRAPH = [
    "Keep chains of `blockedBy` short, so that tickets can be built side by side.",
    "List a ticket in another's `blockedBy` only when that ticket uses its output:",
    "code it calls, a file it creates, a table it reads. Build order alone is not",
    "a reason, and neither is testing: each ticket writes its own tests, as above,",
    "so no ticket waits for a tests-only ticket. When many tickets would change",
    "the same file, such as a shared schema, a route table or a registration list,",
    "make that change its own early ticket that the others list in `blockedBy`,",
    "rather than chaining them one after another through that file.",
  ].join("\n");

  it.each([
    ["with commits, no stories, no gate", true, false, false],
    ["greenfield, stories, gate", false, true, true],
    ["with commits, stories, gate", true, true, true],
    ["greenfield, no stories, no gate", false, false, false],
  ])("%s", async (_, commit, withStories, withGate) => {
    const root = repos.create({ commit });
    const project = await registerProject.run({
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
    });
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
      projectId: project.id,
    });
    await confirm(session.id);
    scriptInterviewer([
      {
        kind: "synthesize-spec",
        result: {
          markdown: withStories ? aSpecWithStories(3) : NO_STORIES_SPEC,
        },
      },
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    const sessionId = session.id;

    // A first breakdown only to read the prompt the action sends.
    const first = scriptInterviewer([
      ticketsTurn([
        {
          number: 1,
          slug: "set-up",
          body: "Set up the runner so that `pnpm test` passes.",
          implements: withStories ? [1, 2, 3] : [],
        },
      ]),
    ]);
    await breakIntoTickets.run({ sessionId });
    const prompt = buildPrompt(first.requests[0] as BreakIntoTicketsRequest);
    expect(prompt).toContain(CHAIN_PARAGRAPH);
    expect(prompt.includes("## This repository has no commits yet")).toBe(
      !commit,
    );
    const listed = /^The spec numbers its user stories: (.*)\.$/m.exec(
      prompt,
    )?.[1];
    expect(listed).toBe(withStories ? "1-3" : undefined);
    const stories = withStories ? [1, 2, 3] : [];

    // Following the paragraph: the shared file is its own early ticket that
    // the others list, a ticket lists another only because it uses its
    // output, and a gate is listed by the ticket that needs it.
    const shaped = ticketsTurn([
      {
        number: 1,
        slug: "shared-schema",
        body: commit
          ? "Add the shared schema every other ticket reads."
          : "Set up the project and its test runner, and the shared schema. Acceptance: `pnpm test` passes.",
        implements: [],
      },
      { number: 2, slug: "store-items", blockedBy: [1], implements: stories },
      { number: 3, slug: "list-items", blockedBy: [1], implements: [] },
      { number: 4, slug: "edit-items", blockedBy: [1], implements: [] },
      { number: 5, slug: "delete-items", blockedBy: [1], implements: [] },
      {
        number: 6,
        slug: "export-items",
        body: "Export the items, calling the store ticket 2 builds.",
        blockedBy: withGate ? [2, 7] : [2],
        implements: [],
      },
      ...(withGate
        ? [
            {
              number: 7,
              slug: "export-account",
              body: "The owner opens the account; it is in place once API keys are issued.",
              kind: "gate" as const,
              waitsFor:
                "A live account on the export service, with API keys issued.",
              implements: [],
            },
          ]
        : []),
    ]);
    const second = scriptInterviewer([shaped]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(second.requests).toHaveLength(2);
    expect(tickets).toHaveLength(withGate ? 7 : 6);
  });
});

describe("the consistency check after a breakdown", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** Build tickets 1 to `count`, none blocked, each building GOOD_SPEC_MARKDOWN's one story. */
  function flat(count: number): ScriptedTurn {
    return ticketsTurn(
      Array.from({ length: count }, (_, index) => ({
        number: index + 1,
        slug: `ticket-${index + 1}`,
      })),
    );
  }

  const aFinding = {
    kind: "undefaulted-value" as const,
    at: {
      artefact: "spec" as const,
      section: "Implementation Decisions",
      ticket: null,
      quote: "The shape is a workspace.",
    },
    against: null,
    question: "Which workspace layout?",
    decisionKey: null,
  };

  it("makes one check-consistency request after the breakdown's, and stores its cards", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([
      twoGoodTickets,
      { kind: "check-consistency", result: { findings: [aFinding] } },
    ]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "break-into-tickets",
      "check-consistency",
    ]);
    expect(interviewer.remaining).toBe(0);
    const list = await listConsistencyFindings.run({ sessionId });
    expect(list).toMatchObject({ checked: true, current: true });
    expect(list.findings.map((finding) => finding.question)).toEqual([
      "Which workspace layout?",
    ]);
    const check = await findLatestTurn({
      sessionId,
      turnKind: "check-consistency",
    });
    const breakdown = await findLatestTurn({
      sessionId,
      turnKind: "break-into-tickets",
    });
    expect(check?.outcome).toBe("succeeded");
    expect(check?.model).toBe((await getSession.run({ id: sessionId })).model);
    expect(breakdown?.outcome).toBe("succeeded");
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: null,
    });
  });

  it("makes none after a breakdown that exhausts its retries", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const bad = ticketsTurn([{ number: 1, slug: "one", blockedBy: [1] }]);
    const interviewer = scriptInterviewer([bad, bad, bad]);

    await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow(
      /does not validate 3 times/,
    );

    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "break-into-tickets",
      "break-into-tickets",
      "break-into-tickets",
    ]);
    expect(
      await findLatestTurn({ sessionId, turnKind: "check-consistency" }),
    ).toBeNull();
  });

  it("keeps the tickets, and leaves the session idle with the error, when the pass is rate-limited", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([
      twoGoodTickets,
      rateLimitedTurn("check-consistency", "Rate limited, try later."),
    ]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(tickets.map((ticket) => ticket.slug)).toEqual([
      "build-the-workspace",
      "store-on-disk",
    ]);
    expect((await listTickets.run({ sessionId })).tickets).toHaveLength(2);
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: "rate-limited",
      turnErrorMessage: "Rate limited, try later.",
    });
    expect(
      await findLatestTurn({ sessionId, turnKind: "check-consistency" }),
    ).toMatchObject({
      outcome: "rate-limited",
    });
    expect(
      await findLatestTurn({ sessionId, turnKind: "break-into-tickets" }),
    ).toMatchObject({
      outcome: "succeeded",
    });
    expect(await listConsistencyFindings.run({ sessionId })).toMatchObject({
      checked: false,
      current: false,
    });
  });

  it("keeps the tickets and stores a plain failure when the pass throws", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const fake = createFakeInterviewer([twoGoodTickets]);
    setInterviewer({
      ...fake,
      breakIntoTickets: (request, observer) =>
        fake.breakIntoTickets(request, observer),
      checkConsistency: () => Promise.reject(new Error("The check broke.")),
    });

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(tickets).toHaveLength(2);
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: "failed",
      turnErrorMessage:
        "The tickets were stored, but the consistency check that follows them failed.",
    });
    expect(
      await findLatestTurn({ sessionId, turnKind: "check-consistency" }),
    ).toMatchObject({
      outcome: "failed",
    });
  });

  it("skips the check above the ticket cap and notes it on the session", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([
      flat(MAX_HANDOFF_SCOUT_TICKETS + 1),
    ]);

    const { tickets } = await breakIntoTickets.run({ sessionId });

    expect(tickets).toHaveLength(41);
    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "break-into-tickets",
    ]);
    expect(
      await findLatestTurn({ sessionId, turnKind: "check-consistency" }),
    ).toBeNull();
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: "too-many-tickets",
      turnErrorMessage:
        "The breakdown has 41 tickets; one consistency check covers at most 40, so the check was skipped.",
    });
    expect((await listConsistencyFindings.run({ sessionId })).current).toBe(
      false,
    );
  });

  it("checks a breakdown at the ticket cap", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer([flat(MAX_HANDOFF_SCOUT_TICKETS)]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests.map((request) => request.kind)).toEqual([
      "break-into-tickets",
      "check-consistency",
    ]);
    expect(await getSession.run({ id: sessionId })).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: null,
    });
    expect((await listConsistencyFindings.run({ sessionId })).current).toBe(
      true,
    );
  });

  describe("stamps the attempt whatever the check's outcome", () => {
    async function specStamps(sessionId: string) {
      const [spec] = await getDb()
        .select()
        .from(schema.specs)
        .where(eq(schema.specs.sessionId, sessionId))
        .limit(1);
      return spec!;
    }

    it.each<[string, () => ScriptedTurn[], boolean]>([
      [
        "the check passes",
        () => [
          twoGoodTickets,
          { kind: "check-consistency", result: { findings: [aFinding] } },
        ],
        true,
      ],
      [
        "the check is rate limited",
        () => [twoGoodTickets, rateLimitedTurn("check-consistency")],
        false,
      ],
      [
        "the check is skipped above 40 tickets",
        () => [flat(MAX_HANDOFF_SCOUT_TICKETS + 1)],
        false,
      ],
    ])("when %s", async (_, turns, checked) => {
      const sessionId = await aConfirmedSessionWithSpec();
      scriptInterviewer(turns());

      await breakIntoTickets.run({ sessionId });

      const spec = await specStamps(sessionId);
      expect(spec.ticketsGeneratedAt).not.toBeNull();
      expect(spec.consistencyAttemptedFor).toBe(spec.ticketsGeneratedAt);
      expect(spec.consistencyCheckedFor).toBe(
        checked ? spec.ticketsGeneratedAt : null,
      );
    });

    it("writes nothing for a breakdown that exhausts its retries", async () => {
      const sessionId = await aConfirmedSessionWithSpec();
      const bad = ticketsTurn([{ number: 1, slug: "one", blockedBy: [1] }]);
      scriptInterviewer([bad, bad, bad]);

      await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow();

      const spec = await specStamps(sessionId);
      expect(spec.consistencyAttemptedFor).toBeNull();
      expect(spec.ticketsGeneratedAt).toBeNull();
    });
  });
});

describe("a ticket's implemented decisions", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  const GATE_WAIT =
    "A live account on the payment platform, with API keys issued.";

  async function seedDecision(
    sessionId: string,
    id: string,
    key: string | null,
    overrides: Partial<typeof schema.decisions.$inferInsert> = {},
  ) {
    const now = new Date().toISOString();
    await getDb()
      .insert(schema.decisions)
      .values({
        id,
        sessionId,
        key,
        questionTitle: `Title of ${id}`,
        questionBody: "",
        offeredChoicesJson: "[]",
        dependsOnJson: "[]",
        introducedBy: "interviewer",
        answerKind: "own-answer",
        currentAnswer: "An answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
        ...overrides,
      });
  }

  /** The breakdown requests only: an accepted set is followed by a consistency check. */
  const breakRequests = (interviewer: { requests: readonly unknown[] }) =>
    interviewer.requests.filter(
      (request) => (request as { kind: string }).kind === "break-into-tickets",
    );

  const OPEN = {
    answerKind: null,
    currentAnswer: null,
    settledAt: null,
  } as const;

  /** A confirmed session with a current spec and a spread of decisions. */
  async function aSessionWithDecisions(): Promise<string> {
    const sessionId = await aConfirmedSessionWithSpec();
    await seedDecision(sessionId, "d-storage", "storage-engine");
    await seedDecision(sessionId, "d-api", "api-shape", {
      answerKind: "accepted-recommendation",
    });
    await seedDecision(sessionId, "d-open", "open-question-key", OPEN);
    await seedDecision(sessionId, "d-old", "old-key", {
      replacedById: "d-new",
      replacedReason: "Newer",
    });
    await seedDecision(sessionId, "d-new", "new-key");
    await seedDecision(sessionId, "d-nokey", null);
    return sessionId;
  }

  const MISSING = (n: number, key: string) =>
    `Ticket ${n} implements decision \`${key}\`, which the session does not have. Use a key from the decision list.`;
  const UNSETTLED = (n: number, key: string) =>
    `Ticket ${n} implements decision \`${key}\`, which is not a settled decision. List only settled decisions.`;
  const REPLACED = (n: number, key: string) =>
    `Ticket ${n} implements decision \`${key}\`, which a later decision replaced. List the decision that replaced it.`;
  const GATE_REASON = (n: number) =>
    `Ticket ${n} is a gate, so it implements no decision. Leave its \`implementsDecisions\` empty.`;

  const buildWith = (implementsDecisions: string[]) =>
    ticketsTurn([{ number: 1, slug: "one", implementsDecisions }]);
  const gateSet = (gateKeys: string[], buildKeys: string[][] = [[], []]) =>
    ticketsTurn([
      { number: 1, slug: "one", implementsDecisions: buildKeys[0] ?? [] },
      {
        number: 2,
        slug: "two",
        kind: "gate",
        waitsFor: GATE_WAIT,
        implementsDecisions: gateKeys,
      },
      {
        number: 3,
        slug: "three",
        blockedBy: [2],
        implements: [],
        implementsDecisions: buildKeys[1] ?? [],
      },
    ]);
  const GOOD_BUILD = ticketsTurn([
    { number: 1, slug: "one", implementsDecisions: ["storage-engine"] },
    {
      number: 2,
      slug: "two",
      blockedBy: [1],
      implementsDecisions: ["api-shape", "new-key"],
    },
  ]);
  const GOOD_BUILD_STORED = [["storage-engine"], ["api-shape", "new-key"]];
  const GOOD_GATE = gateSet([], [["storage-engine"], ["api-shape"]]);
  const GOOD_GATE_STORED = [["storage-engine"], [], ["api-shape"]];

  async function storedKeys(sessionId: string): Promise<(string[] | null)[]> {
    const { tickets } = await listTickets.run({ sessionId });
    return tickets.map((ticket) => ticket.implementsDecisions);
  }

  async function refusedThenStored(
    bad: ScriptedTurn,
    good: ScriptedTurn,
    reasons: string[],
    stored: string[][],
  ) {
    const sessionId = await aSessionWithDecisions();
    const interviewer = scriptInterviewer([bad, good]);
    await breakIntoTickets.run({ sessionId });
    expect(breakRequests(interviewer)).toHaveLength(2);
    expect(rejectionOf(interviewer.requests[1])).toBe(reasons.join(" "));
    expect(await storedKeys(sessionId)).toEqual(stored);
  }

  it("stores two citable keys in order", async () => {
    const sessionId = await aSessionWithDecisions();
    scriptInterviewer([buildWith(["storage-engine", "api-shape"])]);
    await breakIntoTickets.run({ sessionId });
    expect(await storedKeys(sessionId)).toEqual([
      ["storage-engine", "api-shape"],
    ]);
  });

  it("stores a ticket with no keys as empty", async () => {
    const sessionId = await aSessionWithDecisions();
    scriptInterviewer([buildWith([])]);
    await breakIntoTickets.run({ sessionId });
    expect(await storedKeys(sessionId)).toEqual([[]]);
  });

  it("drops duplicate keys and keeps the first order", async () => {
    const sessionId = await aSessionWithDecisions();
    scriptInterviewer([
      buildWith(["storage-engine", "api-shape", "storage-engine"]),
    ]);
    await breakIntoTickets.run({ sessionId });
    expect(await storedKeys(sessionId)).toEqual([
      ["storage-engine", "api-shape"],
    ]);
  });

  it("refuses a key the session does not have", async () => {
    await refusedThenStored(
      buildWith(["no-such-key"]),
      GOOD_BUILD,
      [MISSING(1, "no-such-key")],
      GOOD_BUILD_STORED,
    );
  });

  it("refuses a key whose decision is not settled", async () => {
    await refusedThenStored(
      buildWith(["open-question-key"]),
      GOOD_BUILD,
      [UNSETTLED(1, "open-question-key")],
      GOOD_BUILD_STORED,
    );
  });

  it("refuses a key whose decision is settled but dispositioned or a steering move", async () => {
    const sessionId = await aSessionWithDecisions();
    await seedDecision(sessionId, "d-disp", "dispositioned-key", {
      answerKind: "dispositioned",
      dispositionTarget: "out-of-scope",
    });
    await seedDecision(sessionId, "d-def", "deferred-key", {
      answerKind: "deferred",
    });
    const interviewer = scriptInterviewer([
      buildWith(["dispositioned-key", "deferred-key"]),
      GOOD_BUILD,
    ]);
    await breakIntoTickets.run({ sessionId });
    expect(rejectionOf(interviewer.requests[1])).toBe(
      [UNSETTLED(1, "dispositioned-key"), UNSETTLED(1, "deferred-key")].join(
        " ",
      ),
    );
    expect(await storedKeys(sessionId)).toEqual(GOOD_BUILD_STORED);
  });

  it("refuses a key whose decision a later one replaced", async () => {
    await refusedThenStored(
      buildWith(["old-key"]),
      GOOD_BUILD,
      [REPLACED(1, "old-key")],
      GOOD_BUILD_STORED,
    );
  });

  it("refuses a gate that lists a key", async () => {
    await refusedThenStored(
      gateSet(["api-shape"]),
      GOOD_GATE,
      [GATE_REASON(2)],
      GOOD_GATE_STORED,
    );
  });

  it("accepts a gate that lists none", async () => {
    const sessionId = await aSessionWithDecisions();
    const interviewer = scriptInterviewer([gateSet([])]);
    await breakIntoTickets.run({ sessionId });
    expect(breakRequests(interviewer)).toHaveLength(1);
    expect(await storedKeys(sessionId)).toEqual([[], [], []]);
  });

  it("gives a gate that lists an unknown key the gate reason only", async () => {
    await refusedThenStored(
      gateSet(["no-such-key"]),
      GOOD_GATE,
      [GATE_REASON(2)],
      GOOD_GATE_STORED,
    );
  });

  it("gives a bad pair of keys one reason each, in the ticket's order", async () => {
    await refusedThenStored(
      buildWith(["old-key", "no-such-key", "open-question-key"]),
      GOOD_BUILD,
      [
        REPLACED(1, "old-key"),
        MISSING(1, "no-such-key"),
        UNSETTLED(1, "open-question-key"),
      ],
      GOOD_BUILD_STORED,
    );
  });

  it("accepts a decision with no key cited by its id", async () => {
    const sessionId = await aSessionWithDecisions();
    scriptInterviewer([buildWith(["d-nokey"])]);
    await breakIntoTickets.run({ sessionId });
    expect(await storedKeys(sessionId)).toEqual([["d-nokey"]]);
  });

  it("refuses on every attempt, the last included", async () => {
    const sessionId = await aSessionWithDecisions();
    const interviewer = scriptInterviewer(
      Array.from({ length: MAX_TURN_RETRIES + 1 }, () =>
        buildWith(["no-such-key"]),
      ),
    );
    await expect(breakIntoTickets.run({ sessionId })).rejects.toThrow();
    expect(breakRequests(interviewer)).toHaveLength(MAX_TURN_RETRIES + 1);
    expect((await listTickets.run({ sessionId })).tickets).toEqual([]);
  });

  it("skips the check and stores empty when the session has no citable decision", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    await seedDecision(sessionId, "d-open", "open-question-key", OPEN);
    const interviewer = scriptInterviewer([
      gateSet(["api-shape", "no-such-key"]),
    ]);
    await breakIntoTickets.run({ sessionId });
    expect(breakRequests(interviewer)).toHaveLength(1);
    expect(await storedKeys(sessionId)).toEqual([[], [], []]);
    const prompt = buildPrompt(
      interviewer.requests[0] as BreakIntoTicketsRequest,
    );
    expect(prompt).not.toContain("implementsDecisions");
  });

  it("accepts a reply without the field and stores empty", async () => {
    const sessionId = await aSessionWithDecisions();
    const withoutField = {
      kind: "break-into-tickets",
      result: {
        tickets: [
          {
            number: 1,
            slug: "one",
            title: "One",
            body: "Do it.",
            blockedBy: [],
            implements: [1],
          },
        ],
      },
    };
    scriptInterviewer([withoutField as unknown as ScriptedTurn]);
    await breakIntoTickets.run({ sessionId });
    expect(await storedKeys(sessionId)).toEqual([[]]);
  });

  it("a ticket stored before the decision check reads implementsDecisions null", async () => {
    const sessionId = await aSessionWithDecisions();
    await getDb().execute(
      sql`INSERT INTO gr_tickets (id, session_id, number, slug, title, body, status, kind, blocked_by_json, created_at, updated_at)
          VALUES ('t-old', ${sessionId}, 1, 'old', 'Old', 'Made before the decision check.', 'ready', 'build', '[]', 'now', 'now')`,
    );
    const { tickets } = await listTickets.run({ sessionId });
    expect(tickets.map((ticket) => ticket.implementsDecisions)).toEqual([null]);
    const [row] = await getDb()
      .select()
      .from(schema.tickets)
      .where(eq(schema.tickets.id, "t-old"));
    expect(row!.implementsDecisionsJson).toBeNull();
    const file = renderTicketFile({
      label: "01-old",
      title: tickets[0]!.title,
      body: tickets[0]!.body,
      blockedByLabels: [],
      implementsDecisions: tickets[0]!.implementsDecisions,
    });
    expect(file).not.toContain("Implements decisions:");
  });

  it("every implemented-decisions shape the breakdown prompt describes is accepted", async () => {
    const sessionId = await aSessionWithDecisions();
    const first = scriptInterviewer([
      ticketsTurn([{ number: 1, slug: "one" }]),
    ]);
    await breakIntoTickets.run({ sessionId });
    const prompt = buildPrompt(first.requests[0] as BreakIntoTicketsRequest);
    const section = prompt.slice(
      prompt.indexOf("## Decisions the tickets build"),
    );

    expect(section.startsWith("## Decisions the tickets build")).toBe(true);
    expect(section).toContain("implementsDecisions");
    for (const key of ["storage-engine", "api-shape", "new-key", "d-nokey"]) {
      expect(section).toContain(`\`${key}\``);
    }
    for (const key of ["open-question-key", "old-key"]) {
      expect(section).not.toContain(key);
    }

    const second = scriptInterviewer([
      ticketsTurn([
        {
          number: 1,
          slug: "one",
          implementsDecisions: ["storage-engine", "api-shape"],
        },
        {
          number: 2,
          slug: "two",
          kind: "gate",
          waitsFor: GATE_WAIT,
          implementsDecisions: [],
        },
        {
          number: 3,
          slug: "three",
          blockedBy: [2],
          implements: [],
          implementsDecisions: [],
        },
      ]),
    ]);
    await breakIntoTickets.run({ sessionId });
    expect(breakRequests(second)).toHaveLength(1);
    expect(await storedKeys(sessionId)).toEqual([
      ["storage-engine", "api-shape"],
      [],
      [],
    ]);
  });
});

describe("unresolved consumed inputs", () => {
  useTestDatabase();
  afterEach(resetInterviewer);
  const repos = useTempGitRepos();

  type Row = Parameters<typeof ticketsTurn>[0][number];

  function rejectionOf(request: unknown): string {
    return (request as BreakIntoTicketsRequest).rejectionReason ?? "";
  }

  const LONG_CHAIN =
    "The longest chain of tickets that must be built one after another is 6 build tickets (1 → 2 → 3 → 4 → 5 → 6), in a set of 6 build tickets; keep it to 4 or fewer. List a ticket in `blockedBy` only when it uses that ticket's output, and give a file that many tickets change its own early ticket, so more tickets can be built side by side.";
  const LONG_CHAIN_NOTE =
    "Accepted with the longest chain at 6 build tickets (1 → 2 → 3 → 4 → 5 → 6), over the limit of 4 for a set of 6 build tickets.";

  const NO_SOURCE_GAP = (ticket: number, item = "spans writer"): InputGap => ({
    ticket,
    item,
    from: null,
    reason: "no-source",
  });

  /** Ticket 1 plus ticket 2, which consumes an item with no source. */
  const withGap: Row[] = [
    { number: 1, slug: "one" },
    {
      number: 2,
      slug: "two",
      blockedBy: [1],
      consumes: [{ item: "spans writer", from: null }],
    },
  ];

  const SLUGS = ["one", "two", "three", "four", "five", "six"];
  const longChainWithGap: Row[] = SLUGS.map((slug, index) => ({
    number: index + 1,
    slug,
    blockedBy: index === 0 ? [] : [index],
    implements: [],
    consumes: index === 5 ? [{ item: "x", from: null }] : [],
  }));

  async function storedRows(sessionId: string) {
    const rows = await getDb()
      .select()
      .from(schema.tickets)
      .where(eq(schema.tickets.sessionId, sessionId));
    return rows.sort((a, b) => a.number - b.number);
  }

  async function lastAttemptReason(sessionId: string) {
    const turn = await findLatestTurn({
      sessionId,
      turnKind: "break-into-tickets",
    });
    const attempts = turn!.runs[0]!.attempts;
    return attempts[attempts.length - 1]!.reason;
  }

  it("the unproduced-inputs scenario is sent back once and stored with its gap", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const interviewer = scriptInterviewer(unproducedInputsTurns().slice(-2));

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(
      unproducedReason([NO_SOURCE_GAP(2)]),
    );
    const rows = await storedRows(sessionId);
    expect(rows[1]!.unproducedJson).toBe(
      '[{"item":"spans writer","from":null,"reason":"no-source"}]',
    );
    expect(String(await lastAttemptReason(sessionId))).toContain(
      unproducedNote([NO_SOURCE_GAP(2)])!,
    );
  });

  it("what is stored for consumes, produces and gaps", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const set = ticketsTurn([
      { number: 1, slug: "one", produces: ["gr_spans table"] },
      {
        number: 2,
        slug: "two",
        blockedBy: [3],
        consumes: [{ item: " gr_spans table ", from: 1 }],
      },
      {
        number: 3,
        slug: "account",
        kind: "gate",
        body: "The owner opens the account.",
        waitsFor: "A live account",
        consumes: [{ item: "x", from: null }],
        produces: ["live account"],
      },
    ]);
    scriptInterviewer([set, set]);

    await breakIntoTickets.run({ sessionId });

    const rows = await storedRows(sessionId);
    expect(rows[0]!.producesJson).toBe('["gr_spans table"]');
    expect(rows[1]!.consumesJson).toBe('[{"item":"gr_spans table","from":1}]');
    expect(rows[1]!.unproducedJson).toBe("[]");
    expect(rows[2]!.consumesJson).toBe("[]");
    expect(rows[2]!.producesJson).toBe('["live account"]');
    expect(rows[2]!.unproducedJson).toBe("[]");
  });

  it("trims and drops blank consumes and produces entries before storing", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const set = ticketsTurn([
      { number: 1, slug: "one", produces: [" gr_spans table ", " "] },
      {
        number: 2,
        slug: "two",
        blockedBy: [1],
        consumes: [
          { item: " gr_spans table ", from: 1 },
          { item: " ", from: null },
        ],
      },
    ]);
    const interviewer = scriptInterviewer([set, set]);

    await breakIntoTickets.run({ sessionId });

    const rows = await storedRows(sessionId);
    expect(rows[0]!.producesJson).toBe('["gr_spans table"]');
    expect(rows[1]!.consumesJson).toBe('[{"item":"gr_spans table","from":1}]');
    expect(rows[1]!.unproducedJson).toBe("[]");
    expect(interviewer.requests).toHaveLength(2);
  });

  it("a chain and a gap are sent back together once", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const turn = ticketsTurn(
      longChainWithGap.map((row) => ({ ...row, implements: [1] })),
    );
    const interviewer = scriptInterviewer([turn, turn]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(
      `${LONG_CHAIN} ${unproducedReason([NO_SOURCE_GAP(6, "x")])}`,
    );
    expect((await storedRows(sessionId))[5]!.unproducedJson).toBe(
      '[{"item":"x","from":null,"reason":"no-source"}]',
    );
  });

  it("a gap sent back alongside a hard refusal is not sent back again", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const first = ticketsTurn([
      {
        number: 1,
        slug: "one",
        consumes: [{ item: "spans writer", from: null }],
      },
      { number: 2, slug: "two", blockedBy: [9] },
    ]);
    const second = ticketsTurn([
      {
        number: 1,
        slug: "one",
        consumes: [{ item: "spans writer", from: null }],
      },
      { number: 2, slug: "two", blockedBy: [1] },
    ]);
    const interviewer = scriptInterviewer([first, second, second]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(
      `Ticket 2 is blocked by 9, which is not a ticket number in this set. ${unproducedReason([NO_SOURCE_GAP(1)])}`,
    );
    expect((await storedRows(sessionId))[0]!.unproducedJson).toBe(
      '[{"item":"spans writer","from":null,"reason":"no-source"}]',
    );
    expect(String(await lastAttemptReason(sessionId))).toBe(
      'Accepted with 1 unresolved input: ticket 1 "spans writer" (no source).',
    );
  });

  it("a gap on the last attempt is accepted without a send-back", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const refused = ticketsTurn([
      { number: 1, slug: "a", consumes: [] },
      { number: 1, slug: "b", consumes: [] },
    ]);
    const last = ticketsTurn([
      {
        number: 1,
        slug: "one",
        consumes: [{ item: "spans writer", from: null }],
      },
    ]);
    const interviewer = scriptInterviewer([
      ...Array.from({ length: MAX_TURN_RETRIES }, () => refused),
      last,
    ]);

    await breakIntoTickets.run({ sessionId });

    expect(interviewer.requests).toHaveLength(MAX_TURN_RETRIES + 2);
    expect((await storedRows(sessionId))[0]!.unproducedJson).toBe(
      '[{"item":"spans writer","from":null,"reason":"no-source"}]',
    );
    expect(String(await lastAttemptReason(sessionId))).toBe(
      'Accepted with 1 unresolved input: ticket 1 "spans writer" (no source).',
    );
  });

  it("the unproduced note follows the story and chain notes", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    const turn = ticketsTurn(longChainWithGap);
    scriptInterviewer(Array.from({ length: MAX_TURN_RETRIES + 1 }, () => turn));

    await breakIntoTickets.run({ sessionId });

    expect(await lastAttemptReason(sessionId)).toBe(
      `Accepted after the last retry, with user story 1 in no ticket's implements. ${LONG_CHAIN_NOTE} Accepted with 1 unresolved input: ticket 6 "x" (no source).`,
    );
  });

  it("a project session flags an untracked repo path", async () => {
    const root = repos.create({
      commit: true,
      files: { "src/real.ts": "export const a = 1;\n" },
    });
    const project = await registerProject.run({
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
    });
    const session = await createSession.run({
      title: "Grill Room",
      idea: "A local app that grills me about an idea until it is decided.",
      projectId: project.id,
    });
    await confirm(session.id);
    scriptInterviewer([
      { kind: "synthesize-spec", result: { markdown: GOOD_SPEC_MARKDOWN } },
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    const set = ticketsTurn([
      { number: 1, slug: "one" },
      {
        number: 2,
        slug: "two",
        blockedBy: [1],
        consumes: [
          { item: "src/real.ts", from: "repo" },
          { item: "server/spans.ts", from: "repo" },
        ],
      },
    ]);
    const interviewer = scriptInterviewer([set, set]);

    await breakIntoTickets.run({ sessionId: session.id });

    expect(interviewer.requests).toHaveLength(3);
    expect(rejectionOf(interviewer.requests[1])).toBe(
      unproducedReason([
        {
          ticket: 2,
          item: "server/spans.ts",
          from: "repo",
          reason: "not-tracked",
        },
      ]),
    );
    expect(rejectionOf(interviewer.requests[1])).toContain(
      '- ticket 2 consumes "server/spans.ts" (from: "repo"): not a tracked file',
    );
    expect((await storedRows(session.id))[1]!.unproducedJson).toBe(
      '[{"item":"server/spans.ts","from":"repo","reason":"not-tracked"}]',
    );
  });

  it("a ticket stored before the consumes check reads consumes, produces and unproduced null", async () => {
    const sessionId = await aConfirmedSessionWithSpec();
    scriptInterviewer([ticketsTurn(withGap), ticketsTurn(withGap)]);
    const fresh = await breakIntoTickets.run({ sessionId });
    expect({
      consumes: fresh.tickets[1]!.consumes,
      produces: fresh.tickets[1]!.produces,
      unproduced: fresh.tickets[1]!.unproduced,
    }).toEqual({
      consumes: [{ item: "spans writer", from: null }],
      produces: [],
      unproduced: [{ item: "spans writer", from: null, reason: "no-source" }],
    });

    await getDb().execute(
      sql`INSERT INTO gr_tickets (id, session_id, number, slug, title, body, status, kind, blocked_by_json, created_at, updated_at)
          VALUES ('t-old', ${sessionId}, 9, 'old', 'Old', 'Made before the consumes check.', 'ready', 'build', '[]', 'now', 'now')`,
    );
    const { tickets } = await listTickets.run({ sessionId });
    const old = tickets.find((ticket) => ticket.number === 9)!;
    expect([old.consumes, old.produces, old.unproduced]).toEqual([
      null,
      null,
      null,
    ]);
  });
});
