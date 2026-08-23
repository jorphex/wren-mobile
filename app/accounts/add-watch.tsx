import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, Text } from "react-native";

import {
  AccountSelectionSettlementPendingError,
  selectCurrentAccount,
} from "../../src/application/accountRegistry";
import { readPendingAccountActivation } from "../../src/adapters/sqlite/pendingAccountActivation";
import { PendingAccountActivationRequiredError } from "../../src/application/pendingAccountActivation";
import { admitWatchOnlyAccount } from "../../src/application/watchAccountAdmission";
import {
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import { useLiveEnsResolution } from "../../src/application/useLiveEnsResolution";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { resolveWatchAccountInput } from "../../src/application/watchAccountInput";
import { EnsResolutionFeedback } from "../../src/components/EnsResolutionFeedback";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenFormSection } from "../../src/components/WrenLedger";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";
import { wrenColors, wrenTextStyles } from "../../src/design/wren";
import type { Account } from "../../src/domain/account";
import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "../../src/domain/accountProfile";

export default function AddWatchAccountScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const { controller: walletConnect } = useWalletConnectContext();
  const vault = useVaultLifecycle(database);
  const operationPending = useRef(false);
  const allowNavigation = useRef(false);
  const mounted = useRef(false);
  const pendingReadGeneration = useRef(0);
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [navigationPending, setNavigationPending] = useState(false);
  const [fieldError, setFieldError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [pendingActivationId, setPendingActivationId] =
    useState<Account["id"]>();
  const [selectionCommitted, setSelectionCommitted] = useState(false);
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

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      const generation = ++pendingReadGeneration.current;
      void readPendingAccountActivation(database)
        .then((accountId) => {
          if (accountId && generation === pendingReadGeneration.current) {
            setPendingActivationId(accountId);
            setSelectionCommitted(false);
            setMessage(
              "Finish selecting the saved account before adding another.",
            );
          }
        })
        .catch(() => {
          // The durable intent remains available to startup or the next retry.
        });
      return () => {
        pendingReadGeneration.current += 1;
      };
    }, [database]),
  );

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (adding && !allowNavigation.current) event.preventDefault();
      }),
    [adding, navigation],
  );

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/accounts/add");
  };

  const finishActivationNavigation = useCallback(() => {
    if (!mounted.current || AppState.currentState !== "active") return false;
    allowNavigation.current = true;
    setNavigationPending(false);
    router.dismissTo("/");
    return true;
  }, [router]);

  useEffect(() => {
    if (!navigationPending) return;
    const resume = () => {
      finishActivationNavigation();
    };
    resume();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") resume();
    });
    return () => subscription.remove();
  }, [finishActivationNavigation, navigationPending]);

  const activateSavedAccount = async (accountId: Account["id"]) => {
    await nativeAuthorityCoordinator.waitForLifecycleLock();
    if (AppState.currentState !== "active") {
      throw new Error("Account selection needs a foreground retry");
    }
    const selected = await selectCurrentAccount(
      database,
      nativeAuthorityCoordinator,
      walletConnect.withdrawAllSessionsForCurrentAccount,
      walletConnect.restoreCurrentAccount,
      accountId,
    );
    if (selected.selected?.id !== accountId) {
      throw new Error("Saved account did not become primary");
    }
    setPendingActivationId(undefined);
    setSelectionCommitted(false);
    if (!finishActivationNavigation() && mounted.current) {
      setNavigationPending(true);
      setMessage("Account selected. Opening wallet when ready.");
    }
  };

  const retryActivation = async () => {
    if (operationPending.current || !pendingActivationId) return;
    operationPending.current = true;
    setAdding(true);
    setMessage(undefined);
    try {
      await activateSavedAccount(pendingActivationId);
    } catch (cause) {
      if (cause instanceof AccountSelectionSettlementPendingError) {
        setSelectionCommitted(true);
        setMessage("Account selected. Finish secure access to continue.");
      } else {
        setMessage(
          "The watch account was saved, but it could not be selected. Try again.",
        );
      }
    } finally {
      operationPending.current = false;
      setAdding(false);
    }
  };

  const addWatchAccount = async () => {
    if (
      operationPending.current ||
      navigationPending ||
      vault.phase !== "ready" ||
      recoveryRequired
    )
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
      setPendingActivationId(resolved.account.id);
      setSelectionCommitted(false);
      try {
        await activateSavedAccount(resolved.account.id);
      } catch (cause) {
        if (cause instanceof AccountSelectionSettlementPendingError) {
          setSelectionCommitted(true);
          setMessage("Account selected. Finish secure access to continue.");
        } else {
          setMessage(
            "The watch account was saved, but it could not be selected. Try again.",
          );
        }
      }
    } catch (cause) {
      if (cause instanceof PendingAccountActivationRequiredError) {
        setPendingActivationId(cause.accountId);
        setSelectionCommitted(false);
        setMessage("Finish selecting the saved account before adding another.");
        return;
      }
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
          message="Setup stopped after a wallet was saved securely. Continue that secure setup before adding another account."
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
            busyLabel={
              selectionCommitted
                ? "Finishing secure access…"
                : pendingActivationId
                  ? "Selecting Watch account…"
                  : "Adding Watch account…"
            }
            disabled={
              navigationPending ||
              (!pendingActivationId &&
                (liveEns.phase === "resolving" || vault.phase !== "ready"))
            }
            label={
              navigationPending
                ? "Opening wallet"
                : selectionCommitted
                  ? "Finish secure access"
                  : pendingActivationId
                    ? "Try selecting the account"
                    : "Add Watch account"
            }
            onPress={() =>
              void (pendingActivationId ? retryActivation() : addWatchAccount())
            }
          />
        </WrenActionShelf>
      }
      backDisabled={adding}
      backLabel="Add account"
      keyboardShouldPersistTaps="handled"
      onBack={leave}
      subtitle="Track a wallet address without signing."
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
      <WrenFormSection title="Account details">
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          editable={
            !adding &&
            !navigationPending &&
            !pendingActivationId &&
            vault.phase === "ready"
          }
          {...(fieldError === undefined ? {} : { error: fieldError })}
          label="Wallet address"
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
          editable={
            !adding &&
            !navigationPending &&
            !pendingActivationId &&
            vault.phase === "ready"
          }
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
      </WrenFormSection>
      {message ? (
        <WrenNotice
          message={message}
          tone={
            navigationPending
              ? "pending"
              : pendingActivationId
                ? "warning"
                : "danger"
          }
          title={
            navigationPending
              ? "Opening wallet"
              : pendingActivationId
                ? "Watch account saved"
                : "Watch account not added"
          }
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
