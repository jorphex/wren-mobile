import type { SQLiteDatabase } from "expo-sqlite";
import { useEffect } from "react";
import { AppState } from "react-native";

import { recoverWalletCallOperations } from "./walletCallRecovery";

/** Runs one bounded receipt-only pass at startup and each foreground entry. */
export function useWalletCallRecovery(database: SQLiteDatabase): void {
  useEffect(() => {
    let mounted = true;
    let running = false;
    let controller: AbortController | undefined;

    const run = async () => {
      if (!mounted || running || AppState.currentState !== "active") return;
      running = true;
      controller = new AbortController();
      try {
        await recoverWalletCallOperations({
          database,
          nowSeconds: () => Math.floor(Date.now() / 1_000),
          signal: controller.signal,
        });
      } catch {
        // Durable pending state is retained for the next foreground/status
        // lookup. Recovery never signs, resubmits, or mutates request authority.
      } finally {
        running = false;
        controller = undefined;
      }
    };

    void run();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void run();
      else controller?.abort();
    });
    return () => {
      mounted = false;
      controller?.abort();
      subscription.remove();
    };
  }, [database]);
}
