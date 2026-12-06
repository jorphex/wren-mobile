import { randomUUID } from "expo-crypto";
import { useFocusEffect } from "expo-router";
import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { isProtectedNativePresentationActive } from "../../adapters/nativeVault/nativePresentation";
import { useSingleNavigation } from "../useSingleNavigation";
import { nativeVault } from "../../adapters/nativeVault/vault";
import { computeRpcConfigFingerprint } from "../../adapters/rpc/router";
import {
  readLatestSweepOperation,
  type SweepOperationRecord,
} from "../../adapters/sqlite/sweepOperations";
import { assetPortfolioTokenDefinition } from "../../application/assetPortfolio";
import { nativeAuthorityCoordinator } from "../../application/nativeSecretAccounts";
import { classifyManualRecipientInput } from "../../application/sendRecipient";
import type { SweepExecutionResult } from "../../application/sweepExecution";
import { sweepRemainingSelection } from "../../application/sweepRemainingSelection";
import {
  createAdmittedSweepRuntime,
  SweepRuntimeError,
  type SweepRuntimeQuote,
} from "../../application/sweepRuntime.native";
import { useAssetPortfolio } from "../../application/useAssetPortfolio";
import { networkPresentationName } from "../../design/networkPresentation";
import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../design/wren";
import type { SecretAccount } from "../../domain/account";
import { formatBaseUnits } from "../../domain/balance";
import type { BalancePrivacyScope } from "../../domain/balancePrivacy";
import type { EvmChainConfig } from "../../domain/chain";
import {
  MAX_SWEEP_CALLS,
  SweepError,
  type SweepSelectionInput,
} from "../../domain/sweep";
import {
  maskBalanceValue,
  useBalancePrivacyPresentation,
} from "../assets/useBalancePrivacyPresentation";
import { WrenActionShelf } from "../WrenActionShelf";
import { WrenButton } from "../WrenButton";
import { WrenIcon } from "../WrenIcon";
import { WrenInput } from "../WrenInput";
import { WrenFactRow, WrenFormSection, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";
import { WrenScreen } from "../WrenScreen";
import { WrenStateView } from "../WrenStateView";

const RECEIPT_POLL_MS = 15_000;
type SweepId = SweepOperationRecord["sweepId"];
type QuotedPlan = Readonly<{
  id: SweepId;
  quote: SweepRuntimeQuote;
  started: boolean;
}>;
type Work = "quote" | "review" | "submit" | "discard";
type Currency = Readonly<{ decimals: number; symbol: string }>;

function formatAmount(value: bigint, currency: Currency): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
}

function recoveryMessage({
  outcome,
}: SweepExecutionResult): string | undefined {
  switch (outcome) {
    case "submitted":
    case "uncertain":
    case "already-admitted":
      return undefined;
    case "rejected":
    case "interrupted":
      return "The call review was canceled. Any confirmed transfers remain complete.";
    case "expired":
      return "The review expired. Check current balances and fees before reviewing again.";
    case "changed":
      return "The balances, fees, or network changed. Prepare a fresh review.";
    case "unavailable":
      return "The call could not finish. Check its recorded status before continuing.";
  }
}

