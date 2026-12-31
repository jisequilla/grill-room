import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { eq } from "@agent-native/core/db/schema";
import { afterEach, describe, expect, it } from "vitest";

import {
  serializeDelegationProposals,
  serializeDelegationValues,
} from "../server/delegation-values.js";
import {
  EXPORT_MANIFEST_FILE,
  hashExportContent,
  parseExportManifest,
} from "../server/export.js";
import {
  BUNDLE_TOKEN,
  DOCS_TOKEN,
  loadHandoffSource,
  parseBriefs,
  renderBrief,
  renderHandoff,
  renderHandoffMarkdown,
} from "../server/handoff.js";
import {
  consistencyFindingsResult,
  consistencySpecMarkdown,
  consistencyTickets,
  unproducedInputsTurns,
} from "../server/interviewer/fake.js";
import {
  type ConsistencyFinding,
  rateLimitedTurn,
  resetInterviewer,
  scriptInterviewer,
  type ScriptedTurn,
} from "../server/interviewer/index.js";
import { aHandoffScoutResult } from "../server/interviewer/test-fixtures.js";
import { getDb, schema, useTestDatabase } from "../test/db.js";
import { useTempGitRepos } from "../test/git-repos.js";
import askConsistencyFindings from "./ask-consistency-findings.js";
import breakIntoTickets from "./break-into-tickets.js";
import checkConsistency from "./check-consistency.js";
import createSession from "./create-session.js";
import dismissConsistencyFinding from "./dismiss-consistency-finding.js";
import exportSession from "./export-session.js";
import generateHandoff from "./generate-handoff.js";
import getHandoff from "./get-handoff.js";
import getSession from "./get-session.js";
import groundBriefs from "./ground-briefs.js";
import listConsistencyFindings from "./list-consistency-findings.js";
import listTickets from "./list-tickets.js";
import previewExport from "./preview-export.js";
import registerProject from "./register-project.js";
import setAdrWorthy from "./set-adr-worthy.js";
import setSessionProject from "./set-session-project.js";
import setTicketBlockedBy from "./set-ticket-blocked-by.js";
import synthesizeSpec from "./synthesize-spec.js";
import updateHandoff from "./update-handoff.js";
import updateProject from "./update-project.js";

const repos = useTempGitRepos();

