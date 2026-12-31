/**
 * Migration-by-migration checks that don't fit `test/table-names.test.ts`
 * (which asserts on the whole schema, not on what one migration does to data
 * already in a table).
 */
import { randomUUID } from "node:crypto";

import { getDbExec, getRuntimeDatabaseUrl } from "@agent-native/core/db";
import { eq } from "@agent-native/core/db/schema";
import { beforeEach, describe, expect, it } from "vitest";

import { applyMigrations, getDb, schema } from "../../test/db.js";
import { IN_MEMORY_DATABASE_URL } from "../../test/setup.js";
import { hashExportContent } from "../export.js";
import { parseStoredReadiness, storeReadiness } from "../readiness.js";
import { appMigrations, MIGRATIONS_TABLE } from "./migrations.js";

interface DeclaredIndex {
  name: string;
  unique?: boolean;
  columns: { name: string }[];
  where?: { queryChunks: unknown[] };
}

async function dropSchema(): Promise<void> {
  if (getRuntimeDatabaseUrl() !== IN_MEMORY_DATABASE_URL) {
    throw new Error(
      "Refusing to drop a database that is not the in-memory test instance",
    );
  }
  const exec = getDbExec();
  await exec.execute("DROP SCHEMA IF EXISTS public CASCADE");
  await exec.execute("CREATE SCHEMA public");
}

describe("projects-rename-export-folder migration", () => {
  beforeEach(dropSchema);

  it("renames gr_projects.export_folder to working_export_folder, keeping the data", async () => {
    const before = appMigrations.filter((migration) => migration.version < 65);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const id = randomUUID();
    const now = new Date().toISOString();
    await getDbExec().execute({
      sql: `INSERT INTO gr_projects (id, name, root_path, verify_command, export_folder, visibility, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        "Grill Room",
        "/repos/grill-room",
        "pnpm test",
        ".scratch",
        "tracked",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute({
      sql: `SELECT working_export_folder FROM gr_projects WHERE id = ?`,
      args: [id],
    });
    expect(rows).toEqual([{ working_export_folder: ".scratch" }]);
  });
});

describe("projects-durable-export-folder migration", () => {
  beforeEach(dropSchema);

  // `recheck`: a moved row's visibility was measured for its old folder, so
  // it is flagged to be re-seeded on next read; an unmoved row is not.
  const cases: Array<{
    stored: string;
    working: string;
    durable: string;
    recheck: boolean;
  }> = [
    {
      stored: "docs/specs",
      working: ".grill-room",
      durable: "docs/specs",
      recheck: true,
    },
    { stored: "docs", working: ".grill-room", durable: "docs", recheck: true },
    {
      stored: ".grill-room",
      working: ".grill-room",
      durable: "docs/specs",
      recheck: false,
    },
    {
      stored: ".scratch",
      working: ".scratch",
      durable: "docs/specs",
      recheck: false,
    },
    {
      stored: "docs-site",
      working: "docs-site",
      durable: "docs/specs",
      recheck: false,
    },
    {
      stored: ".docs",
      working: ".docs",
      durable: "docs/specs",
      recheck: false,
    },
  ];

  it("maps each stored working folder to a working and a durable root by where it points", async () => {
    const before = appMigrations.filter((migration) => migration.version < 66);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const ids = new Map<string, string>();
    for (const { stored } of cases) {
      const id = randomUUID();
      ids.set(stored, id);
      await getDbExec().execute({
        sql: `INSERT INTO gr_projects (id, name, root_path, verify_command, working_export_folder, visibility, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          id,
          stored,
          `/repos/${stored}`,
          "pnpm test",
          stored,
          "tracked",
          now,
          now,
        ],
      });
    }

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    for (const { stored, working, durable, recheck } of cases) {
      const { rows } = await getDbExec().execute({
        sql: `SELECT working_export_folder, durable_export_folder, visibility_recheck FROM gr_projects WHERE id = ?`,
        args: [ids.get(stored) as string],
      });
      expect({ stored, row: rows[0] }).toEqual({
        stored,
        row: {
          working_export_folder: working,
          durable_export_folder: durable,
          visibility_recheck: recheck,
        },
      });
    }
  });
});

