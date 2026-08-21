import { getAddress } from "ethers";

import {
  canonicalizeEip155ChainId,
  canonicalizeHttpsUrl,
  type Eip155ChainId,
} from "./chain";

/**
 * These are deliberately not added to WalletConnect's advertised namespace by
 * this module. Transport composition must opt in only after it can supply the
 * live-session re-admission and native review boundaries in the application
 * layer.
 */
export const WALLETCONNECT_SAFE_METHODS = Object.freeze([
  "wallet_addEthereumChain",
  "wallet_watchAsset",
  "wallet_getAssets",
  "wallet_getPermissions",
  "wallet_requestPermissions",
] as const);

export type WalletConnectSafeMethod =
  (typeof WALLETCONNECT_SAFE_METHODS)[number];

export const WALLETCONNECT_SAFE_PERMISSION_METHODS = Object.freeze([
  "eth_accounts",
  ...WALLETCONNECT_SAFE_METHODS,
] as const);

export type WalletConnectSafePermissionMethod =
  (typeof WALLETCONNECT_SAFE_PERMISSION_METHODS)[number];

export const WALLETCONNECT_PERMISSION_CAVEAT =
  "wren:walletConnectSessionScope" as const;
export const WALLETCONNECT_SAFE_PERMISSION_VERSION = 1 as const;

export const MAX_WALLETCONNECT_SAFE_ADD_CHAIN_URLS = 5;
export const MAX_WALLETCONNECT_SAFE_ASSET_CHAINS = 16;
export const MAX_WALLETCONNECT_SAFE_ASSET_FILTERS = 64;
export const MAX_WALLETCONNECT_SAFE_PERMISSION_METHOD_HINTS = 16;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const EIP1193_CHAIN = /^0x(?:[1-9a-fA-F][0-9a-fA-F]*)$/u;
const UINT = /^(?:0|[1-9][0-9]*)$/u;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_TEXT = 128;
const MAX_SYMBOL = 32;
const MAX_METHOD = 120;

export type WalletConnectSafeMethodErrorCode =
  "invalid-params" | "unsupported-method";

export class WalletConnectSafeMethodError extends Error {
  readonly jsonRpcCode = -32602 as const;

  constructor(readonly code: WalletConnectSafeMethodErrorCode) {
    super(code);
    this.name = "WalletConnectSafeMethodError";
  }
}

export interface WalletConnectAddEthereumChainRequest {
  readonly method: "wallet_addEthereumChain";
  /** Canonical CAIP-2 chain identity used by local policy and persistence. */
  readonly chainId: Eip155ChainId;
  /** Canonical EIP-1193 hexadecimal form, retained for the response boundary. */
  readonly rpcChainId: `0x${string}`;
  readonly chainName: string;
  readonly nativeCurrency: Readonly<{
    readonly name: string;
    readonly symbol: string;
    readonly decimals: number;
  }>;
  /** HTTPS suggestions only. They are not transport authority. */
  readonly rpcUrls: readonly string[];
  readonly blockExplorerUrls: readonly string[];
  readonly iconUrls: readonly string[];
}

export interface WalletConnectWatchAssetRequest {
  readonly method: "wallet_watchAsset";
  readonly type: "ERC20";
  /** EIP-55 checksum form, retained for configured-RPC contract observation. */
  readonly address: string;
  /**
   * EIP-747/Desktop-compatible positive safe-integer override. It is converted
   * to CAIP-2 before policy; an omitted value uses the admitted WC route.
   */
  readonly chainId?: Eip155ChainId;
}

export type WalletConnectAssetType = "native" | "erc20";

export interface WalletConnectAssetSelector {
  readonly address: "native" | string;
  readonly type: WalletConnectAssetType;
}

export interface WalletConnectGetAssetsRequest {
  readonly method: "wallet_getAssets";
  readonly mode: "legacy" | "erc7811";
  /** Present only for the parameterized ERC-7811-compatible request. */
  readonly account?: string;
  readonly assetFilter?: Readonly<
    Record<Eip155ChainId, readonly WalletConnectAssetSelector[]>
  >;
  readonly assetTypeFilter?: readonly WalletConnectAssetType[];
  readonly chainFilter?: readonly Eip155ChainId[];
}

export interface WalletConnectGetPermissionsRequest {
  readonly method: "wallet_getPermissions";
}

export interface WalletConnectRequestPermissionsRequest {
  readonly method: "wallet_requestPermissions";
  /** A compatibility hint; it never widens a persisted grant. */
  readonly requiredMethods: readonly string[];
}

