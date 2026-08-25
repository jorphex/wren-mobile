import type { ActivityDetail } from "../../application/activityDetail";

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

export interface TransactionLifecyclePresentation {
  readonly detail: string;
  readonly position: number;
  readonly steps: readonly string[];
  readonly title: string;
  readonly tone: "danger" | "muted" | "pending" | "success" | "warning";
}

export function transactionLifecyclePresentation(
  status: ActivityDetail["status"],
  chainName: string,
  confirmations: bigint | null,
): TransactionLifecyclePresentation {
  switch (status) {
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
        detail: "Nothing was signed or sent.",
        position: -1,
        steps: STANDARD_STEPS,
        title: "Review canceled",
        tone: "muted",
      });
  }
}
