import type { SQLiteDatabase } from "expo-sqlite";

const DATABASE_VERSION = 1;

interface UserVersionRow {
  readonly user_version: number;
}

export async function migratePublicDatabase(database: SQLiteDatabase) {
  await database.execAsync(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;",
  );

  const versionRow = await database.getFirstAsync<UserVersionRow>(
    "PRAGMA user_version",
  );
  const currentVersion = versionRow?.user_version ?? 0;
  if (!Number.isSafeInteger(currentVersion) || currentVersion < 0) {
    throw new Error("Invalid public database version");
  }
  if (currentVersion > DATABASE_VERSION) {
    throw new Error("Public database is newer than this Wren build");
  }
  if (currentVersion === DATABASE_VERSION) return;

  await database.withExclusiveTransactionAsync(async (transaction) => {
    if (currentVersion === 0) {
      await transaction.execAsync(`
        CREATE TABLE accounts (
          id TEXT PRIMARY KEY NOT NULL,
          type TEXT NOT NULL CHECK (type = 'watch'),
          address TEXT NOT NULL COLLATE NOCASE UNIQUE,
          created_at INTEGER NOT NULL CHECK (created_at > 0)
        );
      `);
    }

    await transaction.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
  });
}
