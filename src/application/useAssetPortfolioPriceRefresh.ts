import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { useWrenFocusEffect } from "../components/useWrenFocusEffect";
import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";
import { assetPortfolioPriceRefreshDelay } from "./assetPortfolioPriceBatches";

interface AssetPortfolioPriceRefresh {
  readonly signal: AbortSignal;
  readonly ownsRefresh: () => boolean;
  readonly setRefreshDelay: (delay: number) => void;
}

export type LoadAssetPortfolioPrices = (
  refresh: AssetPortfolioPriceRefresh,
) => Promise<void>;

export function useAssetPortfolioPriceRefresh(
  active: boolean,
  load: LoadAssetPortfolioPrices,
): () => void {
  const [revision, setRevision] = useState(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const current = controller.current;
    controller.current = undefined;
    current?.abort();
  }, []);

  useWrenFocusEffect(
    useCallback(() => {
      void revision;
      if (!active) return;

      const start = async () => {
        cancel();
        if (AppState.currentState !== "active") return;
        const request = new AbortController();
        controller.current = request;
        const ownsRefresh = () =>
          controller.current === request &&
          AppState.currentState === "active" &&
          !request.signal.aborted;
        let delay = assetPortfolioPriceRefreshDelay();
        try {
          await load({
            signal: request.signal,
            ownsRefresh,
            setRefreshDelay: (nextDelay) => {
              delay = nextDelay;
            },
          });
        } finally {
          if (controller.current === request) {
            controller.current = undefined;
            if (AppState.currentState === "active") {
              timer.current = setTimeout(
                () => setRevision((current) => current + 1),
                delay,
              );
            }
          }
        }
      };

      const lifecycle = installAssetPortfolioLifecycle(
        {
          readCurrentState: () => AppState.currentState,
          subscribe: (listener) => {
            const subscription = AppState.addEventListener("change", listener);
            return () => subscription.remove();
          },
        },
        { onActive: () => void start(), onInactive: cancel },
      );
      lifecycle.sample();
      return () => {
        lifecycle.remove();
        cancel();
      };
    }, [active, cancel, load, revision]),
  );

  return useCallback(() => {
    if (active) setRevision((current) => current + 1);
  }, [active]);
}
