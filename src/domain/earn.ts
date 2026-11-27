import { getAddress, keccak256, toUtf8Bytes } from "ethers";

export const EARN_CATALOG_VERSION = 2 as const;
export const EARN_POLICY_VERSION = 1 as const;
export const EARN_CATALOG_GOLDEN_DIGEST =
  "0xb9405e911655afe46f4a998a946aaa5269292b7b3b0b0ba029ade9b689ff6649" as const;

export const EARN_SUPPORTED_CHAIN_IDS = Object.freeze([
  "eip155:1",
  "eip155:8453",
  "eip155:747474",
] as const);

export type EarnChainId = (typeof EARN_SUPPORTED_CHAIN_IDS)[number];
export type EarnChainName = "Ethereum" | "Base" | "Katana";
export type EarnProductKind = "direct" | "yvUSD" | "yBOLD";
export type EarnVariantId = "direct" | "unlocked" | "locked" | "staked";
export type EarnAction =
  "deposit" | "withdraw" | "stake" | "start-cooldown" | "cancel-cooldown";
export type EarnAddress = `0x${string}`;

export interface EarnAssetPolicy {
  readonly address: EarnAddress;
  readonly symbol: string;
  readonly decimals: number;
}

export interface EarnCompanionPolicy {
  readonly id: "locked" | "staked";
  readonly address: EarnAddress;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

export interface EarnCatalogDefinition {
  readonly id: string;
  readonly chainId: EarnChainId;
  readonly chainName: EarnChainName;
  readonly address: EarnAddress;
  readonly kind: EarnProductKind;
  readonly name: string;
  readonly symbol: string;
  readonly description: string;
  readonly asset: EarnAssetPolicy;
  readonly decimals: number;
  readonly companions?: readonly EarnCompanionPolicy[];
  readonly periphery?: readonly EarnAddress[];
}

export interface EarnVariantPolicy {
  readonly id: EarnVariantId;
  readonly address: EarnAddress;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  /** The token deposited into this variant. */
  readonly asset: EarnAssetPolicy;
  readonly allowedActions: readonly EarnAction[];
}

export interface EarnSystemTokenPolicy {
  readonly chainId: EarnChainId;
  readonly address: EarnAddress;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly role: "asset" | "vault" | "companion";
}

export interface EarnPolicyEvidence {
  readonly phase: "earn-policy-evidence";
  readonly confirmable: false;
  readonly catalogVersion: typeof EARN_CATALOG_VERSION;
  readonly policyVersion: typeof EARN_POLICY_VERSION;
  readonly vaultId: string;
  readonly chainId: EarnChainId;
  readonly vaultAddress: EarnAddress;
  readonly kind: EarnProductKind;
  readonly variant: EarnVariantPolicy;
  readonly allowedTargets: readonly EarnAddress[];
}

const EARN_CHAIN_NAMES: Readonly<Record<EarnChainId, EarnChainName>> =
  Object.freeze({
    "eip155:1": "Ethereum",
    "eip155:8453": "Base",
    "eip155:747474": "Katana",
  });

const EARN_CHAIN_ID_SET: ReadonlySet<string> = new Set(
  EARN_SUPPORTED_CHAIN_IDS,
);
const CATALOG_ID_PATTERN = /^(ethereum|base|katana)-[a-z0-9-]+$/;
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;

export const EARN_YVUSD_LOCKED_ADDRESS =
  "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040" as const;
export const EARN_YVUSD_ZAP_ADDRESS =
  "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA" as const;
export const EARN_YBOLD_STAKED_ADDRESS =
  "0x23346B04a7f55b8760E5860AA5A77383D63491cD" as const;
export const EARN_YBOLD_ZAP_ADDRESS =
  "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58" as const;

const RAW_EARN_CATALOG = [
  {
    id: "ethereum-yvusd",
    chainId: "eip155:1",
    chainName: "Ethereum",
    address: "0x696d02Db93291651ED510704c9b286841d506987",
    kind: "yvUSD",
    name: "yvUSD",
    symbol: "yvUSD",
    description:
      "A USDC-denominated Yearn vault with liquid and higher-yield locked variants.",
    asset: {
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      symbol: "USDC",
      decimals: 6,
    },
    decimals: 6,
    companions: [
      {
        id: "locked",
        address: EARN_YVUSD_LOCKED_ADDRESS,
        name: "Locked yvUSD",
        symbol: "Locked yvUSD",
        decimals: 6,
      },
    ],
    periphery: [EARN_YVUSD_ZAP_ADDRESS],
  },
  {
    id: "ethereum-yvusds-1",
    chainId: "eip155:1",
    chainName: "Ethereum",
    address: "0x182863131F9a4630fF9E27830d945B1413e347E8",
    kind: "direct",
    name: "USDS-1 yVault",
    symbol: "yvUSDS-1",
    description: "A multi-strategy Yearn vault for USDS.",
    asset: {
      address: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
      symbol: "USDS",
      decimals: 18,
    },
    decimals: 18,
  },
  {
    id: "ethereum-yvweth-1",
    chainId: "eip155:1",
    chainName: "Ethereum",
    address: "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0",
    kind: "direct",
    name: "WETH-1 yVault",
    symbol: "yvWETH-1",
    description: "A multi-strategy Yearn vault for wrapped Ether.",
    asset: {
      address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
      symbol: "WETH",
      decimals: 18,
    },
    decimals: 18,
  },
  {
    id: "ethereum-ybold",
    chainId: "eip155:1",
    chainName: "Ethereum",
    address: "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8",
    kind: "yBOLD",
    name: "Staked yBOLD",
    symbol: "yBOLD",
    description:
      "A Yearn BOLD position deposited into yBOLD and staked as ysyBOLD.",
    asset: {
      address: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
      symbol: "BOLD",
      decimals: 18,
    },
    decimals: 18,
    companions: [
      {
        id: "staked",
        address: EARN_YBOLD_STAKED_ADDRESS,
        name: "Staked yBOLD",
        symbol: "ysyBOLD",
        decimals: 18,
      },
    ],
    periphery: [EARN_YBOLD_ZAP_ADDRESS],
  },
  {
    id: "base-yvusdc-h",
    chainId: "eip155:8453",
    chainName: "Base",
    address: "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9",
    kind: "direct",
    name: "USDC Horizon yVault",
    symbol: "yvUSDC-H",
    description:
      "A higher-risk Horizon multi-strategy vault for native Base USDC using less-proven yield venues.",
    asset: {
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      symbol: "USDC",
      decimals: 6,
    },
    decimals: 6,
  },
  {
    id: "katana-yvvbusdc",
    chainId: "eip155:747474",
    chainName: "Katana",
    address: "0x80c34BD3A3569E126e7055831036aa7b212cB159",
    kind: "direct",
    name: "vbUSDC yVault",
    symbol: "yvvbUSDC",
    description:
      "A direct multi-strategy Yearn vault for Katana Vault Bridge USDC.",
    asset: {
      address: "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36",
      symbol: "vbUSDC",
      decimals: 6,
    },
    decimals: 6,
  },
  {
    id: "katana-yvvbeth",
    chainId: "eip155:747474",
    chainName: "Katana",
    address: "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37",
    kind: "direct",
    name: "vbETH yVault",
    symbol: "yvvbETH",
    description:
      "A direct multi-strategy Yearn vault for Katana Vault Bridge ETH.",
    asset: {
      address: "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62",
      symbol: "vbETH",
      decimals: 18,
    },
    decimals: 18,
  },
  {
    id: "katana-yvvbusdt",
    chainId: "eip155:747474",
    chainName: "Katana",
    address: "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B",
    kind: "direct",
    name: "vbUSDT yVault",
    symbol: "yvvbUSDT",
    description:
      "A direct multi-strategy Yearn vault for Katana Vault Bridge USDT.",
    asset: {
      address: "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2",
      symbol: "vbUSDT",
      decimals: 6,
    },
    decimals: 6,
  },
] as const satisfies readonly EarnCatalogDefinition[];

function fail(message: string): never {
  throw new Error(`Invalid Earn catalog policy: ${message}`);
}

const DEFINITION_REQUIRED_KEYS = Object.freeze([
  "id",
  "chainId",
  "chainName",
  "address",
  "kind",
  "name",
  "symbol",
  "description",
  "asset",
  "decimals",
]);
const DEFINITION_OPTIONAL_KEYS = Object.freeze(["companions", "periphery"]);
const ASSET_KEYS = Object.freeze(["address", "symbol", "decimals"]);
const COMPANION_KEYS = Object.freeze([
  "id",
  "address",
  "name",
  "symbol",
  "decimals",
]);

function snapshotRecord(
  input: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  label: string,
): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    fail(`${label} shape`);
  }

  let prototype: object | null;
  let keys: readonly PropertyKey[];
  try {
    prototype = Object.getPrototypeOf(input) as object | null;
    keys = Reflect.ownKeys(input);
  } catch {
    fail(`${label} shape`);
  }
  if (prototype !== Object.prototype && prototype !== null) {
    fail(`${label} prototype`);
  }

  const required = new Set(requiredKeys);
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  if (
    keys.length < required.size ||
    keys.length > allowed.size ||
    keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
    requiredKeys.some((key) => !keys.includes(key))
  ) {
    fail(`${label} fields`);
  }

  const snapshot: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (const key of keys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(input, key);
    } catch {
      fail(`${label} fields`);
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      fail(`${label} fields`);
    }
    snapshot[key as string] = descriptor.value;
  }
  return snapshot;
}