export type WalletConnectSafeParsedRequest =
  | WalletConnectAddEthereumChainRequest
  | WalletConnectWatchAssetRequest
  | WalletConnectGetAssetsRequest
  | WalletConnectGetPermissionsRequest
  | WalletConnectRequestPermissionsRequest;

export interface WalletConnectSafePermissionGrant {
  readonly version: typeof WALLETCONNECT_SAFE_PERMISSION_VERSION;
  /** Local one-way session scope, never dapp metadata or a global identity. */
  readonly sessionScope: `wc-session-v1:${string}`;
  readonly account: string;
  readonly chains: readonly Eip155ChainId[];
  readonly methods: readonly WalletConnectSafePermissionMethod[];
  readonly expiresAt: number;
}

export interface WalletConnectSafePermissionPresentation {
  readonly parentCapability: "eth_accounts";
  readonly caveats: readonly [
    Readonly<{
      readonly type: typeof WALLETCONNECT_PERMISSION_CAVEAT;
      readonly value: Readonly<{
        readonly account: string;
        readonly chains: readonly `0x${string}`[];
        readonly methods: readonly WalletConnectSafePermissionMethod[];
        readonly expiresAt: number;
      }>;
    }>,
  ];
}

function fail(code: WalletConnectSafeMethodErrorCode): never {
  throw new WalletConnectSafeMethodError(code);
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(value).length !== 0) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => descriptor.enumerable && Object.hasOwn(descriptor, "value"),
  );
}

function exactRecord(value: unknown, keys: readonly string[]) {
  if (!plainRecord(value)) fail("invalid-params");
  const actual = Object.keys(value);
  if (
    actual.length !== keys.length ||
    actual.some((key) => !keys.includes(key))
  ) {
    fail("invalid-params");
  }
  return value;
}

function recordWithOptionalKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
) {
  if (!plainRecord(value)) fail("invalid-params");
  const actual = Object.keys(value);
  if (
    !required.every((key) => Object.hasOwn(value, key)) ||
    actual.some((key) => !required.includes(key) && !optional.includes(key))
  ) {
    fail("invalid-params");
  }
  return value;
}

function canonicalText(value: unknown, maximum: number): string {
  if (
    typeof value !== "string" ||
    value !== value.trim() ||
    value.length === 0 ||
    Array.from(value).length > maximum ||
    UNSAFE_TEXT.test(value)
  ) {
    fail("invalid-params");
  }
  return value;
}

function rpcChainToEip155(value: unknown): {
  readonly chainId: Eip155ChainId;
  readonly rpcChainId: `0x${string}`;
} {
  if (typeof value !== "string" || !EIP1193_CHAIN.test(value)) {
    fail("invalid-params");
  }
  let numeric: bigint;
  try {
    numeric = BigInt(value);
  } catch {
    return fail("invalid-params");
  }
  if (numeric <= 0n || numeric > MAX_UINT256) fail("invalid-params");
  const rpcChainId = `0x${numeric.toString(16)}` as `0x${string}`;
  return Object.freeze({
    chainId: canonicalizeEip155ChainId(`eip155:${numeric.toString(10)}`),
    rpcChainId,
  });
}

export function eip155ToRpcChainId(chainId: Eip155ChainId): `0x${string}` {
  const numeric = BigInt(chainId.slice("eip155:".length));
  return `0x${numeric.toString(16)}` as `0x${string}`;
}

function canonicalAddress(value: unknown, checksumRequired = false): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) {
    fail("invalid-params");
  }
  try {
    const checksum = getAddress(value);
    if (checksumRequired && checksum !== value) fail("invalid-params");
    return checksumRequired ? checksum : checksum.toLowerCase();
  } catch {
    return fail("invalid-params");
  }
}

function canonicalUrlList(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_WALLETCONNECT_SAFE_ADD_CHAIN_URLS
  ) {
    fail("invalid-params");
  }
  const urls = value.map((entry) => {
    try {
      return canonicalizeHttpsUrl(entry);
    } catch {
      return fail("invalid-params");
    }
  });
  if (new Set(urls).size !== urls.length) fail("invalid-params");
  return Object.freeze(urls);
}

