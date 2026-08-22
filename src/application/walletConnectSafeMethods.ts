import { keccak256, toUtf8Bytes } from "ethers";

import {
  canonicalizeEip155ChainId,
  type EvmChainConfig,
  type Eip155ChainId,
} from "../domain/chain";
import {
  createDappGuardrailSessionScopeId,
  type DappGuardrailScope,
} from "../domain/dappGuardrail";
import {
  createWalletConnectSafePermissionGrant,
  eip155ToRpcChainId,
  isWalletConnectSafePermissionMethod,
  parseWalletConnectSafeMethod,
  presentWalletConnectSafePermission,
  walletConnectSafePermissionCovers,
  type WalletConnectAddEthereumChainRequest,
  type WalletConnectAssetSelector,
  type WalletConnectAssetType,
  type WalletConnectGetAssetsRequest,
  type WalletConnectSafeMethod,
  type WalletConnectSafeParsedRequest,
  type WalletConnectSafePermissionGrant,
  type WalletConnectSafePermissionMethod,
  type WalletConnectSafePermissionPresentation,
  type WalletConnectWatchAssetRequest,
} from "../domain/walletConnectSafeMethods";

/**
 * The transport can hold at most this many unsigned safe-method decisions.
 * Presentation keeps the same bound so an event burst cannot replace a
 * visible decision or grow unbounded in memory.
 */
