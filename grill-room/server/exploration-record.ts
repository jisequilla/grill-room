/**
 * What the final record says an exploration found on a decision: what was
 * weighed and whether the recommendation changed. Never the conversation.
 */
import { and, inArray } from "@agent-native/core/db/schema";

import { getDb, schema } from "./db/index.js";
import type { ExploreSummaryResult } from "./interviewer/index.js";
import type { DecisionRow } from "./tree.js";

export interface ExplorationRecord {
  /** One per choice weighed, from the last summary written; empty when none ever was. */
  weighed: { label: string; pros: string; cons: string }[];
  /** Whether an exploration revised the recommendation, and why when that is known. */
  recommendationChange: { reason: string | null } | null;
}

/** An archived exploration belongs to an earlier version of its question and is ignored everywhere. */
export function notArchived() {
  return inArray(schema.decisionExplorations.state, ["open", "done"]);
}

/** By decision id; no entry when there is nothing to say. */
export async function explorationRecords(
  rows: readonly DecisionRow[],
): Promise<Map<string, ExplorationRecord>> {
  const explorations = rows.length
    ? await getDb()
        .select()
        .from(schema.decisionExplorations)
        .where(
          and(
            inArray(
              schema.decisionExplorations.decisionId,
              rows.map((row) => row.id),
            ),
            notArchived(),
          ),
        )
    : [];

  const records = new Map<string, ExplorationRecord>();
  for (const row of rows) {
    const exploration = explorations.find(
      (candidate) => candidate.decisionId === row.id,
    );
    if (!exploration) continue;

    const summary = exploration.summary
      ? (JSON.parse(exploration.summary) as ExploreSummaryResult)
      : null;
    const weighed = summary?.choices ?? [];
    // The row's reason is always that of the latest revision; the summary's can be older.
    const recommendationChange =
      row.previousRecommendationJson !== null
        ? {
            reason:
              row.recommendationChangeReason ??
              summary?.recommendationChange ??
              null,
          }
        : null;
    if (weighed.length === 0 && !recommendationChange) continue;
    records.set(row.id, { weighed, recommendationChange });
  }
  return records;
}