const SPEC_MARKDOWN = [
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

interface TicketSpec {
  number: number;
  slug: string;
  blockedBy?: number[];
  kind?: "build" | "gate";
  waitsFor?: string;
  implements?: number[];
  consumes?: { item: string; from: number | "repo" | null }[];
  produces?: string[];
}

function ticketsTurn(tickets: TicketSpec[]): ScriptedTurn {
  return {
    kind: "break-into-tickets",
    result: {
      tickets: tickets.map((ticket) => ({
        title: `Ticket ${ticket.number}`,
        body: `Do the work of ticket ${ticket.number}.`,
        blockedBy: [],
        // The spec numbers one story: every build ticket builds it; a gate builds none.
        implements: ticket.kind === "gate" ? [] : [1],
        ...ticket,
      })),
    },
  };
}

const THREE_TICKETS: TicketSpec[] = [
  { number: 1, slug: "build-the-workspace" },
  { number: 2, slug: "store-on-disk", blockedBy: [1] },
  { number: 3, slug: "export-it" },
];

/**
 * A confirmed session in a fresh project, with a synthesized spec and tickets
 * from the fake interviewer: the same path the UI takes.
 */
async function aReadySession(
  options: {
    visibility?: "tracked" | "ignored";
    trackerKind?: "beads" | "markdown";
    tickets?: TicketSpec[];
    gitignore?: string;
  } = {},
) {
  const root = repos.create({ gitignore: options.gitignore });
  const project = await registerProject.run({
    root,
    verifyCommand: "pnpm test",
    workingExportFolder: ".scratch",
    visibility: options.visibility ?? "tracked",
    trackerKind: options.trackerKind,
  });
  const session = await createSession.run({
    title: "Grill Room",
    idea: "A local app that grills me about an idea until it is decided.",
    projectId: project.id,
  });
  await getDb()
    .update(schema.sessions)
    .set({ state: "confirmed" })
    .where(eq(schema.sessions.id, session.id));
  scriptInterviewer([
    { kind: "synthesize-spec", result: { markdown: SPEC_MARKDOWN } },
    ticketsTurn(options.tickets ?? THREE_TICKETS),
  ]);
  await synthesizeSpec.run({ sessionId: session.id });
  await breakIntoTickets.run({ sessionId: session.id });
  return {
    root,
    project,
    session,
    bundleDir: path.join(root, ".scratch", "grill-room"),
  };
}

async function ticketId(sessionId: string, number: number): Promise<string> {
  const { tickets } = await listTickets.run({ sessionId });
  return tickets.find((ticket) => ticket.number === number)!.id;
}

describe("handoff generation", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("reports no handoff and why generation is refused before there are tickets", async () => {
    const root = repos.create();
    const project = await registerProject.run({
      root,
      verifyCommand: "pnpm test",
      workingExportFolder: ".scratch",
    });
    const noProject = await createSession.run({ title: "A", idea: "An idea." });
    const noSpec = await createSession.run({
      title: "B",
      idea: "An idea.",
      projectId: project.id,
    });

    expect(await getHandoff.run({ sessionId: noProject.id })).toMatchObject({
      handoff: null,
      canGenerate: false,
      cannotGenerateReason: { errorCode: "no-project" },
    });
    await expect(
      generateHandoff.run({ sessionId: noProject.id }),
    ).rejects.toMatchObject({
      errorCode: "no-project",
    });
    await expect(
      generateHandoff.run({ sessionId: noSpec.id }),
    ).rejects.toMatchObject({
      errorCode: "spec-missing",
    });
    await expect(getHandoff.run({ sessionId: "missing" })).rejects.toThrow(
      "Session not found",
    );
  });

  it("generates HANDOFF.md and one brief per ticket, current and never exported", async () => {
    const { session } = await aReadySession();

    const generated = await generateHandoff.run({ sessionId: session.id });
    expect(generated.stale).toBe(false);
    expect(generated.editedAt).toBeNull();
    expect(generated.exportedAt).toBeNull();
    expect(generated.exportStale).toBe(false);
    expect(generated.markdown).toContain("# Handoff: Grill Room");
    expect(generated.markdown).toContain("```bash\npnpm test\n```");
    expect(generated.briefs.map((brief) => brief.relativePath)).toEqual([
      "briefs/01-build-the-workspace.md",
      "briefs/02-store-on-disk.md",
      "briefs/03-export-it.md",
    ]);

    const read = await getHandoff.run({ sessionId: session.id });
    expect(read.canGenerate).toBe(true);
    expect(read.handoff).toMatchObject({
      stale: false,
      markdown: generated.markdown,
    });
  });

  it("renders waves from the stored blockedBy", async () => {
    const { session } = await aReadySession();
    const { markdown } = await generateHandoff.run({ sessionId: session.id });
    const order = [
      "### Wave 1",
      "**01 Ticket 1**",
      "**03 Ticket 3**",
      "### Wave 2",
      "**02 Ticket 2**",
    ].map((needle) => markdown.indexOf(needle));
    expect(order.every((index) => index > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  /** A ready session whose breakdown left story 1 uncovered on every attempt, so the last was accepted. */
  async function aSessionWithAnUncoveredStory() {
    const root = repos.create();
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
    await getDb()
      .update(schema.sessions)
      .set({ state: "confirmed" })
      .where(eq(schema.sessions.id, session.id));
    const uncovered = ticketsTurn([
      { number: 1, slug: "build-the-workspace", implements: [] },
      { number: 2, slug: "store-on-disk", blockedBy: [1], implements: [] },
    ]);
    scriptInterviewer([
      { kind: "synthesize-spec", result: { markdown: SPEC_MARKDOWN } },
      uncovered,
      uncovered,
      uncovered,
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    await breakIntoTickets.run({ sessionId: session.id });
    return session;
  }

  it("lists the stories no ticket implements", async () => {
    const session = await aSessionWithAnUncoveredStory();

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).toContain(
      [
        "## Stories no ticket implements",
        "",
        "No ticket lists these user stories from the spec in its `implements`. Before calling the feature done, add a ticket for each one, or confirm with the owner that it needs none.",
        "",
        "- Story 1: As a user, I want a workspace, so that I can see what I am deciding.",
        "",
        "## Delegation lifecycle",
      ].join("\n"),
    );
    expect(markdown.indexOf("## Waves")).toBeLessThan(
      markdown.indexOf("## Stories no ticket implements"),
    );
  });

  it("renders no stories section when every story is implemented", async () => {
    const { session } = await aReadySession();

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).not.toContain("## Stories no ticket implements");
  });

  it("renders no stories section when any one ticket was made before the check", async () => {
    const session = await aSessionWithAnUncoveredStory();
    const [first] = (await listTickets.run({ sessionId: session.id })).tickets;
    await getDb()
      .update(schema.tickets)
      .set({ implementsJson: null })
      .where(eq(schema.tickets.id, first!.id));

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).not.toContain("## Stories no ticket implements");
  });

  it("renders no stories section for tickets made before the check", async () => {
    const session = await aSessionWithAnUncoveredStory();
    await getDb()
      .update(schema.tickets)
      .set({ implementsJson: null })
      .where(eq(schema.tickets.sessionId, session.id));

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).not.toContain("## Stories no ticket implements");
    const loaded = await loadHandoffSource(session.id);
    expect("source" in loaded && loaded.source.uncoveredStories).toBeNull();
  });

  it("a grilled-as-is session's handoff says so", async () => {
    const { session } = await aReadySession();
    await getDb()
      .update(schema.sessions)
      .set({
        readinessOverrideJson: JSON.stringify({
          missing: ["A single buildable thing, not a method for deciding one"],
          verdictJudgedAt: "2026-10-31T09:00:00.000Z",
          at: "2026-10-31T10:00:00.000Z",
        }),
      })
      .where(eq(schema.sessions.id, session.id));

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).toContain(
      [
        "## Grilled past a not-ready verdict",
        "",
        "The owner started the interview although readiness judged the idea not ready. Readiness found this missing:",
        "",
        "- A single buildable thing, not a method for deciding one",
        "",
        "## Where things are",
      ].join("\n"),
    );
  });

  it("a session started without an override has no such section", async () => {
    const { session } = await aReadySession();

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).not.toContain("## Grilled past a not-ready verdict");
  });

  it("goes stale on a blocker edit, and regenerating clears it with the new waves", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    await setTicketBlockedBy.run({
      ticketId: await ticketId(session.id, 3),
      blockedBy: [2],
    });

    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);

    const regenerated = await generateHandoff.run({ sessionId: session.id });
    expect(regenerated.stale).toBe(false);
    expect(regenerated.markdown).toContain("### Wave 3");
    expect(regenerated.markdown).toContain("**03 Ticket 3** (blocked by 02)");
  });

  it("goes stale when the tickets are regenerated, even to the same tickets", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    scriptInterviewer([ticketsTurn(THREE_TICKETS)]);
    await breakIntoTickets.run({ sessionId: session.id });

    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
    await generateHandoff.run({ sessionId: session.id });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(false);
  });

  it("goes stale when a project field the templates use changes", async () => {
    const { session, project } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    await updateProject.run({ id: project.id, verifyCommand: "just verify" });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);

    const regenerated = await generateHandoff.run({ sessionId: session.id });
    expect(regenerated.stale).toBe(false);
    expect(regenerated.markdown).toContain("```bash\njust verify\n```");

    await updateProject.run({ id: project.id, buildRecordLogging: true });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
    const withRecords = await generateHandoff.run({ sessionId: session.id });
    expect(withRecords.markdown).toContain(
      `pnpm action set-build-record --sessionId ${session.id} --ticketNumber <ticket-number> `,
    );
  });

  it("goes stale when the delivery recipe or the review switch changes", async () => {
    const { session, project } = await aReadySession();
    // repos.create() leaves no remote, so registration guessed local-merge.
    expect(project.deliveryRecipe).toBe("local-merge");
    await generateHandoff.run({ sessionId: session.id });

    await updateProject.run({ id: project.id, deliveryRecipe: "pull-request" });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
    await generateHandoff.run({ sessionId: session.id });

    await updateProject.run({ id: project.id, adversarialReview: false });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
  });

  it("passes the pre-flight switch into the handoff source, and goes stale when it changes", async () => {
    const { session, project } = await aReadySession();
    const before = await loadHandoffSource(session.id);
    if (!("source" in before)) throw new Error("expected a handoff source");
    expect(before.source.project.preflightStep).toBe(true);
    await generateHandoff.run({ sessionId: session.id });

    await updateProject.run({ id: project.id, preflightStep: false });

    const after = await loadHandoffSource(session.id);
    if (!("source" in after)) throw new Error("expected a handoff source");
    expect(after.source.project.preflightStep).toBe(false);
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
    const { markdown } = await generateHandoff.run({ sessionId: session.id });
    expect(markdown).not.toContain("PREFLIGHT: clear");
  });

  it("goes stale when the project's delegation values or proposals change", async () => {
    const { session, project } = await aReadySession();
    const before = await loadHandoffSource(session.id);
    if (!("source" in before)) throw new Error("expected a handoff source");
    expect(before.source.project.delegationValuesJson ?? null).toBeNull();
    expect(before.source.project.delegationProposalsJson ?? null).toBeNull();
    await generateHandoff.run({ sessionId: session.id });

    const values = serializeDelegationValues({
      pruneCommand: { command: "just prune", citation: "CLAUDE.md:4" },
    });
    await getDb()
      .update(schema.projects)
      .set({ delegationValuesJson: values })
      .where(eq(schema.projects.id, project.id));
    const withValues = await loadHandoffSource(session.id);
    if (!("source" in withValues)) throw new Error("expected a handoff source");
    expect(withValues.source.project.delegationValuesJson).toBe(values);
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
    const { markdown } = await generateHandoff.run({ sessionId: session.id });
    expect(markdown).toContain("with the repository's command: `just prune`");
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(false);

    const proposals = serializeDelegationProposals({
      preflight: { citation: "AGENTS.md:9" },
    });
    await getDb()
      .update(schema.projects)
      .set({ delegationProposalsJson: proposals })
      .where(eq(schema.projects.id, project.id));
    const withProposals = await loadHandoffSource(session.id);
    if (!("source" in withProposals))
      throw new Error("expected a handoff source");
    expect(withProposals.source.project.delegationProposalsJson).toBe(
      proposals,
    );
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
  });

  it("renders the project's tickets in flight in the cap line and the checked Waves intro", async () => {
    const { session, project } = await aReadySession();
    await updateProject.run({ id: project.id, maxTicketsInFlight: 2 });

    const { markdown } = await generateHandoff.run({ sessionId: session.id });
    expect(markdown).toContain(
      "\n- Run at most 2 tickets at a time, even when a wave is wider.",
    );

    const loaded = await loadHandoffSource(session.id);
    if (!("source" in loaded)) throw new Error("expected a handoff source");
    expect(loaded.source.project.maxTicketsInFlight).toBe(2);
    const checked = renderHandoffMarkdown(loaded.source, false, {
      visibility: "tracked",
      greenfield: false,
      waves: loaded.source.waves,
      implicitEdges: [],
    });
    expect(checked).toContain(
      "\n- Run at most 2 tickets at a time, even when a wave is wider.",
    );
    expect(checked).toContain(
      "in its own worktree; start with at most 2 at a time.",
    );
  });

  it("refuses to regenerate over edits without confirmation, and overwrites them with it", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    const edited = await updateHandoff.run({
      sessionId: session.id,
      markdown: "# My own handoff\n",
      briefs: [{ ticketNumber: 2, markdown: "# My own brief\n" }],
    });
    expect(edited.editedAt).not.toBeNull();
    expect(edited.markdown).toBe("# My own handoff\n");
    expect(
      edited.briefs.find((brief) => brief.ticketNumber === 2)?.markdown,
    ).toBe("# My own brief\n");
    // An edit is not a change of inputs: the handoff is still current.
    expect(edited.stale).toBe(false);

    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
    });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.markdown,
    ).toBe("# My own handoff\n");

    const overwritten = await generateHandoff.run({
      sessionId: session.id,
      overwriteEdits: true,
    });
    expect(overwritten.editedAt).toBeNull();
    expect(overwritten.markdown).toContain("# Handoff: Grill Room");
  });

  it("refuses edits without a handoff or for a ticket with no brief", async () => {
    const { session } = await aReadySession();
    await expect(
      updateHandoff.run({ sessionId: session.id, markdown: "x" }),
    ).rejects.toMatchObject({
      errorCode: "handoff-missing",
    });
    await generateHandoff.run({ sessionId: session.id });
    await expect(
      updateHandoff.run({
        sessionId: session.id,
        briefs: [{ ticketNumber: 9, markdown: "x" }],
      }),
    ).rejects.toMatchObject({ errorCode: "brief-not-found" });
  });
});