function parseAddEthereumChain(
  params: unknown,
): WalletConnectAddEthereumChainRequest {
  if (!Array.isArray(params) || params.length !== 1) fail("invalid-params");
  const input = recordWithOptionalKeys(
    params[0],
    ["chainId", "chainName", "nativeCurrency", "rpcUrls"],
    ["blockExplorerUrls", "iconUrls"],
  );
  const identity = rpcChainToEip155(input.chainId);
  const currency = exactRecord(input.nativeCurrency, [
    "name",
    "symbol",
    "decimals",
  ]);
  if (
    !Number.isInteger(currency.decimals) ||
    (currency.decimals as number) < 0 ||
    (currency.decimals as number) > 255
  ) {
    fail("invalid-params");
  }
  const rpcUrls = canonicalUrlList(input.rpcUrls);
  if (rpcUrls.length === 0) fail("invalid-params");
  return Object.freeze({
    method: "wallet_addEthereumChain",
    ...identity,
    chainName: canonicalText(input.chainName, MAX_TEXT),
    nativeCurrency: Object.freeze({
      name: canonicalText(currency.name, MAX_TEXT),
      symbol: canonicalText(currency.symbol, MAX_SYMBOL),
      decimals: currency.decimals as number,
    }),
    rpcUrls,
    blockExplorerUrls:
      input.blockExplorerUrls === undefined
        ? Object.freeze([])
        : canonicalUrlList(input.blockExplorerUrls),
    iconUrls:
      input.iconUrls === undefined
        ? Object.freeze([])
        : canonicalUrlList(input.iconUrls),
  });
}

function parseWatchAsset(params: unknown): WalletConnectWatchAssetRequest {
  const input = exactRecord(params, ["type", "options"]);
  if (input.type !== "ERC20") fail("invalid-params");
  const options = recordWithOptionalKeys(
    input.options,
    ["address"],
    ["chainId", "symbol", "name", "decimals", "image"],
  );
  // EIP-747 presentation hints are accepted for compatibility but discarded.
  // Configured-RPC observation is the sole token-metadata authority; this
  // code never fetches a caller-provided image or URI.
  if (options.symbol !== undefined) canonicalText(options.symbol, MAX_SYMBOL);
  if (options.name !== undefined) canonicalText(options.name, MAX_TEXT);
  if (
    options.decimals !== undefined &&
    (!Number.isInteger(options.decimals) ||
      (options.decimals as number) < 0 ||
      (options.decimals as number) > 255)
  ) {
    fail("invalid-params");
  }
  if (
    options.image !== undefined &&
    (typeof options.image !== "string" ||
      options.image.length > 2_048 ||
      UNSAFE_TEXT.test(options.image))
  ) {
    fail("invalid-params");
  }
  const chainId =
    options.chainId === undefined
      ? undefined
      : (() => {
          if (
            !Number.isSafeInteger(options.chainId) ||
            (options.chainId as number) <= 0
          ) {
            fail("invalid-params");
          }
          return canonicalizeEip155ChainId(`eip155:${options.chainId}`);
        })();
  return Object.freeze({
    method: "wallet_watchAsset",
    type: "ERC20",
    address: canonicalAddress(options.address, true),
    ...(chainId === undefined ? {} : { chainId }),
  });
}

function parseAssetType(value: unknown): WalletConnectAssetType {
  if (value === "native" || value === "erc20") return value;
  return fail("invalid-params");
}

function parseSelector(value: unknown): WalletConnectAssetSelector {
  const input = exactRecord(value, ["address", "type"]);
  const type = parseAssetType(input.type);
  if (type === "native") {
    if (input.address !== "native") fail("invalid-params");
    return Object.freeze({ address: "native", type });
  }
  return Object.freeze({ address: canonicalAddress(input.address), type });
}

function unique<T>(values: readonly T[]): readonly T[] {
  if (new Set(values).size !== values.length) fail("invalid-params");
  return Object.freeze([...values]);
}

