import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";

import { admitWatchOnlyAccount } from "../../src/application/watchAccountAdmission";
import { OnboardingSettlement } from "../../src/application/onboardingSettlement";
import { completeProductOnboarding } from "../../src/application/productOnboarding";
import {
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import { useLiveEnsResolution } from "../../src/application/useLiveEnsResolution";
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

export default function OnboardingWatchScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const [onboardingSettlement] = useState(
    () =>
      new OnboardingSettlement(() =>
        completeProductOnboarding(database).then(() => undefined),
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

  const finish = async () => {
    if (pending.current) return;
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
        await admitWatchOnlyAccount(database, resolved.account, canonicalLabel);
        return true;
      });
      if (outcome === "pending-completion") {
        setNotice("Account is ready. Finish setup to continue.");
      }
    } catch {
      if (inputResolved) {
        setMessage("Watch account could not be saved. Try again.");
      } else {
        setFieldError("Enter a valid EVM address or resolvable ENS name.");
      }
    } finally {
      resolver.current = undefined;
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <WrenScreen
      actionShelf={
        <WrenActionShelf>
          <WrenButton
            busy={busy}
            busyLabel="Adding Watch account…"
            disabled={liveEns.phase === "resolving"}
            label={
              onboardingSettlement.pendingCompletion
                ? "Finish Watch setup"
                : "Add Watch account"
            }
            onPress={() => void finish()}
          />
        </WrenActionShelf>
      }
      backDisabled={busy}
      backLabel="Start with Wren"
      keyboardShouldPersistTaps="handled"
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace("/onboarding");
      }}
      subtitle="Track an EVM address without signing."
      title="Watch account"
    >
      <WrenInput
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy && !onboardingSettlement.pendingCompletion}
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
        editable={!busy && !onboardingSettlement.pendingCompletion}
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
      {notice ? (
        <WrenNotice
          message={notice}
          tone="pending"
          title="Setup is not finished"
        />
      ) : null}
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
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
});
