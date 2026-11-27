import type { SQLiteDatabase } from "expo-sqlite";

type OpenTransactionConnection = (
  database: SQLiteDatabase,
) => Promise<SQLiteDatabase>;

const configuredDatabases = new WeakSet<object>();

/**
 * Expo 57 implements `withExclusiveTransactionAsync` with a fresh SQLite
 * connection. Connection-local PRAGMAs from database startup, including
 * `foreign_keys = ON`, do not carry over to it. Install an equivalent boundary
 * that enables and verifies foreign-key enforcement before beginning work.
 */
export function configureForeignKeyExclusiveTransactions(
  database: SQLiteDatabase,
): void {
  if (!isExpoDatabase(database) || configuredDatabases.has(database)) return;

  Object.defineProperty(database, "withExclusiveTransactionAsync", {
    configurable: false,
    enumerable: false,
    writable: false,
    value: (task: (transaction: SQLiteDatabase) => Promise<void>) =>
      runForeignKeyExclusiveTransaction(
        database,
        task,
        openExpoTransactionConnection,
      ),
  });
  configuredDatabases.add(database);
}

export async function runForeignKeyExclusiveTransaction(
  database: SQLiteDatabase,
  task: (transaction: SQLiteDatabase) => Promise<void>,
  openConnection: OpenTransactionConnection,
): Promise<void> {
  return runExclusiveTransaction(database, task, openConnection, 1);
}

/** Run a parent-table rebuild on a private connection and verify every FK before commit. */
export async function runForeignKeyCheckedSchemaRebuild(
  database: SQLiteDatabase,
  task: (transaction: SQLiteDatabase) => Promise<void>,
): Promise<void> {
  const rebuild = async (transaction: SQLiteDatabase) => {
    await task(transaction);
    if (await transaction.getFirstAsync("PRAGMA foreign_key_check")) {
      throw new Error("Public schema rebuild broke a foreign key");
    }
  };
  if (isExpoDatabase(database)) {
    return runExclusiveTransaction(
      database,
      rebuild,
      openExpoTransactionConnection,
      0,
    );
  }
  await database.execAsync("PRAGMA foreign_keys = OFF");
  try {
    await database.withExclusiveTransactionAsync(rebuild);
  } finally {
    await database.execAsync("PRAGMA foreign_keys = ON");
  }
}

async function runExclusiveTransaction(
  database: SQLiteDatabase,
  task: (transaction: SQLiteDatabase) => Promise<void>,
  openConnection: OpenTransactionConnection,
  expectedForeignKeys: 0 | 1,
): Promise<void> {
  const transaction = await openConnection(database);
  let began = false;
  let failure: unknown;
  try {
    await transaction.execAsync(
      `PRAGMA foreign_keys = ${expectedForeignKeys ? "ON" : "OFF"}`,
    );
    const foreignKeys = await transaction.getFirstAsync<{
      readonly foreign_keys: unknown;
    }>("PRAGMA foreign_keys");
    if (foreignKeys?.foreign_keys !== expectedForeignKeys) {
      throw new Error("Exclusive transaction foreign keys are unavailable");
    }

    await transaction.execAsync(
      expectedForeignKeys ? "BEGIN" : "BEGIN IMMEDIATE",
    );
    began = true;
    await task(transaction);
    await transaction.execAsync("COMMIT");
    began = false;
  } catch (error) {
    failure = error;
    if (began) {
      try {
        await transaction.execAsync("ROLLBACK");
      } catch {
        // Preserve the operation failure; closing the private connection is the
        // final containment boundary if rollback itself cannot complete.
      }
    }
  } finally {
    try {
      await transaction.closeAsync();
    } catch (error) {
      if (failure === undefined) failure = error;
    }
  }
  if (failure !== undefined) throw failure;
}

function isExpoDatabase(database: SQLiteDatabase): boolean {
  return (
    typeof database.databasePath === "string" &&
    database.databasePath.length > 0 &&
    typeof database.closeAsync === "function" &&
    typeof database.nativeDatabase === "object"
  );
}

async function openExpoTransactionConnection(
  database: SQLiteDatabase,
): Promise<SQLiteDatabase> {
  const separator = database.databasePath.lastIndexOf("/");
  if (separator < 0 || separator === database.databasePath.length - 1) {
    throw new Error("Public database path is invalid");
  }
  const directory = database.databasePath.slice(0, separator);
  const databaseName = database.databasePath.slice(separator + 1);
  const { openDatabaseAsync } = await import("expo-sqlite");
  return openDatabaseAsync(
    databaseName,
    { ...database.options, useNewConnection: true },
    directory,
  );
}