describe("decisions-deferral-reason-column migration", () => {
  beforeEach(dropSchema);

  it("adds a nullable deferral_reason to a database at v66, leaving existing decisions without one", async () => {
    const before = appMigrations.filter((migration) => migration.version <= 66);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const decisionId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_decisions (id, session_id, question_title, question_body, offered_choices_json, depends_on_json, introduced_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        decisionId,
        sessionId,
        "How long is a payout held?",
        "",
        "[]",
        "[]",
        "interviewer",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute({
      sql: `SELECT deferral_reason FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });
    expect(rows).toEqual([{ deferral_reason: null }]);

    await getDbExec().execute({
      sql: `UPDATE gr_decisions SET deferral_reason = ? WHERE id = ?`,
      args: ["It waits on dispute handling.", decisionId],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT deferral_reason FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });
    expect(updated.rows).toEqual([
      { deferral_reason: "It waits on dispute handling." },
    ]);
  });
});

describe("decisions-restatement-columns migration", () => {
  beforeEach(dropSchema);

  it("adds nullable restatement columns to decisions and operator_notes to history, on a database at v67", async () => {
    const before = appMigrations.filter((migration) => migration.version <= 67);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const decisionId = randomUUID();
    const historyId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_decisions (id, session_id, question_title, question_body, offered_choices_json, depends_on_json, introduced_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        decisionId,
        sessionId,
        "Which payment provider?",
        "",
        "[]",
        "[]",
        "interviewer",
        now,
        now,
      ],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_decision_history (id, decision_id, question_title, answer, answer_kind, recorded_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [
        historyId,
        decisionId,
        "Which payment provider?",
        "Stripe.",
        "own-answer",
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const decision = await getDbExec().execute({
      sql: `SELECT restatement_text, restatement_notes, restatement_reason FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });
    expect(decision.rows).toEqual([
      {
        restatement_text: null,
        restatement_notes: null,
        restatement_reason: null,
      },
    ]);
    const history = await getDbExec().execute({
      sql: `SELECT operator_notes FROM gr_decision_history WHERE id = ?`,
      args: [historyId],
    });
    expect(history.rows).toEqual([{ operator_notes: null }]);

    await getDbExec().execute({
      sql: `UPDATE gr_decisions SET restatement_text = ?, restatement_notes = ?, restatement_reason = ? WHERE id = ?`,
      args: [
        "Stripe.",
        "Claude, double-check the fee table.",
        "Removed a note to the AI.",
        decisionId,
      ],
    });
    await getDbExec().execute({
      sql: `UPDATE gr_decision_history SET operator_notes = ? WHERE id = ?`,
      args: ["Claude, double-check the fee table.", historyId],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT d.restatement_text, d.restatement_notes, d.restatement_reason, h.operator_notes
            FROM gr_decisions d JOIN gr_decision_history h ON h.decision_id = d.id WHERE d.id = ?`,
      args: [decisionId],
    });
    expect(updated.rows).toEqual([
      {
        restatement_text: "Stripe.",
        restatement_notes: "Claude, double-check the fee table.",
        restatement_reason: "Removed a note to the AI.",
        operator_notes: "Claude, double-check the fee table.",
      },
    ]);
  });
});

describe("turn-attempts-usage-columns migration", () => {
  beforeEach(dropSchema);

  const usageColumns = [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_creation_tokens",
    "cost_usd",
    "cli_turns",
    "cli_duration_ms",
    "cli_api_duration_ms",
    "session_id",
    "tool_calls_json",
  ].join(", ");

  it("adds nullable usage columns to turn attempts on a database at v68, leaving existing attempts without usage", async () => {
    const before = appMigrations.filter((migration) => migration.version <= 68);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const turnId = randomUUID();
    const runId = randomUUID();
    const attemptId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_turns (id, session_id, turn_kind, model, started_at) VALUES (?, ?, ?, ?, ?)`,
      args: [turnId, sessionId, "propose-round", "sonnet", now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_turn_runs (id, turn_id, run_number, created_at) VALUES (?, ?, ?, ?)`,
      args: [runId, turnId, 1, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_turn_attempts (id, run_id, attempt_number, started_at, duration_ms, kind) VALUES (?, ?, ?, ?, ?, ?)`,
      args: [attemptId, runId, 1, now, 1200, "success"],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute({
      sql: `SELECT ${usageColumns} FROM gr_turn_attempts WHERE id = ?`,
      args: [attemptId],
    });
    expect(rows).toEqual([
      {
        input_tokens: null,
        output_tokens: null,
        cache_read_tokens: null,
        cache_creation_tokens: null,
        cost_usd: null,
        cli_turns: null,
        cli_duration_ms: null,
        cli_api_duration_ms: null,
        session_id: null,
        tool_calls_json: null,
      },
    ]);

    await getDbExec().execute({
      sql: `UPDATE gr_turn_attempts SET input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?, cost_usd = ?, cli_turns = ?, cli_duration_ms = ?, cli_api_duration_ms = ?, session_id = ?, tool_calls_json = ? WHERE id = ?`,
      args: [
        10,
        165,
        9_000_000_000_000,
        33442,
        0.0691046,
        3,
        4188,
        3601,
        "session-7",
        '{"Read":2}',
        attemptId,
      ],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT ${usageColumns} FROM gr_turn_attempts WHERE id = ?`,
      args: [attemptId],
    });
    expect(updated.rows).toEqual([
      {
        input_tokens: 10,
        output_tokens: 165,
        cache_read_tokens: 9_000_000_000_000,
        cache_creation_tokens: 33442,
        cost_usd: 0.0691046,
        cli_turns: 3,
        cli_duration_ms: 4188,
        cli_api_duration_ms: 3601,
        session_id: "session-7",
        tool_calls_json: '{"Read":2}',
      },
    ]);
  });
});

describe("tickets-kind-columns migration", () => {
  beforeEach(dropSchema);

  it("reads an existing ticket as a build with no waitsFor, and round-trips a gate, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "tickets-kind-columns",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const buildId = randomUUID();
    const gateId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_tickets (id, session_id, number, slug, title, body, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        buildId,
        sessionId,
        1,
        "build-the-workspace",
        "Build the workspace",
        "",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const existing = await getDbExec().execute({
      sql: `SELECT kind, waits_for FROM gr_tickets WHERE id = ?`,
      args: [buildId],
    });
    expect(existing.rows).toEqual([{ kind: "build", waits_for: null }]);

    await getDbExec().execute({
      sql: `INSERT INTO gr_tickets (id, session_id, number, slug, title, body, kind, waits_for, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        gateId,
        sessionId,
        2,
        "payment-account",
        "Payment account is live",
        "",
        "gate",
        "A live account on the payment platform, with API keys issued.",
        now,
        now,
      ],
    });
    const gate = await getDbExec().execute({
      sql: `SELECT kind, waits_for FROM gr_tickets WHERE id = ?`,
      args: [gateId],
    });
    expect(gate.rows).toEqual([
      {
        kind: "gate",
        waits_for:
          "A live account on the payment platform, with API keys issued.",
      },
    ]);
  });
});

describe("handoffs-markdown-generated-sha256 migration", () => {
  beforeEach(dropSchema);

  it("adds a nullable markdown_generated_sha256 to handoffs on a database at v70, leaving an existing handoff without one", async () => {
    const before = appMigrations.filter((migration) => migration.version <= 70);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const handoffId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_handoffs (id, session_id, markdown, briefs_json, fingerprint, generated_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        handoffId,
        sessionId,
        "# Handoff\n",
        "[]",
        "a-fingerprint",
        now,
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute({
      sql: `SELECT markdown_generated_sha256 FROM gr_handoffs WHERE id = ?`,
      args: [handoffId],
    });
    expect(rows).toEqual([{ markdown_generated_sha256: null }]);

    await getDbExec().execute({
      sql: `UPDATE gr_handoffs SET markdown_generated_sha256 = ? WHERE id = ?`,
      args: ["a-baseline", handoffId],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT markdown_generated_sha256 FROM gr_handoffs WHERE id = ?`,
      args: [handoffId],
    });
    expect(updated.rows).toEqual([{ markdown_generated_sha256: "a-baseline" }]);
  });
});

describe("tickets-implements-column migration", () => {
  beforeEach(dropSchema);

  it("reads an existing ticket's implements_json as NULL, and round-trips a value, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "tickets-implements-column",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const ticketId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_tickets (id, session_id, number, slug, title, body, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        ticketId,
        sessionId,
        1,
        "build-the-workspace",
        "Build the workspace",
        "",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const existing = await getDbExec().execute({
      sql: `SELECT implements_json FROM gr_tickets WHERE id = ?`,
      args: [ticketId],
    });
    expect(existing.rows).toEqual([{ implements_json: null }]);

    await getDbExec().execute({
      sql: `UPDATE gr_tickets SET implements_json = ? WHERE id = ?`,
      args: ["[1,2]", ticketId],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT implements_json FROM gr_tickets WHERE id = ?`,
      args: [ticketId],
    });
    expect(updated.rows).toEqual([{ implements_json: "[1,2]" }]);
  });
});

describe("sessions-readiness-override migration", () => {
  beforeEach(dropSchema);

  it("reads an existing session's readiness_override_json as NULL, and round-trips a value, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "sessions-readiness-override",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const existing = await getDbExec().execute({
      sql: `SELECT readiness_override_json FROM gr_sessions WHERE id = ?`,
      args: [sessionId],
    });
    expect(existing.rows).toEqual([{ readiness_override_json: null }]);

    const value = JSON.stringify({
      missing: ["A thing"],
      verdictJudgedAt: now,
      at: now,
    });
    await getDbExec().execute({
      sql: `UPDATE gr_sessions SET readiness_override_json = ? WHERE id = ?`,
      args: [value, sessionId],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT readiness_override_json FROM gr_sessions WHERE id = ?`,
      args: [sessionId],
    });
    expect(updated.rows).toEqual([{ readiness_override_json: value }]);
  });
});

describe("projects-max-tickets-in-flight-column migration", () => {
  beforeEach(dropSchema);

  it("reads an existing project's max_tickets_in_flight as 3, and round-trips a value, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "projects-max-tickets-in-flight-column",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const id = randomUUID();
    const now = new Date().toISOString();
    await getDbExec().execute({
      sql: `INSERT INTO gr_projects (id, name, root_path, verify_command, working_export_folder, visibility, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        "Grill Room",
        "/repos/grill-room",
        "pnpm test",
        ".scratch",
        "tracked",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const existing = await getDbExec().execute({
      sql: `SELECT max_tickets_in_flight FROM gr_projects WHERE id = ?`,
      args: [id],
    });
    expect(existing.rows).toEqual([{ max_tickets_in_flight: 3 }]);

    await getDbExec().execute({
      sql: `UPDATE gr_projects SET max_tickets_in_flight = ? WHERE id = ?`,
      args: [7, id],
    });
    const updated = await getDbExec().execute({
      sql: `SELECT max_tickets_in_flight FROM gr_projects WHERE id = ?`,
      args: [id],
    });
    expect(updated.rows).toEqual([{ max_tickets_in_flight: 7 }]);
  });
});

describe("consistency-findings-table migration", () => {
  beforeEach(dropSchema);

  it("creates the reopen cards table and its index, and reads an existing spec as never checked, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "consistency-findings-table",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    expect(before[before.length - 1]!.name).toBe(
      "projects-max-tickets-in-flight-column",
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const specId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_specs (id, session_id, markdown, tickets_generated_at, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [specId, sessionId, "## Problem Statement\n", now, now, now],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const spec = await getDbExec().execute({
      sql: `SELECT consistency_checked_for, consistency_turn_id FROM gr_specs WHERE id = ?`,
      args: [specId],
    });
    expect(spec.rows).toEqual([
      { consistency_checked_for: null, consistency_turn_id: null },
    ]);

    const index = await getDbExec().execute({
      sql: `SELECT tablename FROM pg_indexes WHERE indexname = ?`,
      args: ["gr_idx_consistency_findings_session"],
    });
    expect(index.rows).toEqual([{ tablename: "gr_consistency_findings" }]);

    await getDbExec().execute({
      sql: `INSERT INTO gr_consistency_findings (id, session_id, number, kind, at_json, question, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        sessionId,
        1,
        "open-choice",
        "{}",
        "Which?",
        now,
        now,
      ],
    });
    const card = await getDbExec().execute({
      sql: `SELECT status, against_json, decision_key FROM gr_consistency_findings WHERE session_id = ?`,
      args: [sessionId],
    });
    expect(card.rows).toEqual([
      { status: "open", against_json: null, decision_key: null },
    ]);
  });
});

describe("consistency-findings-decision-column migration", () => {
  beforeEach(dropSchema);

  it("adds the card's decision and the spec's attempt stamp and hash, backfilling both from the checked stamp and the markdown, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "consistency-findings-decision-column",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    expect(before[before.length - 1]!.name).toBe(
      "consistency-findings-session-index",
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const checkedAt = "2026-09-01T10:00:00.000Z";
    const specs = [
      {
        id: randomUUID(),
        markdown: "## Problem Statement\n\nChecked.\n",
        checked: checkedAt,
      },
      {
        id: randomUUID(),
        markdown:
          "## Problem Statement\r\n\r\nChecked, with CRLF line ends.\r\n",
        checked: checkedAt,
      },
      {
        id: randomUUID(),
        markdown: "## Problem Statement\n\nNever checked.\n",
        checked: null,
      },
    ];
    const sessionIds: string[] = [];
    for (const spec of specs) {
      const sessionId = randomUUID();
      sessionIds.push(sessionId);
      await getDbExec().execute({
        sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        args: [sessionId, "Grill Room", "An idea.", now, now],
      });
      await getDbExec().execute({
        sql: `INSERT INTO gr_specs (id, session_id, markdown, tickets_generated_at, consistency_checked_for, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`,
        args: [
          spec.id,
          sessionId,
          spec.markdown,
          checkedAt,
          spec.checked,
          now,
          now,
        ],
      });
    }
    const cardId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_consistency_findings (id, session_id, number, kind, at_json, question, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        cardId,
        sessionIds[0],
        1,
        "open-choice",
        "{}",
        "Which?",
        "dismissed",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const card = await getDbExec().execute({
      sql: `SELECT status, decision_id FROM gr_consistency_findings WHERE id = ?`,
      args: [cardId],
    });
    expect(card.rows).toEqual([{ status: "dismissed", decision_id: null }]);

    const stamps = [];
    for (const spec of specs) {
      const { rows } = await getDbExec().execute({
        sql: `SELECT consistency_attempted_for, consistency_spec_sha256 FROM gr_specs WHERE id = ?`,
        args: [spec.id],
      });
      stamps.push(rows[0]);
    }
    expect(stamps).toEqual([
      {
        consistency_attempted_for: checkedAt,
        consistency_spec_sha256: hashExportContent(specs[0]!.markdown),
      },
      {
        consistency_attempted_for: checkedAt,
        consistency_spec_sha256: hashExportContent(specs[1]!.markdown),
      },
      { consistency_attempted_for: null, consistency_spec_sha256: null },
    ]);
  });
});

describe("handoff-repo-rules-storage migration", () => {
  beforeEach(dropSchema);

  it("reads an existing project's preflight_step as true and its delegation columns as null, and round-trips each, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "handoff-repo-rules-storage",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const id = randomUUID();
    const now = new Date().toISOString();
    await getDbExec().execute({
      sql: `INSERT INTO gr_projects (id, name, root_path, verify_command, working_export_folder, visibility, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        "Grill Room",
        "/repos/grill-room",
        "pnpm test",
        ".scratch",
        "tracked",
        now,
        now,
      ],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const select = `SELECT preflight_step, delegation_values_json, delegation_proposals_json FROM gr_projects WHERE id = ?`;
    const existing = await getDbExec().execute({ sql: select, args: [id] });
    expect(existing.rows).toEqual([
      {
        preflight_step: true,
        delegation_values_json: null,
        delegation_proposals_json: null,
      },
    ]);

    await getDbExec().execute({
      sql: `UPDATE gr_projects SET preflight_step = ?, delegation_values_json = ?, delegation_proposals_json = ? WHERE id = ?`,
      args: [false, '{"a":1}', '{"b":2}', id],
    });
    const updated = await getDbExec().execute({ sql: select, args: [id] });
    expect(updated.rows).toEqual([
      {
        preflight_step: false,
        delegation_values_json: '{"a":1}',
        delegation_proposals_json: '{"b":2}',
      },
    ]);
  });

  it("stores a rule waiver and drops it when its ticket is deleted", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const ticketId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_tickets (id, session_id, number, slug, title, body, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [ticketId, sessionId, 1, "one", "One", "Body.", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_rule_waivers (id, session_id, ticket_id, rule_path, missing_files_json, reason, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        sessionId,
        ticketId,
        ".claude/rules/x.md",
        '["a.ts"]',
        "Not needed.",
        now,
      ],
    });

    const stored = await getDbExec().execute({
      sql: `SELECT rule_path, missing_files_json, reason FROM gr_rule_waivers WHERE session_id = ?`,
      args: [sessionId],
    });
    expect(stored.rows).toEqual([
      {
        rule_path: ".claude/rules/x.md",
        missing_files_json: '["a.ts"]',
        reason: "Not needed.",
      },
    ]);

    await getDbExec().execute({
      sql: `DELETE FROM gr_tickets WHERE id = ?`,
      args: [ticketId],
    });
    const dropped = await getDbExec().execute({
      sql: `SELECT id FROM gr_rule_waivers WHERE session_id = ?`,
      args: [sessionId],
    });
    expect(dropped.rows).toEqual([]);
  });
});

describe("sessions-last-export-folders migration", () => {
  beforeEach(dropSchema);

  it("names a session's pre-split export folder in both columns, and leaves a never-exported session null in both, on a database at the previous version", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "sessions-last-export-folders",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const exported = randomUUID();
    const never = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, last_export_folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      args: [exported, "Exported", "An idea.", ".scratch/x", now, now],
    });
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [never, "Never exported", "An idea.", now, now],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const select = `SELECT last_working_export_folder, last_durable_export_folder FROM gr_sessions WHERE id = ?`;
    expect(
      (await getDbExec().execute({ sql: select, args: [exported] })).rows,
    ).toEqual([
      {
        last_working_export_folder: ".scratch/x",
        last_durable_export_folder: ".scratch/x",
      },
    ]);
    expect(
      (await getDbExec().execute({ sql: select, args: [never] })).rows,
    ).toEqual([
      { last_working_export_folder: null, last_durable_export_folder: null },
    ]);
  });
});

describe("decisions-proposal-kind-dismissals migration", () => {
  beforeEach(dropSchema);

  // By version rather than by name, so these still run with the entry reverted.
  const VERSION = 82;

  async function atPreviousVersion(): Promise<string> {
    const before = appMigrations.filter((entry) => entry.version < VERSION);
    await applyMigrations(before, MIGRATIONS_TABLE);
    const sessionId = randomUUID();
    const now = new Date().toISOString();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    return sessionId;
  }

  async function insertDecision(
    sessionId: string,
    id: string,
    columns: Partial<
      Record<
        | "answer_kind"
        | "superseded_by_id"
        | "deferral_reason"
        | "restatement_text",
        string
      >
    >,
  ): Promise<void> {
    const now = new Date().toISOString();
    const names = Object.keys(columns);
    await getDbExec().execute({
      sql: `INSERT INTO gr_decisions (id, session_id, question_title, created_at, updated_at${names.map((name) => `, ${name}`).join("")})
            VALUES (?, ?, ?, ?, ?${names.map(() => ", ?").join("")})`,
      args: [
        id,
        sessionId,
        `Question ${id}`,
        now,
        now,
        ...Object.values(columns),
      ],
    });
  }

  async function kinds(): Promise<Record<string, unknown>> {
    const { rows } = await getDbExec().execute(
      `SELECT * FROM gr_decisions ORDER BY id`,
    );
    return Object.fromEntries(
      rows.map((row) => [
        String(row.id),
        { kind: row.proposal_kind, dismissed: row.dismissed_proposals_json },
      ]),
    );
  }

  it("M1: backfills each pending proposal's kind, null where none is pending, with no dismissals", async () => {
    const sessionId = await atPreviousVersion();
    await insertDecision(sessionId, "a-later", { answer_kind: "own-answer" });
    await insertDecision(sessionId, "b-loose", {
      answer_kind: "unknown",
      superseded_by_id: "a-later",
    });
    await insertDecision(sessionId, "c-settled", {
      answer_kind: "own-answer",
      superseded_by_id: "a-later",
    });
    await insertDecision(sessionId, "d-deferral", {
      answer_kind: "own-answer",
      deferral_reason: "x",
    });
    await insertDecision(sessionId, "e-restated", {
      answer_kind: "own-answer",
      restatement_text: "Clean.",
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    expect(await kinds()).toEqual({
      "a-later": { kind: null, dismissed: null },
      "b-loose": { kind: "answered-by", dismissed: null },
      "c-settled": { kind: "replacement", dismissed: null },
      "d-deferral": { kind: "deferral", dismissed: null },
      "e-restated": { kind: "restatement", dismissed: null },
    });
  });

  it("M2: a kept repo decision's supersession is a replacement, an empty deferral or supersession is not pending, an empty restatement is", async () => {
    const sessionId = await atPreviousVersion();
    // `superseded_by_id` references a decision, so the empty id must exist.
    await insertDecision(sessionId, "", { answer_kind: "own-answer" });
    await insertDecision(sessionId, "a-later", { answer_kind: "own-answer" });
    await insertDecision(sessionId, "b-repo", {
      answer_kind: "repo-established",
      superseded_by_id: "a-later",
    });
    await insertDecision(sessionId, "c-empty-deferral", {
      answer_kind: "own-answer",
      deferral_reason: "",
    });
    await insertDecision(sessionId, "d-empty-supersession", {
      answer_kind: "unknown",
      superseded_by_id: "",
    });
    await insertDecision(sessionId, "e-empty-restatement", {
      answer_kind: "own-answer",
      restatement_text: "",
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    expect(await kinds()).toMatchObject({
      "b-repo": { kind: "replacement" },
      "c-empty-deferral": { kind: null },
      "d-empty-supersession": { kind: null },
      "e-empty-restatement": { kind: "restatement" },
    });
  });

  it("M3: stops on decisions holding two proposals, naming them in id order with the statements that clear each, and adds nothing", async () => {
    const sessionId = await atPreviousVersion();
    await insertDecision(sessionId, "a-later", { answer_kind: "own-answer" });
    await insertDecision(sessionId, "d2", {
      answer_kind: "own-answer",
      deferral_reason: "x",
      restatement_text: "Clean.",
    });
    await insertDecision(sessionId, "d1", {
      answer_kind: "own-answer",
      superseded_by_id: "a-later",
      deferral_reason: "y",
    });

    const error = await applyMigrations(appMigrations, MIGRATIONS_TABLE).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      [
        "Decisions hold more than one pending proposal: d1, d2.",
        "UPDATE gr_decisions SET superseded_by_id = NULL, supersession_answer = NULL, supersession_reason = NULL WHERE id = 'd1';",
        "UPDATE gr_decisions SET deferral_reason = NULL WHERE id = 'd1';",
        "UPDATE gr_decisions SET deferral_reason = NULL WHERE id = 'd2';",
        "UPDATE gr_decisions SET restatement_text = NULL, restatement_notes = NULL, restatement_reason = NULL WHERE id = 'd2';",
        "Run enough of these to leave at most one proposal on each decision, against the app's database, then restart.",
      ].join("\n"),
    );

    const { rows } = await getDbExec().execute(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'gr_decisions' AND column_name IN ('proposal_kind', 'dismissed_proposals_json')`,
    );
    expect(rows).toEqual([]);
  });
});

describe("owner-profiles, migration-inheritance and sessions-owner-depth migrations", () => {
  beforeEach(dropSchema);

  it("1: stamps an existing session local-owner at the default depth, leaving its readiness judgment byte-identical", async () => {
    const before = appMigrations.filter((migration) => migration.version < 84);
    await applyMigrations(before, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    const idea = "Ask the owner for a depth before the first round.";
    const readinessJson = storeReadiness(
      idea,
      {
        evidence: [
          { text: "Ask the owner for a depth", source: "idea", citation: null },
        ],
        objective: "A depth question before the first round.",
        objectiveIsProcess: false,
        expectedOutcome: "Every session carries a depth.",
        unknowns: [],
        verdict: "ready",
        missing: [],
      },
      now,
      null,
    );
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, readiness_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      args: [sessionId, "Depth", idea, readinessJson, now, now],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute({
      sql: `SELECT owner_id, depth, pending_depth, readiness_json FROM gr_sessions WHERE id = ?`,
      args: [sessionId],
    });
    expect(rows).toEqual([
      {
        owner_id: "local-owner",
        depth: "first-working-version",
        pending_depth: null,
        readiness_json: readinessJson,
      },
    ]);
    const parsed = parseStoredReadiness({
      idea,
      readinessJson: String(rows[0]!.readiness_json),
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.depth ?? null).toBeNull();
  });

  it("2: seeds the local-owner profile and the inheritance marker on an empty database", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const profiles = await getDbExec().execute(
      `SELECT user_id, technical_level FROM gr_owner_profiles`,
    );
    expect(profiles.rows).toEqual([
      { user_id: "local-owner", technical_level: null },
    ]);
    const markers = await getDbExec().execute(
      `SELECT id, inheritor_user_id FROM gr_migration_inheritance`,
    );
    expect(markers.rows).toEqual([
      { id: "singleton", inheritor_user_id: null },
    ]);
  });

  it("3: gives a session inserted with no owner and no depth local-owner and the default depth", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const now = new Date().toISOString();
    const sessionId = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [sessionId, "Grill Room", "An idea.", now, now],
    });
    const { rows } = await getDbExec().execute({
      sql: `SELECT owner_id, depth FROM gr_sessions WHERE id = ?`,
      args: [sessionId],
    });
    expect(rows).toEqual([
      { owner_id: "local-owner", depth: "first-working-version" },
    ]);
  });

  it("4: gives sessions no technical-level column", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'gr_sessions'`,
    );
    const columns = rows.map((row) => String(row.column_name));
    expect(columns).toContain("owner_id");
    expect(
      columns.filter(
        (name) => name.includes("technical") || name.includes("level"),
      ),
    ).toEqual([]);
  });

  it("4b: puts no foreign key on sessions.owner_id", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute(
      `SELECT kcu.column_name
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name AND tc.table_name = kcu.table_name
       WHERE tc.table_name = 'gr_sessions' AND tc.constraint_type = 'FOREIGN KEY'`,
    );
    const columns = rows.map((row) => String(row.column_name));
    expect(columns).toContain("project_id");
    expect(columns).not.toContain("owner_id");
  });
});

describe("attention-and-explorations migration", () => {
  beforeEach(dropSchema);

  const NEW_DECISION_COLUMNS = [
    "give_up",
    "cost_not_stated",
    "owner_costly",
    "close_call",
    "pure_taste",
    "level_reason",
    "previous_recommendation_json",
    "recommendation_change_reason",
    "level_changed_by_exploration",
    "choices_added_by_exploration_json",
  ].join(", ");

  const now = new Date().toISOString();

  async function insertSession(): Promise<string> {
    const id = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_sessions (id, title, idea, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      args: [id, "Grill Room", "An idea.", now, now],
    });
    return id;
  }

  async function insertDecision(sessionId: string): Promise<string> {
    const id = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_decisions (id, session_id, question_title, question_body, offered_choices_json, depends_on_json, introduced_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        sessionId,
        "How long is a payout held?",
        "",
        "[]",
        "[]",
        "interviewer",
        now,
        now,
      ],
    });
    return id;
  }

  async function insertRound(sessionId: string): Promise<string> {
    const id = randomUUID();
    await getDbExec().execute({
      sql: `INSERT INTO gr_rounds (id, session_id, created_at) VALUES (?, ?, ?)`,
      args: [id, sessionId, now],
    });
    return id;
  }

  async function insertExploration(
    sessionId: string,
    decisionId: string,
    extra: { state?: string; roundId?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const optional: Record<string, string | undefined> = {
      round_id: extra.roundId,
      state: extra.state,
    };
    const given = Object.entries(optional).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    const columns = [
      "id",
      "session_id",
      "decision_id",
      ...given.map(([name]) => name),
      "created_at",
      "updated_at",
    ];
    await getDbExec().execute({
      sql: `INSERT INTO gr_decision_explorations (${columns.join(", ")})
            VALUES (${columns.map(() => "?").join(", ")})`,
      args: [
        id,
        sessionId,
        decisionId,
        ...given.map(([, value]) => value),
        now,
        now,
      ],
    });
    return id;
  }

  async function insertMessage(
    explorationId: string,
    seq: number,
    author: string,
    payload: string | null,
  ): Promise<void> {
    await getDbExec().execute({
      sql: `INSERT INTO gr_exploration_messages (id, exploration_id, seq, author, text, payload_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [
        randomUUID(),
        explorationId,
        seq,
        author,
        `message ${seq}`,
        payload,
        now,
      ],
    });
  }

  async function count(table: string): Promise<number> {
    const { rows } = await getDbExec().execute(
      `SELECT COUNT(*)::int AS n FROM ${table}`,
    );
    return (rows[0] as { n: number }).n;
  }

  it("adds ten nullable columns to an existing decision, leaving adr_worthy and consequences as they were", async () => {
    const migration = appMigrations.find(
      (entry) => entry.name === "attention-and-explorations",
    )!;
    const before = appMigrations.filter(
      (entry) => entry.version < migration.version,
    );
    await applyMigrations(before, MIGRATIONS_TABLE);

    const sessionId = await insertSession();
    const decisionId = await insertDecision(sessionId);
    await getDbExec().execute({
      sql: `UPDATE gr_decisions SET adr_worthy = true, consequences = ? WHERE id = ?`,
      args: ["It locks the schema.", decisionId],
    });

    await applyMigrations(appMigrations, MIGRATIONS_TABLE);

    const { rows } = await getDbExec().execute({
      sql: `SELECT ${NEW_DECISION_COLUMNS}, adr_worthy, consequences FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });
    expect(rows).toEqual([
      {
        give_up: null,
        cost_not_stated: null,
        owner_costly: null,
        close_call: null,
        pure_taste: null,
        level_reason: null,
        previous_recommendation_json: null,
        recommendation_change_reason: null,
        level_changed_by_exploration: null,
        choices_added_by_exploration_json: null,
        adr_worthy: true,
        consequences: "It locks the schema.",
      },
    ]);
  });

  it("stores a value in each new column", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const decisionId = await insertDecision(await insertSession());
    const previous =
      '{"recommendedAnswer":"A","recommendedChoice":1,"giveUp":null}';

    await getDbExec().execute({
      sql: `UPDATE gr_decisions SET give_up = ?, cost_not_stated = ?, owner_costly = ?, close_call = ?, pure_taste = ?,
              level_reason = ?, previous_recommendation_json = ?, recommendation_change_reason = ?,
              level_changed_by_exploration = ?, choices_added_by_exploration_json = ?
            WHERE id = ?`,
      args: [
        "Gives up: one more line per card.",
        null,
        true,
        false,
        true,
        "High stakes, clear answer.",
        previous,
        "The exploration found a cheaper option.",
        true,
        "[3]",
        decisionId,
      ],
    });

    const { rows } = await getDbExec().execute({
      sql: `SELECT ${NEW_DECISION_COLUMNS} FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });
    expect(rows).toEqual([
      {
        give_up: "Gives up: one more line per card.",
        cost_not_stated: null,
        owner_costly: true,
        close_call: false,
        pure_taste: true,
        level_reason: "High stakes, clear answer.",
        previous_recommendation_json: previous,
        recommendation_change_reason: "The exploration found a cheaper option.",
        level_changed_by_exploration: true,
        choices_added_by_exploration_json: "[3]",
      },
    ]);
  });

  it("creates the exploration tables and their indexes", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const sessionId = await insertSession();
    const decisionId = await insertDecision(sessionId);
    const explorationId = await insertExploration(sessionId, decisionId);

    const exploration = await getDbExec().execute({
      sql: `SELECT state, summary, round_id FROM gr_decision_explorations WHERE id = ?`,
      args: [explorationId],
    });
    expect(exploration.rows).toEqual([
      { state: "open", summary: null, round_id: null },
    ]);

    await insertMessage(explorationId, 10, "interviewer", '{"addChoice":null}');
    await insertMessage(explorationId, 2, "owner", null);
    const messages = await getDbExec().execute({
      sql: `SELECT seq, author, text, payload_json FROM gr_exploration_messages WHERE exploration_id = ? ORDER BY seq`,
      args: [explorationId],
    });
    expect(messages.rows).toEqual([
      { seq: 2, author: "owner", text: "message 2", payload_json: null },
      {
        seq: 10,
        author: "interviewer",
        text: "message 10",
        payload_json: '{"addChoice":null}',
      },
    ]);

    const indexes = await getDbExec().execute({
      sql: `SELECT indexname, tablename FROM pg_indexes WHERE indexname IN (?, ?, ?) ORDER BY indexname`,
      args: [
        "gr_idx_decision_explorations_decision",
        "gr_idx_decision_explorations_one_open",
        "gr_idx_exploration_messages_seq",
      ],
    });
    expect(indexes.rows).toEqual([
      {
        indexname: "gr_idx_decision_explorations_decision",
        tablename: "gr_decision_explorations",
      },
      {
        indexname: "gr_idx_decision_explorations_one_open",
        tablename: "gr_decision_explorations",
      },
      {
        indexname: "gr_idx_exploration_messages_seq",
        tablename: "gr_exploration_messages",
      },
    ]);

    const partial = await getDbExec().execute({
      sql: `SELECT indexdef FROM pg_indexes WHERE indexname = ?`,
      args: ["gr_idx_decision_explorations_one_open"],
    });
    expect((partial.rows[0] as { indexdef: string }).indexdef).toContain(
      "WHERE (state = 'open'::text)",
    );
  });

  it("refuses a second message at the same seq", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const sessionId = await insertSession();
    const explorationId = await insertExploration(
      sessionId,
      await insertDecision(sessionId),
    );
    await insertMessage(explorationId, 0, "owner", null);

    await expect(
      insertMessage(explorationId, 0, "interviewer", null),
    ).rejects.toThrow();
    expect(await count("gr_exploration_messages")).toBe(1);
  });

  it("deletes a decision's explorations and their messages with the decision", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const sessionId = await insertSession();
    const decisionId = await insertDecision(sessionId);
    const explorationId = await insertExploration(sessionId, decisionId);
    await insertMessage(explorationId, 0, "owner", null);

    await getDbExec().execute({
      sql: `DELETE FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });

    expect(await count("gr_decision_explorations")).toBe(0);
    expect(await count("gr_exploration_messages")).toBe(0);
  });

  it("deletes a session's explorations with the session", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const explorerSession = await insertSession();
    const otherSession = await insertSession();
    const otherDecision = await insertDecision(otherSession);
    const explorationId = await insertExploration(
      explorerSession,
      otherDecision,
    );
    await insertMessage(explorationId, 0, "owner", null);

    await getDbExec().execute({
      sql: `DELETE FROM gr_sessions WHERE id = ?`,
      args: [explorerSession],
    });

    expect(await count("gr_decision_explorations")).toBe(0);
    expect(await count("gr_exploration_messages")).toBe(0);
  });

  it("keeps an exploration when its round is deleted", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const sessionId = await insertSession();
    const decisionId = await insertDecision(sessionId);
    const roundId = await insertRound(sessionId);
    const explorationId = await insertExploration(sessionId, decisionId, {
      roundId,
    });
    await insertMessage(explorationId, 0, "owner", null);

    await getDbExec().execute({
      sql: `DELETE FROM gr_rounds WHERE id = ?`,
      args: [roundId],
    });

    const exploration = await getDbExec().execute({
      sql: `SELECT id, round_id FROM gr_decision_explorations`,
    });
    expect(exploration.rows).toEqual([{ id: explorationId, round_id: null }]);
    expect(await count("gr_exploration_messages")).toBe(1);
  });

  it("refuses a second open exploration in a session, but not a done one", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const sessionId = await insertSession();
    const first = await insertDecision(sessionId);
    const second = await insertDecision(sessionId);
    await insertExploration(sessionId, first);

    await expect(insertExploration(sessionId, second)).rejects.toThrow();
    await insertExploration(sessionId, second, { state: "done" });
    await insertExploration(sessionId, second, { state: "archived" });

    const otherSession = await insertSession();
    await insertExploration(otherSession, await insertDecision(otherSession));
    expect(await count("gr_decision_explorations")).toBe(4);
  });

  it("declares in Drizzle exactly the indexes the migration created", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const tables = [schema.decisionExplorations, schema.explorationMessages];

    const declared = tables.flatMap((drizzleTable) => {
      const symbols = (name: string) => Symbol.for(`drizzle:${name}`);
      const carrier = drizzleTable as unknown as Record<symbol, unknown>;
      const builder = carrier[symbols("ExtraConfigBuilder")] as (
        columns: unknown,
      ) => Record<string, { config: DeclaredIndex }>;
      return Object.values(builder(carrier[symbols("ExtraConfigColumns")])).map(
        ({ config }) => ({
          name: config.name,
          table: carrier[symbols("Name")] as string,
          unique: Boolean(config.unique),
          columns: config.columns.map((column) => column.name),
          where: config.where
            ? config.where.queryChunks
                .flatMap((chunk) => (chunk as { value?: string[] }).value ?? [])
                .join("")
            : null,
        }),
      );
    });

    const { rows } = await getDbExec().execute(
      `SELECT indexname, tablename, indexdef FROM pg_indexes WHERE tablename IN ('gr_decision_explorations', 'gr_exploration_messages') AND indexname NOT LIKE '%_pkey' ORDER BY indexname`,
    );
    const actual = (
      rows as { indexname: string; tablename: string; indexdef: string }[]
    ).map((row) => {
      const definition =
        /^CREATE (UNIQUE )?INDEX \S+ ON \S+ USING btree \((.*?)\)(?: WHERE \((.*)\))?$/.exec(
          row.indexdef,
        );
      return {
        name: row.indexname,
        table: row.tablename,
        unique: definition?.[1] !== undefined,
        columns: definition?.[2]?.split(", "),
        where: definition?.[3]?.replace(/::text/g, "") ?? null,
      };
    });

    expect(declared).toEqual([
      {
        name: "gr_idx_decision_explorations_decision",
        table: "gr_decision_explorations",
        unique: false,
        columns: ["decision_id"],
        where: null,
      },
      {
        name: "gr_idx_decision_explorations_one_open",
        table: "gr_decision_explorations",
        unique: true,
        columns: ["session_id"],
        where: "state = 'open'",
      },
      {
        name: "gr_idx_exploration_messages_seq",
        table: "gr_exploration_messages",
        unique: true,
        columns: ["exploration_id", "seq"],
        where: null,
      },
    ]);
    expect(actual).toEqual(declared);
  });

  it("round-trips the new columns and tables through the Drizzle schema", async () => {
    await applyMigrations(appMigrations, MIGRATIONS_TABLE);
    const sessionId = await insertSession();
    const decisionId = randomUUID();
    const explorationId = randomUUID();
    const messageId = randomUUID();
    const previous =
      '{"recommendedAnswer":"A","recommendedChoice":1,"giveUp":null}';
    const db = getDb();

    await db.insert(schema.decisions).values({
      id: decisionId,
      sessionId,
      questionTitle: "How long is a payout held?",
      introducedBy: "interviewer",
      createdAt: now,
      updatedAt: now,
      giveUp: "g",
      costNotStated: true,
      ownerCostly: false,
      closeCall: true,
      pureTaste: true,
      levelReason: "r",
      previousRecommendationJson: previous,
      recommendationChangeReason: "c",
      levelChangedByExploration: false,
      choicesAddedByExplorationJson: "[3]",
    });
    await db.insert(schema.decisionExplorations).values({
      id: explorationId,
      sessionId,
      decisionId,
      state: "done",
      summary: "s",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(schema.explorationMessages).values({
      id: messageId,
      explorationId,
      seq: 0,
      author: "interviewer",
      text: "t",
      payloadJson: "{}",
      createdAt: now,
    });

    const [decision] = await db
      .select()
      .from(schema.decisions)
      .where(eq(schema.decisions.id, decisionId));
    expect({
      giveUp: decision!.giveUp,
      costNotStated: decision!.costNotStated,
      ownerCostly: decision!.ownerCostly,
      closeCall: decision!.closeCall,
      pureTaste: decision!.pureTaste,
      levelReason: decision!.levelReason,
      previousRecommendationJson: decision!.previousRecommendationJson,
      recommendationChangeReason: decision!.recommendationChangeReason,
      levelChangedByExploration: decision!.levelChangedByExploration,
      choicesAddedByExplorationJson: decision!.choicesAddedByExplorationJson,
    }).toEqual({
      giveUp: "g",
      costNotStated: true,
      ownerCostly: false,
      closeCall: true,
      pureTaste: true,
      levelReason: "r",
      previousRecommendationJson: previous,
      recommendationChangeReason: "c",
      levelChangedByExploration: false,
      choicesAddedByExplorationJson: "[3]",
    });
    const [exploration] = await db
      .select()
      .from(schema.decisionExplorations)
      .where(eq(schema.decisionExplorations.id, explorationId));
    expect(exploration).toEqual({
      id: explorationId,
      sessionId,
      decisionId,
      roundId: null,
      state: "done",
      summary: "s",
      createdAt: now,
      updatedAt: now,
    });
    const [message] = await db
      .select()
      .from(schema.explorationMessages)
      .where(eq(schema.explorationMessages.id, messageId));
    expect(message).toEqual({
      id: messageId,
      explorationId,
      seq: 0,
      author: "interviewer",
      text: "t",
      payloadJson: "{}",
      createdAt: now,
    });

    const rawDecision = await getDbExec().execute({
      sql: `SELECT ${NEW_DECISION_COLUMNS} FROM gr_decisions WHERE id = ?`,
      args: [decisionId],
    });
    expect(rawDecision.rows).toEqual([
      {
        give_up: "g",
        cost_not_stated: true,
        owner_costly: false,
        close_call: true,
        pure_taste: true,
        level_reason: "r",
        previous_recommendation_json: previous,
        recommendation_change_reason: "c",
        level_changed_by_exploration: false,
        choices_added_by_exploration_json: "[3]",
      },
    ]);
    const rawExploration = await getDbExec().execute({
      sql: `SELECT id, session_id, decision_id, round_id, state, summary, created_at, updated_at FROM gr_decision_explorations WHERE id = ?`,
      args: [explorationId],
    });
    expect(rawExploration.rows).toEqual([
      {
        id: explorationId,
        session_id: sessionId,
        decision_id: decisionId,
        round_id: null,
        state: "done",
        summary: "s",
        created_at: now,
        updated_at: now,
      },
    ]);
    const rawMessage = await getDbExec().execute({
      sql: `SELECT id, exploration_id, seq, author, text, payload_json, created_at FROM gr_exploration_messages WHERE id = ?`,
      args: [messageId],
    });
    expect(rawMessage.rows).toEqual([
      {
        id: messageId,
        exploration_id: explorationId,
        seq: 0,
        author: "interviewer",
        text: "t",
        payload_json: "{}",
        created_at: now,
      },
    ]);
  });
});
