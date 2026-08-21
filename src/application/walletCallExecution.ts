import { canonicalizeEip155ChainId, type Eip155ChainId } from "../domain/chain";
import type { Account, SecretAccount } from "../domain/account";
import {
  createWalletCallIntent,
  type WalletCallIntent,
  type WalletCallIntentCall,
} from "../domain/walletCallIntent";
import type { SessionGrant } from "../domain/walletConnect";
import type {
  WalletCallStatusResult,
  WalletCallStatusScope,
} from "../domain/walletCallStatus";
import type {
  WalletCallStatusAdmission,
  WalletCallStatusSettlement,
  WalletCallStatusStore,
} from "../adapters/walletConnect/walletCallStatusStore";

/**
 * This is deliberately a literal false.  It is not a remote config, build
 * flag, or qualification switch: production WalletConnect must continue to
 * neither advertise nor parse wallet-call methods until ADR 0010 is fully
 * qualified end-to-end.
 */
export const WALLET_CALL_EXECUTION_ENABLED = false;
export const WALLET_SEND_CALLS_METHOD = "wallet_sendCalls" as const;

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;

export type WalletCallExecutionErrorCode =
  | "unavailable"
  | "unauthorized"
  | "duplicate"
  | "capacity"
  | "review-rejected"
  | "offchain-failure"
  | "uncertain";

export interface WalletCallExecutionRequest {
  readonly topic: string;
  readonly id: number;
  readonly chainId: string;
  readonly method: typeof WALLET_SEND_CALLS_METHOD;
  readonly params: unknown;
  /** WalletConnect request expiry in Unix seconds. */
  readonly expiresAt: number;
  /** Called after per-call preflight and immediately before native signing. */
  readonly recheckImmediatelyBeforeNative?: () => Promise<void>;
}

/** A fresh snapshot of the exact active WalletConnect authority. */
export interface WalletCallExecutionRuntime {
  readonly grant: SessionGrant;
  readonly account: Account;
  readonly requester: Readonly<{
    readonly label: string;
    readonly url: string | null;
  }>;
}

export interface WalletCallBundleReview {
  readonly kind: "wallet-call-bundle-review";
  readonly identity: string;
  /** Durable EIP-5792 identifier reserved before native review. */
  readonly id: string;
  readonly account: string;
  readonly chainId: Eip155ChainId;
  readonly calls: readonly WalletCallIntentCall[];
  readonly atomic: false;
  /** Must be exposed by a future accessible native review surface. */
  readonly nonAtomicWarning: true;
  readonly requesterLabel: string;
  readonly requesterUrl: string | null;
  readonly expiresAt: number;
}

export type WalletCallBundleReviewResult =
  | { readonly outcome: "approved" }
  | { readonly outcome: "rejected" | "cancelled" | "expired" };

/**
 * `ready` proves that a single-call preflight and its distinct durable outbox
 * association were completed before submission.  It deliberately carries no
 * generic transaction request or remote-provider capability.
 */
export type WalletCallPreparedCall = Readonly<{
  outcome: "ready";
  operationId: `txop:${string}`;
  callIndex: number;
}>;

export type WalletCallPrepareResult =
  WalletCallPreparedCall | Readonly<{ outcome: "not-sent" }>;

/** A submission uncertainty must never be retried or re-signed by this loop. */
export type WalletCallSubmitResult =
  | Readonly<{ outcome: "submitted" }>
  | Readonly<{ outcome: "not-sent" }>
  | Readonly<{ outcome: "uncertain" }>;

export interface WalletCallExecutionDependencies {
  readonly nowSeconds: () => number;
  readonly readRuntime: (
    topic: string,
  ) => WalletCallExecutionRuntime | undefined;
  readonly statusStore: Pick<WalletCallStatusStore, "admit" | "settle">;
  /** Exactly one bundle-level approval boundary, before all per-call work. */
  readonly review: (
    review: WalletCallBundleReview,
  ) => Promise<WalletCallBundleReviewResult>;
  /** Rebuilds fresh authority/RPC preflight and reserves one durable outbox row. */
  readonly prepareCall: (input: {
    readonly intent: WalletCallIntent;
    readonly call: WalletCallIntentCall;
    readonly callIndex: number;
  }) => Promise<WalletCallPrepareResult>;
  /** Submits only the exact durable operation prepared immediately above. */
  readonly submitPreparedCall: (
    input: WalletCallPreparedCall,
  ) => Promise<WalletCallSubmitResult>;
}