export const MAX_WALLETCONNECT_SAFE_PENDING_REVIEWS = 16;
const REVIEW_RANDOM_BYTES = 16;
const REVIEW_ID = /^wc-safe-review:[0-9a-f]{32}$/u;
const FINGERPRINT = /^0x[0-9a-f]{64}$/u;
const TOPIC = /^[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const ADDRESS = /^0x[0-9a-f]{40}$/u;
const TOKEN_REVIEW_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/u;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const MAX_ASSET_RESULTS = 128;
const MAX_ASSET_TEXT = 128;
const MAX_ASSET_SYMBOL = 32;
const MAX_UINT256 = (1n << 256n) - 1n;

/** One short-lived execution window for each transport call or approval. */
export const MAX_WALLETCONNECT_SAFE_OPERATION_SECONDS = 60;

export interface WalletConnectSafeRequestContext {
  /** Raw topic is transient only: it is neither returned nor sent to storage. */
  readonly topic: string;
  readonly requestId: number;
  readonly chainId: string;
  readonly method: WalletConnectSafeMethod;
  readonly expiresAt: number;
}

/**
 * Supplied by WalletConnect transport composition. `reAdmit` must validate the
 * exact live topic/request/session grant/selected account immediately each time
 * it is called; peer metadata is never an input to this boundary.
 */
export interface WalletConnectSafeLiveAuthority {
  reAdmit(
    context: WalletConnectSafeRequestContext,
    options: { readonly signal: AbortSignal },
  ): Promise<
    | Readonly<{
        readonly account: string;
        readonly chains: readonly Eip155ChainId[];
        /** Exact currently granted methods, not a dapp capability assertion. */
        readonly methods: readonly string[];
        readonly sessionExpiresAt: number;
      }>
    | undefined
  >;
}

/** No generic RPC client belongs in this port. It is the local chain registry only. */
export interface WalletConnectSafeChainRegistry {
  findConfigured(
    chainId: Eip155ChainId,
    options: { readonly signal: AbortSignal },
  ): Promise<EvmChainConfig | undefined>;
  /**
   * May persist only after this service has an explicit UI approval. The
   * adapter must verify the supplied endpoint(s) through the configured custom
   * network policy before saving, and must return the exact requested chain.
   */
  saveUserApprovedCustomChain(
    request: WalletConnectAddEthereumChainRequest,
    options: { readonly signal: AbortSignal },
  ): Promise<EvmChainConfig>;
}

export interface WalletConnectSafeTokenReview {
  readonly reviewId: string;
  readonly fingerprint: `0x${string}`;
  readonly expiresAt: number;
  readonly chainId: Eip155ChainId;
  readonly address: string;
  readonly state: "already-known" | "review-required";
}

/**
 * Composition can adapt the existing configured-RPC custom-token admission
 * service. It must not use suggestions as metadata authority, and its commit
 * must be an explicit user acceptance rather than a WalletConnect response.
 */
export interface WalletConnectSafeCustomTokenRegistry {
  prepareUserReview(input: {
    readonly chainId: Eip155ChainId;
    readonly address: string;
    readonly signal: AbortSignal;
  }): Promise<WalletConnectSafeTokenReview>;
  commitUserApprovedReview(input: {
    readonly reviewId: string;
    readonly fingerprint: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
  cancelUserReview(
    reviewId: string,
    options: { readonly signal?: AbortSignal },
  ): void | Promise<void>;
  /** Returns only user-accepted local custom-token identities. */
  listAccepted(
    chainIds: readonly Eip155ChainId[],
    options: { readonly signal: AbortSignal },
  ): Promise<
    readonly Readonly<{
      readonly chainId: Eip155ChainId;
      readonly address: string;
    }>[]
  >;
}

/** Persisted EIP-2255 grants are scoped to a one-way local WC session hash. */
export interface WalletConnectSafePermissionStore {
  read(
    scope: Pick<DappGuardrailScope, "sessionScope" | "account">,
    options: { readonly signal: AbortSignal },
  ): Promise<WalletConnectSafePermissionGrant | undefined>;
  saveUserApproved(
    grant: WalletConnectSafePermissionGrant,
    options: { readonly signal: AbortSignal },
  ): Promise<WalletConnectSafePermissionGrant>;
}

export interface WalletConnectSafeAssetSnapshot {
  readonly chainId: Eip155ChainId;
  readonly address: "native" | string;
  readonly type: WalletConnectAssetType;
  readonly balance: `0x${string}`;
  readonly metadata?: Readonly<{
    readonly name: string;
    readonly symbol: string;
    readonly decimals: number;
  }>;
}

/**
 * A local bounded portfolio/cache projection. This is intentionally not an
 * arbitrary RPC read port. Its implementation may refresh elsewhere through
 * Wren's configured RPC paths, but this request itself starts no discovery.
 */
export interface WalletConnectSafeAssetReader {
  readKnownAssets(input: {
    readonly account: string;
    readonly chains: readonly EvmChainConfig[];
    readonly acceptedCustomTokens: readonly Readonly<{
      readonly chainId: Eip155ChainId;
      readonly address: string;
    }>[];
    readonly signal: AbortSignal;
  }): Promise<readonly WalletConnectSafeAssetSnapshot[]>;
}

export interface WalletConnectSafeMethodsDependencies {
  readonly authority: WalletConnectSafeLiveAuthority;
  readonly chains: WalletConnectSafeChainRegistry;
  readonly tokens: WalletConnectSafeCustomTokenRegistry;
  readonly permissions: WalletConnectSafePermissionStore;
  readonly assets: WalletConnectSafeAssetReader;
  readonly nowSeconds: () => number;
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
}

export type WalletConnectSafeMethodFailureCode =
  | "invalid-input"
  | "session-unavailable"
  | "request-expired"
  | "permission-required"
  | "required-method-unsupported"
  | "review-unavailable"
  | "review-expired"
  | "review-mismatch"
  | "registry-unavailable"
  | "token-review-unavailable"
  | "asset-read-unavailable"
  | "chain-unavailable"
  | "cancelled";

export class WalletConnectSafeMethodFailure extends Error {
  readonly jsonRpcCode: -32603 | 4100 | 4200 | 4901;

  constructor(readonly code: WalletConnectSafeMethodFailureCode) {
    super(code);
    this.name = "WalletConnectSafeMethodFailure";
    this.jsonRpcCode =
      code === "required-method-unsupported"
        ? 4200
        : code === "chain-unavailable"
          ? 4901
          : code === "session-unavailable" || code === "permission-required"
            ? 4100
            : -32603;
  }
}

export interface WalletConnectSafeAssetResult {
  readonly mode: "legacy" | "erc7811";
  readonly value:
    | Readonly<{
        readonly nativeCurrency: readonly WalletConnectSafeLegacyNativeAsset[];
        readonly erc20: readonly WalletConnectSafeLegacyErc20Asset[];
      }>
    | Readonly<Record<`0x${string}`, readonly WalletConnectSafeErc7811Asset[]>>;
}

export interface WalletConnectSafeLegacyNativeAsset {
  readonly chainId: `0x${string}`;
  readonly address: "native";
  readonly balance: `0x${string}`;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface WalletConnectSafeLegacyErc20Asset {
  readonly chainId: `0x${string}`;
  readonly address: string;
  readonly balance: `0x${string}`;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface WalletConnectSafeErc7811Asset {
  readonly address: "native" | string;
  readonly balance: `0x${string}`;
  readonly type: WalletConnectAssetType;
  readonly metadata?: Readonly<{
    readonly name: string;
    readonly symbol: string;
    readonly decimals: number;
  }>;
}

export interface WalletConnectSafeInteractiveReview {
  readonly reviewId: `wc-safe-review:${string}`;
  readonly fingerprint: `0x${string}`;
  readonly expiresAt: number;
  readonly kind: "permission" | "add-chain" | "watch-asset";
  readonly request:
    | WalletConnectAddEthereumChainRequest
    | WalletConnectWatchAssetRequest
    | Readonly<{ readonly requiredMethods: readonly string[] }>;
  /** No persistence occurred when this review was created. */
  readonly persistence: "user-approval-required";
  /** Add-chain must flow through a configured custom-network policy. */
  readonly chainDisposition?: "already-configured" | "custom-policy-required";
  readonly tokenReview?: WalletConnectSafeTokenReview;
}

export type WalletConnectSafeMethodResolution =
  | Readonly<{
      readonly state: "result";
      readonly value:
        | WalletConnectSafeAssetResult
        | readonly WalletConnectSafePermissionPresentation[];
    }>
  | Readonly<{
      readonly state: "review-required";
      readonly review: WalletConnectSafeInteractiveReview;
    }>;

interface LiveAdmission {
  readonly context: WalletConnectSafeRequestContext;
  readonly sessionScope: `wc-session-v1:${string}`;
  readonly account: string;
  readonly chains: readonly Eip155ChainId[];
  readonly methods: readonly string[];
  readonly sessionExpiresAt: number;
  readonly deadline: number;
}

interface PendingReview {
  readonly review: WalletConnectSafeInteractiveReview;
  readonly request: WalletConnectSafeParsedRequest;
  readonly admission: LiveAdmission;
}

export interface WalletConnectSafeOperationOptions {
  readonly signal?: AbortSignal;
}

interface WalletConnectSafeOperation {
  readonly signal: AbortSignal;
  readonly deadline: number;
  run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T>;
  assertCurrent(): void;
  cancel(): void;
  close(): void;
}

function fail(code: WalletConnectSafeMethodFailureCode): never {
  throw new WalletConnectSafeMethodFailure(code);
}

function mapPortFailure(
  error: unknown,
  fallback: WalletConnectSafeMethodFailureCode,
): never {
  if (error instanceof WalletConnectSafeMethodFailure) throw error;
  return fail(fallback);
}

function exactRecord(value: unknown, keys: readonly string[]) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("invalid-input");
  }
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    fail("invalid-input");
  }
  const actual = Object.keys(value);
  if (
    actual.length !== keys.length ||
    actual.some((key) => !keys.includes(key)) ||
    Object.values(Object.getOwnPropertyDescriptors(value)).some(
      (descriptor) =>
        !descriptor.enumerable || !Object.hasOwn(descriptor, "value"),
    )
  ) {
    fail("invalid-input");
  }
  return value as Record<string, unknown>;
}

function now(read: () => number): number {
  try {
    const value = read();
    if (!Number.isSafeInteger(value) || value < 0) fail("invalid-input");
    return value;
  } catch (error) {
    if (error instanceof WalletConnectSafeMethodFailure) throw error;
    return fail("invalid-input");
  }
}

function createOperation(
  readNow: () => number,
  latestDeadline: number,
  options: WalletConnectSafeOperationOptions | undefined,
): WalletConnectSafeOperation {
  const startedAt = now(readNow);
  const deadline = Math.min(
    latestDeadline,
    startedAt + MAX_WALLETCONNECT_SAFE_OPERATION_SECONDS,
  );
  if (!Number.isSafeInteger(deadline) || deadline <= startedAt) {
    fail("request-expired");
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options?.signal?.aborted) fail("cancelled");
  options?.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, (deadline - startedAt) * 1_000);
  const assertCurrent = () => {
    if (controller.signal.aborted || now(readNow) >= deadline) {
      fail("cancelled");
    }
  };
  return Object.freeze({
    signal: controller.signal,
    deadline,
    async run<T>(task: (signal: AbortSignal) => Promise<T>): Promise<T> {
      assertCurrent();
      let rejectAbort: ((reason: unknown) => void) | undefined;
      const cancelled = new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
      });
      const onAbort = () =>
        rejectAbort?.(new WalletConnectSafeMethodFailure("cancelled"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      try {
        const result = await Promise.race([task(controller.signal), cancelled]);
        assertCurrent();
        return result;
      } catch (error) {
        if (error instanceof WalletConnectSafeMethodFailure) throw error;
        if (controller.signal.aborted) return fail("cancelled");
        throw error;
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
      }
    },
    assertCurrent,
    cancel() {
      controller.abort();
    },
    close() {
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", abort);
      controller.abort();
    },
  });
}

function canonicalContext(value: unknown): WalletConnectSafeRequestContext {
  const input = exactRecord(value, [
    "topic",
    "requestId",
    "chainId",
    "method",
    "expiresAt",
  ]);
  if (
    typeof input.topic !== "string" ||
    !TOPIC.test(input.topic) ||
    !Number.isSafeInteger(input.requestId) ||
    (input.requestId as number) < 0 ||
    typeof input.chainId !== "string" ||
    typeof input.method !== "string" ||
    !Number.isSafeInteger(input.expiresAt) ||
    (input.expiresAt as number) < 0
  ) {
    fail("invalid-input");
  }
  const method = input.method as WalletConnectSafeMethod;
  if (
    ![
      "wallet_addEthereumChain",
      "wallet_watchAsset",
      "wallet_getAssets",
      "wallet_getPermissions",
      "wallet_requestPermissions",
    ].includes(method)
  ) {
    fail("invalid-input");
  }
  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(input.chainId);
  } catch {
    return fail("invalid-input");
  }
  return Object.freeze({
    topic: input.topic,
    requestId: input.requestId as number,
    chainId,
    method,
    expiresAt: input.expiresAt as number,
  });
}

