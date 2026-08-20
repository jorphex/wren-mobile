import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress, ZeroAddress } from "ethers";

import { computeRpcConfigFingerprint } from "../rpc/router";
import { createUnverifiedErc20AssetDefinition } from "../../domain/asset";
import {
  createCustomErc20MetadataObservation,
  revalidateCustomErc20MetadataObservation,
  type CustomErc20MetadataObservation,
} from "../../domain/customErc20Metadata";
import {
  canonicalizeEip155ChainId,
  type EvmChainConfig,
} from "../../domain/chain";
import { readEvmChainRegistryInTransaction } from "./chains";

export const MAX_CUSTOM_ERC20_DEFINITIONS = 1_000;

const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const HASH = /^0x[0-9a-f]{64}$/;
const ABI_WORD = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const DELETE_KEYS = Object.freeze([
  "chainId",
  "contractAddress",
  "evidenceFingerprint",
  "expectedUpdatedAtMs",
] as const);
const ROW_KEYS = Object.freeze([
  "chain_id",
  "contract_address_key",
  "contract_address",
  "name",
  "symbol",
  "decimals",
  "metadata_trust",
  "observation_source",
  "total_supply_word",
  "config_fingerprint",
  "evidence_fingerprint",
  "anchor_number",
  "anchor_hash",
  "observed_at",
  "user_accepted_at",
  "created_at",
  "updated_at",
] as const);

export interface StoredCustomErc20Definition {
  readonly observation: CustomErc20MetadataObservation;
  readonly userAcceptedAtMs: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface EnabledCustomErc20Definition {
  readonly chain: EvmChainConfig;
  readonly record: StoredCustomErc20Definition;
}

export interface DeleteCustomErc20DefinitionInput {
  readonly chainId: string;
  readonly contractAddress: string;
  readonly evidenceFingerprint: string;
  readonly expectedUpdatedAtMs: number;
}

export interface CustomErc20DefinitionRow {
  readonly chain_id: unknown;
  readonly contract_address_key: unknown;
  readonly contract_address: unknown;
  readonly name: unknown;
  readonly symbol: unknown;
  readonly decimals: unknown;
  readonly metadata_trust: unknown;
  readonly observation_source: unknown;
  readonly total_supply_word: unknown;
  readonly config_fingerprint: unknown;
  readonly evidence_fingerprint: unknown;
  readonly anchor_number: unknown;
  readonly anchor_hash: unknown;
  readonly observed_at: unknown;
  readonly user_accepted_at: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

type ExactRecord = Record<string, unknown>;

function invalid(message: string): never {
  throw new Error(`Invalid stored custom ERC-20 definition: ${message}`);
}

function canonicalTime(value: unknown, message: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    invalid(message);
  }
  return value;
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || value.length !== 42) invalid("address");
  try {
    const canonical = getAddress(value);
    if (canonical !== value || canonical === ZeroAddress) invalid("address");
    return canonical;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Invalid stored custom ERC-20 definition")
    ) {
      throw error;
    }
    invalid("address");
  }
}

function canonicalFingerprint(value: unknown): `0x${string}` {
  if (typeof value !== "string" || value.length !== 66 || !HASH.test(value)) {
    invalid("fingerprint");
  }
  return value as `0x${string}`;
}

function canonicalTotalSupplyWord(value: unknown): `0x${string}` {
  if (
    typeof value !== "string" ||
    value.length !== 66 ||
    !ABI_WORD.test(value)
  ) {
    invalid("total supply");
  }
  return value as `0x${string}`;
}

function canonicalQuantity(value: unknown): `0x${string}` {
  if (typeof value !== "string" || value.length > 66 || !QUANTITY.test(value)) {
    invalid("anchor number");
  }
  return value as `0x${string}`;
}

function quantity(value: bigint): `0x${string}` {
  return `0x${value.toString(16)}`;
}

function word(value: bigint): `0x${string}` {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function captureExactRecord(
  input: unknown,
  expectedKeys: readonly string[],
  message = "request",
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    invalid(message);
  }
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== expectedKeys.length ||
      keys.some((key) => typeof key !== "string" || !expectedKeys.includes(key))
    ) {
      invalid(message);
    }
    const captured = Object.create(null) as ExactRecord;
    for (const key of expectedKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        invalid(message);
      }
      captured[key] = descriptor.value;
    }
    return captured;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Invalid stored custom ERC-20 definition")
    ) {
      throw error;
    }
    invalid(message);
  }
}

