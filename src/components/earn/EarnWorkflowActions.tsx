import { getRandomBytesAsync } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import { formatUnits, parseUnits } from "ethers";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { usePublicDatabase } from "../PublicDatabaseProvider";
import {
  listEarnLockedExitHandoffs,
  listEarnWorkflowProgress,
  type EarnWorkflowProgress,
} from "../../adapters/sqlite/earnWorkflowOperations";
import { nativeVault } from "../../adapters/nativeVault/vault";
import { executeQualificationEarnWorkflowStep } from "../../application/earnWorkflowRuntime.native";
import { EarnWorkflowCoordinatorError } from "../../application/earnWorkflowCoordinator";
import { EarnWorkflowPreflightError } from "../../application/earnWorkflowPreflight";
import type { Account } from "../../domain/account";
import type {
  EarnAction,
  EarnCatalogDefinition,
  EarnVariantId,
} from "../../domain/earn";
import type { EarnVaultPositionSnapshot } from "../../domain/earnPosition";
import type { EarnCatalogMetadataEvidence } from "../../ports/earnCatalogMetadata";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { useSingleAction } from "../useSingleAction";
import { useSingleNavigation } from "../useSingleNavigation";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";
import { WrenSelectionGroup, WrenSelectionOption } from "../WrenSelection";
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

const ACTION_LABELS: Readonly<Record<AvailableAction, string>> = {
  "start-cooldown": "Start cooldown",
  "cancel-cooldown": "Cancel cooldown",
  stake: "Stake",
  withdraw: "Withdraw",
  deposit: "Deposit",
};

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

function preparationFailureMessage(error: unknown): string {
  if (error instanceof EarnAmountInputError) return error.message;
  if (
    error instanceof EarnWorkflowPreflightError &&
    error.code === "evidence-mismatch"
  ) {
    return "Balance or position changed. Refresh and try again.";
  }
  if (error instanceof EarnWorkflowCoordinatorError) {
    if (error.code === "metadata-unavailable") {
      return "Vault data is temporarily unavailable. Refresh and try again.";
    }
    if (
      error.code === "authority-changed" ||
      error.code === "network-changed" ||
      error.code === "anchor-changed"
    ) {
      return "Account or network changed. Review again.";
    }
    if (error.code === "rpc-failed") return "Network unavailable. Try again.";
  }
  return "Could not prepare this step. Try again.";
}

