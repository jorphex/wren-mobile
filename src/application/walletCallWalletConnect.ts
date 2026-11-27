import { getAddress, keccak256, toUtf8Bytes } from "ethers";

import { canonicalizeEip155ChainId } from "../domain/chain";
import {
  createWalletCallIntent,
  WalletCallIntentError,
  type WalletCallIntent,
} from "../domain/walletCallIntent";
import { isWalletCallNativeSupportedChain } from "../domain/walletCallNative";
import {
  parseWalletCallCapabilitiesParams,
  parseWalletCallStatusParams,
  walletCallCapabilitiesResult,
  WalletCallRpcError,
} from "../domain/walletCallRpc";
import {
  createWalletCallStatusScope,
  type WalletCallStatusScope,
} from "../domain/walletCallStatus";
import {
  WALLET_GET_CALLS_STATUS_METHOD,
  WALLET_GET_CAPABILITIES_METHOD,
  WALLET_SEND_CALLS_METHOD,
  WALLET_SHOW_CALLS_STATUS_METHOD,
  type SessionGrant,
  type WalletCallSessionMethod,
} from "../domain/walletConnect";
import type { WalletCallOperationStatusResult } from "../domain/walletCallReceipt";
import type {
  WalletCallExecutionRequest,
  WalletCallExecutionResult,
  WalletCallExecutionRuntime,
} from "./walletCallExecution";

const TOPIC = /^[0-9a-f]{64}$/;
const MAX_REQUEST_TTL_SECONDS = 15 * 60;

export interface WalletCallTransportEnvelope {
  readonly topic: string;
  readonly id: number;
  readonly chainId: string;
  readonly method: string;
  readonly params: unknown;
  readonly expiresAt?: number;
}

export type WalletCallTransportRequest =
  | Readonly<{
      readonly kind: "send";
      readonly method: typeof WALLET_SEND_CALLS_METHOD;
      readonly execution: WalletCallExecutionRequest;
      readonly intent: WalletCallIntent;
    }>
  | Readonly<{
      readonly kind: "status" | "show-status";
      readonly method:
        | typeof WALLET_GET_CALLS_STATUS_METHOD
        | typeof WALLET_SHOW_CALLS_STATUS_METHOD;
      readonly id: string;
      readonly scope: WalletCallStatusScope;
    }>
  | Readonly<{
      readonly kind: "capabilities";
      readonly method: typeof WALLET_GET_CAPABILITIES_METHOD;
      readonly value: ReturnType<typeof walletCallCapabilitiesResult>;
    }>;

export interface WalletCallTransportSnapshot {
  readonly identity: Readonly<{
    readonly topic: string;
    readonly id: number;
    readonly fingerprint: `0x${string}`;
    readonly expiresAt: number;
  }>;
  readonly request: WalletCallTransportRequest;
}

export type WalletCallTransportProtocolErrorCode =
  -32602 | 4100 | 5700 | 5710 | 5740 | 5760;

export type WalletCallTransportSnapshotResult =
  | Readonly<{
      readonly outcome: "snapshot";
      readonly snapshot: WalletCallTransportSnapshot;
    }>
  | Readonly<{
      readonly outcome: "error";
      readonly code: WalletCallTransportProtocolErrorCode;
      readonly message: string;
    }>;

export type WalletCallTransportResolution =
  | Readonly<{ readonly outcome: "result"; readonly value: unknown }>
  | Readonly<{
      readonly outcome: "error";
      readonly code:
        -32602 | -32603 | 4001 | 4100 | 5700 | 5710 | 5720 | 5730 | 5740 | 5760;
      readonly message: string;
    }>;

export interface WalletCallTransportDependencies {
  readonly executeSendCalls: (
    request: WalletCallExecutionRequest,
  ) => Promise<WalletCallExecutionResult>;
  readonly readStatus: (
    scope: WalletCallStatusScope,
    id: string,
  ) => Promise<WalletCallOperationStatusResult | undefined>;
  readonly showStatus: (
    status: WalletCallOperationStatusResult,
  ) => Promise<void> | void;
}

function approved(
  runtime: WalletCallExecutionRuntime,
  method: WalletCallSessionMethod,
  chainId: string,
): boolean {
  const approval = runtime.grant.chainApprovals.find(
    (candidate) => candidate.chainId === chainId,
  );
  if (!approval?.methods.includes(method)) return false;
  const expected = `${chainId}:${runtime.account.address}`.toLowerCase();
  return approval.accounts.some(
    (account) => account.toLowerCase() === expected,
  );
}

function runtimeIsLive(
  runtime: WalletCallExecutionRuntime,
  topic: string,
  nowSeconds: number,
): boolean {
  return (
    runtime.account.type !== "watch" &&
    runtime.grant.topic === topic &&
    Number.isSafeInteger(runtime.grant.expiresAt) &&
    runtime.grant.expiresAt > nowSeconds
  );
}

