import { getRandomBytesAsync } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { formatUnits, parseUnits } from "ethers";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";

import {
  listEarnLockedExitHandoffs,
  listEarnWorkflowProgress,
  type EarnWorkflowProgress,
} from "../../adapters/sqlite/earnWorkflowOperations";
import { nativeVault } from "../../adapters/nativeVault/vault";
import { executeQualificationEarnWorkflowStep } from "../../application/earnWorkflowRuntime.native";
import type { Account } from "../../domain/account";
import type {
  EarnAction,
  EarnCatalogDefinition,
  EarnVariantId,
} from "../../domain/earn";
import type { EarnVaultPositionSnapshot } from "../../domain/earnPosition";
import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { useSingleAction } from "../useSingleAction";
import { useSingleNavigation } from "../useSingleNavigation";
import { WrenInput } from "../WrenInput";
import { EarnNotice, EarnSection } from "./EarnPrimitives";

type AvailableAction =
  Exclude<EarnAction, "cancel-cooldown"> | "cancel-cooldown";
type WorkflowAvailability = "checking" | "available" | "unavailable" | "error";
type EarnActionMessage = Readonly<{
  readonly text: string;
  readonly tone: "error" | "neutral";
}>;

function actionsFor(
  vault: EarnCatalogDefinition,
  variantId: EarnVariantId,
): readonly AvailableAction[] {
  if (vault.id === "ethereum-ybold") {
    return variantId === "direct" ? ["stake"] : ["deposit", "withdraw"];
  }
  if (vault.id === "ethereum-yvusd" && variantId === "locked") {
    return ["deposit", "start-cooldown", "cancel-cooldown", "withdraw"];
  }
  return ["deposit", "withdraw"];
}

function actionLabel(action: AvailableAction): string {
  switch (action) {
    case "start-cooldown":
      return "Start cooldown";
    case "cancel-cooldown":
      return "Cancel cooldown";
    case "stake":
      return "Stake";
    case "withdraw":
      return "Withdraw";
    default:
      return "Deposit";
  }
}

function nextProfile(
  progress: EarnWorkflowProgress,
): "approval-exact" | "action" | null {
  if (progress.workflow.state !== "active") return null;
  if (progress.steps.some((step) => step.state !== "confirmed")) return null;
  const hasApproval =
    progress.workflow.request.action === "deposit" ||
    progress.workflow.request.action === "stake" ||
    (progress.workflow.request.vaultId === "ethereum-ybold" &&
      progress.workflow.request.variantId === "staked" &&
      progress.workflow.request.action === "withdraw");
  if (!hasApproval) return progress.steps.length === 0 ? "action" : null;
  if (progress.steps.length === 0) return null;
  const last = progress.steps.at(-1);
  if (!last) return null;
  if (last.profile === "approval-reset") return "approval-exact";
  if (last.profile === "approval-exact") return "action";
  return null;
}

