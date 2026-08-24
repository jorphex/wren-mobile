import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { readNativeAssetPrice } from "../adapters/defiLlama/nativeAssetPrice";
import type { EvmChainConfig } from "../domain/chain";
import type { NativeAssetPriceObservation } from "../domain/nativeAssetPrice";
import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { useWrenFocusEffect } from "../components/useWrenFocusEffect";

export const NATIVE_ASSET_PRICE_REFRESH_MS = 5 * 60 * 1_000;

export type NativeAssetPriceViewState =
  | Readonly<{ phase: "idle" | "loading" | "unavailable" | "error" }>
  | Readonly<{
      phase: "ready";
      observation: NativeAssetPriceObservation;
    }>;

/**
 * Owns one focused, foreground-only, account-free price observation. Prices
 * are withdrawn on blur/background and are never written to public storage.
 */
export function useNativeAssetPrice(chain: EvmChainConfig | undefined) {
  const [state, setState] = useState<NativeAssetPriceViewState>({
    phase: "idle",
  });
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const focused = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  const cancel = useCallback(
    (withdraw: boolean) => {
      generation.current += 1;
      clearTimer();
      controller.current?.abort();
      controller.current = undefined;
      if (withdraw) setState({ phase: "idle" });
    },
    [clearTimer],
  );

  const load = useCallback(async () => {
    const selected = chain;
    const requestGeneration = ++generation.current;
    clearTimer();
    controller.current?.abort();
    controller.current = undefined;
    if (!selected || !focused.current || AppState.currentState !== "active") {
      setState({ phase: "idle" });
      return;
    }

    const nextController = new AbortController();
    controller.current = nextController;
    setState({ phase: "loading" });
    try {
      const result = await readNativeAssetPrice(selected, {
        signal: nextController.signal,
      });
      if (
        requestGeneration !== generation.current ||
        !focused.current ||
        AppState.currentState !== "active"
      ) {
        return;
      }
      if (result.phase === "ready" && result.chainId === selected.id) {
        setState({ phase: "ready", observation: result });
      } else {
        setState({ phase: "unavailable" });
      }
    } catch {
      if (
        requestGeneration === generation.current &&
        focused.current &&
        AppState.currentState === "active" &&
        !nextController.signal.aborted
      ) {
        setState({ phase: "error" });
      }
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
        if (focused.current && AppState.currentState === "active") {
          timer.current = setTimeout(
            () => setRevision((current) => current + 1),
            NATIVE_ASSET_PRICE_REFRESH_MS,
          );
        }
      }
    }
  }, [chain, clearTimer]);

  const refresh = useCallback(() => {
    setRevision((current) => current + 1);
  }, []);

  useWrenFocusEffect(
    useCallback(() => {
      void revision;
      focused.current = true;
      const lifecycle = installAssetPortfolioLifecycle(
        {
          readCurrentState: () => AppState.currentState,
          subscribe: (listener) => {
            const subscription = AppState.addEventListener("change", listener);
            return () => subscription.remove();
          },
        },
        {
          onActive: () => {
            if (focused.current) void load();
          },
          onInactive: () => cancel(true),
        },
      );
      lifecycle.sample();
      return () => {
        focused.current = false;
        lifecycle.remove();
        cancel(true);
      };
    }, [cancel, load, revision]),
  );

  const visible =
    state.phase === "ready" && state.observation.chainId !== chain?.id
      ? ({ phase: "idle" } as const)
      : state;
  return Object.freeze({ ...visible, refresh });
}
