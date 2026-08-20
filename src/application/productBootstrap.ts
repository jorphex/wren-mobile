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
    return await initialize(database);
  } catch (error) {
    try {
      await database.closeAsync();
    } catch {
      // Preserve the initialization failure; it explains why startup stopped.
    }
    throw error;
  }
}
