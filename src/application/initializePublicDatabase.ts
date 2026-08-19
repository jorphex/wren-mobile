import type { SQLiteDatabase } from "expo-sqlite";

import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { recoverRestoredTransactionOperations } from "../adapters/sqlite/transactionOperations";

type Clock = () => number;

/**
 * Establish the complete public-database startup invariant before consumers
 * mount. Process-local review and submission attempts never survive a crash as
 * active authority.
 */
export async function initializePublicDatabase(
  database: SQLiteDatabase,
  now: Clock = Date.now,
): Promise<void> {
  await migratePublicDatabase(database);
  await recoverRestoredTransactionOperations(database, now);
}