export function SweepFlow({
  account,
  chain,
  database,
  onBack,
}: Readonly<{
  account: SecretAccount;
  chain: EvmChainConfig;
  database: SQLiteDatabase;
  onBack: () => void;
}>) {
  const runtime = useMemo(
    () =>
      createAdmittedSweepRuntime({
        database,
        nativeAuthority: nativeAuthorityCoordinator,
        nativeReview: nativeVault,
      }),
    [database],
  );
  const portfolio = useAssetPortfolio(database, true, chain.id);
  const assets =
    portfolio.phase === "ready" &&
    portfolio.portfolio.account?.id === account.id
      ? portfolio.portfolio
      : undefined;
  const tokens = new Map(
    assets?.tokens.map((token) => {
      const definition = assetPortfolioTokenDefinition(token);
      return [definition.contractAddress, definition] as const;
    }),
  );
  const [operation, setOperation] = useState<SweepOperationRecord | null>();
  const [dismissed, setDismissed] = useState<SweepId>();
  const [discardTarget, setDiscardTarget] = useState<SweepOperationRecord>();
  const [plan, setPlan] = useState<QuotedPlan>();
  const [selection, setSelection] = useState<readonly string[]>([]);
  const [recipientText, setRecipientText] = useState("");
  const [work, setWork] = useState<Work>();
  const [message, setMessage] = useState<string>();
  const [readFailed, setReadFailed] = useState(false);
  const [readRevision, setReadRevision] = useState(0);
  const [receiptRevision, setReceiptRevision] = useState(0);
  const [checking, setChecking] = useState(false);
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [nonceConsumedOperationId, setNonceConsumedOperationId] = useState<
    `txop:${string}` | null
  >(null);
  const [foreground, setForeground] = useState(false);
  const navigateOnce = useSingleNavigation();
  const inFlight = useRef<AbortController | undefined>(undefined);
  const submittingSigned = useRef(false);
  const focused = useRef(false);

  const readLatest = useCallback(
    () => readLatestSweepOperation(database, account.address, chain.id),
    [account.address, chain.id, database],
  );
  const cancel = useCallback(() => {
    inFlight.current?.abort();
    runtime.cancel();
  }, [runtime]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      setForeground(AppState.currentState === "active");
      const subscription = AppState.addEventListener("change", (state) => {
        setForeground(state === "active");
        // Native owns its review and Android's device credential prompt; keep
        // durable signed-call submission running if backgrounded.
        if (
          state !== "active" &&
          !isProtectedNativePresentationActive() &&
          !submittingSigned.current
        ) {
          cancel();
          setPlan(undefined);
          setDiscardTarget(undefined);
        }
      });
      return () => {
        focused.current = false;
        setForeground(false);
        submittingSigned.current = false;
        setReviewSubmitting(false);
        setPlan(undefined);
        setDiscardTarget(undefined);
        subscription.remove();
        cancel();
      };
    }, [cancel, setDiscardTarget, setPlan, setReviewSubmitting]),
  );

  useEffect(() => {
    if (!foreground) return;
    let current = true;
    void readLatest().then(
      (persisted) => {
        if (current && !inFlight.current) {
          setOperation(persisted);
          setReadFailed(false);
        }
      },
      () => {
        if (current && !inFlight.current) setReadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [foreground, readLatest, readRevision]);

  const persisted =
    operation && operation.sweepId !== dismissed ? operation : null;
  const pendingId =
    persisted?.recovery.status === "receipt-reconciliation-required"
      ? persisted.sweepId
      : undefined;
  const canLeavePending =
    persisted?.recovery.status === "receipt-reconciliation-required" &&
    persisted.recovery.operationId === nonceConsumedOperationId;

  useEffect(() => {
    if (!foreground || !pendingId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      setChecking(true);
      try {
        const { operation: refreshed, nonceConsumedOperationId } =
          await runtime.checkReceipt(pendingId, controller.signal);
        if (controller.signal.aborted) return;
        setNonceConsumedOperationId(nonceConsumedOperationId);
        if (refreshed) {
          setOperation(refreshed);
          if (
            refreshed.recovery.status !== "receipt-reconciliation-required" ||
            refreshed.recovery.operationId === nonceConsumedOperationId
          )
            return;
        }
      } catch {
        if (controller.signal.aborted) return;
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
      timer = setTimeout(() => void check(), RECEIPT_POLL_MS);
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
      setChecking(false);
      setNonceConsumedOperationId(null);
    };
  }, [foreground, pendingId, receiptRevision, runtime]);

  const draft = plan && !plan.started ? plan : undefined;
  useEffect(() => {
    if (!plan) return;
    const timer = setTimeout(
      () => {
        setPlan(undefined);
        if (draft && !inFlight.current) {
          setMessage(
            "The quote expired. Check current balances and fees again.",
          );
        }
      },
      Math.max(0, plan.quote.evidence.expiresAtMs - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [plan, draft]);

  const displayedQuote = draft ?? (work === "review" ? plan : undefined);
  const displayedEvidence =
    displayedQuote?.quote.evidence ?? persisted?.evidence;
  const privacyScopes: BalancePrivacyScope[] = Array.from(
    new Set([
      ...tokens.keys(),
      ...(displayedEvidence?.tokens.map(({ address }) => address) ?? []),
    ]),
    (address) => ({
      accountId: account.id,
      chainId: chain.id,
      assetId: `${chain.id}/erc20:${address.toLowerCase() as `0x${string}`}`,
    }),
  );
  const privacy = useBalancePrivacyPresentation(database, privacyScopes);
  const tokenHidden = (address: string) =>
    privacy.hiddenAssetIds.has(`${chain.id}/erc20:${address.toLowerCase()}`);
  const amountHidden = (token?: string) =>
    privacy.accountValuesHidden || (token !== undefined && tokenHidden(token));

  const choices =
    assets?.tokens.flatMap((token) => {
      if (
        token.balance.phase !== "ready" ||
        token.balance.snapshot.baseUnits <= 0n
      )
        return [];
      const definition = assetPortfolioTokenDefinition(token);
      return [
        {
          id: definition.contractAddress,
          label: definition.symbol,
          detail: definition.contractAddress,
          amount: maskBalanceValue(
            formatAmount(token.balance.snapshot.baseUnits, definition),
            amountHidden(definition.contractAddress),
          ),
        },
      ];
    }) ?? [];
  if (
    assets?.nativeBalance.phase === "ready" &&
    assets.nativeBalance.snapshot.balance.baseUnits > 0n
  ) {
    choices.push({
      id: "native",
      label: chain.nativeCurrency.symbol,
      detail: "Native currency · sent last",
      amount: maskBalanceValue(
        formatAmount(
          assets.nativeBalance.snapshot.balance.baseUnits,
          chain.nativeCurrency,
        ),
        amountHidden(),
      ),
    });
  }

  const recipient = classifyManualRecipientInput(recipientText);
  const canChoose =
    foreground && !work && !readFailed && operation !== undefined;
  const canQuote =
    canChoose &&
    selection.length > 0 &&
    selection.every((id) => choices.some((choice) => choice.id === id)) &&
    !selection.some((id) => amountHidden(id === "native" ? undefined : id)) &&
    recipient.kind === "address" &&
    recipient.address !== account.address;

  const canShowReview =
    !privacy.accountValuesHidden &&
    !displayedEvidence?.tokens.some(({ address }) => tokenHidden(address));
  const signedRpcChanged =
    persisted?.recovery.status === "await-explicit-exact-submission" &&
    persisted.configFingerprint !==
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      });
  const remaining = persisted ? sweepRemainingSelection(persisted) : null;
  const canReviewRemaining =
    remaining !== null &&
    !privacy.accountValuesHidden &&
    !remaining.tokens.some(tokenHidden);
  const next =
    persisted &&
    plan?.id === persisted.sweepId &&
    runtime.canContinue(persisted)
      ? persisted.recovery.nextIndex
      : null;
  const network = networkPresentationName(chain.id, chain.name);

  const runWork = async (
    kind: Work,
    run: (signal: AbortSignal) => Promise<void>,
  ) => {
    if (
      !focused.current ||
      AppState.currentState !== "active" ||
      inFlight.current
    )
      return;
    const controller = new AbortController();
    inFlight.current = controller;
    setWork(kind);
    setMessage(undefined);
    Keyboard.dismiss();
    try {
      await run(controller.signal);
    } catch (error) {
      if (kind === "review" && focused.current) {
        setPlan(undefined);
        runtime.cancel();
      }
      if (!controller.signal.aborted) {
        setMessage(
          (error instanceof SweepRuntimeError || error instanceof SweepError) &&
            error.code === "unaffordable"
            ? "The account needs more native currency for the fee reserve."
            : kind === "quote"
              ? "Could not verify the selected balances and fees. Refresh assets or try again."
              : "The call could not finish. Check its recorded status before continuing.",
        );
      }
    } finally {
      if (controller.signal.aborted && focused.current) setPlan(undefined);
      if (kind !== "quote" && focused.current) {
        try {
          const updated = await readLatest();
          if (focused.current) {
            setOperation(updated);
            setReadFailed(false);
          }
        } catch {
          if (focused.current) setReadFailed(true);
        }
      }
      inFlight.current = undefined;
      if (focused.current) setWork(undefined);
    }
  };

  const prepare = (input: SweepSelectionInput) =>
    void runWork("quote", async (signal) => {
      runtime.cancel();
      const quote = await runtime.quote(input, { signal });
      if (!signal.aborted)
        setPlan({
          id: `sweep:${randomUUID().replaceAll("-", "")}`,
          quote,
          started: false,
        });
    });

  const review = (candidate: QuotedPlan, index: number) =>
    void runWork("review", async (signal) => {
      setPlan({ ...candidate, started: true });
      submittingSigned.current = false;
      setReviewSubmitting(false);
      try {
        const result = await runtime.executeCall(
          candidate.quote,
          candidate.id,
          index,
          {
            signal,
            onSubmitting: () => {
              submittingSigned.current = true;
              if (focused.current) setReviewSubmitting(true);
            },
          },
        );
        if (signal.aborted) return;
        if (result.outcome !== "submitted" || !result.sweep) {
          setPlan(undefined);
          runtime.cancel();
        }
        setMessage(recoveryMessage(result));
      } finally {
        submittingSigned.current = false;
        if (focused.current) setReviewSubmitting(false);
      }
    });

  const startNew = () => {
    runtime.cancel();
    setDismissed(persisted?.sweepId);
    setPlan(undefined);
    setSelection([]);
    setRecipientText("");
    setMessage(undefined);
    portfolio.refresh();
  };

  let action: React.ReactNode;
  if (work) {
    action = (
      <>
        <WrenButton
          busy
          busyLabel={
            work === "quote"
              ? "Checking balances and fees…"
              : work === "submit" || reviewSubmitting
                ? "Submitting signed call…"
                : work === "discard"
                  ? "Discarding signed call…"
                  : "Preparing call review…"
          }
          label="Sweep"
          onPress={() => undefined}
        />
        {work !== "submit" && !reviewSubmitting ? (
          <WrenButton label="Cancel" onPress={cancel} variant="secondary" />
        ) : null}
      </>
    );
  } else if (draft) {
    action = (
      <>
        <WrenButton
          disabled={!canChoose || !canShowReview}
          label="Review call 1"
          onPress={() => review(draft, 0)}
        />
        <WrenButton
          label="Discard quote"
          onPress={() => {
            setPlan(undefined);
            runtime.cancel();
          }}
          variant="secondary"
        />
      </>
    );
  } else if (persisted) {
    const { recovery } = persisted;
    if (pendingId) {
      action = (
        <>
          {canLeavePending ? (
            <WrenButton
              disabled={!canChoose}
              label="Start a new sweep"
              onPress={startNew}
            />
          ) : null}
          <WrenButton
            busy={checking}
            busyLabel="Checking receipt…"
            disabled={!canChoose}
            label="Check status"
            onPress={() => setReceiptRevision((value) => value + 1)}
            variant={canLeavePending ? "secondary" : "primary"}
          />
        </>
      );
    } else if (recovery.status === "await-explicit-exact-submission") {
      action = (
        <>
          <WrenButton
            disabled={!canChoose || !canShowReview || signedRpcChanged}
            label="Submit signed call"
            onPress={() =>
              void runWork("submit", async (signal) => {
                submittingSigned.current = true;
                try {
                  const result = await runtime.submitSignedCall(
                    persisted,
                    signal,
                  );
                  if (!signal.aborted) setMessage(recoveryMessage(result));
                } finally {
                  submittingSigned.current = false;
                }
              })
            }
          />
          <WrenButton
            disabled={!canChoose}
            label="Discard signed call"
            onPress={() => setDiscardTarget(persisted)}
            variant="secondary"
          />
        </>
      );
    } else if (recovery.status === "completed" || remaining) {
      action = (
        <>
          {remaining ? (
            <WrenButton
              disabled={!canChoose || !canReviewRemaining}
              label={
                next !== null
                  ? `Review call ${next + 1}`
                  : "Check remaining transfers"
              }
              onPress={() => {
                if (plan && next !== null && runtime.canContinue(persisted))
                  review(plan, next);
                else prepare(remaining);
              }}
            />
          ) : null}
          <WrenButton
            disabled={!canChoose}
            label="Start a new sweep"
            onPress={startNew}
            variant="secondary"
          />
        </>
      );
    }
  } else if (operation !== undefined) {
    action = (
      <WrenButton
        disabled={!canQuote}
        label="Check balances and fees"
        onPress={() => {
          if (!canQuote) return;
          void prepare({
            account: account.address,
            chainId: chain.id,
            recipient: recipient.address,
            tokens: selection.filter((id) => id !== "native"),
            includeNative: selection.includes("native"),
          });
        }}
      />
    );
  }

  return (
    <WrenScreen
      actionShelf={
        action ? <WrenActionShelf>{action}</WrenActionShelf> : undefined
      }
      onBack={onBack}
      title="Sweep assets"
    >
      <View style={styles.flow}>
        <WrenLedgerSection>
          <WrenFactRow
            label="From"
            value={account.address}
            valueRole="technical"
          />
          <WrenFactRow label="Network" value={network} />
        </WrenLedgerSection>
        <WrenNotice
          message="Each call needs its own review. Completed transfers remain if you stop or a later call fails."
          title="Separate transfers"
          tone="info"
        />
        {message ? (
          <WrenNotice title="Sweep update" message={message} tone="warning" />
        ) : null}
        {privacy.accountValuesHidden ||
        (!canShowReview && displayedEvidence) ? (
          <WrenNotice
            title="Balances hidden"
            message="Show the selected balances in Wallet to review their full amounts."
          />
        ) : null}
        {readFailed ? (
          <WrenStateView
            actionLabel="Try again"
            kind="error"
            message="Sweep records could not be read. Check them before starting another transfer."
            onAction={() => setReadRevision((value) => value + 1)}
            title="Sweep status unavailable"
          />
        ) : operation === undefined ? (
          <WrenStateView
            kind="loading"
            message="Checking for existing transfers."
            title="Loading Sweep…"
          />
        ) : displayedEvidence ? (
          <>
            {persisted ? (
              <SweepProgress
                operation={persisted}
                nonceConsumed={canLeavePending}
                onOpenOperation={(id) =>
                  navigateOnce({
                    pathname: "/activity/[operationId]",
                    params: { operationId: id },
                  })
                }
                signedRpcChanged={signedRpcChanged}
              />
            ) : null}
            <WrenLedgerSection
              title={displayedQuote ? "Review plan" : "Sweep plan"}
            >
              <WrenFactRow
                label="Recipient"
                value={displayedEvidence.recipient}
                valueRole="technical"
              />
              {displayedEvidence.tokens.map(({ address, balance }, index) => {
                const token = tokens.get(address);
                const decimals = displayedQuote?.quote.tokenDecimals[index];
                const amount =
                  decimals === undefined
                    ? `${balance} base units`
                    : formatBaseUnits(balance, decimals);
                return (
                  <WrenFactRow
                    detail={address}
                    key={address}
                    label={`${index + 1}. ${token?.symbol ?? "Token"}`}
                    value={maskBalanceValue(amount, amountHidden(address))}
                  />
                );
              })}
              {displayedEvidence.native.selected ? (
                <WrenFactRow
                  label={`${displayedEvidence.calls.length}. Native currency`}
                  value={maskBalanceValue(
                    formatAmount(
                      displayedEvidence.native.value,
                      chain.nativeCurrency,
                    ),
                    amountHidden(),
                  )}
                />
              ) : null}
              <WrenFactRow
                label="Maximum fee reserve"
                value={maskBalanceValue(
                  formatAmount(
                    displayedEvidence.maximumFee,
                    chain.nativeCurrency,
                  ),
                  amountHidden(),
                )}
              />
            </WrenLedgerSection>
          </>
        ) : (
          <>
            <WrenFormSection title="Recipient">
              <WrenInput
                autoCapitalize="none"
                autoCorrect={false}
                editable={canChoose}
                {...(recipientText.length > 0 &&
                (recipient.kind !== "address" ||
                  recipient.address === account.address)
                  ? {
                      error:
                        "Enter a valid EVM address different from this wallet.",
                    }
                  : {})}
                label="Recipient address"
                labelVisible={false}
                maxLength={80}
                onChangeText={setRecipientText}
                placeholder="0x…"
                value={recipientText}
                valueRole="technical"
              />
            </WrenFormSection>
            <WrenFormSection
              title={`Assets · ${selection.length} of ${MAX_SWEEP_CALLS} selected`}
            >
              {portfolio.phase === "loading" ? (
                <Text style={wrenTextStyles.small}>Loading balances…</Text>
              ) : choices.length === 0 ? (
                <Text style={wrenTextStyles.small}>
                  {portfolio.phase === "error"
                    ? "Balances could not be loaded."
                    : "No positive balances available to sweep."}
                </Text>
              ) : null}
              {portfolio.phase === "ready" && portfolio.cached ? (
                <Text style={wrenTextStyles.small}>
                  Last known balances. The quote checks current balances.
                </Text>
              ) : null}
              {choices.map((choice) => {
                const selected = selection.includes(choice.id);
                const disabled =
                  !canChoose ||
                  amountHidden(
                    choice.id === "native" ? undefined : choice.id,
                  ) ||
                  (!selected && selection.length >= MAX_SWEEP_CALLS);
                return (
                  <Pressable
                    accessibilityLabel={`${choice.label}, ${choice.detail}, ${choice.amount}`}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected, disabled }}
                    disabled={disabled}
                    key={choice.id}
                    onPress={() =>
                      setSelection((current) =>
                        current.includes(choice.id)
                          ? current.filter((id) => id !== choice.id)
                          : current.length < MAX_SWEEP_CALLS
                            ? [...current, choice.id]
                            : current,
                      )
                    }
                    style={styles.asset}
                  >
                    <View
                      style={[styles.checkbox, selected && styles.selected]}
                    >
                      {selected ? (
                        <WrenIcon
                          name="check"
                          size={14}
                          color={wrenColors.gold}
                        />
                      ) : null}
                    </View>
                    <View style={styles.assetCopy}>
                      <Text style={wrenTextStyles.body}>
                        {choice.label} · {choice.amount}
                      </Text>
                      <Text style={wrenTextStyles.small}>{choice.detail}</Text>
                    </View>
                  </Pressable>
                );
              })}
              <WrenButton
                disabled={!canChoose}
                label="Refresh assets"
                onPress={portfolio.refresh}
                variant="secondary"
              />
            </WrenFormSection>
          </>
        )}
      </View>
      <WrenReviewOverlay
        confirmLabel="Discard signed call"
        consequence="You will need a fresh review and signature to continue. Confirmed transfers remain complete."
        kind="destructive"
        onCancel={() => setDiscardTarget(undefined)}
        onConfirm={() => {
          if (!discardTarget) return;
          setDiscardTarget(undefined);
          void runWork("discard", async (signal) => {
            await runtime.discardSignedCall(discardTarget, signal);
            if (!signal.aborted) setPlan(undefined);
          });
        }}
        title="Discard this signed call?"
        visible={discardTarget !== undefined}
      />
    </WrenScreen>
  );
}

function SweepProgress({
  operation,
  nonceConsumed,
  onOpenOperation,
  signedRpcChanged,
}: {
  readonly operation: SweepOperationRecord;
  readonly nonceConsumed: boolean;
  readonly onOpenOperation?: (operationId: string) => void;
  readonly signedRpcChanged: boolean;
}) {
  const { recovery, evidence } = operation;
  const count = `${recovery.confirmedCount} of ${evidence.calls.length} calls confirmed.`;
  switch (recovery.status) {
    case "completed":
      return (
        <WrenNotice title="Sweep complete" message={count} tone="success" />
      );
    case "receipt-reconciliation-required": {
      if (nonceConsumed)
        return (
          <WrenNotice
            title="Sweep call could not be confirmed"
            message={`${count} The network has used this call's nonce. Start a new sweep with current balances or check the original call in Activity.`}
            tone="uncertain"
          >
            {recovery.operationId && onOpenOperation ? (
              <WrenButton
                label="View in Activity"
                onPress={() => onOpenOperation(recovery.operationId!)}
                variant="secondary"
              />
            ) : null}
          </WrenNotice>
        );
      const submitted =
        operation.calls[recovery.nextIndex]?.state === "submitted";
      return (
        <WrenNotice
          title={
            submitted
              ? "Waiting for a confirmed receipt"
              : "Submission uncertain"
          }
          message={`${count} Checking the network for call ${recovery.nextIndex + 1}.`}
          tone={submitted ? "pending" : "uncertain"}
        />
      );
    }
    case "await-explicit-exact-submission":
      return (
        <WrenNotice
          title="Signed call is waiting"
          message={`${count} ${signedRpcChanged ? "The RPC changed. Discard the signed call to review a fresh quote, or restore the original RPC to submit it." : "Submit the previously reviewed call or discard it to review a fresh quote."}`}
          tone="uncertain"
        />
      );
    case "confirmed-reverted":
      return (
        <WrenNotice
          title={`Call ${recovery.nextIndex + 1} reverted`}
          message={`${count} Check balances before reviewing the remaining transfers.`}
          tone="warning"
        />
      );
    case "stopped-requires-fresh-review":
      return operation.calls[recovery.nextIndex]?.state === "reviewing" ? (
        <WrenNotice
          title="Waiting for the recorded review to settle"
          message={count}
          tone="pending"
        />
      ) : (
        <WrenNotice
          title={
            recovery.confirmedCount > 0
              ? "Sweep partially complete"
              : "Sweep stopped"
          }
          message={`${count} The next call is waiting for your review.`}
        />
      );
  }
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[4] },
  asset: {
    alignItems: "center",
    borderColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: wrenTargets.action,
    paddingVertical: wrenSpace[2],
  },
  checkbox: {
    alignItems: "center",
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    height: 22,
    justifyContent: "center",
    width: 22,
  },
  selected: { borderColor: wrenColors.gold },
  assetCopy: { flex: 1, gap: wrenSpace[1] },
});