function parseGetAssets(params: unknown): WalletConnectGetAssetsRequest {
  if (params === undefined || (Array.isArray(params) && params.length === 0)) {
    return Object.freeze({ method: "wallet_getAssets", mode: "legacy" });
  }
  if (!Array.isArray(params) || params.length !== 1) fail("invalid-params");
  const input = recordWithOptionalKeys(
    params[0],
    ["account"],
    ["assetFilter", "assetTypeFilter", "chainFilter"],
  );
  let assetFilter:
    | Readonly<Record<Eip155ChainId, readonly WalletConnectAssetSelector[]>>
    | undefined;
  if (input.assetFilter !== undefined) {
    if (!plainRecord(input.assetFilter)) fail("invalid-params");
    const entries = Object.entries(input.assetFilter);
    if (entries.length > MAX_WALLETCONNECT_SAFE_ASSET_CHAINS) {
      fail("invalid-params");
    }
    let total = 0;
    const parsed: Record<Eip155ChainId, readonly WalletConnectAssetSelector[]> =
      {} as Record<Eip155ChainId, readonly WalletConnectAssetSelector[]>;
    for (const [chain, selectors] of entries) {
      const chainId = rpcChainToEip155(chain).chainId;
      if (!Array.isArray(selectors)) fail("invalid-params");
      total += selectors.length;
      if (total > MAX_WALLETCONNECT_SAFE_ASSET_FILTERS) {
        fail("invalid-params");
      }
      const parsedSelectors = selectors.map(parseSelector);
      const keys = parsedSelectors.map(
        ({ address, type }) => `${type}:${address}`,
      );
      unique(keys);
      parsed[chainId] = Object.freeze(parsedSelectors);
    }
    assetFilter = Object.freeze(parsed);
  }
  let assetTypeFilter: readonly WalletConnectAssetType[] | undefined;
  if (input.assetTypeFilter !== undefined) {
    if (
      !Array.isArray(input.assetTypeFilter) ||
      input.assetTypeFilter.length > 2
    ) {
      fail("invalid-params");
    }
    assetTypeFilter = unique(input.assetTypeFilter.map(parseAssetType));
  }
  let chainFilter: readonly Eip155ChainId[] | undefined;
  if (input.chainFilter !== undefined) {
    if (
      !Array.isArray(input.chainFilter) ||
      input.chainFilter.length > MAX_WALLETCONNECT_SAFE_ASSET_CHAINS
    ) {
      fail("invalid-params");
    }
    chainFilter = unique(
      input.chainFilter.map((chain) => rpcChainToEip155(chain).chainId),
    );
  }
  return Object.freeze({
    method: "wallet_getAssets",
    mode: "erc7811",
    account: canonicalAddress(input.account),
    ...(assetFilter === undefined ? {} : { assetFilter }),
    ...(assetTypeFilter === undefined ? {} : { assetTypeFilter }),
    ...(chainFilter === undefined ? {} : { chainFilter }),
  });
}

function parseGetPermissions(
  params: unknown,
): WalletConnectGetPermissionsRequest {
  if (!Array.isArray(params) || params.length !== 0) fail("invalid-params");
  return Object.freeze({ method: "wallet_getPermissions" });
}

function parseRequestPermissions(
  params: unknown,
): WalletConnectRequestPermissionsRequest {
  if (!Array.isArray(params) || params.length !== 1) fail("invalid-params");
  const request = exactRecord(params[0], ["eth_accounts"]);
  const accounts = recordWithOptionalKeys(
    request.eth_accounts,
    [],
    ["requiredMethods"],
  );
  let requiredMethods: readonly string[] = Object.freeze([]);
  if (accounts.requiredMethods !== undefined) {
    if (
      !Array.isArray(accounts.requiredMethods) ||
      accounts.requiredMethods.length >
        MAX_WALLETCONNECT_SAFE_PERMISSION_METHOD_HINTS
    ) {
      fail("invalid-params");
    }
    requiredMethods = unique(
      accounts.requiredMethods.map((method) =>
        canonicalText(method, MAX_METHOD),
      ),
    );
  }
  return Object.freeze({
    method: "wallet_requestPermissions",
    requiredMethods,
  });
}

/** Parses only the five bounded methods. Every other wallet/provider name is rejected. */
export function parseWalletConnectSafeMethod(
  method: unknown,
  params: unknown,
): WalletConnectSafeParsedRequest {
  switch (method) {
    case "wallet_addEthereumChain":
      return parseAddEthereumChain(params);
    case "wallet_watchAsset":
      return parseWatchAsset(params);
    case "wallet_getAssets":
      return parseGetAssets(params);
    case "wallet_getPermissions":
      return parseGetPermissions(params);
    case "wallet_requestPermissions":
      return parseRequestPermissions(params);
    default:
      return fail("unsupported-method");
  }
}

