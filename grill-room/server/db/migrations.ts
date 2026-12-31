import type { MigrationEntry } from "@agent-native/core/db";

import { SETTLING_ANSWER_KINDS } from "../tree.js";

/** Bookkeeping table this app owns; never shared with framework migrations. */
export const MIGRATIONS_TABLE = "gr_migrations";

/**
 * The app's schema, as an ordered list of additive migrations.
 *
 * This list is the single description of the schema: the startup plugin applies
 * it to the local database and the test harness applies it to each test's
 * in-memory database. Append entries with a new `version` and a stable `name`;
 * never renumber, rename, or edit an entry that has shipped.
 *
 * Every table and index here carries the `gr_` prefix. The app shares one
 * database with the framework, which creates well over a hundred generically
 * named tables of its own — `sessions`, `settings`, `documents`, `resources`,
 * `tools`. An unprefixed `CREATE TABLE IF NOT EXISTS sessions` is a silent
 * no-op against Better Auth's legacy `sessions` table, and the next migration
 * then fails on a foreign key to a column that does not exist. The prefix is
 * the invariant that keeps the two schemas apart; `test/table-names.test.ts`
 * enforces it.
 *
 * Versions 1-24 were rewritten in place once, when that collision was found:
 * no database had ever applied them successfully, so there was nothing to
 * preserve. That was a one-time repair. From here the normal rule holds again —
 * a shipped entry is never edited, renamed, or renumbered; schema changes are
 * appended as new entries.
 *
 * An entry may hold several statements separated by semicolons. Both the
 * startup plugin and the test harness apply this list through the framework's
 * migration runner, which does the splitting, so what works in one works in
 * the other. The entries below happen to be one statement each.
 */
