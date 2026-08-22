import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";

import { admitWatchOnlyAccount } from "../../src/application/watchAccountAdmission";
import {
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import { useLiveEnsResolution } from "../../src/application/useLiveEnsResolution";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { resolveWatchAccountInput } from "../../src/application/watchAccountInput";
import { EnsResolutionFeedback } from "../../src/components/EnsResolutionFeedback";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenTextStyles } from "../../src/design/wren";
import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "../../src/domain/accountProfile";

export default function AddWatchAccountScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const vault = useVaultLifecycle(database);
  const operationPending = useRef(false);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [fieldError, setFieldError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [reviewEns, setReviewEns] = useState<EnsResolutionObservation>();
  const resolver = useRef<AbortController | undefined>(undefined);
  const labelEdited = useRef(false);
  const recoveryRequired =
    vault.phase === "ready" && vault.recoverableVaultIds.length > 0;
  const liveEns = useLiveEnsResolution(
    database,
    address,
    !adding && vault.phase === "ready" && !recoveryRequired,
  );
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
    if (operationPending.current || vault.phase !== "ready" || recoveryRequired)
      return;
    if (displayedEns.phase === "resolved") {
      setReviewEns(displayedEns.observation);
    }
    operationPending.current = true;
    setAdding(true);
    setFieldError(undefined);
    setMessage(undefined);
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
        setFieldError(
          "ENS resolved differently. Review the new address, then add again.",
        );
        return;
      }
      await admitWatchOnlyAccount(
        database,
        resolved.account,
        canonicalizeAccountLabel(
          label.trim() || resolved.ens?.name || "Watch account",
        ),
      );
      router.replace("/accounts");
    } catch {
      if (inputResolved) {
        setMessage("Watch account could not be saved. Nothing was added.");
      } else {
        setFieldError("Enter a valid EVM address or resolvable ENS name.");
      }
    } finally {
      resolver.current = undefined;
      operationPending.current = false;
      setAdding(false);
    }
  };

  if (recoveryRequired) {
    return (
      <WrenScreen
        backLabel="Add account"
        onBack={leave}
        subtitle="Finish the wallet already saved on this device first."
        title="Watch account"
      >
        <WrenNotice
          message="Setup stopped after a wallet was saved securely. Continue that protected setup before adding another account."
          tone="warning"
          title="Finish wallet setup"
        />
        <WrenButton
          label="Continue wallet setup"
          onPress={() => router.replace("/accounts/add")}
        />
      </WrenScreen>
    );
  }

  return (
    <WrenScreen
      actionShelf={
        <WrenActionShelf>
          <WrenButton
            busy={adding}
            busyLabel="Adding Watch account…"
            disabled={liveEns.phase === "resolving" || vault.phase !== "ready"}
            label="Add Watch account"
            onPress={() => void addWatchAccount()}
          />
        </WrenActionShelf>
      }
      backDisabled={adding}
      backLabel="Add account"
      keyboardShouldPersistTaps="handled"
      onBack={leave}
      subtitle="Track an EVM address without signing."
      title="Watch account"
    >
      {vault.phase === "starting" ? (
        <WrenNotice
          message="Checking for unfinished wallet setup…"
          tone="pending"
          title="Checking secure storage"
        />
      ) : vault.phase === "error" ? (
        <WrenNotice
          message="Try the secure storage check again before adding a watch account."
          tone="warning"
          title="Secure storage unavailable"
        >
          <WrenButton
            label="Try again"
            onPress={vault.refresh}
            variant="secondary"
          />
        </WrenNotice>
      ) : null}
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!adding && vault.phase === "ready"}
        {...(fieldError === undefined ? {} : { error: fieldError })}
        label="EVM address"
        onChangeText={(value) => {
          resolver.current?.abort();
          setReviewEns(undefined);
          setAddress(value);
          setFieldError(undefined);
          setMessage(undefined);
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
        editable={!adding && vault.phase === "ready"}
        label="Label (optional)"
        maxLength={MAX_ACCOUNT_LABEL_LENGTH}
        onChangeText={(value) => {
          labelEdited.current = true;
          setLabel(value);
          setFieldError(undefined);
          setMessage(undefined);
        }}
        onSubmitEditing={() => void addWatchAccount()}
        placeholder={
          displayedEns.phase === "resolved"
            ? displayedEns.observation.name
            : "Watch account"
        }
        value={label}
      />
      {message ? (
        <WrenNotice
          message={message}
          tone="danger"
          title="Watch account not added"
        />
      ) : null}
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
