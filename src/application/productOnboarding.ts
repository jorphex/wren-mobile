import type { SQLiteDatabase } from "expo-sqlite";

import { completePersistedOnboarding } from "../adapters/sqlite/productState";
import { createListenerSet } from "../domain/listenerSet";
import type { ProductState } from "../domain/productState";

export type ProductStateListener = () => void;

const events = createListenerSet();

/** Completes first run without retaining a route, review, or signing intent. */
export async function completeProductOnboarding(
  database: SQLiteDatabase,
  options: Readonly<{
    now?: () => number;
  }> = {},
): Promise<ProductState> {
  const state = await completePersistedOnboarding(database, options.now);
  events.notify();
  return state;
}

export function subscribeToProductState(
  listener: ProductStateListener,
): () => void {
  return events.subscribe(listener);
}