function snapshotArray<T>(
  input: unknown,
  maximumLength: number,
  label: string,
  snapshotEntry: (value: unknown, index: number) => T,
): T[] {
  let isArray: boolean;
  let prototype: object | null;
  let keys: readonly PropertyKey[];
  let lengthDescriptor: PropertyDescriptor | undefined;
  try {
    isArray = Array.isArray(input);
    if (!isArray || input === null || typeof input !== "object") {
      fail(`${label} shape`);
    }
    prototype = Object.getPrototypeOf(input) as object | null;
    keys = Reflect.ownKeys(input);
    lengthDescriptor = Object.getOwnPropertyDescriptor(input, "length");
  } catch {
    fail(`${label} shape`);
  }
  if (prototype !== Array.prototype) fail(`${label} prototype`);
  if (
    !lengthDescriptor ||
    !("value" in lengthDescriptor) ||
    lengthDescriptor.enumerable ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    (lengthDescriptor.value as number) < 0 ||
    (lengthDescriptor.value as number) > maximumLength
  ) {
    fail(`${label} length`);
  }

  const length = lengthDescriptor.value as number;
  if (
    keys.length !== length + 1 ||
    keys.some((key) => typeof key !== "string") ||
    !keys.includes("length")
  ) {
    fail(`${label} entries`);
  }
  for (let index = 0; index < length; index += 1) {
    if (!keys.includes(String(index))) fail(`${label} entries`);
  }

  const snapshot: T[] = [];
  for (let index = 0; index < length; index += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    } catch {
      fail(`${label} entries`);
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      fail(`${label} entries`);
    }
    snapshot.push(snapshotEntry(descriptor.value, index));
  }
  return snapshot;
}