/** Reconstructs every stored semantic field through the pure evidence domain. */
export function decodeStoredCustomErc20DefinitionRow(
  row: CustomErc20DefinitionRow,
): StoredCustomErc20Definition {
  const captured = captureExactRecord(row, ROW_KEYS, "row shape");
  if (
    typeof captured.chain_id !== "string" ||
    typeof captured.contract_address_key !== "string" ||
    typeof captured.name !== "string" ||
    typeof captured.symbol !== "string" ||
    typeof captured.decimals !== "number"
  ) {
    invalid("row types");
  }
  const chainId = canonicalizeEip155ChainId(captured.chain_id);
  const contractAddress = canonicalAddress(captured.contract_address);
  const addressKey = contractAddress.toLowerCase();
  if (captured.contract_address_key !== addressKey) invalid("address key");
  if (
    captured.metadata_trust !== "local-unverified" ||
    captured.observation_source !== "configured-rpc-observation"
  ) {
    invalid("fixed provenance");
  }
  const totalSupplyWord = canonicalTotalSupplyWord(captured.total_supply_word);
  const configFingerprint = canonicalFingerprint(captured.config_fingerprint);
  const evidenceFingerprint = canonicalFingerprint(
    captured.evidence_fingerprint,
  );
  const anchorNumber = canonicalQuantity(captured.anchor_number);
  const anchorHash = canonicalFingerprint(captured.anchor_hash);
  const observedAtMs = canonicalTime(captured.observed_at, "observation time");
  const userAcceptedAtMs = canonicalTime(
    captured.user_accepted_at,
    "acceptance time",
  );
  const createdAtMs = canonicalTime(captured.created_at, "creation time");
  const updatedAtMs = canonicalTime(captured.updated_at, "update time");
  if (
    userAcceptedAtMs < observedAtMs ||
    createdAtMs !== userAcceptedAtMs ||
    updatedAtMs !== createdAtMs
  ) {
    invalid("time order");
  }
  const definition = createUnverifiedErc20AssetDefinition({
    chainId,
    contractAddress,
    name: captured.name,
    symbol: captured.symbol,
    decimals: captured.decimals,
  });
  if (
    definition.name !== captured.name ||
    definition.symbol !== captured.symbol
  ) {
    invalid("metadata bytes");
  }
  const observation = createCustomErc20MetadataObservation({
    definition,
    totalSupplyBaseUnits: BigInt(totalSupplyWord),
    configFingerprint,
    anchor: { number: BigInt(anchorNumber), hash: anchorHash },
    observedAtMs,
  });
  if (
    observation.evidenceFingerprint !== evidenceFingerprint ||
    word(observation.totalSupplyBaseUnits) !== totalSupplyWord ||
    quantity(observation.anchor.number) !== anchorNumber
  ) {
    invalid("semantic evidence");
  }
  return Object.freeze({
    observation,
    userAcceptedAtMs,
    createdAtMs,
    updatedAtMs,
  });
}

function rowParameters(
  observation: CustomErc20MetadataObservation,
  acceptedAtMs: number,
): Record<string, string | number> {
  return {
    $chainId: observation.definition.chainId,
    $addressKey: observation.definition.contractAddress.toLowerCase(),
    $contractAddress: observation.definition.contractAddress,
    $name: observation.definition.name,
    $symbol: observation.definition.symbol,
    $decimals: observation.definition.decimals,
    $metadataTrust: observation.metadataTrust,
    $observationSource: observation.source,
    $totalSupplyWord: word(observation.totalSupplyBaseUnits),
    $configFingerprint: observation.configFingerprint,
    $evidenceFingerprint: observation.evidenceFingerprint,
    $anchorNumber: quantity(observation.anchor.number),
    $anchorHash: observation.anchor.hash,
    $observedAt: observation.observedAtMs,
    $userAcceptedAt: acceptedAtMs,
    $createdAt: acceptedAtMs,
    $updatedAt: acceptedAtMs,
  };
}