export type WalletCallExecutionResult =
  | Readonly<{
      outcome: "accepted";
      execution: "submitted" | "partial" | "uncertain";
      status: WalletCallStatusResult;
    }>
  | Readonly<{
      outcome: Exclude<
        WalletCallExecutionErrorCode,
        "unavailable" | "uncertain"
      >;
    }>
  | Readonly<{ outcome: "unavailable" | "uncertain" }>;

interface AdmittedWalletCall {
  readonly intent: WalletCallIntent;
  readonly scope: WalletCallStatusScope;
  readonly requester: WalletCallExecutionRuntime["requester"];
}

function invalidClock(nowSeconds: unknown): nowSeconds is number {
  return !Number.isSafeInteger(nowSeconds) || (nowSeconds as number) < 0;
}

function requestIdentity(
  request: WalletCallExecutionRequest,
): string | undefined {
  if (
    typeof request.topic !== "string" ||
    !Number.isSafeInteger(request.id) ||
    request.id < 0
  ) {
    return;
  }
  return `${request.topic}:${request.id}`;
}

function exactGrantApproval(
  grant: SessionGrant,
  chainId: Eip155ChainId,
  account: SecretAccount,
): boolean {
  try {
    if (grant.topic === "" || grant.chains.includes(chainId) !== true)
      return false;
    const approval = grant.chainApprovals.find(
      (candidate) => candidate.chainId === chainId,
    );
    if (
      !approval ||
      approval.methods.includes(WALLET_SEND_CALLS_METHOD) !== true
    ) {
      return false;
    }
    const approvedAccount = `${chainId}:${account.address}`;
    return approval.accounts.includes(approvedAccount);
  } catch {
    return false;
  }
}

function requesterPresentation(
  candidate: unknown,
): WalletCallExecutionRuntime["requester"] | undefined {
  try {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      return;
    const keys = Reflect.ownKeys(candidate);
    if (
      Object.getPrototypeOf(candidate) !== Object.prototype ||
      keys.length !== 2 ||
      !keys.includes("label") ||
      !keys.includes("url")
    )
      return;
    const label = Object.getOwnPropertyDescriptor(candidate, "label");
    const url = Object.getOwnPropertyDescriptor(candidate, "url");
    if (
      !label?.enumerable ||
      !("value" in label) ||
      typeof label.value !== "string" ||
      label.value.length === 0 ||
      label.value.length > 120 ||
      !url?.enumerable ||
      !("value" in url) ||
      (url.value !== null &&
        (typeof url.value !== "string" || url.value.length > 512))
    )
      return;
    return Object.freeze({ label: label.value, url: url.value });
  } catch {
    return;
  }
}

/**
 * Rebuilds the request intent from the live session snapshot.  This does not
 * use `admitSessionRequest`: wallet_sendCalls intentionally is not part of
 * that public method union while its distribution gate is false.
 */
function admitLiveWalletCall(
  request: WalletCallExecutionRequest,
  dependencies: Pick<
    WalletCallExecutionDependencies,
    "nowSeconds" | "readRuntime"
  >,
): AdmittedWalletCall | undefined {
  let nowSeconds: number;
  try {
    nowSeconds = dependencies.nowSeconds();
  } catch {
    return;
  }
  if (invalidClock(nowSeconds) || request.method !== WALLET_SEND_CALLS_METHOD) {
    return;
  }
  const identity = requestIdentity(request);
  if (!identity || !Number.isSafeInteger(request.expiresAt)) return;
  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(request.chainId);
  } catch {
    return;
  }
  let runtime: WalletCallExecutionRuntime | undefined;
  try {
    runtime = dependencies.readRuntime(request.topic);
  } catch {
    return;
  }
  if (!runtime || runtime.account.type === "watch") return;
  const account = runtime.account;
  const requester = requesterPresentation(runtime.requester);
  if (
    !requester ||
    runtime.grant.topic !== request.topic ||
    !Number.isSafeInteger(runtime.grant.expiresAt) ||
    runtime.grant.expiresAt <= nowSeconds ||
    request.expiresAt <= nowSeconds ||
    request.expiresAt > runtime.grant.expiresAt ||
    request.expiresAt - nowSeconds > 15 * 60 ||
    !exactGrantApproval(runtime.grant, chainId, account)
  ) {
    return;
  }
  const expiresAt = Math.min(runtime.grant.expiresAt, request.expiresAt);
  try {
    const intent = createWalletCallIntent(
      Object.freeze({
        requestIdentity: identity,
        approvedChainId: chainId,
        approvedAccount: account.address,
        expiresAt,
      }),
      request.params,
      nowSeconds,
    );
    return Object.freeze({
      intent,
      requester,
      scope: Object.freeze({
        topic: request.topic,
        account: intent.account,
        chainId: intent.chainId,
        authorityExpiresAt: intent.expiresAt,
      }),
    });
  } catch {
    return;
  }
}