function canonicalLive(
  context: WalletConnectSafeRequestContext,
  candidate: Awaited<ReturnType<WalletConnectSafeLiveAuthority["reAdmit"]>>,
  current: number,
): LiveAdmission {
  if (!candidate || typeof candidate !== "object") fail("session-unavailable");
  const input = exactRecord(candidate, [
    "account",
    "chains",
    "methods",
    "sessionExpiresAt",
  ]);
  if (
    typeof input.account !== "string" ||
    !ADDRESS.test(input.account) ||
    !Array.isArray(input.chains) ||
    !Array.isArray(input.methods) ||
    !Number.isSafeInteger(input.sessionExpiresAt) ||
    (input.sessionExpiresAt as number) < 0
  ) {
    fail("session-unavailable");
  }
  let chains: readonly Eip155ChainId[];
  try {
    chains = Object.freeze(
      input.chains.map((chain) => canonicalizeEip155ChainId(chain)),
    );
  } catch {
    return fail("session-unavailable");
  }
  if (
    new Set(chains).size !== chains.length ||
    !chains.includes(context.chainId as Eip155ChainId)
  ) {
    fail("session-unavailable");
  }
  const methods = input.methods.filter(
    (method): method is string => typeof method === "string",
  );
  if (
    methods.length !== input.methods.length ||
    new Set(methods).size !== methods.length ||
    !methods.includes(context.method)
  ) {
    fail("session-unavailable");
  }
  const deadline = Math.min(
    context.expiresAt,
    input.sessionExpiresAt as number,
  );
  if (deadline <= current) fail("request-expired");
  try {
    return Object.freeze({
      context,
      sessionScope: createDappGuardrailSessionScopeId(context.topic),
      account: input.account.toLowerCase(),
      chains: Object.freeze([...chains]),
      methods: Object.freeze([...methods]),
      sessionExpiresAt: input.sessionExpiresAt as number,
      deadline,
    });
  } catch {
    return fail("session-unavailable");
  }
}

function sameAdmission(left: LiveAdmission, right: LiveAdmission) {
  return (
    left.sessionScope === right.sessionScope &&
    left.account === right.account &&
    left.sessionExpiresAt === right.sessionExpiresAt &&
    left.chains.length === right.chains.length &&
    left.chains.every((value, index) => value === right.chains[index]) &&
    left.methods.length === right.methods.length &&
    left.methods.every((value, index) => value === right.methods[index])
  );
}