const SELECT_ROWS = `
  SELECT chain_id, contract_address_key, contract_address, name, symbol,
         decimals, metadata_trust, observation_source, total_supply_word,
         config_fingerprint, evidence_fingerprint, anchor_number, anchor_hash,
         observed_at, user_accepted_at, created_at, updated_at
  FROM custom_erc20_definitions`;

function observationsEqual(
  left: CustomErc20MetadataObservation,
  right: CustomErc20MetadataObservation,
): boolean {
  return (
    left.evidenceFingerprint === right.evidenceFingerprint &&
    left.definition.assetId === right.definition.assetId &&
    left.definition.name === right.definition.name &&
    left.definition.symbol === right.definition.symbol &&
    left.definition.decimals === right.definition.decimals &&
    left.totalSupplyBaseUnits === right.totalSupplyBaseUnits &&
    left.configFingerprint === right.configFingerprint &&
    left.anchor.number === right.anchor.number &&
    left.anchor.hash === right.anchor.hash &&
    left.observedAtMs === right.observedAtMs
  );
}

/** Stable management list; disabled-chain records remain intentionally visible. */
export async function listCustomErc20Definitions(
  database: SQLiteDatabase,
): Promise<readonly StoredCustomErc20Definition[]> {
  let result: readonly StoredCustomErc20Definition[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    result = await listCustomErc20DefinitionsInTransaction(transaction);
  });
  if (!result) invalid("list");
  return result;
}

/** Stable bounded list through a caller-owned exact SQLite snapshot. */
export async function listCustomErc20DefinitionsInTransaction(
  database: SQLiteDatabase,
): Promise<readonly StoredCustomErc20Definition[]> {
  const rows = await database.getAllAsync<CustomErc20DefinitionRow>(
    `${SELECT_ROWS} ORDER BY chain_id ASC, contract_address_key ASC
     LIMIT ${MAX_CUSTOM_ERC20_DEFINITIONS + 1}`,
  );
  if (rows.length > MAX_CUSTOM_ERC20_DEFINITIONS) invalid("capacity");
  return Object.freeze(rows.map(decodeStoredCustomErc20DefinitionRow));
}

/** Atomically returns only a record whose complete current chain is enabled. */
export async function readEnabledCustomErc20Definition(
  database: SQLiteDatabase,
  chainIdCandidate: string,
  contractAddressCandidate: string,
): Promise<EnabledCustomErc20Definition | null> {
  const chainId = canonicalizeEip155ChainId(chainIdCandidate);
  const contractAddress = canonicalAddress(contractAddressCandidate);
  let result: EnabledCustomErc20Definition | null | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const registry = await readEvmChainRegistryInTransaction(transaction);
    const chain = registry.chains.find((candidate) => candidate.id === chainId);
    if (!chain) invalid("chain");
    if (!chain.enabled) {
      result = null;
      return;
    }
    const row = await transaction.getFirstAsync<CustomErc20DefinitionRow>(
      `${SELECT_ROWS}
       WHERE chain_id = $chainId AND contract_address_key = $addressKey`,
      { $chainId: chainId, $addressKey: contractAddress.toLowerCase() },
    );
    if (!row) {
      result = null;
      return;
    }
    const record = decodeStoredCustomErc20DefinitionRow(row);
    if (
      record.observation.definition.chainId !== chain.id ||
      record.observation.definition.contractAddress !== contractAddress
    ) {
      invalid("identity");
    }
    result = Object.freeze({ chain, record });
  });
  if (result === undefined) invalid("read");
  return result;
}

/**
 * Internal persistence seam only. Calling it is not evidence of user review or
 * authority; the application must hold the future opaque acceptance capability.
 */
