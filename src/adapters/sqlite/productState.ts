import type { SQLiteDatabase } from "expo-sqlite";

import {
  completeProductOnboarding,
  revalidateProductState,
  type ProductState,
} from "../../domain/productState";

interface ProductStateRow {
  readonly singleton: number;
  readonly onboarding_state: string;
  readonly onboarding_completed_at: number | null;
}

export async function readProductState(
  database: SQLiteDatabase,
): Promise<ProductState> {
  const rows = await database.getAllAsync<ProductStateRow>(
    `SELECT singleton, onboarding_state, onboarding_completed_at
     FROM product_state`,
  );
  return decodeProductStateRows(rows);
}

export async function completePersistedOnboarding(
  database: SQLiteDatabase,
  now: () => number = Date.now,
): Promise<ProductState> {
  let state: ProductState | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await readProductState(transaction);
    if (current.onboarding === "complete") {
      state = current;
      return;
    }
    const completedAt = now();
    const next = completeProductOnboarding(completedAt);
    const result = await transaction.runAsync(
      `UPDATE product_state
       SET onboarding_state = 'complete', onboarding_completed_at = $completedAt
       WHERE singleton = 1
         AND onboarding_state = 'fresh'
         AND onboarding_completed_at IS NULL`,
      { $completedAt: next.completedAt },
    );
    if (result.changes !== 1) {
      throw new Error("Product onboarding transition did not commit");
    }
    state = await readProductState(transaction);
    if (
      state.onboarding !== "complete" ||
      state.completedAt !== next.completedAt
    ) {
      throw new Error("Product onboarding transition is not authoritative");
    }
  });
  if (!state) throw new Error("Product onboarding transition did not resolve");
  return state;
}

function decodeProductStateRows(
  rows: readonly ProductStateRow[],
): ProductState {
  if (rows.length !== 1 || rows[0]?.singleton !== 1) {
    throw new Error("Persisted product state is missing or corrupt");
  }
  const row = rows[0];
  return revalidateProductState({
    onboarding: row.onboarding_state,
    completedAt: row.onboarding_completed_at,
  });
}