async function randomReviewId(
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<`wc-safe-review:${string}`> {
  try {
    const bytes = await randomBytes(REVIEW_RANDOM_BYTES);
    if (
      !(bytes instanceof Uint8Array) ||
      Object.getPrototypeOf(bytes) !== Uint8Array.prototype ||
      bytes.length !== REVIEW_RANDOM_BYTES
    ) {
      fail("review-unavailable");
    }
    const result = `wc-safe-review:${[...bytes]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")}` as `wc-safe-review:${string}`;
    if (!REVIEW_ID.test(result)) fail("review-unavailable");
    return result;
  } catch (error) {
    if (error instanceof WalletConnectSafeMethodFailure) throw error;
    return fail("review-unavailable");
  }
}

function reviewFingerprint(
  admission: LiveAdmission,
  request: WalletConnectSafeParsedRequest,
): `0x${string}` {
  const stable = JSON.stringify({
    account: admission.account,
    chainId: admission.context.chainId,
    deadline: admission.deadline,
    method: request.method,
    request,
    sessionScope: admission.sessionScope,
  });
  return keccak256(toUtf8Bytes(stable)) as `0x${string}`;
}

function permissionScope(admission: LiveAdmission) {
  return Object.freeze({
    sessionScope: admission.sessionScope,
    account: admission.account,
  });
}

function sameArray<T>(left: readonly T[], right: readonly T[]) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function revalidatePermissionGrant(
  candidate: unknown,
  expected: Readonly<{
    readonly scope: Pick<DappGuardrailScope, "sessionScope" | "account">;
    readonly chains: readonly Eip155ChainId[];
    readonly expiresAt: number;
    /** Omit only for a stored read whose exact user-requested subset is local state. */
    readonly methods?: readonly WalletConnectSafePermissionMethod[];
    /** A persisted capability must never exceed the exact live session methods. */
    readonly liveMethods: readonly string[];
  }>,
  code: WalletConnectSafeMethodFailureCode,
): WalletConnectSafePermissionGrant {
  const input = exactRecord(candidate, [
    "version",
    "sessionScope",
    "account",
    "chains",
    "methods",
    "expiresAt",
  ]);
  if (!Array.isArray(input.chains) || !Array.isArray(input.methods)) {
    fail(code);
  }
  let grant: WalletConnectSafePermissionGrant;
  let expectedGrant: WalletConnectSafePermissionGrant;
  try {
    grant = createWalletConnectSafePermissionGrant({
      sessionScope: input.sessionScope as `wc-session-v1:${string}`,
      account: input.account as string,
      chains: input.chains as Eip155ChainId[],
      methods: input.methods as WalletConnectSafePermissionMethod[],
      expiresAt: input.expiresAt as number,
    });
    expectedGrant = createWalletConnectSafePermissionGrant({
      ...expected.scope,
      chains: expected.chains,
      methods: expected.methods ?? grant.methods,
      expiresAt: expected.expiresAt,
    });
  } catch {
    return fail(code);
  }
  if (
    input.version !== grant.version ||
    input.sessionScope !== grant.sessionScope ||
    input.account !== grant.account ||
    input.expiresAt !== grant.expiresAt ||
    !sameArray(input.chains, grant.chains) ||
    !sameArray(input.methods, grant.methods) ||
    grant.sessionScope !== expectedGrant.sessionScope ||
    grant.account !== expectedGrant.account ||
    grant.expiresAt !== expectedGrant.expiresAt ||
    !sameArray(grant.chains, expectedGrant.chains) ||
    !sameArray(grant.methods, expectedGrant.methods) ||
    !grant.methods.every((method) => expected.liveMethods.includes(method))
  ) {
    fail(code);
  }
  return grant;
}

function expectedStoredPermission(admission: LiveAdmission) {
  return Object.freeze({
    scope: permissionScope(admission),
    chains: admission.chains,
    expiresAt: admission.sessionExpiresAt,
    liveMethods: admission.methods,
  });
}

function requirePermission(
  grant: WalletConnectSafePermissionGrant | undefined,
  admission: LiveAdmission,
  method: WalletConnectSafePermissionMethod,
  chainId: Eip155ChainId | undefined,
  current: number,
) {
  if (
    !grant ||
    !walletConnectSafePermissionCovers(grant, {
      ...permissionScope(admission),
      ...(chainId === undefined ? {} : { chainId }),
      method,
      nowSeconds: current,
    })
  ) {
    fail("permission-required");
  }
}

function validateAsset(value: unknown): WalletConnectSafeAssetSnapshot {
  const input = exactRecord(value, [
    "chainId",
    "address",
    "type",
    "balance",
    ...(value !== null &&
    typeof value === "object" &&
    Object.hasOwn(value, "metadata")
      ? ["metadata"]
      : []),
  ]);
  if (
    typeof input.chainId !== "string" ||
    (input.address !== "native" &&
      (typeof input.address !== "string" || !ADDRESS.test(input.address))) ||
    (input.type !== "native" && input.type !== "erc20") ||
    typeof input.balance !== "string" ||
    input.balance.length > 66 ||
    !QUANTITY.test(input.balance)
  ) {
    fail("asset-read-unavailable");
  }
  try {
    if (BigInt(input.balance) > MAX_UINT256) fail("asset-read-unavailable");
  } catch {
    return fail("asset-read-unavailable");
  }
  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(input.chainId);
  } catch {
    return fail("asset-read-unavailable");
  }
  if (
    (input.type === "native" && input.address !== "native") ||
    (input.type === "erc20" && input.address === "native")
  ) {
    fail("asset-read-unavailable");
  }
  let metadata:
    | Readonly<{
        readonly name: string;
        readonly symbol: string;
        readonly decimals: number;
      }>
    | undefined;
  if (input.metadata !== undefined) {
    const parsed = exactRecord(input.metadata, ["name", "symbol", "decimals"]);
    if (
      typeof parsed.name !== "string" ||
      parsed.name.length === 0 ||
      parsed.name.length > MAX_ASSET_TEXT ||
      UNSAFE_TEXT.test(parsed.name) ||
      typeof parsed.symbol !== "string" ||
      parsed.symbol.length === 0 ||
      parsed.symbol.length > MAX_ASSET_SYMBOL ||
      UNSAFE_TEXT.test(parsed.symbol) ||
      !Number.isInteger(parsed.decimals) ||
      (parsed.decimals as number) < 0 ||
      (parsed.decimals as number) > 255
    ) {
      fail("asset-read-unavailable");
    }
    metadata = Object.freeze({
      name: parsed.name,
      symbol: parsed.symbol,
      decimals: parsed.decimals as number,
    });
  }
  if (input.type === "erc20" && metadata === undefined) {
    fail("asset-read-unavailable");
  }
  return Object.freeze({
    chainId,
    address:
      input.address === "native" ? "native" : input.address.toLowerCase(),
    type: input.type,
    balance: input.balance as `0x${string}`,
    ...(metadata === undefined ? {} : { metadata }),
  });
}