function snapshotAsset(input: unknown, label: string): EarnAssetPolicy {
  const record = snapshotRecord(input, ASSET_KEYS, [], label);
  return Object.assign(Object.create(null) as EarnAssetPolicy, {
    address: record.address,
    symbol: record.symbol,
    decimals: record.decimals,
  });
}

function snapshotCompanion(input: unknown, label: string): EarnCompanionPolicy {
  const record = snapshotRecord(input, COMPANION_KEYS, [], label);
  return Object.assign(Object.create(null) as EarnCompanionPolicy, {
    id: record.id,
    address: record.address,
    name: record.name,
    symbol: record.symbol,
    decimals: record.decimals,
  });
}

function snapshotDefinition(
  input: unknown,
  index: number,
): EarnCatalogDefinition {
  const label = `vault ${index}`;
  const record = snapshotRecord(
    input,
    DEFINITION_REQUIRED_KEYS,
    DEFINITION_OPTIONAL_KEYS,
    label,
  );
  const companions = Object.hasOwn(record, "companions")
    ? snapshotArray(
        record.companions,
        2,
        `${label} companions`,
        (entry, item) => snapshotCompanion(entry, `${label} companion ${item}`),
      )
    : undefined;
  const periphery = Object.hasOwn(record, "periphery")
    ? snapshotArray(
        record.periphery,
        4,
        `${label} periphery`,
        (entry) => entry as EarnAddress,
      )
    : undefined;
  return Object.assign(Object.create(null) as EarnCatalogDefinition, {
    id: record.id,
    chainId: record.chainId,
    chainName: record.chainName,
    address: record.address,
    kind: record.kind,
    name: record.name,
    symbol: record.symbol,
    description: record.description,
    asset: snapshotAsset(record.asset, `${label} asset`),
    decimals: record.decimals,
    ...(companions === undefined ? {} : { companions }),
    ...(periphery === undefined ? {} : { periphery }),
  });
}