async function storedHandoff(sessionId: string) {
  const [row] = await getDb()
    .select()
    .from(schema.handoffs)
    .where(eq(schema.handoffs.sessionId, sessionId))
    .limit(1);
  return { ...row!, briefs: parseBriefs(row!.briefsJson) };
}

async function renderedToday(sessionId: string) {
  const loaded = await loadHandoffSource(sessionId);
  if (!("source" in loaded)) throw new Error("expected a source");
  return { source: loaded.source, rendered: renderHandoff(loaded.source) };
}

/** Strips both baselines, as a row stored before they existed has none. */
async function makeLegacy(sessionId: string): Promise<void> {
  const row = await storedHandoff(sessionId);
  await getDb()
    .update(schema.handoffs)
    .set({
      markdownGeneratedSha256: null,
      briefsJson: JSON.stringify(
        row.briefs.map(({ ticketNumber, relativePath, markdown }) => ({
          ticketNumber,
          relativePath,
          markdown,
        })),
      ),
    })
    .where(eq(schema.handoffs.sessionId, sessionId));
}

async function editBrief(
  sessionId: string,
  ticketNumber: number,
  markdown: string,
) {
  return updateHandoff.run({ sessionId, briefs: [{ ticketNumber, markdown }] });
}

async function unblockTicket2(sessionId: string): Promise<void> {
  await setTicketBlockedBy.run({
    ticketId: await ticketId(sessionId, 2),
    blockedBy: [],
  });
}

const MY_BRIEF_2 = "# My brief 2\n";