function reviewFor(
  admitted: AdmittedWalletCall,
  id: string,
): WalletCallBundleReview {
  const intent = admitted.intent;
  return Object.freeze({
    kind: "wallet-call-bundle-review",
    identity: intent.identity,
    id,
    account: intent.account,
    chainId: intent.chainId,
    calls: intent.calls,
    atomic: false,
    nonAtomicWarning: true,
    requesterLabel: admitted.requester.label,
    requesterUrl: admitted.requester.url,
    expiresAt: intent.expiresAt,
  });
}

function admissionFailure(
  admission: WalletCallStatusAdmission,
): WalletCallExecutionResult {
  if (admission.state === "duplicate")
    return Object.freeze({ outcome: "duplicate" });
  if (admission.state === "capacity")
    return Object.freeze({ outcome: "capacity" });
  return Object.freeze({ outcome: "unavailable" });
}

async function settleOffchainFailure(
  scope: WalletCallStatusScope,
  dependencies: WalletCallExecutionDependencies,
  id: string,
): Promise<WalletCallStatusSettlement | undefined> {
  try {
    return await dependencies.statusStore.settle(scope, id, 400);
  } catch {
    return;
  }
}

function preparedCallIsExact(
  candidate: unknown,
  index: number,
  usedOperationIds: ReadonlySet<string>,
): candidate is WalletCallPreparedCall {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      return false;
    }
    const keys = Reflect.ownKeys(candidate);
    if (
      Object.getPrototypeOf(candidate) !== Object.prototype ||
      keys.length !== 3 ||
      !keys.includes("outcome") ||
      !keys.includes("operationId") ||
      !keys.includes("callIndex")
    ) {
      return false;
    }
    const outcome = Object.getOwnPropertyDescriptor(candidate, "outcome");
    const operationId = Object.getOwnPropertyDescriptor(
      candidate,
      "operationId",
    );
    const callIndex = Object.getOwnPropertyDescriptor(candidate, "callIndex");
    return (
      outcome?.enumerable === true &&
      "value" in outcome &&
      outcome.value === "ready" &&
      operationId?.enumerable === true &&
      "value" in operationId &&
      typeof operationId.value === "string" &&
      OPERATION_ID.test(operationId.value) &&
      !usedOperationIds.has(operationId.value) &&
      callIndex?.enumerable === true &&
      "value" in callIndex &&
      callIndex.value === index
    );
  } catch {
    return false;
  }
}

function exactTerminalOutcome(
  candidate: unknown,
  allowed: readonly string[],
): string | undefined {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      return;
    }
    if (
      Object.getPrototypeOf(candidate) !== Object.prototype ||
      Reflect.ownKeys(candidate).length !== 1 ||
      !Reflect.ownKeys(candidate).includes("outcome")
    ) {
      return;
    }
    const outcome = Object.getOwnPropertyDescriptor(candidate, "outcome");
    if (
      !outcome?.enumerable ||
      !("value" in outcome) ||
      typeof outcome.value !== "string" ||
      !allowed.includes(outcome.value)
    ) {
      return;
    }
    return outcome.value;
  } catch {
    return;
  }
}

/**
 * Qualified-only sequential coordinator.  It deliberately has no production
 * caller while `WALLET_CALL_EXECUTION_ENABLED` remains false.  Every request
 * is re-admitted before review, each call preflight, each submit, and failure
 * settlement.  A status remains 100 after successful submissions because the
 * status store cannot yet retain the EIP-5792 receipt subset.
 */