function snapshotCatalog(input: unknown): EarnCatalogDefinition[] {
  return snapshotArray(input, 8, "catalog", snapshotDefinition);
}

function requireText(value: string, field: string, maximum: number): void {
  if (value.length === 0 || value.length > maximum || value.trim() !== value) {
    fail(`${field} is invalid`);
  }
}

function requireDecimals(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    fail(`${field} is invalid`);
  }
}

function requireChecksumAddress(value: string, field: string): void {
  if (!ADDRESS_PATTERN.test(value)) fail(`${field} is invalid`);
  let canonical: string;
  try {
    canonical = getAddress(value);
  } catch {
    fail(`${field} is invalid`);
  }
  if (canonical !== value) fail(`${field} is not checksummed`);
}

function addressKey(chainId: string, address: string): string | undefined {
  if (!EARN_CHAIN_ID_SET.has(chainId) || !ADDRESS_PATTERN.test(address)) {
    return undefined;
  }
  return `${chainId}:${address.toLowerCase()}`;
}

function cloneAndFreezeCatalog(
  definitions: readonly EarnCatalogDefinition[],
): readonly EarnCatalogDefinition[] {
  return Object.freeze(
    definitions.map((definition) =>
      Object.freeze({
        id: definition.id,
        chainId: definition.chainId,
        chainName: definition.chainName,
        address: definition.address,
        kind: definition.kind,
        name: definition.name,
        symbol: definition.symbol,
        description: definition.description,
        asset: Object.freeze({ ...definition.asset }),
        decimals: definition.decimals,
        ...(definition.companions === undefined
          ? {}
          : {
              companions: Object.freeze(
                definition.companions.map((companion) =>
                  Object.freeze({ ...companion }),
                ),
              ),
            }),
        ...(definition.periphery === undefined
          ? {}
          : { periphery: Object.freeze([...definition.periphery]) }),
      }),
    ),
  );
}

/**
 * Validates a local, compile-time catalog. This is intentionally not a remote
 * catalog ingestion API: remote metadata can never create Earn policy.
 */