describe("regenerating a handoff with edits", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("row 1: a first generation writes both baselines and no edits", async () => {
    const { session } = await aReadySession();
    const generated = await generateHandoff.run({ sessionId: session.id });

    const row = await storedHandoff(session.id);
    expect(row.markdownGeneratedSha256).toBe(hashExportContent(row.markdown));
    expect(row.briefs).toHaveLength(3);
    for (const brief of row.briefs)
      expect(brief.generatedSha256).toBe(hashExportContent(brief.markdown));
    expect(row.editedAt).toBeNull();
    expect(generated).toMatchObject({
      handoffEdited: false,
      editedBriefs: [],
      outdatedBriefs: [],
    });
  });

  it("row 11: a legacy row with no edits is rewritten with both baselines and stops being legacy", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await makeLegacy(session.id);
    expect(
      (await storedHandoff(session.id)).markdownGeneratedSha256,
    ).toBeNull();

    await unblockTicket2(session.id);
    const regenerated = await generateHandoff.run({ sessionId: session.id });

    const row = await storedHandoff(session.id);
    expect(row.markdownGeneratedSha256).toBe(hashExportContent(row.markdown));
    for (const brief of row.briefs)
      expect(brief.generatedSha256).toBe(hashExportContent(brief.markdown));
    expect(regenerated).toMatchObject({
      stale: false,
      handoffEdited: false,
      editedBriefs: [],
    });
  });

  it("row 2: with nothing edited, everything is rewritten from today's render with new baselines", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await unblockTicket2(session.id);

    const regenerated = await generateHandoff.run({ sessionId: session.id });
    const { rendered } = await renderedToday(session.id);
    const row = await storedHandoff(session.id);
    expect(row.markdown).toBe(rendered.markdown);
    expect(row.markdownGeneratedSha256).toBe(
      hashExportContent(rendered.markdown),
    );
    expect(row.briefs).toEqual(
      rendered.briefs.map((brief) => ({
        ...brief,
        generatedSha256: hashExportContent(brief.markdown),
      })),
    );
    expect(row.editedAt).toBeNull();
    expect(regenerated.stale).toBe(false);
  });

  it("row 3: keeps an edited brief whose ticket changed, rewrites the rest, and names it outdated", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const baselineBefore = (await storedHandoff(session.id)).briefs[1]!
      .generatedSha256;
    await editBrief(session.id, 2, MY_BRIEF_2);
    const before = await storedHandoff(session.id);
    await unblockTicket2(session.id);

    const regenerated = await generateHandoff.run({ sessionId: session.id });

    const { rendered } = await renderedToday(session.id);
    const row = await storedHandoff(session.id);
    expect(row.markdown).toBe(rendered.markdown);
    expect(row.markdownGeneratedSha256).toBe(
      hashExportContent(rendered.markdown),
    );
    expect(row.briefs[0]).toEqual({
      ...rendered.briefs[0],
      generatedSha256: hashExportContent(rendered.briefs[0]!.markdown),
    });
    expect(row.briefs[2]).toEqual({
      ...rendered.briefs[2],
      generatedSha256: hashExportContent(rendered.briefs[2]!.markdown),
    });
    expect(row.briefs[1]).toEqual({
      ticketNumber: 2,
      relativePath: "briefs/02-store-on-disk.md",
      markdown: MY_BRIEF_2,
      generatedSha256: baselineBefore,
    });
    expect(row.editedAt).toBe(before.editedAt);
    expect(row.editedAt).not.toBeNull();
    expect(row.revision).toBe(before.revision + 1);
    expect(regenerated).toMatchObject({
      stale: false,
      fingerprint: regenerated.currentFingerprint,
      editedAt: before.editedAt,
      handoffEdited: false,
      editedBriefs: [2],
      outdatedBriefs: [2],
    });
  });

  it("row 4: keeps an edited brief whose own render did not change, and does not name it outdated", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    await setTicketBlockedBy.run({
      ticketId: await ticketId(session.id, 3),
      blockedBy: [1],
    });

    const regenerated = await generateHandoff.run({ sessionId: session.id });

    const { rendered } = await renderedToday(session.id);
    const row = await storedHandoff(session.id);
    expect(row.briefs[1]!.markdown).toBe(MY_BRIEF_2);
    expect(row.briefs[2]!.markdown).toBe(rendered.briefs[2]!.markdown);
    expect(row.briefs[2]!.markdown).toContain("Blocked by: 01");
    expect(regenerated).toMatchObject({
      editedBriefs: [2],
      outdatedBriefs: [],
    });
  });

  it("row 5: a brief saved back to exactly its generated text is not an edit, so it is rewritten", async () => {
    const { session } = await aReadySession();
    const generated = await generateHandoff.run({ sessionId: session.id });
    const original = generated.briefs[1]!.markdown;
    await editBrief(session.id, 2, MY_BRIEF_2);
    const savedBack = await editBrief(session.id, 2, original);
    expect(savedBack.editedAt).not.toBeNull();
    expect(savedBack.editedBriefs).toEqual([]);
    await unblockTicket2(session.id);

    const regenerated = await generateHandoff.run({ sessionId: session.id });

    const { rendered } = await renderedToday(session.id);
    expect(regenerated.briefs[1]!.markdown).toBe(rendered.briefs[1]!.markdown);
    expect(regenerated.editedAt).toBeNull();
    expect(regenerated.editedBriefs).toEqual([]);
    expect((await storedHandoff(session.id)).editedAt).toBeNull();
  });

  it("a CRLF-only difference is not an edit", async () => {
    const { session } = await aReadySession();
    const generated = await generateHandoff.run({ sessionId: session.id });
    const crlf = generated.briefs[1]!.markdown.replace(/\n/g, "\r\n");
    const saved = await editBrief(session.id, 2, crlf);
    expect(saved.editedBriefs).toEqual([]);
  });

  it("row 6 and M1: refuses over an edited HANDOFF.md, writing nothing", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await updateHandoff.run({
      sessionId: session.id,
      markdown: "# My handoff\n",
    });
    await unblockTicket2(session.id);
    const before = await storedHandoff(session.id);

    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
      statusCode: 409,
      message:
        "HANDOFF.md was edited since it was generated, and regenerating rewrites it. Confirm to overwrite the edits.",
    });
    expect(await storedHandoff(session.id)).toEqual(before);
  });

  it("row 7 and M2 for one brief: refuses when an edited brief's ticket is gone, writing nothing", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 3, "# My brief 3\n");
    scriptInterviewer([ticketsTurn(THREE_TICKETS.slice(0, 2))]);
    await breakIntoTickets.run({ sessionId: session.id });
    const before = await storedHandoff(session.id);

    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
      statusCode: 409,
      message:
        "The edited brief briefs/03-export-it.md has no ticket any more, so regenerating removes it. Confirm to overwrite the edits.",
    });
    expect(await storedHandoff(session.id)).toEqual(before);
  });

  it("M2 for several briefs: names every removed edited brief in ticket order", async () => {
    const tickets = ["a", "b", "c", "d", "e"].map((slug, index) => ({
      number: index + 1,
      slug,
    }));
    const { session } = await aReadySession({ tickets });
    await generateHandoff.run({ sessionId: session.id });
    await updateHandoff.run({
      sessionId: session.id,
      briefs: [5, 3, 4].map((ticketNumber) => ({
        ticketNumber,
        markdown: `# Mine ${ticketNumber}\n`,
      })),
    });
    scriptInterviewer([ticketsTurn(tickets.slice(0, 2))]);
    await breakIntoTickets.run({ sessionId: session.id });
    const before = await storedHandoff(session.id);

    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
      statusCode: 409,
      message:
        "The edited briefs briefs/03-c.md, briefs/04-d.md and briefs/05-e.md have no ticket any more, so regenerating removes them. Confirm to overwrite the edits.",
    });
    expect(await storedHandoff(session.id)).toEqual(before);
  });

  it("M1 wins over M2 when HANDOFF.md is edited and an edited brief's ticket is gone", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await updateHandoff.run({
      sessionId: session.id,
      markdown: "# My handoff\n",
      briefs: [{ ticketNumber: 3, markdown: "# My brief 3\n" }],
    });
    scriptInterviewer([ticketsTurn(THREE_TICKETS.slice(0, 2))]);
    await breakIntoTickets.run({ sessionId: session.id });
    const before = await storedHandoff(session.id);

    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
      statusCode: 409,
      message:
        "HANDOFF.md was edited since it was generated, and regenerating rewrites it. Confirm to overwrite the edits.",
    });
    expect(await storedHandoff(session.id)).toEqual(before);
  });

  it("an edited brief whose ticket number is now a gate counts as gone: outdated, and M2 on regeneration", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 3, "# My brief 3\n");
    scriptInterviewer([
      ticketsTurn([
        THREE_TICKETS[0]!,
        { number: 2, slug: "store-on-disk", blockedBy: [1, 3] },
        {
          number: 3,
          slug: "payment-account",
          kind: "gate",
          waitsFor: "A live payment account.",
        },
      ]),
    ]);
    await breakIntoTickets.run({ sessionId: session.id });

    const { handoff } = await getHandoff.run({ sessionId: session.id });
    expect(handoff).toMatchObject({ editedBriefs: [3], outdatedBriefs: [3] });

    const before = await storedHandoff(session.id);
    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
      message:
        "The edited brief briefs/03-export-it.md has no ticket any more, so regenerating removes it. Confirm to overwrite the edits.",
    });
    expect(await storedHandoff(session.id)).toEqual(before);

    const overwritten = await generateHandoff.run({
      sessionId: session.id,
      overwriteEdits: true,
    });
    expect(overwritten.briefs.map((brief) => brief.ticketNumber)).toEqual([
      1, 2,
    ]);
    expect(overwritten).toMatchObject({ editedBriefs: [], outdatedBriefs: [] });
    const row = await storedHandoff(session.id);
    expect(row.briefs.map((brief) => brief.ticketNumber)).toEqual([1, 2]);
  });

  it("row 8: an unedited brief whose ticket is gone is dropped without asking", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    scriptInterviewer([ticketsTurn(THREE_TICKETS.slice(0, 2))]);
    await breakIntoTickets.run({ sessionId: session.id });

    const regenerated = await generateHandoff.run({ sessionId: session.id });

    expect(regenerated.briefs.map((brief) => brief.ticketNumber)).toEqual([
      1, 2,
    ]);
    expect(regenerated.briefs[1]!.markdown).toBe(MY_BRIEF_2);
    expect(
      (await storedHandoff(session.id)).briefs.map(
        (brief) => brief.ticketNumber,
      ),
    ).toEqual([1, 2]);
  });

  it("row 9: a new ticket leaves an edited brief's render alone, and gets a fresh brief with its baseline", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    scriptInterviewer([
      ticketsTurn([...THREE_TICKETS, { number: 4, slug: "ship-it" }]),
    ]);
    await breakIntoTickets.run({ sessionId: session.id });

    const regenerated = await generateHandoff.run({ sessionId: session.id });

    const row = await storedHandoff(session.id);
    expect(row.briefs[1]!.markdown).toBe(MY_BRIEF_2);
    expect(row.briefs[3]).toMatchObject({
      ticketNumber: 4,
      relativePath: "briefs/04-ship-it.md",
    });
    expect(row.briefs[3]!.generatedSha256).toBe(
      hashExportContent(row.briefs[3]!.markdown),
    );
    expect(regenerated).toMatchObject({
      editedBriefs: [2],
      outdatedBriefs: [],
    });
  });

  it("row 10: keeps an edited brief at its ticket's new path when the slug changed, and names it outdated", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    scriptInterviewer([
      ticketsTurn([
        THREE_TICKETS[0]!,
        { number: 2, slug: "persist-to-disk", blockedBy: [1] },
        THREE_TICKETS[2]!,
      ]),
    ]);
    await breakIntoTickets.run({ sessionId: session.id });

    const regenerated = await generateHandoff.run({ sessionId: session.id });

    expect(regenerated.briefs[1]).toEqual({
      ticketNumber: 2,
      relativePath: "briefs/02-persist-to-disk.md",
      markdown: MY_BRIEF_2,
    });
    expect(regenerated).toMatchObject({
      editedBriefs: [2],
      outdatedBriefs: [2],
    });
  });

  it("row 12 and M0: a legacy row with edits refuses with today's message, writing nothing", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    await makeLegacy(session.id);
    const before = await storedHandoff(session.id);

    await expect(
      generateHandoff.run({ sessionId: session.id }),
    ).rejects.toMatchObject({
      errorCode: "handoff-edited",
      statusCode: 409,
      message:
        "The handoff was edited since it was generated. Confirm to overwrite the edits.",
    });
    expect(await storedHandoff(session.id)).toEqual(before);
  });

  it("row 13: overwriteEdits rewrites everything with fresh baselines, legacy or not", async () => {
    for (const legacy of [false, true]) {
      const { session } = await aReadySession();
      await generateHandoff.run({ sessionId: session.id });
      await updateHandoff.run({
        sessionId: session.id,
        markdown: "# My handoff\n",
        briefs: [{ ticketNumber: 2, markdown: MY_BRIEF_2 }],
      });
      if (legacy) await makeLegacy(session.id);
      await unblockTicket2(session.id);

      const overwritten = await generateHandoff.run({
        sessionId: session.id,
        overwriteEdits: true,
      });

      const { rendered } = await renderedToday(session.id);
      const row = await storedHandoff(session.id);
      expect(row.markdown).toBe(rendered.markdown);
      expect(row.markdownGeneratedSha256).toBe(
        hashExportContent(rendered.markdown),
      );
      expect(row.briefs).toEqual(
        rendered.briefs.map((brief) => ({
          ...brief,
          generatedSha256: hashExportContent(brief.markdown),
        })),
      );
      expect(row.editedAt).toBeNull();
      expect(overwritten).toMatchObject({
        handoffEdited: false,
        editedBriefs: [],
        outdatedBriefs: [],
      });
    }
  });
});