export function createWalletConnectSafePermissionGrant(input: {
  readonly sessionScope: `wc-session-v1:${string}`;
  readonly account: string;
  readonly chains: readonly Eip155ChainId[];
  readonly methods: readonly WalletConnectSafePermissionMethod[];
  readonly expiresAt: number;
}): WalletConnectSafePermissionGrant {
  if (
    typeof input !== "object" ||
    input === null ||
    !/^wc-session-v1:[0-9a-f]{64}$/u.test(input.sessionScope) ||
    !Array.isArray(input.chains) ||
    !Array.isArray(input.methods) ||
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt < 0
  ) {
    fail("invalid-params");
  }
  const chains = Object.freeze(
    [
      ...unique(input.chains.map((chain) => canonicalizeEip155ChainId(chain))),
    ].sort((left, right) => {
      const leftNumeric = BigInt(left.slice("eip155:".length));
      const rightNumeric = BigInt(right.slice("eip155:".length));
      return leftNumeric < rightNumeric
        ? -1
        : leftNumeric > rightNumeric
          ? 1
          : 0;
    }),
  );
  const methods = Object.freeze(
    WALLETCONNECT_SAFE_PERMISSION_METHODS.filter((method) =>
      unique(
        input.methods.map((candidate) => {
          if (!WALLETCONNECT_SAFE_PERMISSION_METHODS.includes(candidate)) {
            fail("invalid-params");
          }
          return candidate;
        }),
      ).includes(method),
    ),
  );
  if (!methods.includes("eth_accounts")) fail("invalid-params");
  return Object.freeze({
    version: WALLETCONNECT_SAFE_PERMISSION_VERSION,
    sessionScope: input.sessionScope,
    account: canonicalAddress(input.account),
    chains,
    methods,
    expiresAt: input.expiresAt,
  });
}

export function walletConnectSafePermissionMethodOrder(
  methods: readonly WalletConnectSafePermissionMethod[],
): readonly WalletConnectSafePermissionMethod[] {
  return Object.freeze(
    WALLETCONNECT_SAFE_PERMISSION_METHODS.filter((method) =>
      methods.includes(method),
    ),
  );
}

export function walletConnectSafePermissionChainsOrder(
  chains: readonly Eip155ChainId[],
): readonly Eip155ChainId[] {
  return Object.freeze(
    [...chains].sort((left, right) => {
      const leftNumeric = BigInt(left.slice("eip155:".length));
      const rightNumeric = BigInt(right.slice("eip155:".length));
      return leftNumeric < rightNumeric
        ? -1
        : leftNumeric > rightNumeric
          ? 1
          : 0;
    }),
  );
}

export function walletConnectSafePermissionCovers(
  grant: WalletConnectSafePermissionGrant,
  input: {
    readonly sessionScope: `wc-session-v1:${string}`;
    readonly account: string;
    readonly chainId?: Eip155ChainId;
    readonly method: WalletConnectSafePermissionMethod;
    readonly nowSeconds: number;
  },
): boolean {
  try {
    const expectedAccount = canonicalAddress(input.account);
    const expectedChain =
      input.chainId === undefined
        ? undefined
        : canonicalizeEip155ChainId(input.chainId);
    return (
      grant.version === WALLETCONNECT_SAFE_PERMISSION_VERSION &&
      grant.sessionScope === input.sessionScope &&
      grant.account === expectedAccount &&
      Number.isSafeInteger(input.nowSeconds) &&
      input.nowSeconds >= 0 &&
      input.nowSeconds < grant.expiresAt &&
      grant.methods.includes(input.method) &&
      (expectedChain === undefined || grant.chains.includes(expectedChain))
    );
  } catch {
    return false;
  }
}

/** Deliberately exposes local scope facts, never peer name, URL, or raw topic. */
export function presentWalletConnectSafePermission(
  grant: WalletConnectSafePermissionGrant,
): WalletConnectSafePermissionPresentation {
  const caveats: WalletConnectSafePermissionPresentation["caveats"] =
    Object.freeze([
      Object.freeze({
        type: WALLETCONNECT_PERMISSION_CAVEAT,
        value: Object.freeze({
          account: grant.account,
          chains: Object.freeze(grant.chains.map(eip155ToRpcChainId)),
          methods: grant.methods,
          expiresAt: grant.expiresAt,
        }),
      }),
    ]);
  return Object.freeze({
    parentCapability: "eth_accounts",
    caveats,
  });
}

export function isWalletConnectSafePermissionMethod(
  value: string,
): value is WalletConnectSafePermissionMethod {
  return WALLETCONNECT_SAFE_PERMISSION_METHODS.includes(
    value as WalletConnectSafePermissionMethod,
  );
}

export function isCanonicalWalletConnectSafeQuantity(value: unknown): boolean {
  if (typeof value !== "string" || !UINT.test(value)) return false;
  try {
    return BigInt(value) <= MAX_UINT256;
  } catch {
    return false;
  }
}
