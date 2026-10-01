import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress } from "ethers";

import { RpcRouter, computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { listCustomErc20DefinitionsInTransaction } from "../adapters/sqlite/customErc20Definitions";
import type { Account } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import { reviewedTokenCatalogForChain } from "../domain/reviewedTokenCatalog";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

export const MAX_INCOMING_ERC20_SCOPES = 4;
export const MAX_INCOMING_ERC20_CANDIDATE_SCOPES = 32;
export const MAX_INCOMING_ERC20_TOKENS = 8;
export const MAX_INCOMING_ERC20_BLOCK_RANGE = 500n;
export const MAX_INCOMING_ERC20_CANDIDATES = 64;
export const MAX_INCOMING_ERC20_BLOCKS = 4;
export const MAX_INCOMING_ERC20_ROWS = 1_000;

const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const HASH = /^0x[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const WORD = /^0x[0-9a-f]{64}$/u;
const MAX_UINT256 = (1n << 256n) - 1n;
const METHODS = Object.freeze([
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getLogs",
]);
let nextScopeOffset = 0;

export interface IncomingErc20ActivityEntry {
  readonly activityId: `inc20:${string}`;
  readonly accountId: string;
  readonly accountAddress: string;
  readonly chainId: `eip155:${string}`;
  readonly configFingerprint: `0x${string}`;
  readonly contractAddress: string;
  readonly amountBaseUnits: bigint;
  readonly transactionHash: `0x${string}`;
  readonly logIndex: bigint;
  readonly blockNumber: bigint;
  readonly blockHash: `0x${string}`;
  readonly observedAtMs: number;
}

interface PersistedRow {
  readonly activity_id: unknown;
  readonly account_id: unknown;
  readonly account_address: unknown;
  readonly chain_id: unknown;
  readonly config_fingerprint: unknown;
  readonly contract_address: unknown;
  readonly amount_base_units: unknown;
  readonly transaction_hash: unknown;
  readonly log_index: unknown;
  readonly block_number: unknown;
  readonly block_hash: unknown;
  readonly observed_at: unknown;
}

interface Scope {
  readonly account: Account;
  readonly chain: EvmChainConfig;
  readonly contracts: readonly string[];
  readonly fingerprint: `0x${string}`;
  readonly preferred: boolean;
}

function quantity(value: unknown): bigint {
  if (typeof value !== "string" || value.length > 66 || !QUANTITY.test(value)) {
    throw new Error("Invalid incoming ERC-20 quantity");
  }
  const parsed = BigInt(value);
  if (parsed > MAX_UINT256) throw new Error("Invalid incoming ERC-20 quantity");
  return parsed;
}

function hexQuantity(value: bigint): `0x${string}` {
  if (value < 0n || value > MAX_UINT256)
    throw new Error("Invalid incoming ERC-20 quantity");
  return `0x${value.toString(16)}`;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid incoming ERC-20 log");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error("Invalid incoming ERC-20 log");
  }
  const copied = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new Error("Invalid incoming ERC-20 log");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("Invalid incoming ERC-20 log");
    }
    copied[key] = descriptor.value;
  }
  return copied;
}

function address(value: unknown): string {
  if (typeof value !== "string")
    throw new Error("Invalid incoming ERC-20 address");
  return getAddress(value);
}

function block(
  value: unknown,
): Readonly<{ number: bigint; hash: `0x${string}` }> {
  const parsed = record(value);
  if (
    typeof parsed.number !== "string" ||
    typeof parsed.hash !== "string" ||
    !HASH.test(parsed.hash)
  ) {
    throw new Error("Invalid incoming ERC-20 block");
  }
  return Object.freeze({
    number: quantity(parsed.number),
    hash: parsed.hash as `0x${string}`,
  });
}

function recipientTopic(account: string): `0x${string}` {
  return `0x${"0".repeat(24)}${account.slice(2).toLowerCase()}`;
}

