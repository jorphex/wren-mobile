import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import type { Eip7702ClearanceEvidence } from "../domain/eip7702Clearance";
import {
  Eip7702ClearanceReadError,
  readProductionEip7702RevocationClearance,
} from "./eip7702Clearance";

const CLEARANCE_POLL_INTERVAL_MS = 15_000;

export type Eip7702ClearanceViewState =
  | Readonly<{ phase: "inactive" | "loading" | "private" | "unavailable" }>
  | Readonly<{ phase: "ready"; evidence: Eip7702ClearanceEvidence }>;

export function useEip7702Clearance(
  database: SQLiteDatabase,
  operationId: string | undefined,
): Eip7702ClearanceViewState {
  const [state, setState] = useState<Eip7702ClearanceViewState>({
    phase: operationId ? "loading" : "inactive",
  });
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const active = useRef(AppState.currentState === "active");

  const load = useCallback(() => {
    if (!operationId || !focused.current || !active.current) {
      setState({ phase: operationId ? "private" : "inactive" });
      return () => undefined;
    }
    const current = ++generation.current;
    controller.current?.abort();
    const requestController = new AbortController();
    controller.current = requestController;
    setState({ phase: "loading" });
    void readProductionEip7702RevocationClearance(database, operationId, {
      signal: requestController.signal,
    })
      .then(
        (evidence) => {
          if (
            current === generation.current &&
            focused.current &&
            active.current
          ) {
            setState({ phase: "ready", evidence });
          }
        },
        (error) => {
          if (
            current === generation.current &&
            focused.current &&
            active.current &&
            !(
              error instanceof Eip7702ClearanceReadError &&
              error.code === "cancelled"
            )
          ) {
            setState({ phase: "unavailable" });
          }
        },
      )
      .finally(() => {
        if (controller.current === requestController) {
          controller.current = undefined;
        }
      });
    return () => {
      generation.current += 1;
      requestController.abort();
      if (controller.current === requestController)
        controller.current = undefined;
    };
  }, [database, operationId]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      const stop = load();
      const interval = setInterval(() => {
        if (active.current) load();
      }, CLEARANCE_POLL_INTERVAL_MS);
      return () => {
        focused.current = false;
        clearInterval(interval);
        stop();
        setState({ phase: operationId ? "private" : "inactive" });
      };
    }, [load, operationId]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      active.current = next === "active";
      if (!active.current) {
        generation.current += 1;
        controller.current?.abort();
        controller.current = undefined;
        setState({ phase: operationId ? "private" : "inactive" });
      } else if (focused.current) {
        load();
      }
    });
    return () => subscription.remove();
  }, [load, operationId]);

  return state;
}