export async function executeQualifiedWalletCalls(
  request: WalletCallExecutionRequest,
  dependencies: WalletCallExecutionDependencies,
): Promise<WalletCallExecutionResult> {
  const initial = admitLiveWalletCall(request, dependencies);
  if (!initial) return Object.freeze({ outcome: "unauthorized" });

  let admission: WalletCallStatusAdmission;
  try {
    admission = await dependencies.statusStore.admit(
      initial.scope,
      initial.intent.calls.length,
      initial.intent.id,
    );
  } catch {
    return Object.freeze({ outcome: "unavailable" });
  }
  if (admission.state !== "admitted") return admissionFailure(admission);
  const status = admission.status;

  const beforeReview = admitLiveWalletCall(request, dependencies);
  if (
    !beforeReview ||
    beforeReview.intent.fingerprint !== initial.intent.fingerprint ||
    beforeReview.scope.authorityExpiresAt !== initial.scope.authorityExpiresAt
  ) {
    return Object.freeze({ outcome: "unauthorized" });
  }
  let reviewed: WalletCallBundleReviewResult;
  try {
    reviewed = await dependencies.review(reviewFor(beforeReview, status.id));
  } catch {
    await settleOffchainFailure(initial.scope, dependencies, status.id);
    return Object.freeze({ outcome: "offchain-failure" });
  }
  if (
    exactTerminalOutcome(reviewed, [
      "approved",
      "rejected",
      "cancelled",
      "expired",
    ]) !== "approved"
  ) {
    await settleOffchainFailure(initial.scope, dependencies, status.id);
    return Object.freeze({ outcome: "review-rejected" });
  }

  const usedOperationIds = new Set<string>();
  let submittedCount = 0;
  for (
    let callIndex = 0;
    callIndex < initial.intent.calls.length;
    callIndex += 1
  ) {
    const current = admitLiveWalletCall(request, dependencies);
    const call = current?.intent.calls[callIndex];
    if (
      !current ||
      current.intent.fingerprint !== initial.intent.fingerprint ||
      current.scope.authorityExpiresAt !== initial.scope.authorityExpiresAt ||
      !call
    ) {
      return submittedCount === 0
        ? Object.freeze({ outcome: "unauthorized" })
        : Object.freeze({
            outcome: "accepted",
            execution: "partial",
            status,
          });
    }
    let prepared: WalletCallPrepareResult;
    try {
      prepared = await dependencies.prepareCall({
        intent: current.intent,
        call,
        callIndex,
      });
    } catch {
      if (submittedCount === 0) {
        await settleOffchainFailure(initial.scope, dependencies, status.id);
        return Object.freeze({ outcome: "offchain-failure" });
      }
      return Object.freeze({
        outcome: "accepted",
        execution: "partial",
        status,
      });
    }
    if (!preparedCallIsExact(prepared, callIndex, usedOperationIds)) {
      if (submittedCount === 0) {
        await settleOffchainFailure(initial.scope, dependencies, status.id);
        return Object.freeze({ outcome: "offchain-failure" });
      }
      return Object.freeze({
        outcome: "accepted",
        execution: "partial",
        status,
      });
    }
    usedOperationIds.add(prepared.operationId);

    const beforeSubmit = admitLiveWalletCall(request, dependencies);
    if (
      !beforeSubmit ||
      beforeSubmit.intent.fingerprint !== initial.intent.fingerprint ||
      beforeSubmit.scope.authorityExpiresAt !== initial.scope.authorityExpiresAt
    ) {
      if (submittedCount === 0) {
        await settleOffchainFailure(initial.scope, dependencies, status.id);
      }
      return submittedCount === 0
        ? Object.freeze({ outcome: "unauthorized" })
        : Object.freeze({
            outcome: "accepted",
            execution: "partial",
            status,
          });
    }
    let submitted: WalletCallSubmitResult;
    try {
      submitted = await dependencies.submitPreparedCall(prepared);
    } catch {
      return Object.freeze({
        outcome: "accepted",
        execution: "uncertain",
        status,
      });
    }
    const submissionOutcome = exactTerminalOutcome(submitted, [
      "submitted",
      "not-sent",
      "uncertain",
    ]);
    if (submissionOutcome === "uncertain") {
      return Object.freeze({
        outcome: "accepted",
        execution: "uncertain",
        status,
      });
    }
    if (submissionOutcome === "not-sent") {
      if (submittedCount === 0) {
        await settleOffchainFailure(initial.scope, dependencies, status.id);
        return Object.freeze({ outcome: "offchain-failure" });
      }
      return Object.freeze({
        outcome: "accepted",
        execution: "partial",
        status,
      });
    }
    if (submissionOutcome !== "submitted") {
      return Object.freeze({
        outcome: "accepted",
        execution: "uncertain",
        status,
      });
    }
    submittedCount += 1;
  }
  return Object.freeze({ outcome: "accepted", execution: "submitted", status });
}

/** Public entry gate: literal false until ADR 0010 qualification is complete. */
export async function executeWalletCalls(
  request: WalletCallExecutionRequest,
  dependencies: WalletCallExecutionDependencies,
): Promise<WalletCallExecutionResult> {
  if (!WALLET_CALL_EXECUTION_ENABLED) {
    return Object.freeze({ outcome: "unavailable" });
  }
  return executeQualifiedWalletCalls(request, dependencies);
}