function contractsForScope(
  chain: EvmChainConfig,
  custom: readonly {
    observation: { definition: { chainId: string; contractAddress: string } };
  }[],
): readonly string[] {
  const values = [
    ...custom
      .filter((entry) => entry.observation.definition.chainId === chain.id)
      .map((entry) => entry.observation.definition.contractAddress),
    ...reviewedTokenCatalogForChain(chain.id).map(
      (entry) => entry.definition.contractAddress,
    ),
  ];
  return Object.freeze(
    [
      ...new Map(values.map((value) => [value.toLowerCase(), value])).values(),
    ].slice(0, MAX_INCOMING_ERC20_TOKENS),
  );
}

async function scopes(database: SQLiteDatabase): Promise<readonly Scope[]> {
  let result: readonly Scope[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const [accounts, chains, custom] = await Promise.all([
      readAccountRegistryInTransaction(transaction),
      readEvmChainRegistryInTransaction(transaction),
      listCustomErc20DefinitionsInTransaction(transaction),
    ]);
    const accountsInPriorityOrder = accounts.selected
      ? [
          accounts.selected,
          ...accounts.accounts.filter(
            (account) => account.id !== accounts.selected?.id,
          ),
        ]
      : [...accounts.accounts];
    const chainsInPriorityOrder = [
      chains.selected,
      ...chains.chains.filter((chain) => chain.id !== chains.selected.id),
    ];
    result = Object.freeze(
      accountsInPriorityOrder
        .flatMap((account) =>
          chainsInPriorityOrder
            .filter((chain) => chain.enabled)
            .map((chain) => ({ account, chain })),
        )
        .map(({ account, chain }) =>
          Object.freeze({
            account,
            chain,
            contracts: contractsForScope(chain, custom),
            fingerprint: computeRpcConfigFingerprint({
              chainId: chain.id,
              endpoints: chain.rpcEndpoints,
            }) as `0x${string}`,
            preferred:
              accounts.selected?.id === account.id &&
              chains.selected.id === chain.id,
          }),
        )
        .filter((scope) => scope.contracts.length > 0)
        .slice(0, MAX_INCOMING_ERC20_CANDIDATE_SCOPES),
    );
  });
  if (!result) throw new Error("Incoming ERC-20 authority is unavailable");
  return result;
}

async function cursor(
  database: SQLiteDatabase,
  scope: Scope,
): Promise<bigint | undefined> {
  const row = await database.getFirstAsync<{
    readonly next_block_number: unknown;
  }>(
    `SELECT next_block_number FROM incoming_erc20_activity_cursors
     WHERE account_id = $accountId AND chain_id = $chainId AND config_fingerprint = $fingerprint`,
    {
      $accountId: scope.account.id,
      $chainId: scope.chain.id,
      $fingerprint: scope.fingerprint,
    },
  );
  return row ? quantity(row.next_block_number) : undefined;
}