export function validateEarnCatalogPolicy(
  input: unknown,
): readonly EarnCatalogDefinition[] {
  const definitions = snapshotCatalog(input);
  if (definitions.length !== 8) fail("must contain exactly eight vaults");

  const ids = new Set<string>();
  const vaultAddresses = new Set<string>();
  const systemTokenAddresses = new Set<string>();
  const targetAddresses = new Set<string>();

  for (const definition of definitions) {
    if (
      typeof definition.id !== "string" ||
      typeof definition.chainId !== "string" ||
      typeof definition.chainName !== "string" ||
      typeof definition.address !== "string" ||
      typeof definition.kind !== "string" ||
      typeof definition.name !== "string" ||
      typeof definition.symbol !== "string" ||
      typeof definition.description !== "string" ||
      typeof definition.decimals !== "number" ||
      typeof definition.asset.address !== "string" ||
      typeof definition.asset.symbol !== "string" ||
      typeof definition.asset.decimals !== "number"
    ) {
      fail("catalog value type");
    }
    if (!CATALOG_ID_PATTERN.test(definition.id) || ids.has(definition.id)) {
      fail(`duplicate or invalid vault id ${definition.id}`);
    }
    ids.add(definition.id);

    if (!EARN_CHAIN_ID_SET.has(definition.chainId)) {
      fail(`unsupported chain ${definition.chainId}`);
    }
    if (
      definition.kind !== "direct" &&
      definition.kind !== "yvUSD" &&
      definition.kind !== "yBOLD"
    ) {
      fail(`unsupported product ${definition.kind}`);
    }
    if (EARN_CHAIN_NAMES[definition.chainId] !== definition.chainName) {
      fail(`chain name mismatch for ${definition.id}`);
    }
    const expectedPrefix = definition.chainName.toLowerCase();
    if (!definition.id.startsWith(`${expectedPrefix}-`)) {
      fail(`chain id prefix mismatch for ${definition.id}`);
    }

    requireText(definition.name, `${definition.id} name`, 128);
    requireText(definition.symbol, `${definition.id} symbol`, 32);
    requireText(definition.description, `${definition.id} description`, 1_024);
    requireText(definition.asset.symbol, `${definition.id} asset symbol`, 32);
    requireDecimals(definition.decimals, `${definition.id} decimals`);
    requireDecimals(
      definition.asset.decimals,
      `${definition.id} asset decimals`,
    );
    if (definition.decimals !== definition.asset.decimals) {
      fail(`asset decimals mismatch for ${definition.id}`);
    }

    requireChecksumAddress(definition.address, `${definition.id} address`);
    requireChecksumAddress(
      definition.asset.address,
      `${definition.id} asset address`,
    );
    const vaultKey = addressKey(definition.chainId, definition.address);
    const assetKey = addressKey(definition.chainId, definition.asset.address);
    if (vaultKey === undefined || assetKey === undefined) {
      fail(`invalid address identity for ${definition.id}`);
    }
    if (vaultAddresses.has(vaultKey)) {
      fail(`duplicate vault address for ${definition.id}`);
    }
    vaultAddresses.add(vaultKey);
    for (const key of [assetKey, vaultKey]) {
      if (systemTokenAddresses.has(key)) {
        fail(`duplicate system token address for ${definition.id}`);
      }
      systemTokenAddresses.add(key);
    }
    if (targetAddresses.has(vaultKey)) {
      fail(`duplicate transaction target for ${definition.id}`);
    }
    targetAddresses.add(vaultKey);

    const companions = definition.companions ?? [];
    const periphery = definition.periphery ?? [];
    if (definition.kind === "direct") {
      if (companions.length !== 0 || periphery.length !== 0) {
        fail(`direct vault ${definition.id} has unsupported companions`);
      }
    } else {
      const expectedCompanion =
        definition.kind === "yvUSD" ? "locked" : "staked";
      if (
        definition.chainId !== "eip155:1" ||
        companions.length !== 1 ||
        companions[0]?.id !== expectedCompanion ||
        periphery.length !== 1
      ) {
        fail(`special product shape mismatch for ${definition.id}`);
      }
    }

    for (const companion of companions) {
      if (
        (companion.id !== "locked" && companion.id !== "staked") ||
        typeof companion.address !== "string" ||
        typeof companion.name !== "string" ||
        typeof companion.symbol !== "string" ||
        typeof companion.decimals !== "number"
      ) {
        fail(`companion value type for ${definition.id}`);
      }
      requireText(companion.name, `${definition.id} companion name`, 128);
      requireText(companion.symbol, `${definition.id} companion symbol`, 32);
      requireDecimals(
        companion.decimals,
        `${definition.id} companion decimals`,
      );
      if (companion.decimals !== definition.decimals) {
        fail(`companion decimals mismatch for ${definition.id}`);
      }
      requireChecksumAddress(
        companion.address,
        `${definition.id} companion address`,
      );
      const key = addressKey(definition.chainId, companion.address);
      if (key === undefined || systemTokenAddresses.has(key)) {
        fail(`duplicate companion address for ${definition.id}`);
      }
      systemTokenAddresses.add(key);
      if (targetAddresses.has(key)) {
        fail(`duplicate transaction target for ${definition.id}`);
      }
      targetAddresses.add(key);
    }

    for (const address of periphery) {
      if (typeof address !== "string") {
        fail(`periphery value type for ${definition.id}`);
      }
      requireChecksumAddress(address, `${definition.id} periphery address`);
      const key = addressKey(definition.chainId, address);
      if (key === undefined || targetAddresses.has(key)) {
        fail(`duplicate transaction target for ${definition.id}`);
      }
      targetAddresses.add(key);
    }
  }

  if (semanticCatalogDigest(definitions) !== EARN_CATALOG_GOLDEN_DIGEST) {
    fail("golden digest mismatch");
  }

  return cloneAndFreezeCatalog(definitions);
}

