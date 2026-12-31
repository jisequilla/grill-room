import { runMigrations } from "@agent-native/core/db";

import { appMigrations, MIGRATIONS_TABLE } from "../db/migrations.js";
import { releaseAbandonedExplorations } from "../exploration.js";

const migrate = runMigrations(appMigrations, { table: MIGRATIONS_TABLE });

export default async function prepareDatabase(
  nitroApp: unknown,
): Promise<void> {
  await migrate(nitroApp);
  await releaseAbandonedExplorations(Date.now() - process.uptime() * 1000);
}