export async function insertAcceptedCustomErc20Definition(
  database: SQLiteDatabase,
  observationCandidate: CustomErc20MetadataObservation,
  userAcceptedAtMsCandidate: number,
): Promise<StoredCustomErc20Definition> {
  const observation =
    revalidateCustomErc20MetadataObservation(observationCandidate);
  const userAcceptedAtMs = canonicalTime(
    userAcceptedAtMsCandidate,
    "acceptance time",
  );
  if (userAcceptedAtMs < observation.observedAtMs) invalid("acceptance time");
  let result: StoredCustomErc20Definition | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const registry = await readEvmChainRegistryInTransaction(transaction);
    const chain = registry.chains.find(
      (candidate) => candidate.id === observation.definition.chainId,
    );
    if (!chain || !chain.enabled) invalid("chain");
    if (
      observation.configFingerprint !==
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      })
    ) {
      invalid("configuration fingerprint");
    }
    const addressKey = observation.definition.contractAddress.toLowerCase();
    const existingRow =
      await transaction.getFirstAsync<CustomErc20DefinitionRow>(
        `${SELECT_ROWS}
       WHERE chain_id = $chainId AND contract_address_key = $addressKey`,
        { $chainId: chain.id, $addressKey: addressKey },
      );
    if (existingRow) {
      const existing = decodeStoredCustomErc20DefinitionRow(existingRow);
      if (!observationsEqual(existing.observation, observation)) {
        invalid("conflicting definition");
      }
      result = existing;
      return;
    }
    const count = await transaction.getFirstAsync<{ readonly count: number }>(
      "SELECT count(*) AS count FROM custom_erc20_definitions",
    );
    if (
      !Number.isSafeInteger(count?.count) ||
      (count?.count ?? MAX_CUSTOM_ERC20_DEFINITIONS) >=
        MAX_CUSTOM_ERC20_DEFINITIONS
    ) {
      invalid("capacity");
    }
    const inserted = await transaction.runAsync(
      `INSERT INTO custom_erc20_definitions (
         chain_id, contract_address_key, contract_address, name, symbol,
         decimals, metadata_trust, observation_source, total_supply_word,
         config_fingerprint, evidence_fingerprint, anchor_number, anchor_hash,
         observed_at, user_accepted_at, created_at, updated_at
       ) VALUES (
         $chainId, $addressKey, $contractAddress, $name, $symbol,
         $decimals, $metadataTrust, $observationSource, $totalSupplyWord,
         $configFingerprint, $evidenceFingerprint, $anchorNumber, $anchorHash,
         $observedAt, $userAcceptedAt, $createdAt, $updatedAt
       )`,
      rowParameters(observation, userAcceptedAtMs),
    );
    if (inserted.changes !== 1) invalid("insert");
    const storedRow = await transaction.getFirstAsync<CustomErc20DefinitionRow>(
      `${SELECT_ROWS}
       WHERE chain_id = $chainId AND contract_address_key = $addressKey`,
      { $chainId: chain.id, $addressKey: addressKey },
    );
    if (!storedRow) invalid("insert");
    result = decodeStoredCustomErc20DefinitionRow(storedRow);
  });
  if (!result) invalid("insert");
  return result;
}

/** Deletes only the exact observed row and rejects stale management state. */
export async function deleteCustomErc20Definition(
  database: SQLiteDatabase,
  inputCandidate: DeleteCustomErc20DefinitionInput,
): Promise<void> {
  const input = captureExactRecord(inputCandidate, DELETE_KEYS);
  const chainId = canonicalizeEip155ChainId(input.chainId);
  const contractAddress = canonicalAddress(input.contractAddress);
  const evidenceFingerprint = canonicalFingerprint(input.evidenceFingerprint);
  const expectedUpdatedAtMs = canonicalTime(
    input.expectedUpdatedAtMs,
    "expected update time",
  );
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const deleted = await transaction.runAsync(
      `DELETE FROM custom_erc20_definitions
       WHERE chain_id = $chainId
         AND contract_address_key = $addressKey
         AND evidence_fingerprint = $evidenceFingerprint
         AND updated_at = $expectedUpdatedAt`,
      {
        $chainId: chainId,
        $addressKey: contractAddress.toLowerCase(),
        $evidenceFingerprint: evidenceFingerprint,
        $expectedUpdatedAt: expectedUpdatedAtMs,
      },
    );
    if (deleted.changes !== 1) invalid("stale delete");
    const assetId = `${chainId}/erc20:${contractAddress.toLowerCase()}`;
    await transaction.runAsync(
      `DELETE FROM asset_balance_observations
       WHERE chain_id = $chainId AND asset_id = $assetId`,
      { $chainId: chainId, $assetId: assetId },
    );
    await transaction.runAsync(
      `DELETE FROM asset_price_observations
       WHERE chain_id = $chainId AND asset_id = $assetId`,
      { $chainId: chainId, $assetId: assetId },
    );
    // Per-account visibility is retained by scope, even when the custom
    // metadata disappears, so Manage can reverse it if that asset returns.
  });
}