describe("editing a handoff moves baselines", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("U1: saving an edited brief while current marks it reviewed, after a row-3 regeneration", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    await unblockTicket2(session.id);
    const regenerated = await generateHandoff.run({ sessionId: session.id });
    expect(regenerated).toMatchObject({
      editedBriefs: [2],
      outdatedBriefs: [2],
    });

    const saved = await editBrief(session.id, 2, MY_BRIEF_2);

    const { source } = await renderedToday(session.id);
    const row = await storedHandoff(session.id);
    expect(row.briefs[1]!.generatedSha256).toBe(
      hashExportContent(renderBrief(source, source.tickets[1]!)),
    );
    expect(saved).toMatchObject({ editedBriefs: [2], outdatedBriefs: [] });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff,
    ).toMatchObject({
      editedBriefs: [2],
      outdatedBriefs: [],
    });
  });

  it("U2: a brief saved back to its generated text, still today's render, keeps its baseline", async () => {
    const { session } = await aReadySession();
    const generated = await generateHandoff.run({ sessionId: session.id });
    const baseline = (await storedHandoff(session.id)).briefs[1]!
      .generatedSha256;
    await editBrief(session.id, 2, MY_BRIEF_2);

    const savedBack = await editBrief(
      session.id,
      2,
      generated.briefs[1]!.markdown,
    );

    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      baseline,
    );
    expect(savedBack).toMatchObject({ editedBriefs: [], outdatedBriefs: [] });
  });

  it("U2b: a kept brief saved back to its old generated text is a reviewed edit, and export keeps it as edited", async () => {
    const { session, bundleDir } = await aReadySession();
    const generated = await generateHandoff.run({ sessionId: session.id });
    const oldText = generated.briefs[1]!.markdown;
    await editBrief(session.id, 2, MY_BRIEF_2);
    await unblockTicket2(session.id);
    await generateHandoff.run({ sessionId: session.id });

    const savedBack = await editBrief(session.id, 2, oldText);

    const { source } = await renderedToday(session.id);
    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      hashExportContent(renderBrief(source, source.tickets[1]!)),
    );
    expect(savedBack).toMatchObject({ editedBriefs: [2], outdatedBriefs: [] });

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.ungroundedBriefs).toEqual(
      expect.arrayContaining([{ ticket: 2, reason: "edited" }]),
    );
    expect(
      await fs.readFile(
        path.join(bundleDir, "briefs", "02-store-on-disk.md"),
        "utf8",
      ),
    ).toContain("Blocked by: 01");
  });

  it("U3: an edit saved while stale keeps its baseline, and is named outdated after the next regeneration", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const baseline = (await storedHandoff(session.id)).briefs[1]!
      .generatedSha256;
    await unblockTicket2(session.id);

    const saved = await editBrief(session.id, 2, MY_BRIEF_2);
    expect(saved.stale).toBe(true);
    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      baseline,
    );

    const regenerated = await generateHandoff.run({ sessionId: session.id });
    expect(regenerated).toMatchObject({
      stale: false,
      editedBriefs: [2],
      outdatedBriefs: [2],
    });
  });

  it("U3: an edit saved when the source is refused keeps its baseline", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    const baseline = (await storedHandoff(session.id)).briefs[1]!
      .generatedSha256;
    await setSessionProject.run({ sessionId: session.id, projectId: null });

    await editBrief(session.id, 2, "# Mine again\n");

    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      baseline,
    );
  });

  it("U4: an edit on a legacy row writes no baseline", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await makeLegacy(session.id);

    const saved = await editBrief(session.id, 2, MY_BRIEF_2);

    const row = await storedHandoff(session.id);
    expect(row.markdownGeneratedSha256).toBeNull();
    expect(
      row.briefs.every((brief) => brief.generatedSha256 === undefined),
    ).toBe(true);
    expect(saved).toMatchObject({
      handoffEdited: false,
      editedBriefs: [],
      outdatedBriefs: [],
    });
  });

  it("U5 and U6: replacing HANDOFF.md keeps its baseline, and the briefs not named keep theirs", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const before = await storedHandoff(session.id);

    const saved = await updateHandoff.run({
      sessionId: session.id,
      markdown: "# My handoff\n",
      briefs: [{ ticketNumber: 2, markdown: MY_BRIEF_2 }],
    });

    const row = await storedHandoff(session.id);
    expect(row.markdownGeneratedSha256).toBe(before.markdownGeneratedSha256);
    expect(row.briefs[0]!.generatedSha256).toBe(
      before.briefs[0]!.generatedSha256,
    );
    expect(row.briefs[2]!.generatedSha256).toBe(
      before.briefs[2]!.generatedSha256,
    );
    expect(saved).toMatchObject({ handoffEdited: true, editedBriefs: [2] });
  });
});

describe("the durable folder never enters the stored handoff", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("stores {{DOCS}}/spec.md, never the durable folder, and a changed durable folder never makes it stale", async () => {
    const { project, session } = await aReadySession();
    expect(project.durableExportFolder).toBe("docs/specs");

    await generateHandoff.run({ sessionId: session.id });
    const stored = await storedHandoff(session.id);
    expect(stored.markdown).toContain(`${DOCS_TOKEN}/spec.md`);
    expect(stored.markdown).not.toContain("docs/specs");
    expect(stored.briefs).toHaveLength(3);
    for (const brief of stored.briefs) {
      expect(brief.markdown).toContain(`${DOCS_TOKEN}/spec.md`);
      expect(brief.markdown).not.toContain("docs/specs");
    }

    await updateProject.run({
      id: project.id,
      durableExportFolder: "docs/other",
    });

    const read = await getHandoff.run({ sessionId: session.id });
    expect(read.handoff?.stale).toBe(false);
    expect(read.handoff?.markdown).toBe(stored.markdown);
    expect(read.handoff?.briefs.map((brief) => brief.markdown)).toEqual(
      stored.briefs.map((brief) => brief.markdown),
    );
  });
});