/** The exact desktop Yearn catalog v2, validated and deeply frozen at import. */
export const EARN_CATALOG = validateEarnCatalogPolicy(RAW_EARN_CATALOG);

// Keep the versioned policy for decoding existing operations.
export const ACTIVE_EARN_CATALOG = Object.freeze(
  EARN_CATALOG.filter((vault) => vault.chainId !== "eip155:747474"),
);

function actionsFor(
  kind: EarnProductKind,
  variantId: EarnVariantId,
): readonly EarnAction[] {
  if (kind === "direct" && variantId === "direct") {
    return Object.freeze(["deposit", "withdraw"]);
  }
  if (kind === "yvUSD" && variantId === "unlocked") {
    return Object.freeze(["deposit", "withdraw"]);
  }
  if (kind === "yvUSD" && variantId === "locked") {
    return Object.freeze([
      "deposit",
      "withdraw",
      "start-cooldown",
      "cancel-cooldown",
    ]);
  }
  if (kind === "yBOLD" && variantId === "direct") {
    return Object.freeze(["stake"]);
  }
  if (kind === "yBOLD" && variantId === "staked") {
    return Object.freeze(["deposit", "withdraw"]);
  }
  fail(`unsupported ${kind} variant ${variantId}`);
}

function variantsFor(
  definition: EarnCatalogDefinition,
): readonly EarnVariantPolicy[] {
  const rootId = definition.kind === "yvUSD" ? "unlocked" : "direct";
  const rootAsset = Object.freeze({ ...definition.asset });
  const root = Object.freeze({
    id: rootId,
    address: definition.address,
    name: definition.name,
    symbol: definition.symbol,
    decimals: definition.decimals,
    asset: rootAsset,
    allowedActions: actionsFor(definition.kind, rootId),
  });
  const companions = (definition.companions ?? []).map((companion) =>
    Object.freeze({
      id: companion.id,
      address: companion.address,
      name: companion.name,
      symbol: companion.symbol,
      decimals: companion.decimals,
      asset: Object.freeze({
        address: definition.address,
        symbol: definition.symbol,
        decimals: definition.decimals,
      }),
      allowedActions: actionsFor(definition.kind, companion.id),
    }),
  );
  return Object.freeze([root, ...companions]);
}

function semanticCatalogDigest(
  definitions: readonly EarnCatalogDefinition[],
): `0x${string}` {
  const canonicalAddress = (address: EarnAddress) =>
    getAddress(address.toLowerCase());
  const normalized = {
    catalogVersion: EARN_CATALOG_VERSION,
    policyVersion: EARN_POLICY_VERSION,
    supportedChains: [...EARN_SUPPORTED_CHAIN_IDS],
    vaults: definitions.map((vault) => ({
      id: vault.id,
      chainId: vault.chainId,
      chainName: vault.chainName,
      address: canonicalAddress(vault.address),
      kind: vault.kind,
      name: vault.name,
      symbol: vault.symbol,
      description: vault.description,
      asset: {
        address: canonicalAddress(vault.asset.address),
        symbol: vault.asset.symbol,
        decimals: vault.asset.decimals,
      },
      decimals: vault.decimals,
      companions: (vault.companions ?? []).map((companion) => ({
        id: companion.id,
        address: canonicalAddress(companion.address),
        name: companion.name,
        symbol: companion.symbol,
        decimals: companion.decimals,
      })),
      periphery: (vault.periphery ?? []).map(canonicalAddress),
      variants: variantsFor(vault).map((variant) => ({
        id: variant.id,
        address: canonicalAddress(variant.address),
        name: variant.name,
        symbol: variant.symbol,
        decimals: variant.decimals,
        asset: {
          address: canonicalAddress(variant.asset.address),
          symbol: variant.asset.symbol,
          decimals: variant.asset.decimals,
        },
        allowedActions: [...variant.allowedActions],
      })),
      allowedTargets: [
        vault.address,
        ...(vault.companions ?? []).map((companion) => companion.address),
        ...(vault.periphery ?? []),
      ].map(canonicalAddress),
    })),
  };
  return keccak256(toUtf8Bytes(JSON.stringify(normalized))) as `0x${string}`;
}