function expiry(
  candidate: number | undefined,
  grant: SessionGrant,
  nowSeconds: number,
): number | undefined {
  const value = candidate;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= nowSeconds ||
    value > grant.expiresAt ||
    value - nowSeconds > MAX_REQUEST_TTL_SECONDS
  )
    return;
  return value;
}

function fingerprint(value: unknown): `0x${string}` | undefined {
  try {
    return keccak256(toUtf8Bytes(JSON.stringify(value))) as `0x${string}`;
  } catch {
    return;
  }
}

function canonicalChainQuantity(chainId: string): `0x${string}` {
  return `0x${BigInt(chainId.slice("eip155:".length)).toString(16)}`;
}

class WalletCallTransportSnapshotError extends Error {
  constructor(
    readonly code: WalletCallTransportProtocolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WalletCallTransportSnapshotError";
  }
}

function snapshotError(
  code: WalletCallTransportProtocolErrorCode,
  message: string,
): never {
  throw new WalletCallTransportSnapshotError(code, message);
}

function protocolFailure(error: unknown): WalletCallTransportSnapshotResult {
  if (error instanceof WalletCallTransportSnapshotError) {
    return Object.freeze({
      outcome: "error",
      code: error.code,
      message: error.message,
    });
  }
  if (error instanceof WalletCallIntentError) {
    const mapped =
      error.code === "unsupported-capability"
        ? [5700, "A required capability is not supported."]
        : error.code === "unsupported-atomicity"
          ? [5760, "Atomic execution is not supported."]
          : error.code === "capacity"
            ? [5740, "This request contains too many calls."]
            : [-32602, "Invalid wallet-call parameters."];
    return Object.freeze({
      outcome: "error",
      code: mapped[0] as WalletCallTransportProtocolErrorCode,
      message: mapped[1] as string,
    });
  }
  if (error instanceof WalletCallRpcError) {
    return Object.freeze({
      outcome: "error",
      code: error.code === "unauthorized" ? 4100 : -32602,
      message:
        error.code === "unauthorized"
          ? "Request authority is unavailable."
          : "Invalid wallet-call parameters.",
    });
  }
  return Object.freeze({
    outcome: "error",
    code: -32602,
    message: "Invalid wallet-call parameters.",
  });
}

export function snapshotWalletCallTransportRequestResult(
  envelope: WalletCallTransportEnvelope,
  runtime: WalletCallExecutionRuntime,
  nowSeconds: number,
  supportsBundleChain: (
    chainId: string,
  ) => boolean = isWalletCallNativeSupportedChain,
): WalletCallTransportSnapshotResult {
  try {
    if (
      !TOPIC.test(envelope.topic) ||
      !Number.isSafeInteger(envelope.id) ||
      envelope.id < 0 ||
      !Number.isSafeInteger(nowSeconds) ||
      nowSeconds < 0
    )
      snapshotError(-32602, "Invalid wallet-call envelope.");
    if (!runtimeIsLive(runtime, envelope.topic, nowSeconds))
      snapshotError(4100, "Request authority is unavailable.");
    let chainId;
    try {
      chainId = canonicalizeEip155ChainId(envelope.chainId);
    } catch {
      snapshotError(5710, "This chain is not supported.");
    }
    const method = envelope.method as WalletCallSessionMethod;
    if (!runtime.grant.chains.includes(chainId))
      snapshotError(5710, "This chain is not supported.");
    if (!approved(runtime, method, chainId))
      snapshotError(4100, "Request authority is unavailable.");
    const expiresAt = expiry(envelope.expiresAt, runtime.grant, nowSeconds);
    if (!expiresAt)
      snapshotError(-32602, "A stable request expiry is required.");

    let request: WalletCallTransportRequest;
    let canonical: unknown;
    if (method === WALLET_SEND_CALLS_METHOD) {
      const execution: WalletCallExecutionRequest = Object.freeze({
        topic: envelope.topic,
        id: envelope.id,
        chainId,
        method,
        params: envelope.params,
        expiresAt,
      });
      const intent = createWalletCallIntent(
        {
          requestIdentity: `${envelope.topic}:${envelope.id}`,
          approvedChainId: chainId,
          approvedAccount: runtime.account.address,
          expiresAt,
        },
        envelope.params,
        nowSeconds,
      );
      request = Object.freeze({ kind: "send", method, execution, intent });
      canonical = [chainId, method, intent.fingerprint, expiresAt];
    } else if (
      method === WALLET_GET_CALLS_STATUS_METHOD ||
      method === WALLET_SHOW_CALLS_STATUS_METHOD
    ) {
      const id = parseWalletCallStatusParams(envelope.params);
      const scope = createWalletCallStatusScope(
        {
          topic: envelope.topic,
          account: runtime.account.address,
          chainId,
          // A status request has its own bounded expiry. Durable lookup
          // matching intentionally ignores this timestamp and keys authority
          // to topic/account/chain, but constructing the scope must not fail
          // merely because the WalletConnect session itself lasts longer than
          // the maximum wallet-call request TTL.
          authorityExpiresAt: expiresAt,
        },
        nowSeconds,
      );
      request = Object.freeze({
        kind:
          method === WALLET_GET_CALLS_STATUS_METHOD ? "status" : "show-status",
        method,
        id,
        scope,
      });
      canonical = [chainId, method, id, expiresAt];
    } else if (method === WALLET_GET_CAPABILITIES_METHOD) {
      const query = parseWalletCallCapabilitiesParams(
        envelope.params,
        runtime.account.address,
      );
      const chains = runtime.grant.chains.filter(
        (id) =>
          supportsBundleChain(id) &&
          approved(runtime, WALLET_SEND_CALLS_METHOD, id),
      );
      const value = walletCallCapabilitiesResult(chains, query);
      request = Object.freeze({ kind: "capabilities", method, value });
      canonical = [
        chainId,
        method,
        getAddress(query.address),
        query.chainIds ?? null,
        value,
        expiresAt,
      ];
    } else {
      snapshotError(-32602, "This wallet-call method is invalid.");
    }
    const requestFingerprint = fingerprint(canonical);
    if (!requestFingerprint)
      snapshotError(-32602, "Invalid wallet-call parameters.");
    return Object.freeze({
      outcome: "snapshot",
      snapshot: Object.freeze({
        identity: Object.freeze({
          topic: envelope.topic,
          id: envelope.id,
          fingerprint: requestFingerprint,
          expiresAt,
        }),
        request,
      }),
    });
  } catch (error) {
    return protocolFailure(error);
  }
}