describe("saving an old brief unchanged keeps its baseline", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** Rewrites a brief and its baseline as `generate-handoff` stored them before {{DOCS}}: the spec under {{BUNDLE}}. */
  async function storeInOldTokenForm(
    sessionId: string,
    ticketNumber: number,
    baseline?: string,
  ): Promise<string> {
    const row = await storedHandoff(sessionId);
    let oldText = "";
    const briefs = row.briefs.map((brief) => {
      if (brief.ticketNumber !== ticketNumber) return brief;
      oldText = brief.markdown
        .split(`${DOCS_TOKEN}/spec.md`)
        .join(`${BUNDLE_TOKEN}/spec.md`);
      return {
        ...brief,
        markdown: oldText,
        generatedSha256: baseline ?? hashExportContent(oldText),
      };
    });
    expect(oldText).toContain(`${BUNDLE_TOKEN}/spec.md`);
    await getDb()
      .update(schema.handoffs)
      .set({ briefsJson: JSON.stringify(briefs) })
      .where(eq(schema.handoffs.sessionId, sessionId));
    return oldText;
  }

  it("an old-token brief saved back unchanged keeps its old baseline and is not an edit", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const oldText = await storeInOldTokenForm(session.id, 2);
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff,
    ).toMatchObject({
      stale: false,
      editedBriefs: [],
    });

    const saved = await editBrief(session.id, 2, oldText);

    expect(saved).toMatchObject({ editedBriefs: [], outdatedBriefs: [] });
    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      hashExportContent(oldText),
    );
  });

  it("an old-token brief whose text does not match its baseline is an edit, baselined on today's render", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    const thirdValue = hashExportContent("# some older render\n");
    const oldText = await storeInOldTokenForm(session.id, 2, thirdValue);

    const saved = await editBrief(session.id, 2, oldText);

    const { source } = await renderedToday(session.id);
    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      hashExportContent(renderBrief(source, source.tickets[1]!)),
    );
    expect(saved).toMatchObject({ editedBriefs: [2], outdatedBriefs: [] });
  });

  it("a kept brief saved back to its old generated text is still a reviewed edit, baselined on today's render", async () => {
    const { session } = await aReadySession();
    const generated = await generateHandoff.run({ sessionId: session.id });
    const oldText = generated.briefs[1]!.markdown;
    await editBrief(session.id, 2, MY_BRIEF_2);
    await unblockTicket2(session.id);
    await generateHandoff.run({ sessionId: session.id });

    const savedBack = await editBrief(session.id, 2, oldText);

    const { source } = await renderedToday(session.id);
    expect((await storedHandoff(session.id)).briefs[1]!.generatedSha256).toBe(
      hashExportContent(renderBrief(source, source.tickets[1]!)),
    );
    expect(savedBack).toMatchObject({ editedBriefs: [2], outdatedBriefs: [] });
  });
});

describe("get-handoff's edit report", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("reports edited texts, names an edited brief whose ticket is gone as outdated, and never shows baselines", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await updateHandoff.run({
      sessionId: session.id,
      markdown: "# My handoff\n",
      briefs: [{ ticketNumber: 3, markdown: "# My brief 3\n" }],
    });
    scriptInterviewer([ticketsTurn(THREE_TICKETS.slice(0, 2))]);
    await breakIntoTickets.run({ sessionId: session.id });

    const { handoff } = await getHandoff.run({ sessionId: session.id });
    expect(handoff).toMatchObject({
      handoffEdited: true,
      editedBriefs: [3],
      outdatedBriefs: [3],
    });
    for (const brief of handoff!.briefs) {
      expect(Object.keys(brief).sort()).toEqual([
        "markdown",
        "relativePath",
        "ticketNumber",
      ]);
    }
  });

  it("reports nothing outdated when today's inputs cannot be read", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await editBrief(session.id, 2, MY_BRIEF_2);
    await unblockTicket2(session.id);
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.outdatedBriefs,
    ).toEqual([2]);

    await setSessionProject.run({ sessionId: session.id, projectId: null });

    const { handoff } = await getHandoff.run({ sessionId: session.id });
    expect(handoff).toMatchObject({ editedBriefs: [2], outdatedBriefs: [] });
  });
});

describe("handoff export", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it("refuses to export without a handoff, writing nothing", async () => {
    const { session, bundleDir } = await aReadySession();
    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.handoffIncluded).toBe(false);
    expect(preview.files).not.toContain(path.join(bundleDir, "HANDOFF.md"));
    expect(preview.exportBlocked).toBe(true);
    expect(preview.exportBlockedReason).toBe("handoff-missing");

    await expect(
      exportSession.run({ sessionId: session.id, slug: "grill-room" }),
    ).rejects.toMatchObject({ errorCode: "handoff-missing" });
    await expect(fs.access(bundleDir)).rejects.toThrow();
  });

  it("lists HANDOFF.md and the briefs in the preview and manifest, and writes them with repo-relative paths", async () => {
    const { root, session, bundleDir } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({ sessionId: session.id });
    const durableBundleDir = path.join(root, "docs", "specs", "grill-room");
    expect(preview.handoffIncluded).toBe(true);
    expect(preview.files).toEqual([
      path.join(durableBundleDir, "spec.md"),
      path.join(durableBundleDir, "intent.md"),
      path.join(durableBundleDir, EXPORT_MANIFEST_FILE),
      path.join(bundleDir, "HANDOFF.md"),
      path.join(bundleDir, "issues", "01-build-the-workspace.md"),
      path.join(bundleDir, "issues", "02-store-on-disk.md"),
      path.join(bundleDir, "issues", "03-export-it.md"),
      path.join(bundleDir, "briefs", "01-build-the-workspace.md"),
      path.join(bundleDir, "briefs", "02-store-on-disk.md"),
      path.join(bundleDir, "briefs", "03-export-it.md"),
      path.join(bundleDir, EXPORT_MANIFEST_FILE),
    ]);

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.written).toEqual(preview.files);
    expect(result.handoffExported).toBe(true);

    const handoffOnDisk = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    expect(handoffOnDisk).not.toContain(BUNDLE_TOKEN);
    expect(handoffOnDisk).not.toContain(DOCS_TOKEN);
    expect(handoffOnDisk).toContain("- Spec: `docs/specs/grill-room/spec.md`");
    expect(handoffOnDisk).toContain(
      "git add docs/specs/grill-room .scratch/grill-room\n",
    );

    const briefOnDisk = await fs.readFile(
      path.join(bundleDir, "briefs", "02-store-on-disk.md"),
      "utf8",
    );
    expect(briefOnDisk).toContain(
      "`.scratch/grill-room/issues/02-store-on-disk.md`",
    );

    const manifest = parseExportManifest(
      await fs.readFile(path.join(bundleDir, EXPORT_MANIFEST_FILE), "utf8"),
    );
    expect(manifest?.files.map((file) => file.path)).toEqual(
      expect.arrayContaining(["HANDOFF.md", "briefs/02-store-on-disk.md"]),
    );

    const read = await getHandoff.run({ sessionId: session.id });
    expect(read.handoff?.exportedAt).not.toBeNull();
    expect(read.handoff?.exportStale).toBe(false);
  });

  it("writes absolute paths into the main checkout for an ignored project", async () => {
    const { session, bundleDir } = await aReadySession({
      visibility: "ignored",
      gitignore: ".scratch/\n",
    });
    await generateHandoff.run({ sessionId: session.id });
    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const handoffOnDisk = await fs.readFile(
      path.join(bundleDir, "HANDOFF.md"),
      "utf8",
    );
    // The durable docs/specs folder is not ignored, so the spec path stays repo-relative.
    expect(handoffOnDisk).toContain("- Spec: `docs/specs/grill-room/spec.md`");
    expect(handoffOnDisk).toContain(`- Tickets: \`${bundleDir}/issues/\``);
    const briefOnDisk = await fs.readFile(
      path.join(bundleDir, "briefs", "01-build-the-workspace.md"),
      "utf8",
    );
    expect(briefOnDisk).toContain(
      `by absolute path from the main checkout at \`${bundleDir}/issues/01-build-the-workspace.md\``,
    );
  });

  it("marks the export stale after an edit or a regeneration, and clears it on re-export", async () => {
    const { session } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await exportSession.run({ sessionId: session.id, slug: "grill-room" });

    const edited = await updateHandoff.run({
      sessionId: session.id,
      markdown: "# Edited\n",
    });
    expect(edited.exportStale).toBe(true);

    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.exportStale,
    ).toBe(false);

    await generateHandoff.run({ sessionId: session.id, overwriteEdits: true });
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.exportStale,
    ).toBe(true);
  });

  it("removes a dropped ticket's brief on re-export", async () => {
    const { session, bundleDir } = await aReadySession();
    await generateHandoff.run({ sessionId: session.id });
    await exportSession.run({ sessionId: session.id, slug: "grill-room" });
    const droppedBrief = path.join(bundleDir, "briefs", "03-export-it.md");
    await fs.access(droppedBrief);

    scriptInterviewer([ticketsTurn(THREE_TICKETS.slice(0, 2))]);
    await breakIntoTickets.run({ sessionId: session.id });
    await generateHandoff.run({ sessionId: session.id });

    const preview = await previewExport.run({ sessionId: session.id });
    expect(preview.removals).toEqual(
      expect.arrayContaining([
        droppedBrief,
        path.join(bundleDir, "issues", "03-export-it.md"),
      ]),
    );

    const result = await exportSession.run({
      sessionId: session.id,
      slug: "grill-room",
    });
    expect(result.removed).toContain(droppedBrief);
    await expect(fs.access(droppedBrief)).rejects.toThrow();
    await fs.access(path.join(bundleDir, "briefs", "02-store-on-disk.md"));
  });
});