function parseLogs(
  value: unknown,
  scope: Scope,
  from: bigint,
  to: bigint,
): readonly IncomingErc20ActivityEntry[] {
  if (!Array.isArray(value) || value.length > MAX_INCOMING_ERC20_CANDIDATES) {
    throw new Error("Incoming ERC-20 response is unavailable");
  }
  const expectedRecipient = recipientTopic(scope.account.address);
  const allowed = new Map(
    scope.contracts.map((contract) => [contract.toLowerCase(), contract]),
  );
  const identities = new Set<string>();
  return Object.freeze(
    value.flatMap((raw) => {
      const item = record(raw);
      const contract = address(item.address);
      if (
        !allowed.has(contract.toLowerCase()) ||
        typeof item.data !== "string" ||
        !WORD.test(item.data)
      ) {
        throw new Error("Incoming ERC-20 log is invalid");
      }
      if (
        !Array.isArray(item.topics) ||
        item.topics.length !== 3 ||
        item.topics[0] !== TRANSFER_TOPIC ||
        item.topics[2] !== expectedRecipient ||
        typeof item.topics[1] !== "string" ||
        !WORD.test(item.topics[1])
      ) {
        throw new Error("Incoming ERC-20 log is invalid");
      }
      // Validate the indexed sender as an EVM address even though it is not
      // retained in Activity. This rejects malformed provider output without
      // storing another party's address.
      address(`0x${item.topics[1].slice(-40)}`);
      const transactionHash =
        typeof item.transactionHash === "string" &&
        HASH.test(item.transactionHash)
          ? (item.transactionHash as `0x${string}`)
          : undefined;
      const blockHash =
        typeof item.blockHash === "string" && HASH.test(item.blockHash)
          ? (item.blockHash as `0x${string}`)
          : undefined;
      if (
        !transactionHash ||
        !blockHash ||
        typeof item.blockNumber !== "string" ||
        typeof item.logIndex !== "string"
      ) {
        throw new Error("Incoming ERC-20 log is invalid");
      }
      const blockNumber = quantity(item.blockNumber);
      // Validate every provider log before filtering zero-value transfers, so
      // a response outside our requested safe range can never advance a cursor.
      assertIncomingErc20LogsWithinRange([{ blockNumber }], from, to);
      const logIndex = quantity(item.logIndex);
      const identity = `${transactionHash}:${logIndex.toString()}`;
      if (identities.has(identity))
        throw new Error("Duplicate incoming ERC-20 log");
      identities.add(identity);
      const amountBaseUnits = BigInt(item.data);
      if (amountBaseUnits === 0n) return [];
      return [
        Object.freeze({
          activityId:
            `inc20:${transactionHash.slice(2)}:${logIndex.toString()}` as `inc20:${string}`,
          accountId: scope.account.id,
          accountAddress: scope.account.address,
          chainId: scope.chain.id,
          configFingerprint: scope.fingerprint,
          contractAddress: contract,
          amountBaseUnits,
          transactionHash,
          logIndex,
          blockNumber,
          blockHash,
          observedAtMs: Date.now(),
        }),
      ];
    }),
  );
}

/** Provider responses must remain inside the exact safe range we requested. */
export function assertIncomingErc20LogsWithinRange(
  entries: readonly Pick<IncomingErc20ActivityEntry, "blockNumber">[],
  from: bigint,
  to: bigint,
): void {
  if (from < 0n || to < from) {
    throw new Error("Invalid incoming ERC-20 scan range");
  }
  if (
    entries.some((entry) => entry.blockNumber < from || entry.blockNumber > to)
  ) {
    throw new Error("Incoming ERC-20 log is outside the requested range");
  }
}

async function stillCurrent(
  database: SQLiteDatabase,
  scope: Scope,
): Promise<boolean> {
  let valid = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const accounts = await readAccountRegistryInTransaction(transaction);
    const chains = await readEvmChainRegistryInTransaction(transaction);
    const account = accounts.accounts.find(
      (entry) => entry.id === scope.account.id,
    );
    const chain = chains.chains.find((entry) => entry.id === scope.chain.id);
    valid =
      !!account &&
      account.address === scope.account.address &&
      !!chain &&
      chain.enabled &&
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }) === scope.fingerprint;
  });
  return valid;
}

