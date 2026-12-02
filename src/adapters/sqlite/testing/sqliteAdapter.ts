import type { DatabaseSync } from "node:sqlite";
import type { SQLiteDatabase } from "expo-sqlite";

type NamedParameters = Record<string, string | number | null>;

export function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: NamedParameters) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters);
    },
    async getFirstAsync(sql: string, parameters?: NamedParameters) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters);
    },
    async getAllAsync(
      sql: string,
      parameters?: NamedParameters | readonly (string | number | null)[],
    ) {
      const statement = database.prepare(sql);
      if (Array.isArray(parameters)) return statement.all(...parameters);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as NamedParameters);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}
