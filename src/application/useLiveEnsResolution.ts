import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  createEnsResolutionController,
  resolveEnsName,
  type EnsResolutionObservation,
} from "./ensResolution";
import { classifyManualRecipientInput } from "./sendRecipient";

export type LiveEnsResolution =
  | Readonly<{ readonly phase: "idle"; readonly observation: null }>
  | Readonly<{ readonly phase: "resolving"; readonly observation: null }>
  | Readonly<{
      readonly phase: "resolved";
      readonly observation: EnsResolutionObservation;
    }>
  | Readonly<{ readonly phase: "unresolved"; readonly observation: null }>;

const IDLE = Object.freeze({
  phase: "idle",
  observation: null,
}) as LiveEnsResolution;

/** Debounced, lifecycle-fenced ENS feedback for address fields. */
export function useLiveEnsResolution(
  database: SQLiteDatabase,
  candidate: string,
  enabled = true,
): LiveEnsResolution {
  const controller = useMemo(() => createEnsResolutionController(), []);
  const [snapshot, setSnapshot] = useState<LiveEnsResolution>(IDLE);
  const [lifecycleRevision, setLifecycleRevision] = useState(0);
  const visible = useRef(false);
  const generation = useRef(0);

  const withdraw = useCallback(
    (publish = true) => {
      generation.current += 1;
      controller.withdraw();
      if (publish) setSnapshot(IDLE);
    },
    [controller],
  );

  useFocusEffect(
    useCallback(() => {
      visible.current = true;
      setLifecycleRevision((current) => current + 1);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") {
          visible.current = true;
          setLifecycleRevision((current) => current + 1);
          return;
        }
        visible.current = false;
        withdraw();
      });
      return () => {
        visible.current = false;
        subscription.remove();
        withdraw();
      };
    }, [withdraw]),
  );

  useEffect(() => {
    generation.current += 1;
    const current = generation.current;
    const publish = (next: LiveEnsResolution) => {
      queueMicrotask(() => {
        if (generation.current === current) setSnapshot(next);
      });
    };
    controller.withdraw();
    if (!enabled || !visible.current || AppState.currentState !== "active") {
      publish(IDLE);
      return;
    }
    const input = classifyManualRecipientInput(candidate);
    // Live lookup begins only once the common ENS suffix is complete. Submit
    // may still resolve another normalized ENS/DNS name explicitly.
    if (input.kind !== "ens" || !input.name.endsWith(".eth")) {
      publish(IDLE);
      return;
    }
    publish(Object.freeze({ phase: "resolving", observation: null }));
    controller.schedule({
      candidate: input.name,
      resolve: (name, signal) => resolveEnsName(database, name, signal),
      onResolved: (observation) => {
        if (
          generation.current !== current ||
          !visible.current ||
          AppState.currentState !== "active"
        ) {
          return;
        }
        setSnapshot(Object.freeze({ phase: "resolved", observation }));
      },
      onRejected: () => {
        if (
          generation.current !== current ||
          !visible.current ||
          AppState.currentState !== "active"
        ) {
          return;
        }
        setSnapshot(Object.freeze({ phase: "unresolved", observation: null }));
      },
    });
  }, [candidate, controller, database, enabled, lifecycleRevision]);

  useEffect(() => () => controller.dispose(), [controller]);
  return snapshot;
}