async function persist(
  database: SQLiteDatabase,
  scope: Scope,
  entries: readonly IncomingErc20ActivityEntry[],
  next: bigint,
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const accounts = await readAccountRegistryInTransaction(transaction);
    const chains = await readEvmChainRegistryInTransaction(transaction);
    const account = accounts.accounts.find(
      (entry) => entry.id === scope.account.id,
    );
    const chain = chains.chains.find((entry) => entry.id === scope.chain.id);
    if (
      !account ||
      account.address !== scope.account.address ||
      !chain ||
      !chain.enabled ||
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }) !== scope.fingerprint
    ) {
      return;
    }
    for (const entry of entries) {
      await transaction.runAsync(
        `INSERT INTO incoming_erc20_activity (
          activity_id, account_id, account_address, chain_id, config_fingerprint,
          contract_address_key, contract_address, amount_base_units, transaction_hash,
          log_index, block_number, block_hash, observed_at
        ) VALUES (
          $activityId, $accountId, $accountAddress, $chainId, $fingerprint,
          $contractKey, $contractAddress, $amount, $hash, $logIndex, $blockNumber,
          $blockHash, $observedAt
        ) ON CONFLICT(account_id, chain_id, transaction_hash, log_index) DO NOTHING`,
        {
          $activityId: entry.activityId,
          $accountId: entry.accountId,
          $accountAddress: entry.accountAddress,
          $chainId: entry.chainId,
          $fingerprint: entry.configFingerprint,
          $contractKey: entry.contractAddress.toLowerCase(),
          $contractAddress: entry.contractAddress,
          $amount: entry.amountBaseUnits.toString(),
          $hash: entry.transactionHash,
          $logIndex: hexQuantity(entry.logIndex),
          $blockNumber: hexQuantity(entry.blockNumber),
          $blockHash: entry.blockHash,
          $observedAt: entry.observedAtMs,
        },
      );
    }
    await transaction.runAsync(
      `INSERT INTO incoming_erc20_activity_cursors (
         account_id, account_address, chain_id, config_fingerprint, next_block_number, updated_at
       ) VALUES ($accountId, $accountAddress, $chainId, $fingerprint, $nextBlock, $updatedAt)
       ON CONFLICT(account_id, chain_id, config_fingerprint) DO UPDATE SET
         account_address = excluded.account_address, next_block_number = excluded.next_block_number,
         updated_at = excluded.updated_at`,
      {
        $accountId: scope.account.id,
        $accountAddress: scope.account.address,
        $chainId: scope.chain.id,
        $fingerprint: scope.fingerprint,
        $nextBlock: hexQuantity(next),
        $updatedAt: Date.now(),
      },
    );
    await transaction.runAsync(
      `DELETE FROM incoming_erc20_activity WHERE activity_id IN (
        SELECT activity_id FROM incoming_erc20_activity
        ORDER BY observed_at DESC, activity_id ASC
        LIMIT -1 OFFSET ${MAX_INCOMING_ERC20_ROWS}
      )`,
    );
  });
}

async function scanScope(
  database: SQLiteDatabase,
  scope: Scope,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return false;
  const rpc: RpcPort = new RpcRouter({
    chainId: scope.chain.id,
    endpoints: scope.chain.rpcEndpoints,
    readSessionTimeoutMs: 30_000,
  });
  let session: RpcReadSession | undefined;
  const abort = () => {
    try {
      session?.close();
    } catch {
      /* cancellation is best effort */
    }
    try {
      rpc.cancelPending();
    } catch {
      /* no late evidence is accepted */
    }
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    session = await rpc.openReadSession(METHODS);
    // `safe` is required: logs against `latest` are not durable confirmation
    // evidence. Providers without the standard safe tag simply produce no
    // persisted incoming Activity.
    const safe = block(
      await session.request("eth_getBlockByNumber", ["safe", false]),
    );
    const from =
      (await cursor(database, scope)) ??
      (safe.number >= MAX_INCOMING_ERC20_BLOCK_RANGE
        ? safe.number - MAX_INCOMING_ERC20_BLOCK_RANGE + 1n
        : 0n);
    if (from > safe.number) return true;
    const to =
      from + MAX_INCOMING_ERC20_BLOCK_RANGE - 1n > safe.number
        ? safe.number
        : from + MAX_INCOMING_ERC20_BLOCK_RANGE - 1n;
    const logs = parseLogs(
      await session.request("eth_getLogs", [
        {
          address: scope.contracts,
          fromBlock: hexQuantity(from),
          toBlock: hexQuantity(to),
          topics: [TRANSFER_TOPIC, null, recipientTopic(scope.account.address)],
        },
      ]),
      scope,
      from,
      to,
    );
    const blocks = new Map<string, `0x${string}`>();
    for (const entry of logs)
      blocks.set(hexQuantity(entry.blockNumber), entry.blockHash);
    if (blocks.size > MAX_INCOMING_ERC20_BLOCKS)
      throw new Error("Incoming ERC-20 block candidate limit");
    for (const [number, hash] of blocks) {
      const canonical = block(
        await session.request("eth_getBlockByNumber", [number, false]),
      );
      if (canonical.hash !== hash || hexQuantity(canonical.number) !== number)
        throw new Error("Incoming ERC-20 reorg");
    }
    const finalChain = quantity(await session.request("eth_chainId", []));
    if (
      finalChain.toString() !== scope.chain.id.slice(7) ||
      signal?.aborted ||
      !(await stillCurrent(database, scope))
    )
      return false;
    await persist(database, scope, logs, to + 1n);
    return true;
  } catch {
    // A bounded scanner fails closed: no cursor advances and no unverified log persists.
    return false;
  } finally {
    signal?.removeEventListener("abort", abort);
    try {
      session?.close();
    } catch {
      /* no authority crosses cleanup */
    }
    rpc.cancelPending();
  }
}

