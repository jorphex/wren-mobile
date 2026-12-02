import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";

import { useExternalServices } from "../components/useExternalServices";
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
) {
  const { prices: permission } = useExternalServices();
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
      if (!active || !permission || permission.aborted) return;

      const start = async () => {
        cancel();
        if (AppState.currentState !== "active" || permission.aborted) return;
        const request = new AbortController();
        controller.current = request;
        const ownsRefresh = () =>
          controller.current === request &&
          AppState.currentState === "active" &&
          !permission.aborted &&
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
            if (AppState.currentState === "active" && !permission.aborted) {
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
      permission.addEventListener("abort", cancel, { once: true });
      lifecycle.sample();
      return () => {
        permission.removeEventListener("abort", cancel);
        lifecycle.remove();
        cancel();
      };
    }, [active, cancel, load, permission, revision]),
  );

  const refresh = useCallback(() => {
    if (active && permission && !permission.aborted) {
      setRevision((current) => current + 1);
    }
  }, [active, permission]);
  return { allowed: permission !== undefined && !permission.aborted, refresh };
}