const VAULTS_BY_ID = new Map(EARN_CATALOG.map((vault) => [vault.id, vault]));
const VAULTS_BY_ADDRESS = new Map(
  EARN_CATALOG.map((vault) => [
    addressKey(vault.chainId, vault.address) as string,
    vault,
  ]),
);
const VARIANTS_BY_VAULT_ID = new Map(
  EARN_CATALOG.map((vault) => [vault.id, variantsFor(vault)]),
);

export const EARN_SYSTEM_TOKENS: readonly EarnSystemTokenPolicy[] =
  Object.freeze(
    EARN_CATALOG.flatMap((vault) => [
      Object.freeze({
        chainId: vault.chainId,
        address: vault.asset.address,
        name: vault.asset.symbol,
        symbol: vault.asset.symbol,
        decimals: vault.asset.decimals,
        role: "asset" as const,
      }),
      Object.freeze({
        chainId: vault.chainId,
        address: vault.address,
        name: vault.name,
        symbol: vault.symbol,
        decimals: vault.decimals,
        role: "vault" as const,
      }),
      ...(vault.companions ?? []).map((companion) =>
        Object.freeze({
          chainId: vault.chainId,
          address: companion.address,
          name: companion.name,
          symbol: companion.symbol,
          decimals: companion.decimals,
          role: "companion" as const,
        }),
      ),
    ]),
  );

const SYSTEM_TOKEN_KEYS: ReadonlySet<string> = new Set(
  EARN_SYSTEM_TOKENS.map(
    (token) => addressKey(token.chainId, token.address) as string,
  ),
);
const ALLOWED_TARGET_KEYS: ReadonlySet<string> = new Set(
  EARN_CATALOG.flatMap((vault) => [
    addressKey(vault.chainId, vault.address) as string,
    ...(vault.companions ?? []).map(
      (companion) => addressKey(vault.chainId, companion.address) as string,
    ),
    ...(vault.periphery ?? []).map(
      (address) => addressKey(vault.chainId, address) as string,
    ),
  ]),
);

export function getEarnVault(id: string): EarnCatalogDefinition | undefined {
  return VAULTS_BY_ID.get(id);
}

export function findEarnVaultByAddress(
  chainId: string,
  address: string,
): EarnCatalogDefinition | undefined {
  const key = addressKey(chainId, address);
  return key === undefined ? undefined : VAULTS_BY_ADDRESS.get(key);
}

export function getEarnVariants(
  vaultId: string,
): readonly EarnVariantPolicy[] | undefined {
  return VARIANTS_BY_VAULT_ID.get(vaultId);
}

export function getEarnVariant(
  vaultId: string,
  variantId: string,
): EarnVariantPolicy | undefined {
  return getEarnVariants(vaultId)?.find((variant) => variant.id === variantId);
}

export function isEarnSystemToken(chainId: string, address: string): boolean {
  const key = addressKey(chainId, address);
  return key !== undefined && SYSTEM_TOKEN_KEYS.has(key);
}

export function isEarnAllowedTarget(chainId: string, address: string): boolean {
  const key = addressKey(chainId, address);
  return key !== undefined && ALLOWED_TARGET_KEYS.has(key);
}

export function isEarnActionAllowed(
  vaultId: string,
  variantId: string,
  action: string,
): action is EarnAction {
  return (
    getEarnVariant(vaultId, variantId)?.allowedActions.some(
      (allowed) => allowed === action,
    ) ?? false
  );
}

export function deriveEarnPolicyEvidence(
  vaultId: string,
  variantId: string,
): EarnPolicyEvidence | undefined {
  const vault = getEarnVault(vaultId);
  const variant = getEarnVariant(vaultId, variantId);
  if (vault === undefined || variant === undefined) return undefined;
  return Object.freeze({
    phase: "earn-policy-evidence",
    confirmable: false,
    catalogVersion: EARN_CATALOG_VERSION,
    policyVersion: EARN_POLICY_VERSION,
    vaultId: vault.id,
    chainId: vault.chainId,
    vaultAddress: vault.address,
    kind: vault.kind,
    variant,
    allowedTargets: Object.freeze([
      vault.address,
      ...(vault.companions ?? []).map((companion) => companion.address),
      ...(vault.periphery ?? []),
    ]),
  });
}
