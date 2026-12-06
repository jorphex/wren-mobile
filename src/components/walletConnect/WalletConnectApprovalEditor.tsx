import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";

import type {
  WalletConnectApprovalPresenter,
  WalletConnectApprovalReview,
} from "../../application/walletCallRuntime.native";
import { wrenSpace } from "../../design/wren";
import { formatBaseUnits } from "../../domain/balance";
import { parseNativeSendAmount } from "../../domain/send";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";
import { WrenFactRow, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";
import { useAppPrivacyCovered } from "../privacy/AppPrivacyCover";

type PendingApproval = Readonly<{
  id: number;
  review: WalletConnectApprovalReview;
  finish(amount?: bigint): void;
}>;

export function useWalletConnectApprovalEditor() {
  const pending = useRef<PendingApproval | undefined>(undefined);
  const nextId = useRef(0);
  const [editor, setEditor] = useState<PendingApproval>();
  const present = useCallback<WalletConnectApprovalPresenter>(
    (review, signal) =>
      new Promise((resolve) => {
        const timeout = Math.min(30_000, review.expiresAt * 1_000 - Date.now());
        if (
          pending.current ||
          signal.aborted ||
          timeout <= 0 ||
          AppState.currentState !== "active"
        ) {
          resolve(undefined);
          return;
        }
        const cancel = () => entry.finish();
        const timer = setTimeout(cancel, timeout);
        const entry: PendingApproval = {
          id: ++nextId.current,
          review,
          finish(amount) {
            if (pending.current !== entry) return;
            pending.current = undefined;
            clearTimeout(timer);
            signal.removeEventListener("abort", cancel);
            setEditor(undefined);
            resolve(
              signal.aborted || AppState.currentState !== "active"
                ? undefined
                : amount,
            );
          },
        };
        pending.current = entry;
        signal.addEventListener("abort", cancel, { once: true });
        setEditor(entry);
      }),
    [],
  );
  useEffect(() => () => pending.current?.finish(), []);
  return { present, editor };
}

export function WalletConnectApprovalEditor({
  editor,
  coveredByReview,
}: Readonly<{ editor: PendingApproval; coveredByReview: boolean }>) {
  const { review, finish } = editor;
  const covered = useAppPrivacyCovered();
  const [text, setText] = useState("");
  const [reading, setReading] = useState(false);
  const [balanceUnavailable, setBalanceUnavailable] = useState(false);
  const decimals = review.token.decimals;
  let amount: bigint | undefined;
  try {
    amount =
      text === "" ? review.amount : parseNativeSendAmount(text, decimals);
    if (amount > review.amount) amount = undefined;
  } catch {
    // Keep the editor open on invalid or out-of-range input.
  }
  useEffect(() => {
    if (covered) finish();
  }, [covered, finish]);

  const applyBalance = async () => {
    setReading(true);
    setBalanceUnavailable(false);
    try {
      const balance = await review.loadBalance();
      if (balance === undefined || balance > review.amount)
        setBalanceUnavailable(true);
      else setText(formatBaseUnits(balance, decimals));
    } catch {
      setBalanceUnavailable(true);
    } finally {
      setReading(false);
    }
  };
  const requested =
    review.amount === (1n << 256n) - 1n
      ? "Unlimited"
      : `${formatBaseUnits(review.amount, decimals)} ${review.token.symbol}`;
  return (
    <WrenReviewOverlay
      title="Set spending limit"
      visible={!covered && !coveredByReview}
      onCancel={() => finish()}
      onConfirm={() => {
        if (amount !== undefined) finish(amount);
      }}
      confirmLabel="Review transaction"
      confirmDisabled={amount === undefined || reading}
      cancelLabel="Decline"
      consequence="Next, you’ll review and confirm the transaction before signing."
    >
      <View style={{ gap: wrenSpace[3] }}>
        <WrenLedgerSection title="Requested approval">
          <WrenFactRow label="Network" value={review.chainName} />
          <WrenFactRow label="Token" value={review.token.symbol} />
          <WrenFactRow
            label="Contract"
            stacked
            value={review.token.contractAddress}
            valueRole="technical"
          />
          <WrenFactRow
            label="Spender"
            stacked
            value={review.spender}
            valueRole="technical"
          />
          <WrenFactRow label="Requested limit" value={requested} />
        </WrenLedgerSection>
        <WrenInput
          label={`Smaller limit in ${review.token.symbol}`}
          placeholder="Use requested limit"
          keyboardType="decimal-pad"
          editable={!reading}
          maxLength={80}
          value={text}
          onChangeText={setText}
          {...(amount === undefined && {
            error: "Enter a valid amount up to the requested limit.",
          })}
        />
        <WrenButton
          label="Use balance"
          variant="secondary"
          busy={reading}
          onPress={() => void applyBalance()}
        />
        {balanceUnavailable ? (
          <WrenNotice
            title="Balance unavailable"
            message="Couldn’t fill your balance. Make sure balances are visible and within the requested limit."
            tone="info"
          />
        ) : null}
      </View>
    </WrenReviewOverlay>
  );
}
