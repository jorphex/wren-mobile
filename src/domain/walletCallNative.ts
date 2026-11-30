import type { AddressSafetyHint } from "./addressSafety";
import type {
  ContractCallSigningAuthorization,
  ContractCallSigningRequest,
} from "./contractCallExecution";
import type {
  NativeTransferSigningAuthorization,
  NativeTransferSigningRequest,
} from "./nativeTransferExecution";
import type { SecretAccount } from "./account";
import type { EvmChainConfig } from "./chain";
import type { WalletCallIntent } from "./walletCallIntent";

const SESSION_ID = /^wcs:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;

export const WALLET_CALL_NATIVE_SUPPORTED_CHAIN_IDS = Object.freeze([
  "eip155:1",
  "eip155:11155111",
] as const);

export function isWalletCallNativeSupportedChain(
  chainId: string,
): chainId is (typeof WALLET_CALL_NATIVE_SUPPORTED_CHAIN_IDS)[number] {
  return WALLET_CALL_NATIVE_SUPPORTED_CHAIN_IDS.some(
    (candidate) => candidate === chainId,
  );
}

export interface WalletCallNativeCall {
  readonly to: string;
  readonly value: string;
  readonly data: `0x${string}`;
}

export type WalletCallNativeCalls =
  | readonly [WalletCallNativeCall]
  | readonly [WalletCallNativeCall, WalletCallNativeCall]
  | readonly [WalletCallNativeCall, WalletCallNativeCall, WalletCallNativeCall]
  | readonly [
      WalletCallNativeCall,
      WalletCallNativeCall,
      WalletCallNativeCall,
      WalletCallNativeCall,
    ];

export interface WalletCallBundleReviewRequest {
  readonly kind: "walletCallBundle";
  readonly phase: "wallet-call-bundle-review-request";
  readonly profile: "eip5792-sequential-v1";
  readonly confirmable: false;
  readonly identity: string;
  readonly intentFingerprint: `0x${string}`;
  readonly atomic: false;
  readonly requesterLabel: string;
  readonly requesterUrl: string | null;
  readonly signer: Readonly<{
    readonly id: string;
    readonly type: "seed" | "private-key";
    readonly address: string;
    readonly vaultId: string;
    readonly derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    readonly id: "eip155:1" | "eip155:11155111";
    readonly name: "Mainnet" | "Sepolia";
    readonly testnet: boolean;
    readonly currency: Readonly<{
      readonly symbol: "ETH" | "sepETH";
      readonly decimals: 18;
    }>;
  }>;
  readonly expiresAtMs: number;
  readonly calls: WalletCallNativeCalls;
}

export type WalletCallBundleReviewResult =
  | Readonly<{
      readonly outcome: "approved";
      readonly identity: string;
      readonly sessionId: string;
    }>
  | Readonly<{
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    }>;

export interface SignNextWalletCallRequest {
  readonly sessionId: string;
  readonly callIndex: number;
  readonly request: NativeTransferSigningRequest | ContractCallSigningRequest;
}

export type SignNextWalletCallResult =
  NativeTransferSigningAuthorization | ContractCallSigningAuthorization;

export interface WalletCallNativeFlowPort {
  readonly showsAddressSafety?: boolean;
  reviewWalletCallBundle(
    request: WalletCallBundleReviewRequest,
    addressSafety?: readonly AddressSafetyHint[],
  ): Promise<WalletCallBundleReviewResult>;
  signNextWalletCall(
    request: SignNextWalletCallRequest,
  ): Promise<SignNextWalletCallResult>;
  cancelWalletCallSession(sessionId: string): Promise<void>;
}

export class WalletCallNativeError extends Error {
  constructor(readonly code: "invalid-request" | "invalid-result") {
    super(code);
    this.name = "WalletCallNativeError";
  }
}

function invalidRequest(): never {
  throw new WalletCallNativeError("invalid-request");
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
  code: WalletCallNativeError["code"],
): Record<string, unknown> {
  try {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      throw new Error("shape");
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (Object.getPrototypeOf(candidate) !== Object.prototype &&
        Object.getPrototypeOf(candidate) !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    )
      throw new Error("keys");
    const record = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        throw new Error("descriptor");
      record[key] = descriptor.value;
    }
    return record;
  } catch {
    throw new WalletCallNativeError(code);
  }
}

