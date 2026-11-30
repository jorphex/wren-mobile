import type { ActivityDetail } from "../../application/activityDetail";
import type { TransactionReplacementAttempt } from "../../adapters/sqlite/transactionReplacement";

const STANDARD_STEPS = [
  "Signed",
  "Submitted",
  "Confirming",
  "Confirmed",
] as const;
const UNCERTAIN_STEPS = [
  "Signed",
  "Checking",
  "Confirming",
  "Confirmed",
] as const;
const FAILED_STEPS = ["Signed", "Submitted", "Confirming", "Failed"] as const;

export type TransactionLifecycleStatus =
  ActivityDetail["status"] | "submitting";

export interface TransactionLifecyclePresentation {
  readonly detail: string;
  readonly position: number;
  readonly steps: readonly string[];
  readonly title: string;
  readonly tone: "danger" | "muted" | "pending" | "success" | "warning";
}

export function transactionLifecyclePresentation(
  status: TransactionLifecycleStatus,
  chainName: string,
  confirmations: bigint | null,
): TransactionLifecyclePresentation {
  switch (status) {
    case "submitting":
      return Object.freeze({
        detail: "Waiting for the network to accept the signed transaction.",
        position: 0,
        steps: STANDARD_STEPS,
        title: "Submitting",
        tone: "pending",
      });
    case "signed":
      return Object.freeze({
        detail: "Signed on this device. Not sent yet.",
        position: 0,
        steps: STANDARD_STEPS,
        title: "Ready to submit",
        tone: "pending",
      });
    case "uncertain":
      return Object.freeze({
        detail: "Checking the exact transaction hash. Do not retry yet.",
        position: 1,
        steps: UNCERTAIN_STEPS,
        title: "Submission uncertain",
        tone: "warning",
      });
    case "submitted":
      return Object.freeze({
        detail: "Sent to the network. Waiting for a receipt.",
        position: 2,
        steps: STANDARD_STEPS,
        title: "Confirming",
        tone: "pending",
      });
    case "confirmed": {
      const count = confirmations ?? 0n;
      return Object.freeze({
        detail: `${count.toString()} ${count === 1n ? "confirmation" : "confirmations"} observed on ${chainName}.`,
        position: 3,
        steps: STANDARD_STEPS,
        title: "Confirmed",
        tone: "success",
      });
    }
    case "failed":
      return Object.freeze({
        detail: `The receipt reports a failed transaction on ${chainName}.`,
        position: 3,
        steps: FAILED_STEPS,
        title: "Transaction failed",
        tone: "danger",
      });
    case "reorged":
      return Object.freeze({
        detail: "The earlier receipt changed or disappeared.",
        position: 2,
        steps: STANDARD_STEPS,
        title: "Network record changed",
        tone: "warning",
      });
    case "monitoring-stopped":
      return Object.freeze({
        detail: "Wren stopped checking after 30 days.",
        position: 2,
        steps: STANDARD_STEPS,
        title: "Tracking stopped",
        tone: "muted",
      });
    case "interrupted":
      return Object.freeze({
        detail: "Review ended without a recorded completion.",
        position: -1,
        steps: STANDARD_STEPS,
        title: "Review closed",
        tone: "muted",
      });
  }
}

const REPLACEMENT_STEPS = [
  "Original",
  "Replacement",
  "Confirming",
  "Settled",
] as const;

export function replacementLifecyclePresentation(
  attempt: TransactionReplacementAttempt,
): TransactionLifecyclePresentation {
  const action =
    attempt.replacementKind === "cancel" ? "Cancel attempt" : "Speed-up";
  if (attempt.state === "confirmed") {
    return Object.freeze({
      detail: `${action} won the nonce and received a network receipt.`,
      position: 3,
      steps: REPLACEMENT_STEPS,
      title: "Replacement confirmed",
      tone: "success",
    });
  }
  if (attempt.state === "original-confirmed") {
    return Object.freeze({
      detail: "The original transaction won the nonce and confirmed first.",
      position: 3,
      steps: REPLACEMENT_STEPS,
      title: "Original confirmed first",
      tone: "success",
    });
  }
  if (attempt.state === "interrupted") {
    return Object.freeze({
      detail: `${action} was not signed or sent. The original remains unchanged.`,
      position: 0,
      steps: REPLACEMENT_STEPS,
      title: "Replacement stopped",
      tone: "muted",
    });
  }
  if (attempt.state === "signed-resolution-required") {
    return Object.freeze({
      detail:
        "Signed replacement bytes were restored after restart but were not submitted.",
      position: 1,
      steps: REPLACEMENT_STEPS,
      title: "Replacement not submitted",
      tone: "warning",
    });
  }
  if (attempt.state === "submission-uncertain") {
    return Object.freeze({
      detail: "Check both exact hashes before retrying anything.",
      position: 2,
      steps: REPLACEMENT_STEPS,
      title: "Replacement submission uncertain",
      tone: "warning",
    });
  }
  if (attempt.state === "submitted" || attempt.state === "submitting") {
    return Object.freeze({
      detail: "The original or replacement may confirm first.",
      position: 2,
      steps: REPLACEMENT_STEPS,
      title: "Replacement confirming",
      tone: "pending",
    });
  }
  return Object.freeze({
    detail:
      attempt.state === "signed"
        ? "Signed on this device. Not submitted yet."
        : "The original and replacement are being reviewed together.",
    position: 1,
    steps: REPLACEMENT_STEPS,
    title:
      attempt.state === "signed"
        ? "Replacement signed"
        : "Reviewing replacement",
    tone: "pending",
  });
}