export function snapshotWalletCallTransportRequest(
  envelope: WalletCallTransportEnvelope,
  runtime: WalletCallExecutionRuntime,
  nowSeconds: number,
): WalletCallTransportSnapshot | undefined {
  const result = snapshotWalletCallTransportRequestResult(
    envelope,
    runtime,
    nowSeconds,
  );
  return result.outcome === "snapshot" ? result.snapshot : undefined;
}

export async function resolveWalletCallTransportRequest(
  request: WalletCallTransportRequest,
  dependencies: WalletCallTransportDependencies,
): Promise<WalletCallTransportResolution> {
  try {
    if (request.kind === "capabilities") {
      return Object.freeze({ outcome: "result", value: request.value });
    }
    if (request.kind === "status" || request.kind === "show-status") {
      const status = await dependencies.readStatus(request.scope, request.id);
      if (!status) {
        return Object.freeze({
          outcome: "error",
          code: 5730,
          message: "No matching call request was found.",
        });
      }
      if (request.kind === "show-status") {
        await dependencies.showStatus(status);
        return Object.freeze({ outcome: "result", value: null });
      }
      return Object.freeze({ outcome: "result", value: status });
    }

    if (request.kind !== "send") {
      return Object.freeze({
        outcome: "error",
        code: -32603,
        message: "Wallet-call state is unavailable.",
      });
    }
    const result = await dependencies.executeSendCalls(request.execution);
    if (result.outcome === "accepted") {
      return Object.freeze({
        outcome: "result",
        value: Object.freeze({ id: result.status.id }),
      });
    }
    if (result.outcome === "review-rejected") {
      return Object.freeze({
        outcome: "error",
        code: 4001,
        message: "User rejected the request.",
      });
    }
    if (result.outcome === "duplicate") {
      return Object.freeze({
        outcome: "error",
        code: 5720,
        message: "This call request ID is already in use.",
      });
    }
    if (result.outcome === "capacity") {
      return Object.freeze({
        outcome: "error",
        code: 5740,
        message: "Wren cannot retain another call request right now.",
      });
    }
    if (result.outcome === "offchain-failure") {
      return Object.freeze({
        outcome: "error",
        code: 4100,
        message: "Wren could not send this request.",
      });
    }
    return Object.freeze({
      outcome: "error",
      code: result.outcome === "unavailable" ? -32603 : 4100,
      message:
        result.outcome === "unavailable"
          ? "Wallet-call state is unavailable."
          : "Request authority changed.",
    });
  } catch {
    return Object.freeze({
      outcome: "error",
      code: -32603,
      message: "Wallet-call state is unavailable.",
    });
  }
}

export function walletCallEnvelopeChainQuantity(
  chainId: string,
): `0x${string}` {
  return canonicalChainQuantity(canonicalizeEip155ChainId(chainId));
}