function selectorMatches(
  asset: WalletConnectSafeAssetSnapshot,
  selector: WalletConnectAssetSelector,
) {
  return asset.type === selector.type && asset.address === selector.address;
}

function selectAssets(
  request: WalletConnectGetAssetsRequest,
  assets: readonly WalletConnectSafeAssetSnapshot[],
  allowedChains: ReadonlySet<Eip155ChainId>,
): readonly WalletConnectSafeAssetSnapshot[] {
  let candidates = assets.filter(({ chainId }) => allowedChains.has(chainId));
  if (request.assetFilter) {
    return Object.freeze(
      candidates.filter((asset) => {
        const selectors = request.assetFilter?.[asset.chainId];
        return (
          selectors?.some((selector) => selectorMatches(asset, selector)) ===
          true
        );
      }),
    );
  }
  if (request.chainFilter) {
    const requested = new Set(request.chainFilter);
    candidates = candidates.filter(({ chainId }) => requested.has(chainId));
  }
  if (request.assetTypeFilter) {
    const requested = new Set(request.assetTypeFilter);
    candidates = candidates.filter(({ type }) => requested.has(type));
  }
  return Object.freeze(candidates);
}

function compareAssets(
  left: WalletConnectSafeAssetSnapshot,
  right: WalletConnectSafeAssetSnapshot,
) {
  const leftChain = BigInt(left.chainId.slice("eip155:".length));
  const rightChain = BigInt(right.chainId.slice("eip155:".length));
  if (leftChain !== rightChain) return leftChain < rightChain ? -1 : 1;
  if (left.type !== right.type) return left.type === "native" ? -1 : 1;
  return left.address.localeCompare(right.address);
}

function presentAssets(
  request: WalletConnectGetAssetsRequest,
  assets: readonly WalletConnectSafeAssetSnapshot[],
  allowedChains: ReadonlySet<Eip155ChainId>,
): WalletConnectSafeAssetResult {
  const sorted = [...assets].sort(compareAssets);
  if (request.mode === "legacy") {
    const nativeCurrency = sorted
      .filter((asset) => asset.type === "native" && asset.metadata)
      .map((asset) =>
        Object.freeze({
          chainId: eip155ToRpcChainId(asset.chainId),
          address: "native" as const,
          balance: asset.balance,
          name: asset.metadata!.name,
          symbol: asset.metadata!.symbol,
          decimals: asset.metadata!.decimals,
        }),
      );
    const erc20 = sorted
      .filter((asset) => asset.type === "erc20" && asset.metadata)
      .map((asset) =>
        Object.freeze({
          chainId: eip155ToRpcChainId(asset.chainId),
          address: asset.address as string,
          balance: asset.balance,
          name: asset.metadata!.name,
          symbol: asset.metadata!.symbol,
          decimals: asset.metadata!.decimals,
        }),
      );
    return Object.freeze({
      mode: "legacy",
      value: Object.freeze({
        nativeCurrency: Object.freeze(nativeCurrency),
        erc20: Object.freeze(erc20),
      }),
    });
  }
  const result: Record<`0x${string}`, WalletConnectSafeErc7811Asset[]> =
    Object.create(null) as Record<
      `0x${string}`,
      WalletConnectSafeErc7811Asset[]
    >;
  const requestedChains = request.assetFilter
    ? Object.keys(request.assetFilter).map((chain) => chain as Eip155ChainId)
    : request.chainFilter;
  for (const chain of requestedChains ?? []) {
    if (allowedChains.has(chain)) result[eip155ToRpcChainId(chain)] = [];
  }
  for (const asset of sorted) {
    const chain = eip155ToRpcChainId(asset.chainId);
    (result[chain] ??= []).push(
      Object.freeze({
        address: asset.address,
        balance: asset.balance,
        type: asset.type,
        ...(asset.metadata === undefined ? {} : { metadata: asset.metadata }),
      }),
    );
  }
  return Object.freeze({
    mode: "erc7811",
    value: Object.freeze(
      Object.fromEntries(
        Object.entries(result).map(([chain, entries]) => [
          chain,
          Object.freeze(entries),
        ]),
      ),
    ) as Readonly<
      Record<`0x${string}`, readonly WalletConnectSafeErc7811Asset[]>
    >,
  });
}

/**
 * Process-local coordination for the methods. Pending approval artifacts are
 * intentionally restart-ephemeral: a restart cannot turn an unsigned request
 * into a delayed network/token/permission change.
 */
