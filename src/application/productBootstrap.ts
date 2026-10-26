import type { SQLiteDatabase } from "expo-sqlite";

import { readProductState } from "../adapters/sqlite/productState";
import type { ProductState } from "../domain/productState";
import { initializePublicDatabase } from "./initializePublicDatabase";

export type ProductBootstrap = Readonly<{
  productState: ProductState;
}>;

/**
 * Startup is intentionally bounded to local migration, crash recovery, and
 * strict public-state validation. It never opens a vault, restores a review,
 * or makes a network request.
 */
export async function bootstrapProduct(
  database: SQLiteDatabase,
): Promise<ProductBootstrap> {
  await initializePublicDatabase(database);
  return Object.freeze({ productState: await readProductState(database) });
}

/**
 * Expo SQLiteProvider does not own its cleanup ref until onInit succeeds. Close
 * the provider-supplied handle here on failure so a retry cannot leak a live
 * connection or retain a migration lock.
 */
export async function bootstrapProductForProvider(
  database: SQLiteDatabase,
  initialize: (
    database: SQLiteDatabase,
  ) => Promise<ProductBootstrap> = bootstrapProduct,
): Promise<ProductBootstrap> {
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await initialize(database);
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