/** Best-effort, focus-owned recent tracked-token discovery. It never uses an indexer. */
export async function refreshConfiguredIncomingErc20Activity(
  database: SQLiteDatabase,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<"ready" | "partial" | "unavailable" | "not-tracked" | "cancelled"> {
  if (options.signal?.aborted) return "cancelled";
  const current = await scopes(database);
  if (current.length === 0) return "not-tracked";
  const preferred = current.filter((scope) => scope.preferred).slice(0, 1);
  const remaining = current.filter((scope) => !scope.preferred);
  const capacity = MAX_INCOMING_ERC20_SCOPES - preferred.length;
  const start = remaining.length === 0 ? 0 : nextScopeOffset % remaining.length;
  const rotated = Array.from(
    { length: Math.min(capacity, remaining.length) },
    (_, index) => remaining[(start + index) % remaining.length]!,
  );
  nextScopeOffset =
    remaining.length === 0 ? 0 : (start + rotated.length) % remaining.length;
  let succeeded = 0;
  const scheduled = [...preferred, ...rotated];
  for (const scope of scheduled) {
    if (options.signal?.aborted) return "cancelled";
    if (await scanScope(database, scope, options.signal)) succeeded += 1;
  }
  if (options.signal?.aborted) return "cancelled";
  return succeeded === scheduled.length
    ? "ready"
    : succeeded > 0
      ? "partial"
      : "unavailable";
}

export async function listIncomingErc20Activity(
  database: SQLiteDatabase,
): Promise<readonly IncomingErc20ActivityEntry[]> {
  const rows = await database.getAllAsync<PersistedRow>(
    `SELECT activity_id, account_id, account_address, chain_id, config_fingerprint,
            contract_address, amount_base_units, transaction_hash, log_index,
            block_number, block_hash, observed_at
     FROM incoming_erc20_activity
     ORDER BY observed_at DESC, activity_id ASC
     LIMIT ${MAX_INCOMING_ERC20_ROWS + 1}`,
  );
  if (rows.length > MAX_INCOMING_ERC20_ROWS)
    throw new Error("Incoming ERC-20 Activity capacity is corrupt");
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        activityId: row.activity_id as `inc20:${string}`,
        accountId: row.account_id as string,
        accountAddress: address(row.account_address),
        chainId: row.chain_id as `eip155:${string}`,
        configFingerprint: row.config_fingerprint as `0x${string}`,
        contractAddress: address(row.contract_address),
        amountBaseUnits: BigInt(row.amount_base_units as string),
        transactionHash: row.transaction_hash as `0x${string}`,
        logIndex: quantity(row.log_index),
        blockNumber: quantity(row.block_number),
        blockHash: row.block_hash as `0x${string}`,
        observedAtMs: row.observed_at as number,
      }),
    ),
  );
}