export const appMigrations: MigrationEntry[] = [
  {
    version: 1,
    name: "global-settings-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_global_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`,
  },
  {
    version: 2,
    name: "sessions-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      idea TEXT NOT NULL,
      model TEXT NOT NULL DEFAULT 'fable',
      answering_mode TEXT NOT NULL DEFAULT 'whole-round',
      state TEXT NOT NULL DEFAULT 'interviewing',
      conversation_id TEXT,
      export_target_folder TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 3,
    name: "decisions-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_decisions (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      question_title TEXT NOT NULL,
      question_body TEXT NOT NULL DEFAULT '',
      offered_choices_json TEXT NOT NULL DEFAULT '[]',
      recommended_answer TEXT,
      current_answer TEXT,
      answer_kind TEXT,
      disposition_target TEXT,
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      introduced_by TEXT NOT NULL DEFAULT 'interviewer',
      settled_at TEXT,
      reopened_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 4,
    name: "decisions-session-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_decisions_session ON gr_decisions(session_id)`,
  },
  {
    version: 5,
    name: "decision-history-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_decision_history (
      id TEXT PRIMARY KEY,
      decision_id TEXT NOT NULL REFERENCES gr_decisions(id) ON DELETE CASCADE,
      question_title TEXT NOT NULL,
      question_body TEXT NOT NULL DEFAULT '',
      answer TEXT,
      answer_kind TEXT,
      recorded_at TEXT NOT NULL
    )`,
  },
  {
    version: 6,
    name: "decision-history-decision-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_decision_history_decision ON gr_decision_history(decision_id)`,
  },
  {
    version: 7,
    name: "rounds-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_rounds (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      submission_state TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      submitted_at TEXT
    )`,
  },
  {
    version: 8,
    name: "rounds-session-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_rounds_session ON gr_rounds(session_id)`,
  },
  {
    version: 9,
    name: "round-decisions-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_round_decisions (
      id TEXT PRIMARY KEY,
      round_id TEXT NOT NULL REFERENCES gr_rounds(id) ON DELETE CASCADE,
      decision_id TEXT NOT NULL REFERENCES gr_decisions(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0
    )`,
  },
  {
    version: 10,
    name: "round-decisions-round-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_round_decisions_round ON gr_round_decisions(round_id)`,
  },
  {
    version: 11,
    name: "round-decisions-unique-index",
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_round_decisions_unique ON gr_round_decisions(round_id, decision_id)`,
  },
  {
    version: 12,
    name: "specs-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_specs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE REFERENCES gr_sessions(id) ON DELETE CASCADE,
      markdown TEXT NOT NULL,
      current BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 13,
    name: "tickets-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_tickets (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      slug TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ready',
      blocked_by_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 14,
    name: "tickets-session-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_tickets_session ON gr_tickets(session_id)`,
  },
  {
    version: 15,
    name: "build-records-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_build_records (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL UNIQUE REFERENCES gr_tickets(id) ON DELETE CASCADE,
      model TEXT,
      first_attempt_passed BOOLEAN,
      escalated BOOLEAN,
      prompt_missing TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 16,
    name: "decisions-key-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS key TEXT`,
  },
  {
    version: 17,
    name: "decisions-session-key-unique-index",
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_decisions_session_key ON gr_decisions(session_id, key)`,
  },
  {
    version: 18,
    name: "decisions-pending-ask-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS pending_ask BOOLEAN NOT NULL DEFAULT FALSE`,
  },
  {
    version: 19,
    name: "round-decisions-draft-answer-column",
    sql: `ALTER TABLE gr_round_decisions ADD COLUMN IF NOT EXISTS draft_answer TEXT`,
  },
  {
    version: 20,
    name: "round-decisions-draft-answer-kind-column",
    sql: `ALTER TABLE gr_round_decisions ADD COLUMN IF NOT EXISTS draft_answer_kind TEXT`,
  },
  {
    version: 21,
    name: "sessions-turn-status-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS turn_status TEXT NOT NULL DEFAULT 'idle'`,
  },
  {
    version: 22,
    name: "sessions-turn-error-code-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS turn_error_code TEXT`,
  },
  {
    version: 23,
    name: "sessions-turn-error-message-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS turn_error_message TEXT`,
  },
  {
    version: 24,
    name: "sessions-turn-started-at-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS turn_started_at TEXT`,
  },
  {
    version: 25,
    name: "decisions-withdrawn-at-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS withdrawn_at TEXT`,
  },
  {
    version: 26,
    name: "decisions-awaiting-placement-since-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS awaiting_placement_since TEXT`,
  },
  {
    version: 27,
    name: "decision-history-interviewer-reason-column",
    sql: `ALTER TABLE gr_decision_history ADD COLUMN IF NOT EXISTS interviewer_reason TEXT`,
  },
  {
    version: 28,
    name: "sessions-done-summary-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS done_summary TEXT`,
  },
  {
    version: 29,
    name: "specs-tickets-generated-at-column",
    sql: `ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS tickets_generated_at TEXT`,
  },
  {
    version: 30,
    name: "decisions-choice-rationales-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS choice_rationales_json TEXT NOT NULL DEFAULT '[]'`,
  },
  {
    version: 31,
    name: "decisions-recommended-choice-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS recommended_choice INTEGER`,
  },
  {
    version: 32,
    name: "decisions-superseded-by-id-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS superseded_by_id TEXT REFERENCES gr_decisions(id) ON DELETE SET NULL`,
  },
  {
    version: 33,
    name: "decisions-supersession-answer-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS supersession_answer TEXT`,
  },
  {
    version: 34,
    name: "decisions-supersession-reason-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS supersession_reason TEXT`,
  },
  {
    version: 35,
    name: "sessions-docs-folder-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS docs_folder TEXT`,
  },
  {
    version: 36,
    name: "sessions-batch-progress-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS batch_progress_json TEXT`,
  },
  {
    version: 37,
    name: "projects-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      verify_command TEXT NOT NULL,
      export_folder TEXT NOT NULL,
      slug_pattern TEXT NOT NULL DEFAULT '{slug}',
      tracker_kind TEXT NOT NULL DEFAULT 'markdown',
      build_record_logging BOOLEAN NOT NULL DEFAULT FALSE,
      visibility TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 38,
    name: "sessions-project-id-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES gr_projects(id) ON DELETE SET NULL`,
  },
  {
    version: 39,
    name: "projects-tracker-commands-column",
    sql: `ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS tracker_commands_json TEXT`,
  },
  {
    version: 40,
    name: "projects-tracker-diagnostic-column",
    sql: `ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS tracker_diagnostic TEXT`,
  },
  {
    version: 41,
    name: "handoffs-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_handoffs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE REFERENCES gr_sessions(id) ON DELETE CASCADE,
      markdown TEXT NOT NULL,
      briefs_json TEXT NOT NULL DEFAULT '[]',
      fingerprint TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      generated_at TEXT NOT NULL,
      edited_at TEXT,
      exported_fingerprint TEXT,
      exported_revision INTEGER,
      exported_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
  },
  {
    version: 42,
    name: "sessions-readiness-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS readiness_json TEXT`,
  },
  {
    version: 43,
    name: "turns-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      turn_kind TEXT NOT NULL,
      model TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      total_elapsed_ms INTEGER,
      outcome TEXT
    )`,
  },
  {
    version: 44,
    name: "turns-session-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_turns_session ON gr_turns(session_id)`,
  },
  {
    version: 45,
    name: "turn-runs-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_turn_runs (
      id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL REFERENCES gr_turns(id) ON DELETE CASCADE,
      run_number INTEGER NOT NULL,
      manual_retry BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TEXT NOT NULL
    )`,
  },
  {
    version: 46,
    name: "turn-runs-turn-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_turn_runs_turn ON gr_turn_runs(turn_id)`,
  },
  {
    version: 47,
    name: "turn-runs-unique-index",
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_turn_runs_unique ON gr_turn_runs(turn_id, run_number)`,
  },
  {
    version: 48,
    name: "turn-attempts-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_turn_attempts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES gr_turn_runs(id) ON DELETE CASCADE,
      attempt_number INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      duration_ms INTEGER,
      kind TEXT,
      reason TEXT,
      raw_output TEXT
    )`,
  },
  {
    version: 49,
    name: "turn-attempts-run-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_turn_attempts_run ON gr_turn_attempts(run_id)`,
  },
  {
    version: 50,
    name: "turn-attempts-unique-index",
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_turn_attempts_unique ON gr_turn_attempts(run_id, attempt_number)`,
  },
  {
    version: 51,
    name: "sessions-readiness-turn-id-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS readiness_turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 52,
    name: "sessions-stale-review-turn-id-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS stale_review_turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 53,
    name: "sessions-supersession-turn-id-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS supersession_turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 54,
    name: "rounds-turn-id-column",
    sql: `ALTER TABLE gr_rounds ADD COLUMN IF NOT EXISTS turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 55,
    name: "specs-turn-id-column",
    sql: `ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 56,
    name: "specs-tickets-turn-id-column",
    sql: `ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS tickets_turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 57,
    name: "scout-reports-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_scout_reports (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES gr_projects(id) ON DELETE SET NULL,
      facts_json TEXT NOT NULL,
      result_json TEXT NOT NULL,
      commit_read TEXT,
      idea_read TEXT NOT NULL,
      model TEXT NOT NULL,
      ran_at TEXT NOT NULL,
      turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL,
      dispositions_json TEXT NOT NULL DEFAULT '{}'
    )`,
  },
  {
    version: 58,
    name: "scout-reports-session-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_scout_reports_session ON gr_scout_reports(session_id)`,
  },
  {
    version: 59,
    name: "decisions-repo-origin-columns",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS repo_source TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS repo_citation TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS repo_statement TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS scout_report_id TEXT`,
  },
  {
    version: 60,
    name: "sessions-last-export-folder-column",
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS last_export_folder TEXT`,
  },
  {
    version: 61,
    name: "projects-delivery-recipe-columns",
    sql: `ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS delivery_recipe TEXT NOT NULL DEFAULT 'pull-request';
ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS adversarial_review BOOLEAN NOT NULL DEFAULT TRUE`,
  },
  {
    version: 62,
    name: "brief-groundings-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_brief_groundings (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      result_json TEXT NOT NULL,
      commit_read TEXT,
      handoff_fingerprint TEXT NOT NULL,
      model TEXT NOT NULL,
      ran_at TEXT NOT NULL,
      turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL
    )`,
  },
  {
    version: 63,
    name: "brief-groundings-session-index",
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_brief_groundings_session ON gr_brief_groundings(session_id)`,
  },
  {
    version: 64,
    name: "decisions-replacement-link-columns",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS replaced_by_id TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS replaced_reason TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS settled_by_id TEXT`,
  },
  {
    version: 65,
    name: "projects-rename-export-folder",
    sql: `ALTER TABLE gr_projects RENAME COLUMN export_folder TO working_export_folder`,
  },
  {
    version: 66,
    name: "projects-durable-export-folder",
    sql: `ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS durable_export_folder TEXT NOT NULL DEFAULT 'docs/specs';
ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS visibility_recheck BOOLEAN NOT NULL DEFAULT false;
UPDATE gr_projects SET durable_export_folder = working_export_folder, working_export_folder = '.grill-room', visibility_recheck = true WHERE working_export_folder = 'docs' OR substr(working_export_folder, 1, 5) = 'docs/'`,
  },
  {
    version: 67,
    name: "decisions-deferral-reason-column",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS deferral_reason TEXT`,
  },
  {
    version: 68,
    name: "decisions-restatement-columns",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS restatement_text TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS restatement_notes TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS restatement_reason TEXT;
ALTER TABLE gr_decision_history ADD COLUMN IF NOT EXISTS operator_notes TEXT`,
  },
  {
    version: 69,
    name: "turn-attempts-usage-columns",
    sql: `ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS input_tokens BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS output_tokens BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS cache_read_tokens BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS cache_creation_tokens BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS cost_usd DOUBLE PRECISION;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS cli_turns BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS cli_duration_ms BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS cli_api_duration_ms BIGINT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS session_id TEXT;
ALTER TABLE gr_turn_attempts ADD COLUMN IF NOT EXISTS tool_calls_json TEXT`,
  },
  {
    version: 70,
    name: "tickets-kind-columns",
    sql: `ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'build';
ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS waits_for TEXT`,
  },
  {
    version: 71,
    name: "handoffs-markdown-generated-sha256",
    sql: `ALTER TABLE gr_handoffs ADD COLUMN IF NOT EXISTS markdown_generated_sha256 TEXT`,
  },
  {
    version: 72,
    name: "tickets-implements-column",
    sql: `ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS implements_json TEXT`,
  },
  {
    version: 73,
    name: "projects-max-tickets-in-flight-column",
    sql: `ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS max_tickets_in_flight INTEGER NOT NULL DEFAULT 3`,
  },
  {
    version: 74,
    name: "consistency-findings-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_consistency_findings (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      kind TEXT NOT NULL,
      at_json TEXT NOT NULL,
      against_json TEXT,
      question TEXT NOT NULL,
      decision_key TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS consistency_checked_for TEXT;
ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS consistency_turn_id TEXT REFERENCES gr_turns(id) ON DELETE SET NULL`,
  },
  {
    version: 75,
    name: "consistency-findings-session-index",
    sql: `CREATE INDEX IF NOT EXISTS gr_idx_consistency_findings_session ON gr_consistency_findings(session_id)`,
  },
  {
    version: 76,
    name: "consistency-findings-decision-column",
    sql: `ALTER TABLE gr_consistency_findings ADD COLUMN IF NOT EXISTS decision_id TEXT REFERENCES gr_decisions(id) ON DELETE SET NULL;
ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS consistency_attempted_for TEXT;
ALTER TABLE gr_specs ADD COLUMN IF NOT EXISTS consistency_spec_sha256 TEXT;
UPDATE gr_specs SET consistency_attempted_for = consistency_checked_for WHERE consistency_attempted_for IS NULL;
UPDATE gr_specs SET consistency_spec_sha256 = encode(sha256(convert_to(replace(markdown, E'\\r\\n', E'\\n'), 'UTF8')), 'hex') WHERE consistency_checked_for IS NOT NULL AND consistency_spec_sha256 IS NULL`,
  },
  {
    version: 77,
    name: "handoff-repo-rules-storage",
    sql: `ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS preflight_step BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS delegation_values_json TEXT;
ALTER TABLE gr_projects ADD COLUMN IF NOT EXISTS delegation_proposals_json TEXT;
CREATE TABLE IF NOT EXISTS gr_rule_waivers (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES gr_tickets(id) ON DELETE CASCADE,
  rule_path TEXT NOT NULL,
  missing_files_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gr_idx_rule_waivers_session ON gr_rule_waivers(session_id)`,
  },
  {
    version: 78,
    name: "sessions-last-export-folders",
    sql: `ALTER TABLE gr_sessions RENAME COLUMN last_export_folder TO last_working_export_folder;
ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS last_durable_export_folder TEXT;
UPDATE gr_sessions SET last_durable_export_folder = last_working_export_folder WHERE last_working_export_folder IS NOT NULL`,
  },
  {
    version: 79,
    name: "decisions-adr-worthy-consequences",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS adr_worthy BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS consequences TEXT`,
  },
  {
    version: 80,
    name: "tickets-implements-decisions",
    sql: `ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS implements_decisions_json TEXT`,
  },
  {
    version: 81,
    name: "tickets-consumes-produces",
    sql: `ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS consumes_json TEXT;
ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS produces_json TEXT;
ALTER TABLE gr_tickets ADD COLUMN IF NOT EXISTS unproduced_json TEXT`,
  },
  {
    version: 82,
    name: "decisions-proposal-kind-dismissals",
    // A decision may hold at most one pending Proposal, and the kind column
    // can name only one. A decision holding more stops the migration before
    // anything is added, printing the statements that clear each Proposal so
    // the owner chooses which to keep. Pending is what the actions test: a
    // non-empty supersession or deferral, and any non-null restatement.
    run: async (exec) => {
      const { rows } = await exec.execute(
        `SELECT id,
          (superseded_by_id IS NOT NULL AND superseded_by_id <> '') AS supersession,
          (deferral_reason IS NOT NULL AND deferral_reason <> '') AS deferral,
          (restatement_text IS NOT NULL) AS restatement
        FROM gr_decisions
        WHERE (CASE WHEN superseded_by_id IS NOT NULL AND superseded_by_id <> '' THEN 1 ELSE 0 END)
          + (CASE WHEN deferral_reason IS NOT NULL AND deferral_reason <> '' THEN 1 ELSE 0 END)
          + (CASE WHEN restatement_text IS NOT NULL THEN 1 ELSE 0 END) > 1
        ORDER BY id`,
      );
      if (rows.length === 0) return;
      const literal = (id: string) => `'${id.replace(/'/g, "''")}'`;
      const statements = rows.flatMap((row) => {
        const where = `WHERE id = ${literal(String(row.id))};`;
        return [
          row.supersession
            ? `UPDATE gr_decisions SET superseded_by_id = NULL, supersession_answer = NULL, supersession_reason = NULL ${where}`
            : null,
          row.deferral
            ? `UPDATE gr_decisions SET deferral_reason = NULL ${where}`
            : null,
          row.restatement
            ? `UPDATE gr_decisions SET restatement_text = NULL, restatement_notes = NULL, restatement_reason = NULL ${where}`
            : null,
        ].filter((statement): statement is string => statement != null);
      });
      throw new Error(
        [
          `Decisions hold more than one pending proposal: ${rows.map((row) => String(row.id)).join(", ")}.`,
          ...statements,
          "Run enough of these to leave at most one proposal on each decision, against the app's database, then restart.",
        ].join("\n"),
      );
    },
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS proposal_kind TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS dismissed_proposals_json TEXT;
UPDATE gr_decisions SET proposal_kind = 'restatement' WHERE restatement_text IS NOT NULL;
UPDATE gr_decisions SET proposal_kind = 'deferral' WHERE deferral_reason IS NOT NULL AND deferral_reason <> '';
UPDATE gr_decisions SET proposal_kind = CASE WHEN answer_kind IN (${SETTLING_ANSWER_KINDS.map((kind) => `'${kind}'`).join(", ")}) THEN 'replacement' ELSE 'answered-by' END WHERE superseded_by_id IS NOT NULL AND superseded_by_id <> ''`,
  },
  {
    version: 83,
    name: "sessions-readiness-override",
    sql: "ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS readiness_override_json TEXT",
  },
  {
    version: 84,
    name: "owner-profiles-table",
    // Every database is seeded with the `local-owner` profile, fresh installs
    // included; the timestamps are literals so the SQL stays portable.
    sql: `CREATE TABLE IF NOT EXISTS gr_owner_profiles (
      user_id TEXT PRIMARY KEY,
      technical_level TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
INSERT INTO gr_owner_profiles (user_id, technical_level, created_at, updated_at)
  VALUES ('local-owner', NULL, '2026-11-04T00:00:00.000Z', '2026-11-04T00:00:00.000Z')
  ON CONFLICT (user_id) DO NOTHING`,
  },
  {
    version: 85,
    name: "migration-inheritance-table",
    sql: `CREATE TABLE IF NOT EXISTS gr_migration_inheritance (
      id TEXT PRIMARY KEY,
      inheritor_user_id TEXT
    );
INSERT INTO gr_migration_inheritance (id, inheritor_user_id)
  VALUES ('singleton', NULL)
  ON CONFLICT (id) DO NOTHING`,
  },
  {
    version: 86,
    name: "sessions-owner-depth",
    // `owner_id` has no foreign key: owners are Better Auth users, and the
    // default stamps every existing session `local-owner`.
    sql: `ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT 'local-owner';
ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS depth TEXT NOT NULL DEFAULT 'first-working-version';
ALTER TABLE gr_sessions ADD COLUMN IF NOT EXISTS pending_depth TEXT`,
  },
  {
    version: 87,
    name: "attention-and-explorations",
    sql: `ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS give_up TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS cost_not_stated BOOLEAN;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS owner_costly BOOLEAN;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS close_call BOOLEAN;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS pure_taste BOOLEAN;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS level_reason TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS previous_recommendation_json TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS recommendation_change_reason TEXT;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS level_changed_by_exploration BOOLEAN;
ALTER TABLE gr_decisions ADD COLUMN IF NOT EXISTS choices_added_by_exploration_json TEXT;
CREATE TABLE IF NOT EXISTS gr_decision_explorations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES gr_sessions(id) ON DELETE CASCADE,
  decision_id TEXT NOT NULL REFERENCES gr_decisions(id) ON DELETE CASCADE,
  round_id TEXT REFERENCES gr_rounds(id) ON DELETE SET NULL,
  state TEXT NOT NULL DEFAULT 'open',
  summary TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gr_idx_decision_explorations_decision ON gr_decision_explorations(decision_id);
CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_decision_explorations_one_open ON gr_decision_explorations(session_id) WHERE state = 'open';
CREATE TABLE IF NOT EXISTS gr_exploration_messages (
  id TEXT PRIMARY KEY,
  exploration_id TEXT NOT NULL REFERENCES gr_decision_explorations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  payload_json TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS gr_idx_exploration_messages_seq ON gr_exploration_messages(exploration_id, seq)`,
  },
];
