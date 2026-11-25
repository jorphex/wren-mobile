import type { SQLiteDatabase } from "expo-sqlite";

import { initializePublicDatabase } from "./initializePublicDatabase";

export async function bootstrapProductDatabase(
  database: SQLiteDatabase,
  initialize: (
    database: SQLiteDatabase,
  ) => Promise<void> = initializePublicDatabase,
): Promise<void> {
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await initialize(database);
        return;
      } catch (error) {
        if (!isSqliteBusyError(error) || attempt === 5) throw error;
        // Let the outgoing Activity finish its short database write. Retrying
        // local, idempotent bootstrap never restores signing authority.
        await new Promise<void>((resolve) =>
          setTimeout(resolve, 100 * 2 ** attempt),
        );
      }
    }
  } catch (error) {
    // Release the connection and any migration locks before Retry opens again.
    try {
      await database.closeAsync();
    } catch {
      // Preserve the initialization failure; it explains why startup stopped.
    }
    throw error;
  }
}

function isSqliteBusyError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "ERR_INTERNAL_SQLITE_ERROR" &&
    /\bdatabase(?: table)? is locked\b/i.test(error.message)
  );
}
