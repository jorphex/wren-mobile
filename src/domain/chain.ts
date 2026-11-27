const EIP155_CHAIN_ID = /^eip155:([1-9][0-9]*)$/;
const MAX_EVM_CHAIN_ID = (1n << 256n) - 1n;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const ENDPOINT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export const MAX_CHAIN_NAME_LENGTH = 128;
export const MAX_NATIVE_CURRENCY_NAME_LENGTH = 128;
export const MAX_NATIVE_CURRENCY_SYMBOL_LENGTH = 32;
export const MAX_RPC_ENDPOINT_ID_LENGTH = 64;
export const MAX_RPC_ENDPOINT_URL_LENGTH = 2_048;

export type Eip155ChainId = `eip155:${string}`;
export type EvmChainSource = "builtin" | "custom";

export interface EvmNativeCurrency {
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface EvmRpcEndpoint {
  /** A persistent, caller-assigned identifier; it is never derived from the URL. */
  readonly id: string;
  readonly url: string;
  readonly enabled: boolean;
}

export interface EvmChainConfig {
  readonly id: Eip155ChainId;
  readonly name: string;
  readonly nativeCurrency: EvmNativeCurrency;
  readonly explorer?: string;
  readonly rpcEndpoints: readonly EvmRpcEndpoint[];
  readonly source: EvmChainSource;
  readonly enabled: boolean;
  readonly testnet: boolean;
}

/** Alias for consumers that use the shorter domain name. */
export type EvmChain = EvmChainConfig;

export interface EvmNativeCurrencyInput {
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface EvmRpcEndpointInput {
  readonly id: string;
  readonly url: string;
  readonly enabled: boolean;
}

export interface EvmChainConfigInput {
  readonly id: string;
  readonly name: string;
  readonly nativeCurrency: EvmNativeCurrencyInput;
  readonly explorer?: string;
  readonly rpcEndpoints: readonly EvmRpcEndpointInput[];
  readonly source: EvmChainSource;
  readonly enabled: boolean;
  readonly testnet: boolean;
}

export type EvmChainInput = EvmChainConfigInput;

function fail(message: string): never {
  throw new Error(`Invalid EVM chain configuration: ${message}`);
}

function textLength(value: string): number {
  return Array.from(value).length;
}

function isNoncharacter(codePoint: number): boolean {
  return (
    (codePoint >= 0xfdd0 && codePoint <= 0xfdef) ||
    (codePoint & 0xffff) === 0xfffe ||
    (codePoint & 0xffff) === 0xffff
  );
}

function hasUnsafeText(value: string): boolean {
  return (
    UNSAFE_TEXT.test(value) ||
    Array.from(value).some((character) =>
      isNoncharacter(character.codePointAt(0) ?? 0),
    )
  );
}

function canonicalizeText(
  value: unknown,
  maximum: number,
  label: string,
): string {
  if (typeof value !== "string" || hasUnsafeText(value)) {
    fail(`invalid ${label}`);
  }

  const canonical = value.trim();
  if (textLength(canonical) === 0 || textLength(canonical) > maximum) {
    fail(`invalid ${label}`);
  }
  return canonical;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") fail(`invalid ${label}`);
  return value;
}

/**
 * Accept only the canonical CAIP-2 spelling of a non-zero uint256 EIP-155
 * chain identifier. Unlike permissive parsers, this deliberately rejects
 * leading zeroes instead of silently changing persisted identity.
 */
export function canonicalizeEip155ChainId(value: unknown): Eip155ChainId {
  if (typeof value !== "string") fail("chain id");
  const match = EIP155_CHAIN_ID.exec(value);
  if (!match?.[1] || match[1].length > 78) fail("chain id");

  try {
    if (BigInt(match[1]) > MAX_EVM_CHAIN_ID) fail("chain id");
  } catch {
    fail("chain id");
  }

  return value as Eip155ChainId;
}

export const canonicalizeEvmChainId = canonicalizeEip155ChainId;

export function isCanonicalEip155ChainId(
  value: unknown,
): value is Eip155ChainId {
  try {
    canonicalizeEip155ChainId(value);
    return true;
  } catch {
    return false;
  }
}

/** Canonicalizes an HTTPS URL suitable for public configuration. */
export function canonicalizeHttpsUrl(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_RPC_ENDPOINT_URL_LENGTH ||
    value !== value.trim() ||
    hasUnsafeText(value) ||
    value.includes("#")
  ) {
    fail("HTTPS URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail("HTTPS URL");
  }

  if (
    parsed.protocol !== "https:" ||
    parsed.hostname.length === 0 ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    fail("HTTPS URL");
  }

  return parsed.toString();
}

export function createEvmNativeCurrency(
  input: EvmNativeCurrencyInput,
): EvmNativeCurrency {
  if (!input || typeof input !== "object") fail("native currency");
  if (
    !Number.isInteger(input.decimals) ||
    input.decimals < 0 ||
    input.decimals > 255
  ) {
    fail("native currency decimals");
  }

  return Object.freeze({
    name: canonicalizeText(
      input.name,
      MAX_NATIVE_CURRENCY_NAME_LENGTH,
      "native currency name",
    ),
    symbol: canonicalizeText(
      input.symbol,
      MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
      "native currency symbol",
    ),
    decimals: input.decimals,
  });
}

export function createEvmRpcEndpoint(
  input: EvmRpcEndpointInput,
): EvmRpcEndpoint {
  if (!input || typeof input !== "object") fail("RPC endpoint");
  if (
    typeof input.id !== "string" ||
    input.id.length === 0 ||
    input.id.length > MAX_RPC_ENDPOINT_ID_LENGTH ||
    !ENDPOINT_ID.test(input.id)
  ) {
    fail("RPC endpoint id");
  }

  return Object.freeze({
    id: input.id,
    url: canonicalizeHttpsUrl(input.url),
    enabled: requireBoolean(input.enabled, "RPC endpoint enabled"),
  });
}

export function createEvmChain(input: EvmChainConfigInput): EvmChainConfig {
  if (!input || typeof input !== "object") fail("chain");
  if (input.source !== "builtin" && input.source !== "custom")
    fail("chain source");
  if (
    !Array.isArray(input.rpcEndpoints) ||
    input.rpcEndpoints.length < 1 ||
    input.rpcEndpoints.length > 5
  ) {
    fail("RPC endpoints");
  }

  const endpoints = input.rpcEndpoints.map(createEvmRpcEndpoint);
  const endpointIds = new Set<string>();
  const endpointUrls = new Set<string>();
  for (const endpoint of endpoints) {
    if (endpointIds.has(endpoint.id)) fail("duplicate RPC endpoint id");
    if (endpointUrls.has(endpoint.url)) fail("duplicate RPC endpoint URL");
    endpointIds.add(endpoint.id);
    endpointUrls.add(endpoint.url);
  }
  if (!endpoints.some((endpoint) => endpoint.enabled))
    fail("enabled RPC endpoint");

  const explorer =
    input.explorer === undefined
      ? undefined
      : canonicalizeHttpsUrl(input.explorer);
  const result: EvmChainConfig = {
    id: canonicalizeEip155ChainId(input.id),
    name: canonicalizeText(input.name, MAX_CHAIN_NAME_LENGTH, "chain name"),
    nativeCurrency: createEvmNativeCurrency(input.nativeCurrency),
    rpcEndpoints: Object.freeze(endpoints),
    source: input.source,
    enabled: requireBoolean(input.enabled, "chain enabled"),
    testnet: requireBoolean(input.testnet, "chain testnet"),
    ...(explorer === undefined ? {} : { explorer }),
  };

  return Object.freeze(result);
}

function builtinChain(
  id: number,
  name: string,
  currency: EvmNativeCurrencyInput,
  explorer: string,
  rpcUrl: string,
  testnet = false,
): EvmChainConfig {
  return createEvmChain({
    id: `eip155:${id}`,
    name,
    nativeCurrency: currency,
    explorer,
    rpcEndpoints: [{ id: "rpc-1", url: rpcUrl, enabled: true }],
    source: "builtin",
    enabled: id === 1,
    testnet,
  });
}

const ETHER: EvmNativeCurrencyInput = {
  name: "Ether",
  symbol: "ETH",
  decimals: 18,
};
const SEPOLIA_ETHER: EvmNativeCurrencyInput = {
  name: "Sepolia Ether",
  symbol: "sepETH",
  decimals: 18,
};

export const RETIRED_BUILT_IN_CHAIN_IDS: readonly Eip155ChainId[] =
  Object.freeze(["eip155:100", "eip155:747474"]);

export function isRetiredBuiltInChain(
  chain: Pick<EvmChainConfig, "id" | "source">,
): boolean {
  return (
    chain.source === "builtin" && RETIRED_BUILT_IN_CHAIN_IDS.includes(chain.id)
  );
}

/** Mainnets follow https://defillama.com/chains TVL as of 2026-11-27. Only Ethereum starts enabled. */
export const DEFAULT_EVM_CHAINS: readonly EvmChainConfig[] = Object.freeze([
  builtinChain(
    1,
    "Mainnet",
    ETHER,
    "https://etherscan.io",
    "https://ethereum-rpc.publicnode.com",
  ),
  builtinChain(
    8453,
    "Base",
    ETHER,
    "https://basescan.org",
    "https://mainnet.base.org",
  ),
  builtinChain(
    56,
    "BNB Smart Chain",
    { name: "BNB", symbol: "BNB", decimals: 18 },
    "https://bscscan.com",
    "https://bsc-dataseed.bnbchain.org",
  ),
  builtinChain(
    42161,
    "Arbitrum",
    ETHER,
    "https://arbiscan.io",
    "https://arbitrum-one-rpc.publicnode.com",
  ),
  builtinChain(
    4663,
    "Robinhood Chain",
    ETHER,
    "https://robinhoodchain.blockscout.com",
    "https://rpc.mainnet.chain.robinhood.com",
  ),
  builtinChain(
    137,
    "Polygon",
    { name: "Matic", symbol: "MATIC", decimals: 18 },
    "https://polygonscan.com",
    "https://polygon-bor-rpc.publicnode.com",
  ),
  builtinChain(
    43114,
    "Avalanche",
    { name: "Avalanche", symbol: "AVAX", decimals: 18 },
    "https://snowtrace.io",
    "https://api.avax.network/ext/bc/C/rpc",
  ),
  builtinChain(
    10,
    "Optimism",
    ETHER,
    "https://optimistic.etherscan.io",
    "https://optimism-rpc.publicnode.com",
  ),
  builtinChain(
    84532,
    "Base Sepolia",
    { name: "Base Sepolia Ether", symbol: "sepETH", decimals: 18 },
    "https://sepolia.basescan.org",
    "https://base-sepolia-rpc.publicnode.com",
    true,
  ),
  builtinChain(
    11155111,
    "Sepolia",
    SEPOLIA_ETHER,
    "https://sepolia.etherscan.io",
    "https://ethereum-sepolia-rpc.publicnode.com",
    true,
  ),
  builtinChain(
    11155420,
    "Optimism Sepolia",
    { name: "Optimism Sepolia Ether", symbol: "sepETH", decimals: 18 },
    "https://sepolia-optimism.etherscan.io",
    "https://optimism-sepolia-rpc.publicnode.com",
    true,
  ),
]);