export function createWalletConnectSafeMethodsService(
  dependencies: WalletConnectSafeMethodsDependencies,
) {
  const pending = new Map<`wc-safe-review:${string}`, PendingReview>();
  const activeOperations = new Map<
    `wc-session-v1:${string}`,
    Set<WalletConnectSafeOperation>
  >();

  const track = (
    admission: LiveAdmission,
    operation: WalletConnectSafeOperation,
  ) => {
    const active = activeOperations.get(admission.sessionScope) ?? new Set();
    active.add(operation);
    activeOperations.set(admission.sessionScope, active);
  };

  const untrack = (
    admission: LiveAdmission | undefined,
    operation: WalletConnectSafeOperation,
  ) => {
    if (!admission) return;
    const active = activeOperations.get(admission.sessionScope);
    if (!active) return;
    active.delete(operation);
    if (active.size === 0) activeOperations.delete(admission.sessionScope);
  };

  const admit = async (
    input: unknown,
    operation: WalletConnectSafeOperation,
  ): Promise<LiveAdmission> => {
    const context = canonicalContext(input);
    const current = now(dependencies.nowSeconds);
    let live: Awaited<ReturnType<WalletConnectSafeLiveAuthority["reAdmit"]>>;
    try {
      live = await operation.run((signal) =>
        dependencies.authority.reAdmit(context, { signal }),
      );
    } catch (error) {
      return mapPortFailure(error, "session-unavailable");
    }
    const admitted = canonicalLive(context, live, current);
    if (admitted.deadline > operation.deadline) {
      return Object.freeze({ ...admitted, deadline: operation.deadline });
    }
    return admitted;
  };

  const requireStoredPermission = async (
    admission: LiveAdmission,
    method: WalletConnectSafePermissionMethod,
    chainId: Eip155ChainId | undefined,
    operation: WalletConnectSafeOperation,
  ) => {
    let grant: WalletConnectSafePermissionGrant | undefined;
    try {
      grant = await operation.run((signal) =>
        dependencies.permissions.read(permissionScope(admission), { signal }),
      );
      if (grant !== undefined) {
        grant = revalidatePermissionGrant(
          grant,
          expectedStoredPermission(admission),
          "permission-required",
        );
      }
    } catch (error) {
      return mapPortFailure(error, "permission-required");
    }
    requirePermission(
      grant,
      admission,
      method,
      chainId,
      now(dependencies.nowSeconds),
    );
  };

  const prepareReview = async (
    request: WalletConnectSafeParsedRequest,
    admission: LiveAdmission,
    operation: WalletConnectSafeOperation,
    review: Omit<
      WalletConnectSafeInteractiveReview,
      "reviewId" | "fingerprint" | "expiresAt"
    >,
  ) => {
    purgeExpired(now(dependencies.nowSeconds));
    if (pending.size >= MAX_WALLETCONNECT_SAFE_PENDING_REVIEWS) {
      fail("review-unavailable");
    }
    const reviewId = await operation.run(() =>
      randomReviewId(dependencies.randomBytes),
    );
    if (pending.has(reviewId)) fail("review-unavailable");
    const fingerprint = reviewFingerprint(admission, request);
    const artifact = Object.freeze({
      ...review,
      reviewId,
      fingerprint,
      expiresAt: admission.deadline,
    }) as WalletConnectSafeInteractiveReview;
    pending.set(
      reviewId,
      Object.freeze({ review: artifact, request, admission }),
    );
    return artifact;
  };

  function retire(
    reviewId: `wc-safe-review:${string}`,
    pendingReview: PendingReview,
  ) {
    pending.delete(reviewId);
    const tokenReview = pendingReview.review.tokenReview;
    if (tokenReview?.state !== "review-required") return;
    try {
      void Promise.resolve(
        dependencies.tokens.cancelUserReview(tokenReview.reviewId, {}),
      ).catch(() => {
        // Local retirement is authoritative; the token review is ephemeral.
      });
    } catch {
      // Local retirement is authoritative; the token review is ephemeral.
    }
  }

  function purgeExpired(current: number) {
    const stale = [...pending].filter(
      ([, candidate]) => candidate.review.expiresAt <= current,
    );
    for (const [reviewId, candidate] of stale) retire(reviewId, candidate);
  }

  return Object.freeze({
    /** Resolves passive getters or creates an explicit, non-persisting review. */
    async resolve(
      input: {
        readonly context: WalletConnectSafeRequestContext;
        readonly params: unknown;
      },
      options?: WalletConnectSafeOperationOptions,
    ): Promise<WalletConnectSafeMethodResolution> {
      const envelope = exactRecord(input, ["context", "params"]);
      const context = canonicalContext(envelope.context);
      const request = parseWalletConnectSafeMethod(
        context.method,
        envelope.params,
      );
      const operation = createOperation(
        dependencies.nowSeconds,
        context.expiresAt,
        options,
      );
      let admission: LiveAdmission | undefined;
      try {
        const liveAdmission = await admit(context, operation);
        admission = liveAdmission;
        track(liveAdmission, operation);

        if (request.method === "wallet_getPermissions") {
          let grant: WalletConnectSafePermissionGrant | undefined;
          try {
            grant = await operation.run((signal) =>
              dependencies.permissions.read(permissionScope(liveAdmission), {
                signal,
              }),
            );
            if (grant !== undefined) {
              grant = revalidatePermissionGrant(
                grant,
                expectedStoredPermission(liveAdmission),
                "permission-required",
              );
            }
          } catch (error) {
            return mapPortFailure(error, "permission-required");
          }
          const current = now(dependencies.nowSeconds);
          const active =
            grant &&
            walletConnectSafePermissionCovers(grant, {
              ...permissionScope(liveAdmission),
              method: "eth_accounts",
              nowSeconds: current,
            });
          return Object.freeze({
            state: "result",
            value:
              active && grant
                ? Object.freeze([presentWalletConnectSafePermission(grant)])
                : Object.freeze([]),
          });
        }

        if (request.method === "wallet_getAssets") {
          await requireStoredPermission(
            liveAdmission,
            "wallet_getAssets",
            context.chainId as Eip155ChainId,
            operation,
          );
          if (
            request.account !== undefined &&
            request.account !== liveAdmission.account
          ) {
            return fail("permission-required");
          }
          const allowed = new Set(liveAdmission.chains);
          const requestedChains = request.assetFilter
            ? Object.keys(request.assetFilter).map(
                (chain) => chain as Eip155ChainId,
              )
            : (request.chainFilter ?? liveAdmission.chains);
          const permittedChains = requestedChains.filter((chain) =>
            allowed.has(chain),
          );
          let configured: readonly EvmChainConfig[];
          let customTokens: Awaited<
            ReturnType<WalletConnectSafeCustomTokenRegistry["listAccepted"]>
          >;
          let rawAssets: readonly WalletConnectSafeAssetSnapshot[];
          try {
            const found = await Promise.all(
              permittedChains.map((chain) =>
                operation.run((signal) =>
                  dependencies.chains.findConfigured(chain, { signal }),
                ),
              ),
            );
            const permitted = new Set(permittedChains);
            configured = Object.freeze(
              found.filter(
                (chain): chain is EvmChainConfig =>
                  chain?.enabled === true && permitted.has(chain.id),
              ),
            );
            const configuredIds = Object.freeze(configured.map(({ id }) => id));
            customTokens = await operation.run((signal) =>
              dependencies.tokens.listAccepted(configuredIds, { signal }),
            );
            rawAssets = await operation.run((signal) =>
              dependencies.assets.readKnownAssets({
                account: liveAdmission.account,
                chains: configured,
                acceptedCustomTokens: customTokens,
                signal,
              }),
            );
          } catch (error) {
            return mapPortFailure(error, "asset-read-unavailable");
          }
          if (
            !Array.isArray(rawAssets) ||
            rawAssets.length > MAX_ASSET_RESULTS
          ) {
            return fail("asset-read-unavailable");
          }
          const configuredIds = new Set(configured.map(({ id }) => id));
          const validated = rawAssets
            .map(validateAsset)
            .filter((asset) => configuredIds.has(asset.chainId));
          return Object.freeze({
            state: "result",
            value: presentAssets(
              request,
              selectAssets(request, validated, configuredIds),
              configuredIds,
            ),
          });
        }

        if (request.method === "wallet_requestPermissions") {
          if (
            !request.requiredMethods.every(isWalletConnectSafePermissionMethod)
          ) {
            return fail("required-method-unsupported");
          }
          if (
            !request.requiredMethods.every((method) =>
              liveAdmission.methods.includes(method),
            )
          ) {
            return fail("required-method-unsupported");
          }
          return Object.freeze({
            state: "review-required",
            review: await prepareReview(request, liveAdmission, operation, {
              kind: "permission",
              request: Object.freeze({
                requiredMethods: request.requiredMethods,
              }),
              persistence: "user-approval-required",
            }),
          });
        }

        if (request.method === "wallet_addEthereumChain") {
          await requireStoredPermission(
            liveAdmission,
            "wallet_addEthereumChain",
            context.chainId as Eip155ChainId,
            operation,
          );
          let existing: EvmChainConfig | undefined;
          try {
            existing = await operation.run((signal) =>
              dependencies.chains.findConfigured(request.chainId, { signal }),
            );
          } catch (error) {
            return mapPortFailure(error, "registry-unavailable");
          }
          if (existing !== undefined && !existing.enabled) {
            return fail("chain-unavailable");
          }
          return Object.freeze({
            state: "review-required",
            review: await prepareReview(request, liveAdmission, operation, {
              kind: "add-chain",
              request,
              persistence: "user-approval-required",
              chainDisposition:
                existing === undefined
                  ? "custom-policy-required"
                  : "already-configured",
            }),
          });
        }

        const tokenChain =
          request.chainId ?? (context.chainId as Eip155ChainId);
        await requireStoredPermission(
          liveAdmission,
          "wallet_watchAsset",
          tokenChain,
          operation,
        );
        if (!liveAdmission.chains.includes(tokenChain))
          fail("permission-required");
        let tokenReview: WalletConnectSafeTokenReview;
        try {
          tokenReview = await operation.run((signal) =>
            dependencies.tokens.prepareUserReview({
              chainId: tokenChain,
              address: request.address,
              signal,
            }),
          );
        } catch (error) {
          return mapPortFailure(error, "token-review-unavailable");
        }
        const tokenReviewInput = exactRecord(tokenReview, [
          "reviewId",
          "fingerprint",
          "expiresAt",
          "chainId",
          "address",
          "state",
        ]);
        if (
          typeof tokenReviewInput.reviewId !== "string" ||
          !TOKEN_REVIEW_ID.test(tokenReviewInput.reviewId) ||
          typeof tokenReviewInput.fingerprint !== "string" ||
          !FINGERPRINT.test(tokenReviewInput.fingerprint) ||
          !Number.isSafeInteger(tokenReviewInput.expiresAt) ||
          (tokenReviewInput.expiresAt as number) <=
            now(dependencies.nowSeconds) ||
          tokenReviewInput.chainId !== tokenChain ||
          tokenReviewInput.address !== request.address ||
          (tokenReviewInput.state !== "already-known" &&
            tokenReviewInput.state !== "review-required")
        ) {
          return fail("token-review-unavailable");
        }
        tokenReview = Object.freeze({
          reviewId: tokenReviewInput.reviewId,
          fingerprint: tokenReviewInput.fingerprint as `0x${string}`,
          expiresAt: tokenReviewInput.expiresAt as number,
          chainId: tokenChain,
          address: request.address,
          state: tokenReviewInput.state,
        }) as WalletConnectSafeTokenReview;
        const refreshed = await admit(context, operation);
        if (!sameAdmission(liveAdmission, refreshed))
          fail("session-unavailable");
        return Object.freeze({
          state: "review-required",
          review: await prepareReview(request, refreshed, operation, {
            kind: "watch-asset",
            request,
            persistence: "user-approval-required",
            tokenReview,
          }),
        });
      } finally {
        untrack(admission, operation);
        operation.close();
      }
    },

    /**
     * This is the only persistence path. UI must call it after an explicit
     * user decision and pass both opaque review id and exact fingerprint.
     */
    async approve(
      input: {
        readonly reviewId: string;
        readonly fingerprint: string;
      },
      options?: WalletConnectSafeOperationOptions,
    ): Promise<
      null | true | readonly WalletConnectSafePermissionPresentation[]
    > {
      const candidate = exactRecord(input, ["reviewId", "fingerprint"]);
      if (
        typeof candidate.reviewId !== "string" ||
        !REVIEW_ID.test(candidate.reviewId) ||
        typeof candidate.fingerprint !== "string" ||
        !FINGERPRINT.test(candidate.fingerprint)
      ) {
        return fail("invalid-input");
      }
      const reviewId = candidate.reviewId as `wc-safe-review:${string}`;
      const pendingReview = pending.get(reviewId);
      if (!pendingReview) fail("review-unavailable");
      if (
        candidate.fingerprint !== pendingReview.review.fingerprint ||
        now(dependencies.nowSeconds) >= pendingReview.review.expiresAt
      ) {
        await retire(reviewId, pendingReview);
        fail("review-mismatch");
      }
      const operation = createOperation(
        dependencies.nowSeconds,
        pendingReview.review.expiresAt,
        options,
      );
      pending.delete(reviewId);
      let current: LiveAdmission | undefined;
      try {
        const currentAdmission = await admit(
          pendingReview.admission.context,
          operation,
        );
        current = currentAdmission;
        track(currentAdmission, operation);
        if (!sameAdmission(pendingReview.admission, currentAdmission)) {
          fail("session-unavailable");
        }

        if (pendingReview.request.method === "wallet_requestPermissions") {
          if (
            !pendingReview.request.requiredMethods.every(
              isWalletConnectSafePermissionMethod,
            )
          ) {
            fail("required-method-unsupported");
          }
          const methods = [
            "eth_accounts",
            ...pendingReview.request.requiredMethods,
          ] as const;
          if (
            !methods.every((method) =>
              currentAdmission.methods.includes(method),
            )
          ) {
            fail("required-method-unsupported");
          }
          const grant = createWalletConnectSafePermissionGrant({
            ...permissionScope(currentAdmission),
            chains: currentAdmission.chains,
            methods,
            expiresAt: currentAdmission.sessionExpiresAt,
          });
          let saved: WalletConnectSafePermissionGrant;
          try {
            saved = await operation.run((signal) =>
              dependencies.permissions.saveUserApproved(grant, { signal }),
            );
            saved = revalidatePermissionGrant(
              saved,
              Object.freeze({
                ...expectedStoredPermission(currentAdmission),
                methods: grant.methods,
              }),
              "registry-unavailable",
            );
          } catch (error) {
            return mapPortFailure(error, "registry-unavailable");
          }
          if (
            !walletConnectSafePermissionCovers(saved, {
              ...permissionScope(currentAdmission),
              method: "eth_accounts",
              nowSeconds: now(dependencies.nowSeconds),
            })
          ) {
            return fail("registry-unavailable");
          }
          return Object.freeze([presentWalletConnectSafePermission(saved)]);
        }

        if (pendingReview.request.method === "wallet_addEthereumChain") {
          const addChain = pendingReview.request;
          if (pendingReview.review.chainDisposition === "already-configured") {
            let existing: EvmChainConfig | undefined;
            try {
              existing = await operation.run((signal) =>
                dependencies.chains.findConfigured(addChain.chainId, {
                  signal,
                }),
              );
            } catch (error) {
              return mapPortFailure(error, "registry-unavailable");
            }
            if (!existing?.enabled) fail("chain-unavailable");
            return null;
          }
          let saved: EvmChainConfig;
          try {
            saved = await operation.run((signal) =>
              dependencies.chains.saveUserApprovedCustomChain(addChain, {
                signal,
              }),
            );
          } catch (error) {
            return mapPortFailure(error, "registry-unavailable");
          }
          if (saved.id !== addChain.chainId || !saved.enabled) {
            return fail("registry-unavailable");
          }
          return null;
        }

        const tokenReview = pendingReview.review.tokenReview;
        if (
          !tokenReview ||
          now(dependencies.nowSeconds) >= tokenReview.expiresAt
        ) {
          fail("review-expired");
        }
        try {
          if (tokenReview.state === "review-required") {
            await operation.run((signal) =>
              dependencies.tokens.commitUserApprovedReview({
                reviewId: tokenReview.reviewId,
                fingerprint: tokenReview.fingerprint,
                signal,
              }),
            );
          }
        } catch (error) {
          return mapPortFailure(error, "token-review-unavailable");
        }
        return true;
      } finally {
        untrack(current, operation);
        operation.close();
      }
    },

    /** Dismissal is side-effect free except for retiring a prepared token review. */
    async reject(reviewId: unknown): Promise<boolean> {
      if (typeof reviewId !== "string" || !REVIEW_ID.test(reviewId)) {
        return fail("invalid-input");
      }
      const pendingReview = pending.get(reviewId as `wc-safe-review:${string}`);
      if (!pendingReview) return false;
      await retire(reviewId as `wc-safe-review:${string}`, pendingReview);
      return true;
    },

    /** Called before a local WC topic is revoked; raw topics never enter persistence. */
    async cancelForSessionScope(sessionScope: unknown): Promise<number> {
      if (
        typeof sessionScope !== "string" ||
        !/^wc-session-v1:[0-9a-f]{64}$/u.test(sessionScope)
      ) {
        return fail("invalid-input");
      }
      const scope = sessionScope as `wc-session-v1:${string}`;
      const matched = [...pending].filter(
        ([, candidate]) => candidate.admission.sessionScope === scope,
      );
      for (const operation of activeOperations.get(scope) ?? []) {
        operation.cancel();
      }
      await Promise.all(
        matched.map(([reviewId, candidate]) => retire(reviewId, candidate)),
      );
      return matched.length;
    },

    /** Account switch, app shutdown, and transport reset retire every pending review. */
    async cancelAll(): Promise<number> {
      const active = [...pending];
      for (const operations of activeOperations.values()) {
        for (const operation of operations) operation.cancel();
      }
      await Promise.all(
        active.map(([reviewId, candidate]) => retire(reviewId, candidate)),
      );
      return active.length;
    },
  });
}

export type WalletConnectSafeMethodsService = ReturnType<
  typeof createWalletConnectSafeMethodsService
>;