const SEVEN = consistencyFindingsResult().findings;

function checkTurn(findings: ConsistencyFinding[]): ScriptedTurn {
  return { kind: "check-consistency", result: { findings } };
}

/**
 * A confirmed session in a fresh project, with a settled `storage` decision,
 * the `consistency-findings` scenario's spec and tickets, and `check` after
 * the breakdown (the scenario's seven findings by default).
 */
async function aCheckedSession(
  options: {
    check?: ScriptedTurn | null;
    markdown?: string;
    tickets?: ScriptedTurn;
    files?: Record<string, string>;
  } = {},
) {
  const root = repos.create({ files: options.files });
  const project = await registerProject.run({
    root,
    verifyCommand: "pnpm test",
    workingExportFolder: ".scratch",
    visibility: "tracked",
  });
  const session = await createSession.run({
    title: "Run store",
    idea: "A run store that keeps benchmark data for the monitor.",
    projectId: project.id,
  });
  const now = new Date().toISOString();
  await getDb()
    .insert(schema.decisions)
    .values({
      id: `d-storage-${session.id}`,
      sessionId: session.id,
      key: "storage",
      questionTitle: "Where does the data live?",
      questionBody: "",
      offeredChoicesJson: "[]",
      dependsOnJson: "[]",
      introducedBy: "interviewer",
      answerKind: "accepted-recommendation",
      currentAnswer: "On disk",
      settledAt: now,
      createdAt: now,
      updatedAt: now,
    });
  await confirmSession(session.id);
  const check = options.check === undefined ? checkTurn(SEVEN) : options.check;
  scriptInterviewer([
    {
      kind: "synthesize-spec",
      result: { markdown: options.markdown ?? consistencySpecMarkdown() },
    },
    options.tickets ?? {
      kind: "break-into-tickets",
      result: { tickets: consistencyTickets() },
    },
    ...(check ? [check] : []),
  ]);
  await synthesizeSpec.run({ sessionId: session.id });
  await breakIntoTickets.run({ sessionId: session.id });
  return { root, project, session };
}

async function confirmSession(sessionId: string): Promise<void> {
  await getDb()
    .update(schema.sessions)
    .set({ state: "confirmed" })
    .where(eq(schema.sessions.id, sessionId));
}

async function cardIdOf(sessionId: string, number: number): Promise<string> {
  const { findings } = await listConsistencyFindings.run({ sessionId });
  return findings.find((card) => card.number === number)!.id;
}

async function loadedSource(sessionId: string) {
  const loaded = await loadHandoffSource(sessionId);
  if (!("source" in loaded)) throw new Error("expected a source");
  return loaded.source;
}

const NOT_JUDGED_LINE =
  "The consistency check has not judged these tickets: it failed, it was skipped because the breakdown has more tickets than one check covers, or it ran on an earlier spec or breakdown.";