function cooldownStatus(
  snapshot: EarnVaultPositionSnapshot,
  variantId: EarnVariantId,
): string | undefined {
  const cooldown = snapshot.variants.find(
    ({ id }) => id === variantId,
  )?.cooldown;
  if (!cooldown || cooldown.status === "none") return undefined;
  if (cooldown.status === "expired") {
    return "Exit window ended. Start a new exit.";
  }
  const timestamp =
    cooldown.status === "cooling-down"
      ? cooldown.cooldownEnd
      : cooldown.windowEnd;
  const milliseconds = Number(timestamp) * 1_000;
  const date = Number.isSafeInteger(milliseconds)
    ? new Date(milliseconds).toLocaleString()
    : "the recorded time";
  return cooldown.status === "cooling-down"
    ? `Exit unlocks ${date}.`
    : `Exit ready until ${date}.`;
}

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
  metadata,
  onRefresh,
  snapshot,
  valuesHidden = true,
  variantId,
  vault,
}: Readonly<{
  readonly account: Account | undefined;
  readonly metadata: EarnCatalogMetadataEvidence | undefined;
  readonly onRefresh: () => void;
  readonly snapshot: EarnVaultPositionSnapshot | undefined;
  readonly valuesHidden?: boolean;
  readonly variantId: EarnVariantId;
  readonly vault: EarnCatalogDefinition;
}>) {
  const largeText = useWrenLargeTextLayout();
  const { width } = useWindowDimensions();
  const compactAmount = !largeText && width >= 360;
  const database = usePublicDatabase();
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
  const [amountUsesMax, setAmountUsesMax] = useState(false);
  const [message, setMessage] = useState<EarnActionMessage>();
  const [busy, setBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const mounted = useRef(false);
  const viewGeneration = useRef(0);
  const attempt = useRef<
    | Readonly<{
        readonly generation: number;
        readonly controller: AbortController;
      }>
    | undefined
  >(undefined);

  // A Max-derived value must never be parsed or submitted while account values
  // are hidden. It becomes available again only after the user explicitly
  // reveals account values; manual input never carries Max provenance.
  const effectiveAmount = valuesHidden && amountUsesMax ? "" : amount;

  const invalidateAttempt = useCallback(() => {
    viewGeneration.current += 1;
    attempt.current?.controller.abort();
    attempt.current = undefined;
    actionGate.release();
    if (mounted.current) {
      setBusy(false);
      setSubmitting(false);
    }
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
  const waitingOperationId = matching?.steps.at(-1)?.operationId;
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
        setSubmitting(false);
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
              ? amountBaseUnits(effectiveAmount, amountAsset.decimals)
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
            setMessage(undefined);
            return;
          }
          const result = await executeQualificationEarnWorkflowStep(
            database,
            {
              workflowId: id,
              stepIndex: active?.steps.length ?? 0,
              request,
              profile,
              ...(metadata ? { metadata } : {}),
              ...(handoff ? { lockedExitParentWorkflowId: handoff } : {}),
            },
            {
              signal: controller.signal,
              onSubmitting: () => {
                if (current()) setSubmitting(true);
              },
            },
          );
          if (!current()) return;
          if (
            result.outcome === "submitted" ||
            result.outcome === "uncertain"
          ) {
            setMessage(undefined);
            navigateOnce({
              pathname: "/activity/[operationId]",
              params: { operationId: result.operation.operationId },
            });
          } else if (result.outcome === "expired") {
            setMessage({
              text: "The review expired before signing. Review again to refresh fees.",
              tone: "neutral",
            });
          } else if (result.outcome === "rejected") {
            setMessage({
              text: "Step cancelled. Nothing was signed.",
              tone: "neutral",
            });
          } else {
            setMessage({
              text: "Review closed before signing.",
              tone: "neutral",
            });
          }
          onRefresh();
          await load(generation);
        } catch (error) {
          if (!current()) return;
          setMessage({
            text: preparationFailureMessage(error),
            tone: "error",
          });
        } finally {
          settle();
        }
      })();
    });
  };

  // The Account card already makes watch-only authority clear. An empty
  // Actions heading and instruction only adds a dead-end section.
  if (!account || account.type === "watch") return null;
  if (!snapshot) return null;
  if (availability === "checking") {
    return (
      <EarnSection flow label="Actions">
        <EarnNotice busy text="Checking action availability…" />
      </EarnSection>
    );
  }
  if (availability === "error") {
    return (
      <EarnSection flow label="Actions">
        <EarnNotice
          action={{ label: "Try again", onPress: () => void load() }}
          text="Couldn’t load Earn actions."
          tone="error"
        />
      </EarnSection>
    );
  }
  if (availability === "unavailable") {
    return (
      <EarnSection aside="Unavailable" flow label="Actions">
        <EarnNotice text="Earn actions aren’t available on this device." />
      </EarnSection>
    );
  }
  const childExit =
    currentAction === "withdraw" && lockedExitHandoff !== undefined;
  const currentActionLabel =
    vault.id === "ethereum-yvusd" &&
    variantId === "locked" &&
    currentAction === "withdraw"
      ? childExit
        ? "Complete exit"
        : "Start exit"
      : ACTION_LABELS[currentAction];
  const amountAsset = amountAssetFor(vault, variantId, currentAction);
  const amountSymbol = amountAsset.symbol;
  const cooldown = cooldownStatus(snapshot, variantId);
  return (
    <EarnSection label="Actions" flow>
      <WrenSelectionGroup style={styles.choices}>
        {allowed.map((action) => (
          <WrenSelectionOption
            compact
            key={action}
            label={
              vault.id === "ethereum-yvusd" &&
              variantId === "locked" &&
              action === "withdraw"
                ? childExit
                  ? "Complete exit"
                  : "Start exit"
                : ACTION_LABELS[action]
            }
            onPress={() => setSelectedAction(action)}
            selected={currentAction === action}
            style={[styles.choice, largeText && styles.choiceLargeText]}
          />
        ))}
      </WrenSelectionGroup>
      {cooldown ? <Text style={styles.progress}>{cooldown}</Text> : null}
      {resumeProfile ? (
        <Text style={styles.progress}>
          {resumeProfile === "approval-exact"
            ? "Next: approve the exact amount."
            : `Approval confirmed. Next: ${currentActionLabel.toLowerCase()}.`}
        </Text>
      ) : null}
      {hasAmbiguousLockedExitHandoffs && currentAction === "withdraw" ? (
        <EarnNotice
          action={{
            label: "Open Activity",
            onPress: () => navigateOnce("/activity"),
          }}
          text="You have more than one exit in progress. Open Activity to continue the one you want."
          tone="warning"
        />
      ) : null}
      {currentAction !== "cancel-cooldown" ? (
        !childExit && matching ? (
          <View style={styles.amountRow}>
            <View style={styles.amountInput}>
              <WrenInput
                editable={false}
                label={`${amountSymbol} amount (in progress)`}
                valueRole="technical"
                value={formatUnits(
                  BigInt(matching.workflow.request.amountBaseUnits),
                  amountAsset.decimals,
                )}
              />
            </View>
          </View>
        ) : (
          <View
            style={[styles.amountRow, compactAmount && styles.amountRowCompact]}
          >
            <View style={styles.amountInput}>
              <WrenInput
                autoCapitalize="none"
                inputMode="decimal"
                keyboardType="decimal-pad"
                label={`${amountSymbol} amount`}
                onChangeText={(value) => {
                  setAmountUsesMax(false);
                  setAmount(value);
                }}
                placeholder="0"
                valueRole="technical"
                value={effectiveAmount}
              />
            </View>
            {(currentAction === "deposit" || currentAction === "stake") &&
            !valuesHidden &&
            snapshot.assetBalanceBaseUnits > 0n ? (
              <WrenButton
                accessibilityLabel={`Use available ${amountSymbol}`}
                disabled={busy}
                label="Use max"
                onPress={() => {
                  setAmountUsesMax(true);
                  setAmount(
                    formatUnits(
                      snapshot.assetBalanceBaseUnits,
                      amountAsset.decimals,
                    ),
                  );
                }}
                variant="secondary"
              />
            ) : null}
          </View>
        )
      ) : null}
      {waiting ? (
        <EarnNotice
          action={{
            label: waitingOperationId ? "View transaction" : "Open Activity",
            onPress: () =>
              waitingOperationId
                ? navigateOnce({
                    pathname: "/activity/[operationId]",
                    params: { operationId: waitingOperationId },
                  })
                : navigateOnce("/activity"),
          }}
          text="Waiting for this step to confirm."
        />
      ) : hasAmbiguousLockedExitHandoffs &&
        currentAction === "withdraw" ? null : (
        <WrenButton
          accessibilityHint="Opens transaction review for this step"
          busy={busy}
          busyLabel={submitting ? "Submitting…" : "Preparing…"}
          disabled={busy}
          label={
            resumeProfile
              ? resumeProfile === "approval-exact"
                ? "Approve exact amount"
                : "Continue"
              : currentActionLabel
          }
          onPress={run}
        />
      )}
      {message ? (
        <EarnNotice
          text={message.text}
          tone={message.tone === "error" ? "error" : "neutral"}
        />
      ) : null}
    </EarnSection>
  );
}

const styles = StyleSheet.create({
  choices: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[2],
  },
  choice: {
    flexBasis: "47%",
    flexGrow: 1,
  },
  choiceLargeText: { width: "100%" },
  amountRow: { gap: wrenSpace[2] },
  amountRowCompact: { alignItems: "flex-end", flexDirection: "row" },
  amountInput: { flex: 1, minWidth: 0 },
  progress: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
  },
});