function workflowId(bytes: Uint8Array): `earnwf:${string}` {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16)
    throw new Error("Could not start the Earn workflow.");
  return `earnwf:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

class EarnAmountInputError extends Error {}

function amountBaseUnits(value: string, decimals: number): string {
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(value.trim()))
    throw new EarnAmountInputError("Enter a valid amount.");
  try {
    const amount = parseUnits(value.trim(), decimals);
    if (amount <= 0n)
      throw new EarnAmountInputError("Enter an amount greater than zero.");
    return amount.toString();
  } catch (error) {
    if (error instanceof EarnAmountInputError) throw error;
    throw new EarnAmountInputError("Enter a valid amount.");
  }
}

function amountAssetFor(
  vault: EarnCatalogDefinition,
  variantId: EarnVariantId,
  action: EarnAction,
): Readonly<{ readonly symbol: string; readonly decimals: number }> {
  if (vault.id === "ethereum-ybold") {
    if (variantId === "direct" && action === "stake") {
      return Object.freeze({ symbol: vault.symbol, decimals: vault.decimals });
    }
    if (variantId === "staked" && action === "withdraw") {
      const staked = vault.companions?.find(({ id }) => id === "staked");
      if (staked)
        return Object.freeze({
          symbol: staked.symbol,
          decimals: staked.decimals,
        });
    }
  }
  if (vault.id === "ethereum-yvusd" && variantId === "locked") {
    if (action === "start-cooldown") {
      const locked = vault.companions?.find(({ id }) => id === "locked");
      if (locked)
        return Object.freeze({
          symbol: locked.symbol,
          decimals: locked.decimals,
        });
    }
  }
  return vault.asset;
}

/** Qualification-only action panel. Each tap can sign at most one exact step. */
export function EarnWorkflowActions({
  account,
  onRefresh,
  snapshot,
  variantId,
  vault,
}: Readonly<{
  readonly account: Account | undefined;
  readonly onRefresh: () => void;
  readonly snapshot: EarnVaultPositionSnapshot | undefined;
  readonly variantId: EarnVariantId;
  readonly vault: EarnCatalogDefinition;
}>) {
  const database = useSQLiteContext();
  const navigateOnce = useSingleNavigation();
  const actionGate = useSingleAction();
  const [availability, setAvailability] =
    useState<WorkflowAvailability>("checking");
  const [progress, setProgress] = useState<readonly EarnWorkflowProgress[]>([]);
  const [handoffs, setHandoffs] = useState<
    readonly { parentWorkflowId: `earnwf:${string}` }[]
  >([]);
  const [selectedAction, setSelectedAction] = useState<AvailableAction>(
    () => actionsFor(vault, variantId)[0] ?? "deposit",
  );
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState<EarnActionMessage>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const viewGeneration = useRef(0);
  const attempt = useRef<
    | Readonly<{
        readonly generation: number;
        readonly controller: AbortController;
      }>
    | undefined
  >(undefined);

  const invalidateAttempt = useCallback(() => {
    viewGeneration.current += 1;
    attempt.current?.controller.abort();
    attempt.current = undefined;
    actionGate.release();
    if (mounted.current) setBusy(false);
  }, [actionGate]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      viewGeneration.current += 1;
      attempt.current?.controller.abort();
      attempt.current = undefined;
      actionGate.release();
    };
  }, [actionGate]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") invalidateAttempt();
    });
    return () => subscription.remove();
  }, [invalidateAttempt]);

  const load = useCallback(
    async (generation = viewGeneration.current) => {
      const current = () =>
        mounted.current && viewGeneration.current === generation;
      if (!account || account.type === "watch") {
        if (!current()) return;
        setAvailability("unavailable");
        setProgress([]);
        setHandoffs([]);
        return;
      }
      try {
        setAvailability("checking");
        const status = await nativeVault.getStatus();
        if (!current()) return;
        const capable =
          status.qualificationBuild === true &&
          status.canExecuteEarnWorkflow === true;
        setAvailability(capable ? "available" : "unavailable");
        if (!capable) {
          setProgress([]);
          setHandoffs([]);
          return;
        }
        const [workflows, receipts] = await Promise.all([
          listEarnWorkflowProgress(database, account.id),
          listEarnLockedExitHandoffs(database, account.id),
        ]);
        if (!current()) return;
        setProgress(workflows);
        setHandoffs(
          receipts.map(({ parentWorkflowId }) => ({ parentWorkflowId })),
        );
      } catch {
        if (!current()) return;
        setAvailability("error");
      }
    },
    [account, database],
  );

  useFocusEffect(
    useCallback(() => {
      void load(viewGeneration.current);
      return invalidateAttempt;
    }, [invalidateAttempt, load]),
  );

  const allowed = actionsFor(vault, variantId);
  const currentAction = allowed.includes(selectedAction)
    ? selectedAction
    : (allowed[0] ?? "deposit");
  const matching = progress.find(
    ({ workflow }) =>
      workflow.state === "active" &&
      workflow.request.vaultId === vault.id &&
      workflow.request.variantId === variantId &&
      workflow.request.action === currentAction,
  );
  const resumeProfile = matching ? nextProfile(matching) : null;
  const waiting = matching && resumeProfile === null;
  const hasAmbiguousLockedExitHandoffs =
    vault.id === "ethereum-yvusd" &&
    variantId === "locked" &&
    handoffs.length > 1;
  const lockedExitHandoff =
    vault.id === "ethereum-yvusd" && variantId === "locked"
      ? handoffs.length === 1
        ? handoffs[0]?.parentWorkflowId
        : undefined
      : undefined;

  const run = () => {
    actionGate.run(() => {
      const generation = viewGeneration.current;
      const controller = new AbortController();
      attempt.current?.controller.abort();
      const currentAttempt = Object.freeze({ generation, controller });
      attempt.current = currentAttempt;
      const current = () =>
        mounted.current &&
        viewGeneration.current === generation &&
        attempt.current === currentAttempt &&
        !controller.signal.aborted;
      const settle = () => {
        if (!current()) return;
        attempt.current = undefined;
        setBusy(false);
        actionGate.release();
      };
      if (
        !account ||
        account.type === "watch" ||
        availability !== "available" ||
        busy
      ) {
        settle();
        return;
      }
      setBusy(true);
      setMessage(undefined);
      void (async () => {
        try {
          const handoff =
            currentAction === "withdraw" ? lockedExitHandoff : undefined;
          const childExit = handoff !== undefined;
          const active = childExit ? undefined : matching;
          const requestAction: EarnAction = childExit
            ? "withdraw"
            : currentAction;
          const requestVariant: EarnVariantId = childExit
            ? "unlocked"
            : variantId;
          const stage =
            childExit || variantId !== "locked" || currentAction !== "withdraw"
              ? "single"
              : "locked-unlock";
          const needsAmount = requestAction !== "cancel-cooldown";
          const amountAsset = amountAssetFor(vault, variantId, currentAction);
          const baseUnits = active
            ? active.workflow.request.amountBaseUnits
            : needsAmount
              ? amountBaseUnits(amount, amountAsset.decimals)
              : "0";
          const request =
            active?.workflow.request ??
            Object.freeze({
              vaultId: vault.id,
              variantId: requestVariant,
              action: requestAction,
              stage,
              amountBaseUnits: baseUnits,
            });
          const id =
            active?.workflow.workflowId ??
            workflowId(await getRandomBytesAsync(16));
          if (!current()) return;
          const profile = active ? resumeProfile : "auto";
          if (!profile) {
            setMessage({
              text: "This step is waiting for its transaction result in Activity.",
              tone: "neutral",
            });
            return;
          }
          const result = await executeQualificationEarnWorkflowStep(
            database,
            {
              workflowId: id,
              stepIndex: active?.steps.length ?? 0,
              request,
              profile,
              ...(handoff ? { lockedExitParentWorkflowId: handoff } : {}),
            },
            { signal: controller.signal },
          );
          if (!current()) return;
          setMessage(
            result.outcome === "submitted"
              ? {
                  text: "Submitted. Wait for confirmation in Activity before the next step.",
                  tone: "neutral",
                }
              : result.outcome === "uncertain"
                ? {
                    text: "Submission is uncertain. Check Activity; do not repeat this step.",
                    tone: "error",
                  }
                : {
                    text: "This step was not signed.",
                    tone: "neutral",
                  },
          );
          onRefresh();
          await load(generation);
        } catch (error) {
          if (!current()) return;
          setMessage({
            text:
              error instanceof EarnAmountInputError
                ? error.message
                : "Earn could not prepare this step. Nothing was signed.",
            tone: "error",
          });
        } finally {
          settle();
        }
      })();
    });
  };

  if (!account || account.type === "watch") {
    return (
      <EarnSection label="Actions">
        <EarnNotice text="Choose a local account to use Earn." />
      </EarnSection>
    );
  }
  if (availability === "checking") {
    return (
      <EarnSection aside="Secure review" label="Actions">
        <EarnNotice busy text="Checking action availability…" />
      </EarnSection>
    );
  }
  if (availability === "error") {
    return (
      <EarnSection aside="Secure review" label="Actions">
        <EarnNotice
          text="Action availability could not be checked. Nothing was signed. Reopen this vault to try again."
          tone="error"
        />
      </EarnSection>
    );
  }
  if (availability === "unavailable") {
    return (
      <EarnSection aside="Unavailable" label="Actions">
        <EarnNotice text="This device cannot open secure Earn reviews. Position details remain available." />
      </EarnSection>
    );
  }
  if (vault.chainId !== "eip155:1" || !snapshot) return null;

  const childExit =
    currentAction === "withdraw" && lockedExitHandoff !== undefined;
  const currentActionLabel =
    vault.id === "ethereum-yvusd" &&
    variantId === "locked" &&
    currentAction === "withdraw"
      ? childExit
        ? "Complete exit"
        : "Start exit"
      : actionLabel(currentAction);
  const amountAsset = amountAssetFor(vault, variantId, currentAction);
  const amountSymbol = amountAsset.symbol;
  return (
    <EarnSection label="Actions" aside="Secure review">
      <Text style={styles.disclosure}>
        Built-in vault rules determine each action. Every confirmation is a
        separate transaction; APY is not used to prepare it.
      </Text>
      <View style={styles.choices}>
        {allowed.map((action) => (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: currentAction === action }}
            key={action}
            onPress={() => setSelectedAction(action)}
            style={[
              styles.choice,
              currentAction === action && styles.choiceSelected,
            ]}
          >
            <Text
              style={[
                styles.choiceText,
                currentAction === action && styles.choiceTextSelected,
              ]}
            >
              {vault.id === "ethereum-yvusd" &&
              variantId === "locked" &&
              action === "withdraw"
                ? childExit
                  ? "Complete exit"
                  : "Start exit"
                : actionLabel(action)}
            </Text>
          </Pressable>
        ))}
      </View>
      {childExit ? (
        <EarnNotice text="A prior locked exit is confirmed. Wren will refresh an independent network quote before this final withdrawal." />
      ) : null}
      {hasAmbiguousLockedExitHandoffs && currentAction === "withdraw" ? (
        <EarnNotice
          text="More than one locked-exit receipt is pending. Wren will not choose one automatically."
          tone="warning"
        />
      ) : null}
      {currentAction === "withdraw" && variantId === "locked" && !childExit ? (
        <EarnNotice text="Start exit converts the locked position first. After it confirms, refresh here to withdraw from the receipt-backed yvUSD position." />
      ) : null}
      {currentAction !== "cancel-cooldown" ? (
        <View style={styles.amountRow}>
          <WrenInput
            autoCapitalize="none"
            inputMode="decimal"
            keyboardType="decimal-pad"
            label={`${amountSymbol} amount`}
            onChangeText={setAmount}
            placeholder="0"
            valueRole="technical"
            value={amount}
          />
          {(currentAction === "deposit" || currentAction === "stake") &&
          snapshot.assetBalanceBaseUnits > 0n ? (
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() =>
                setAmount(
                  formatUnits(
                    snapshot.assetBalanceBaseUnits,
                    amountAsset.decimals,
                  ),
                )
              }
              style={({ pressed }) => [
                styles.amountMax,
                pressed && styles.submitPressed,
              ]}
            >
              <Text style={styles.amountMaxText}>
                Use available {amountSymbol}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {waiting ? (
        <EarnNotice
          action={{
            label: "Open Activity",
            onPress: () => navigateOnce("/activity"),
          }}
          text="This workflow is waiting for its submitted transaction to settle. Do not repeat it."
          tone="warning"
        />
      ) : hasAmbiguousLockedExitHandoffs &&
        currentAction === "withdraw" ? null : (
        <Pressable
          accessibilityHint="Opens one native review for this exact step"
          accessibilityRole="button"
          accessibilityState={{ busy }}
          disabled={busy}
          onPress={run}
          style={({ pressed }) => [
            styles.submit,
            (pressed || busy) && styles.submitPressed,
          ]}
        >
          <Text style={styles.submitText}>
            {busy
              ? "Preparing…"
              : resumeProfile
                ? resumeProfile === "approval-exact"
                  ? "Approve exact amount"
                  : "Continue"
                : currentActionLabel}
          </Text>
        </Pressable>
      )}
      {message ? (
        <Text
          accessibilityLiveRegion={
            message.tone === "error" ? "assertive" : "polite"
          }
          {...(message.tone === "error"
            ? { accessibilityRole: "alert" as const }
            : {})}
          style={
            message.tone === "error" ? styles.messageError : styles.message
          }
        >
          {message.text}
        </Text>
      ) : null}
      <Text style={styles.rpc}>
        On-chain checks use your configured Ethereum RPC.
      </Text>
    </EarnSection>
  );
}

const styles = StyleSheet.create({
  disclosure: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: wrenSpace[2] },
  choice: {
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.input,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: wrenSpace[3],
  },
  choiceSelected: {
    backgroundColor: wrenColors.goldSoft,
    borderColor: wrenColors.gold,
  },
  choiceText: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  choiceTextSelected: { color: wrenColors.textPrimary, fontWeight: "700" },
  amountRow: { gap: wrenSpace[1] },
  amountMax: {
    alignSelf: "flex-start",
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: wrenSpace[2],
  },
  amountMaxText: { ...wrenTextStyles.small, color: wrenColors.gold },
  amountLabel: { ...wrenTextStyles.caption, color: wrenColors.textSecondary },
  input: {
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.input,
    borderWidth: StyleSheet.hairlineWidth,
    color: wrenColors.textPrimary,
    fontSize: 17,
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
  },
  submit: {
    alignItems: "center",
    backgroundColor: wrenColors.gold,
    borderRadius: wrenRadii.input,
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: wrenSpace[3],
  },
  submitPressed: { opacity: 0.72 },
  submitText: {
    ...wrenTextStyles.body,
    color: wrenColors.walletCanvas,
    fontWeight: "700",
  },
  message: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  messageError: { ...wrenTextStyles.small, color: wrenColors.danger },
  rpc: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
});