export function createWalletCallBundleReviewRequest(input: {
  readonly intent: WalletCallIntent;
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
  readonly requesterLabel: string;
  readonly requesterUrl: string | null;
  readonly nowMs: number;
}): WalletCallBundleReviewRequest {
  const { intent, signer, chain } = input;
  if (
    intent.account !== signer.address ||
    intent.calls.length < 1 ||
    intent.calls.length > 4 ||
    !HASH.test(intent.fingerprint) ||
    !Number.isSafeInteger(input.nowMs) ||
    input.nowMs <= 0 ||
    !Number.isSafeInteger(intent.expiresAt) ||
    intent.expiresAt * 1_000 <= input.nowMs ||
    typeof input.requesterLabel !== "string" ||
    input.requesterLabel.length === 0 ||
    input.requesterLabel.length > 120 ||
    (input.requesterUrl !== null &&
      (typeof input.requesterUrl !== "string" ||
        input.requesterUrl.length > 512)) ||
    !isWalletCallNativeSupportedChain(chain.id) ||
    chain.id !== intent.chainId ||
    chain.nativeCurrency.decimals !== 18 ||
    (chain.id === "eip155:1" &&
      (chain.name !== "Mainnet" || chain.nativeCurrency.symbol !== "ETH")) ||
    (chain.id === "eip155:11155111" &&
      (chain.name !== "Sepolia" || chain.nativeCurrency.symbol !== "sepETH"))
  )
    invalidRequest();
  const calls = intent.calls.map((call) =>
    Object.freeze({ to: call.to, value: call.value, data: call.data }),
  ) as unknown as WalletCallNativeCalls;
  return Object.freeze({
    kind: "walletCallBundle",
    phase: "wallet-call-bundle-review-request",
    profile: "eip5792-sequential-v1",
    confirmable: false,
    identity: intent.identity,
    intentFingerprint: intent.fingerprint,
    atomic: false,
    requesterLabel: input.requesterLabel,
    requesterUrl: input.requesterUrl,
    signer: Object.freeze({
      id: signer.id,
      type: signer.type,
      address: signer.address,
      vaultId: signer.vaultId,
      derivationPath: signer.derivationPath,
    }),
    chain: Object.freeze({
      id: chain.id,
      name: chain.name,
      testnet: chain.testnet,
      currency: Object.freeze({
        symbol: chain.nativeCurrency.symbol,
        decimals: 18 as const,
      }),
    }) as WalletCallBundleReviewRequest["chain"],
    expiresAtMs: intent.expiresAt * 1_000,
    calls: Object.freeze(calls),
  });
}

export function verifyWalletCallBundleReviewResult(
  request: WalletCallBundleReviewRequest,
  candidate: unknown,
): WalletCallBundleReviewResult {
  let outcome: unknown;
  try {
    outcome = Object.getOwnPropertyDescriptor(candidate, "outcome")?.value;
  } catch {
    throw new WalletCallNativeError("invalid-result");
  }
  const result = exactRecord(
    candidate,
    outcome === "approved"
      ? ["outcome", "identity", "sessionId"]
      : ["outcome", "identity"],
    "invalid-result",
  );
  if (result.identity !== request.identity || result.outcome !== outcome) {
    throw new WalletCallNativeError("invalid-result");
  }
  if (outcome === "approved") {
    if (
      typeof result.sessionId !== "string" ||
      !SESSION_ID.test(result.sessionId)
    )
      throw new WalletCallNativeError("invalid-result");
    return Object.freeze({
      outcome: "approved",
      identity: request.identity,
      sessionId: result.sessionId,
    });
  }
  if (
    outcome !== "rejected" &&
    outcome !== "expired" &&
    outcome !== "interrupted"
  )
    throw new WalletCallNativeError("invalid-result");
  return Object.freeze({ outcome, identity: request.identity });
}

export function assertWalletCallSessionId(candidate: unknown): string {
  if (typeof candidate !== "string" || !SESSION_ID.test(candidate))
    invalidRequest();
  return candidate;
}
