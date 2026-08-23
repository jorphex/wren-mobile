import { useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  admitOnboardingWatchAccount,
  completeOnboardingAfterVaultReconciliation,
} from "../../src/application/onboardingVaultGuard";
import { OnboardingSettlement } from "../../src/application/onboardingSettlement";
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
import { WrenFormSection } from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "../../src/domain/accountProfile";

export default function OnboardingWatchScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const allowNavigation = useRef(false);
  const vault = useVaultLifecycle(database);
  const [onboardingSettlement] = useState(
    () =>
      new OnboardingSettlement(() =>
        completeOnboardingAfterVaultReconciliation(database),
      ),
  );
  const pending = useRef(false);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [fieldError, setFieldError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [reviewEns, setReviewEns] = useState<EnsResolutionObservation>();
  const resolver = useRef<AbortController | undefined>(undefined);
  const labelEdited = useRef(false);
  const liveEns = useLiveEnsResolution(
    database,
    address,
    !busy && !onboardingSettlement.pendingCompletion,
  );
  const displayedEns = useMemo(
    () =>
      reviewEns
        ? ({ phase: "resolved", observation: reviewEns } as const)
        : liveEns,
    [liveEns, reviewEns],
  );
  const recoveryRequired =
    vault.phase === "ready" && vault.recoverableVaultIds.length > 0;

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

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if ((pending.current || busy) && !allowNavigation.current) {
          event.preventDefault();
          return;
        }
        resolver.current?.abort();
      }),
    [busy, navigation],
  );

  useEffect(() => {
    if (vault.phase === "ready" && vault.recoverableVaultIds.length > 0) {
      router.replace("/onboarding/start");
    }
  }, [router, vault]);

  const finish = async () => {
    if (pending.current) return;
    if (vault.phase !== "ready" || vault.recoverableVaultIds.length > 0) {
      setMessage("Secure wallet status is not ready. Try again.");
      return;
    }
    if (displayedEns.phase === "resolved") {
      setReviewEns(displayedEns.observation);
    }
    pending.current = true;
    setBusy(true);
    setFieldError(undefined);
    setMessage(undefined);
    setNotice(undefined);
    let inputResolved = false;
    try {
      if (onboardingSettlement.pendingCompletion) {
        const outcome = await onboardingSettlement.retryCompletion();
        if (outcome === "completed") allowNavigation.current = true;
        if (outcome === "pending-completion") {
          setNotice("Account is ready. Finish setup to continue.");
        }
        return;
      }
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
      const canonicalLabel = canonicalizeAccountLabel(
        label.trim() || resolved.ens?.name || "Watch account",
      );
      const outcome = await onboardingSettlement.begin(async () => {
        await admitOnboardingWatchAccount(
          database,
          resolved.account,
          canonicalLabel,
        );
        return true;
      });
      if (outcome === "completed") allowNavigation.current = true;
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } catch {
      if (inputResolved) {
        setMessage("Could not save the watch account. Try again.");
      } else {
        setFieldError("Enter a valid EVM address or resolvable ENS name.");
      }
    } finally {
      resolver.current = undefined;
      pending.current = false;
      setBusy(false);
    }
  };

  if (recoveryRequired) {
    return (
      <WrenScreen
        backLabel="Back"
        onBack={() => router.replace("/onboarding/start")}
        subtitle="Finish the wallet already saved on this device first."
        title="Watch account"
      >
        <WrenNotice
          message="Setup stopped after a wallet was saved securely. Continue that secure setup before adding another account."
          tone="warning"
          title="Finish wallet setup"
        />
        <WrenButton
          label="Continue wallet setup"
          onPress={() => router.replace("/onboarding/start")}
        />
      </WrenScreen>
    );
  }

  return (
    <WrenScreen
      actionShelf={
        <WrenActionShelf>
          <WrenButton
            busy={busy}
            busyLabel={
              onboardingSettlement.pendingCompletion
                ? "Finishing watch setup…"
                : "Adding watch account…"
            }
            disabled={liveEns.phase === "resolving" || vault.phase !== "ready"}
            label={
              onboardingSettlement.pendingCompletion
                ? "Finish watch setup"
                : "Add watch account"
            }
            onPress={() => void finish()}
          />
        </WrenActionShelf>
      }
      backDisabled={busy}
      backLabel="Back"
      keyboardShouldPersistTaps="handled"
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace("/onboarding");
      }}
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
        <View style={styles.status}>
          <WrenNotice
            message="Wren must check secure storage before adding a watch account."
            tone="warning"
            title="Secure storage unavailable"
          />
          <WrenButton
            label="Try again"
            onPress={vault.refresh}
            variant="secondary"
          />
        </View>
      ) : null}
      <WrenFormSection title="Account details">
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={
            !busy &&
            vault.phase === "ready" &&
            !onboardingSettlement.pendingCompletion
          }
          {...(fieldError === undefined ? {} : { error: fieldError })}
          label="EVM address"
          maxLength={255}
          onChangeText={(value) => {
            resolver.current?.abort();
            setReviewEns(undefined);
            setAddress(value);
            setFieldError(undefined);
            setMessage(undefined);
          }}
          placeholder="0x… or name.eth"
          spellCheck={false}
          valueRole="technical"
          value={address}
        />
        <EnsResolutionFeedback resolution={displayedEns} />
        <WrenInput
          autoCapitalize="words"
          autoCorrect
          editable={
            !busy &&
            vault.phase === "ready" &&
            !onboardingSettlement.pendingCompletion
          }
          label="Label (optional)"
          maxLength={MAX_ACCOUNT_LABEL_LENGTH}
          onChangeText={(value) => {
            labelEdited.current = true;
            setLabel(value);
            setFieldError(undefined);
            setMessage(undefined);
          }}
          onSubmitEditing={() => void finish()}
          placeholder={
            displayedEns.phase === "resolved"
              ? displayedEns.observation.name
              : "Watch account"
          }
          value={label}
        />
      </WrenFormSection>
      {notice ? (
        <WrenNotice
          message={notice}
          tone="pending"
          title="Setup is still in progress"
        />
      ) : null}
      {message ? (
        <WrenNotice
          message={message}
          tone="danger"
          title="Watch account was not added"
        />
      ) : null}
      <Text style={styles.note}>This account cannot sign transactions.</Text>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  status: { gap: wrenSpace[2] },
});
