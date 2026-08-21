import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";

import { saveWatchOnlyAccount } from "../../src/adapters/sqlite/watchOnlyAccounts";
import { notifyAccountRegistryChanged } from "../../src/application/accountRegistry";
import {
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import { useLiveEnsResolution } from "../../src/application/useLiveEnsResolution";
import { resolveWatchAccountInput } from "../../src/application/watchAccountInput";
import { EnsResolutionFeedback } from "../../src/components/EnsResolutionFeedback";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenTextStyles } from "../../src/design/wren";
import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "../../src/domain/accountProfile";

export default function AddWatchAccountScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const operationPending = useRef(false);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();
  const [reviewEns, setReviewEns] = useState<EnsResolutionObservation>();
  const resolver = useRef<AbortController | undefined>(undefined);
  const labelEdited = useRef(false);
  const liveEns = useLiveEnsResolution(database, address, !adding);
  const displayedEns = useMemo(
    () =>
      reviewEns
        ? ({ phase: "resolved", observation: reviewEns } as const)
        : liveEns,
    [liveEns, reviewEns],
  );

  useEffect(() => {
    if (displayedEns.phase !== "resolved" || labelEdited.current) return;
    setLabel(displayedEns.observation.name);
  }, [displayedEns]);

  useEffect(
    () => () => {
      resolver.current?.abort();
    },
    [],
  );

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts/add");
  };

  const addWatchAccount = async () => {
    if (operationPending.current) return;
    if (displayedEns.phase === "resolved") {
      setReviewEns(displayedEns.observation);
    }
    operationPending.current = true;
    setAdding(true);
    setError(undefined);
    let inputResolved = false;
    try {
      const controller = new AbortController();
      resolver.current = controller;
      let changedEns = false;
      const resolved = await resolveWatchAccountInput(address, async (name) => {
        if (
          displayedEns.phase === "resolved" &&
          displayedEns.observation.name === name
        ) {
          const comparison = await reResolveEnsObservation(
            displayedEns.observation,
            (candidate, signal) => resolveEnsName(database, candidate, signal),
            controller.signal,
          );
          setReviewEns(comparison.fresh);
          changedEns = comparison.kind === "changed";
          return comparison.fresh;
        }
        return resolveEnsName(database, name, controller.signal);
      });
      inputResolved = true;
      if (controller.signal.aborted) return;
      if (changedEns) {
        setError(
          "ENS resolved differently. Review the new address, then add again.",
        );
        return;
      }
      await saveWatchOnlyAccount(
        database,
        resolved.account,
        canonicalizeAccountLabel(
          label.trim() || resolved.ens?.name || "Watch account",
        ),
      );
      notifyAccountRegistryChanged();
      router.replace("/accounts");
    } catch {
      setError(
        inputResolved
          ? "Watch account could not be saved. Try again."
          : "Enter a valid EVM address or resolvable ENS name.",
      );
    } finally {
      resolver.current = undefined;
      operationPending.current = false;
      setAdding(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={adding}
      backLabel="Add account"
      keyboardShouldPersistTaps="handled"
      onBack={leave}
      subtitle="Track an EVM address without signing."
      title="Watch account"
    >
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!adding}
        {...(error === undefined ? {} : { error })}
        label="EVM address"
        onChangeText={(value) => {
          resolver.current?.abort();
          setReviewEns(undefined);
          setAddress(value);
          setError(undefined);
        }}
        maxLength={255}
        placeholder="0x… or name.eth"
        spellCheck={false}
        valueRole="technical"
        value={address}
      />
      <EnsResolutionFeedback resolution={displayedEns} />
      <WrenInput
        autoCapitalize="words"
        autoCorrect
        editable={!adding}
        label="Label (optional)"
        maxLength={MAX_ACCOUNT_LABEL_LENGTH}
        onChangeText={(value) => {
          labelEdited.current = true;
          setLabel(value);
          setError(undefined);
        }}
        placeholder={
          displayedEns.phase === "resolved"
            ? displayedEns.observation.name
            : "Watch account"
        }
        value={label}
      />
      <WrenButton
        busy={adding}
        busyLabel="Adding Watch account…"
        disabled={liveEns.phase === "resolving"}
        label="Add Watch account"
        onPress={() => void addWatchAccount()}
      />
      <Text style={styles.note}>This account cannot sign transactions.</Text>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  note: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
  },
});
