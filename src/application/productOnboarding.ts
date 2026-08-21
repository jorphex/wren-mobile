import type { SQLiteDatabase } from "expo-sqlite";

import { completePersistedOnboarding } from "../adapters/sqlite/productState";
import type { ProductState } from "../domain/productState";

export type ProductStateListener = () => void;

const listeners = new Set<ProductStateListener>();

/** Completes first run without retaining a route, review, or signing intent. */
export async function completeProductOnboarding(
  database: SQLiteDatabase,
  options: Readonly<{
    now?: () => number;
  }> = {},
): Promise<ProductState> {
  const state = await completePersistedOnboarding(database, options.now);
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A stale presentation listener cannot invalidate durable state.
    }
  }
  return state;
}

export function subscribeToProductState(
  listener: ProductStateListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