describe("reopen cards in the handoff", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  it.each<[string, () => Promise<string>, number[], boolean]>([
    [
      "never checked: a spec row with both stamps null",
      async () => {
        const { session } = await aCheckedSession();
        await getDb()
          .update(schema.specs)
          .set({
            consistencyAttemptedFor: null,
            consistencyCheckedFor: null,
            consistencySpecSha256: null,
          })
          .where(eq(schema.specs.sessionId, session.id));
        return session.id;
      },
      [],
      false,
    ],
    [
      "current with open cards",
      async () => (await aCheckedSession()).session.id,
      [1, 2, 3, 4, 5, 6, 7],
      false,
    ],
    [
      "current with no cards",
      async () => (await aCheckedSession({ check: checkTurn([]) })).session.id,
      [],
      false,
    ],
    [
      "the check failed: rate limited",
      async () =>
        (await aCheckedSession({ check: rateLimitedTurn("check-consistency") }))
          .session.id,
      [],
      true,
    ],
    [
      "the check was skipped: 41 tickets",
      async () =>
        (
          await aCheckedSession({
            markdown: SPEC_MARKDOWN,
            tickets: ticketsTurn(
              Array.from({ length: 41 }, (_, index) => ({
                number: index + 1,
                slug: `ticket-${index + 1}`,
              })),
            ),
            check: null,
          })
        ).session.id,
      [],
      true,
    ],
    [
      "outdated: the spec synthesized again after an accepted check",
      async () => {
        const { session } = await aCheckedSession();
        scriptInterviewer([
          {
            kind: "synthesize-spec",
            result: {
              markdown: `${consistencySpecMarkdown()}\nOne more line.\n`,
            },
          },
        ]);
        await synthesizeSpec.run({ sessionId: session.id });
        return session.id;
      },
      [],
      true,
    ],
    [
      "a breakdown from before the attempt stamp, checked on demand, then a card asked",
      async () => {
        const { session } = await aCheckedSession();
        // What v76's backfill leaves for a breakdown whose check never succeeded.
        await getDb()
          .update(schema.specs)
          .set({
            consistencyAttemptedFor: null,
            consistencyCheckedFor: null,
            consistencySpecSha256: null,
          })
          .where(eq(schema.specs.sessionId, session.id));
        scriptInterviewer([checkTurn(SEVEN)]);
        await checkConsistency.run({ sessionId: session.id });
        expect((await loadedSource(session.id)).openCards).toHaveLength(7);
        await askConsistencyFindings.run({
          findingIds: [await cardIdOf(session.id, 2)],
        });
        return session.id;
      },
      [],
      true,
    ],
    [
      "outdated: a card asked",
      async () => {
        const { session } = await aCheckedSession();
        await askConsistencyFindings.run({
          findingIds: [await cardIdOf(session.id, 2)],
        });
        return session.id;
      },
      [],
      true,
    ],
  ])(
    "reads the consistency state from the stamps: %s",
    async (_, setup, numbers, notCurrent) => {
      const sessionId = await setup();

      const source = await loadedSource(sessionId);

      expect((source.openCards ?? []).map((card) => card.number)).toEqual(
        numbers,
      );
      expect(source.consistencyNotCurrent).toBe(notCurrent);
    },
  );

  it("renders the not-judged paragraph once a card is asked, for a breakdown from before the attempt stamp checked on demand", async () => {
    const { session } = await aCheckedSession();
    await getDb()
      .update(schema.specs)
      .set({
        consistencyAttemptedFor: null,
        consistencyCheckedFor: null,
        consistencySpecSha256: null,
      })
      .where(eq(schema.specs.sessionId, session.id));
    scriptInterviewer([checkTurn(SEVEN)]);
    await checkConsistency.run({ sessionId: session.id });
    await askConsistencyFindings.run({
      findingIds: [await cardIdOf(session.id, 2)],
    });

    const generated = await generateHandoff.run({ sessionId: session.id });

    expect(generated.markdown).toContain(NOT_JUDGED_LINE);
  });

  it("lists only open current cards", async () => {
    const { session } = await aCheckedSession();
    await dismissConsistencyFinding.run({
      findingId: await cardIdOf(session.id, 7),
    });

    const withDismissed = await loadedSource(session.id);
    expect(withDismissed.openCards).toEqual(
      SEVEN.slice(0, 6).map((finding, index) => ({
        number: index + 1,
        kind: finding.kind,
        at: finding.at,
        against: finding.against,
        question: finding.question,
      })),
    );

    // Made not current by a re-synthesis: no card at all, the open ones included.
    scriptInterviewer([
      {
        kind: "synthesize-spec",
        result: { markdown: `${consistencySpecMarkdown()}\nOne more line.\n` },
      },
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    expect((await loadedSource(session.id)).openCards).toEqual([]);

    // An asked card is left out: asking makes the rest not current too.
    const other = await aCheckedSession();
    await askConsistencyFindings.run({
      findingIds: [await cardIdOf(other.session.id, 2)],
    });
    expect((await loadedSource(other.session.id)).openCards).toEqual([]);
  });

  it("dismissing a card makes the handoff stale, and keeps an edited brief as outdated", async () => {
    const { session } = await aCheckedSession();
    const generated = await generateHandoff.run({ sessionId: session.id });
    expect(generated.markdown).toContain(
      "## Questions the spec and tickets leave open",
    );
    expect(
      generated.briefs.find((brief) => brief.ticketNumber === 2)!.markdown,
    ).toContain(
      '- What is N, the number of cadences polling is capped at? ("capped at N x cadence")',
    );
    await editBrief(session.id, 2, MY_BRIEF_2);
    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(false);

    await dismissConsistencyFinding.run({
      findingId: await cardIdOf(session.id, 2),
    });

    expect(
      (await getHandoff.run({ sessionId: session.id })).handoff?.stale,
    ).toBe(true);
    expect(await previewExport.run({ sessionId: session.id })).toMatchObject({
      exportBlocked: true,
      exportBlockedReason: "handoff-stale",
    });

    const regenerated = await generateHandoff.run({ sessionId: session.id });
    expect(regenerated).toMatchObject({
      stale: false,
      editedBriefs: [2],
      outdatedBriefs: [2],
    });
    const row = await storedHandoff(session.id);
    expect(row.briefs.find((brief) => brief.ticketNumber === 2)!.markdown).toBe(
      MY_BRIEF_2,
    );
    expect(row.markdown).not.toContain("What is N, the number of cadences");
    // An unedited brief of a quoted ticket regenerates with what is still open.
    expect(
      row.briefs.find((brief) => brief.ticketNumber === 3)!.markdown,
    ).toContain("## Open questions on this ticket");
  });

  it("the not-judged paragraph survives a turn that clears the session's error", async () => {
    const { session } = await aCheckedSession({
      markdown: SPEC_MARKDOWN,
      tickets: ticketsTurn([
        { number: 1, slug: "ticket-1" },
        { number: 2, slug: "ticket-2", blockedBy: [1] },
      ]),
      check: rateLimitedTurn("check-consistency"),
      files: {
        "src/ingest/metrics.ts":
          Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") +
          "\n",
        "src/ingest/queue.ts":
          Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n") +
          "\n",
        "docs/adr/0003-queue.md":
          Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join("\n") +
          "\n",
      },
    });
    expect(await getSession.run({ id: session.id })).toMatchObject({
      turnErrorCode: "rate-limited",
    });
    const generated = await generateHandoff.run({ sessionId: session.id });
    expect(generated.markdown).toContain(NOT_JUDGED_LINE);

    scriptInterviewer([
      { kind: "handoff-scout", result: aHandoffScoutResult() },
    ]);
    await groundBriefs.run({ sessionId: session.id });

    expect(await getSession.run({ id: session.id })).toMatchObject({
      turnStatus: "idle",
      turnErrorCode: null,
    });
    const { handoff } = await getHandoff.run({ sessionId: session.id });
    expect(handoff?.stale).toBe(false);
    expect(handoff!.markdown).toContain(NOT_JUDGED_LINE);
    expect((await loadedSource(session.id)).consistencyNotCurrent).toBe(true);
  });
});

describe("loadHandoffSource sets the ADR ticket", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  async function insertOwnAnswer(
    sessionId: string,
    key: string,
    extra: Record<string, unknown> = {},
  ) {
    const now = new Date().toISOString();
    const id = randomUUID();
    await getDb()
      .insert(schema.decisions)
      .values({
        id,
        sessionId,
        key,
        questionTitle: `Title of ${key}`,
        currentAnswer: "An answer",
        answerKind: "own-answer",
        settledAt: now,
        createdAt: now,
        updatedAt: now,
        ...extra,
      });
    return id;
  }

  it("names a decision flagged through set-adr-worthy, blocked by every stored ticket", async () => {
    const { session } = await aReadySession();
    expect((await loadedSource(session.id)).adrTicket).toBeNull();

    const decisionId = await insertOwnAnswer(session.id, "storage-engine");
    await setAdrWorthy.run({
      decisionId,
      adrWorthy: true,
      consequences: "Commits us to a file.",
    });

    expect((await loadedSource(session.id)).adrTicket).toEqual({
      number: 4,
      slug: "record-adrs-from-suggestions",
      title: "Record ADRs from suggestions",
      blockedBy: [1, 2, 3],
      suggestions: [
        { key: "storage-engine", title: "Title of storage-engine" },
      ],
      convention: null,
    });
  });

  it("gives null for a flagged Decisions entry that a later decision replaced", async () => {
    const { session } = await aReadySession();
    const replacement = await insertOwnAnswer(session.id, "new-engine");
    await insertOwnAnswer(session.id, "storage-engine", {
      adrWorthy: true,
      consequences: "Commits us to a file.",
      replacedById: replacement,
    });

    expect((await loadedSource(session.id)).adrTicket).toBeNull();
  });
});

describe("inputs no ticket produces", () => {
  useTestDatabase();
  afterEach(resetInterviewer);

  /** A confirmed session whose breakdown stores a `no-source` gap on ticket 2. */
  async function aSessionWithAnUnproducedInput() {
    const root = repos.create();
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
    await getDb()
      .update(schema.sessions)
      .set({ state: "confirmed" })
      .where(eq(schema.sessions.id, session.id));
    scriptInterviewer([
      { kind: "synthesize-spec", result: { markdown: SPEC_MARKDOWN } },
      ...unproducedInputsTurns().slice(-2),
    ]);
    await synthesizeSpec.run({ sessionId: session.id });
    await breakIntoTickets.run({ sessionId: session.id });
    return session;
  }

  it("lists the inputs no ticket produces", async () => {
    const session = await aSessionWithAnUnproducedInput();

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).toContain(
      [
        "## Inputs no ticket produces",
        "",
        "A ticket below needs an input no ticket produces. Before delegating it, add a ticket that produces it, add the missing Blocked by, or confirm with the owner that it already exists.",
        "",
        '- Ticket 02 (show-spans) needs "spans writer": no ticket or repository file provides it.',
        "",
        "## Delegation lifecycle",
      ].join("\n"),
    );
    expect(markdown.indexOf("## Waves")).toBeLessThan(
      markdown.indexOf("## Inputs no ticket produces"),
    );
  });

  it("renders no inputs section for tickets made before the consumes check", async () => {
    const session = await aSessionWithAnUnproducedInput();
    await getDb()
      .update(schema.tickets)
      .set({ consumesJson: null })
      .where(eq(schema.tickets.sessionId, session.id));

    const { markdown } = await generateHandoff.run({ sessionId: session.id });

    expect(markdown).not.toContain("## Inputs no ticket produces");
    const loaded = await loadHandoffSource(session.id);
    expect("source" in loaded && loaded.source.unresolvedInputs).toBeNull();
  });
});
