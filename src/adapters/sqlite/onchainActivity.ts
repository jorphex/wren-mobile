import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../rpc/router";
import type { OnchainHistoryPage } from "../rpc/onchainActivity";
import { readAccountRegistryInTransaction } from "./accountRegistry";
import { readEvmChainRegistryInTransaction } from "./chains";
import type { Account } from "../../domain/account";
import type { Eip155ChainId, EvmChainConfig } from "../../domain/chain";
import {
  MAX_HISTORY_PERMISSIONS,
  onchainObservationSchema,
  permissionKey,
  type OnchainObservation,
} from "../../domain/onchainActivity";

const MAX_SCOPE_RECORDS = 500;
const MAX_ACCOUNT_RECORDS = 1_000;

export const CREATE_ONCHAIN_ACTIVITY_SCHEMA = `
  CREATE TABLE onchain_activity (
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    chain_id TEXT NOT NULL REFERENCES chains(id) ON DELETE CASCADE,
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND substr(config_fingerprint, 1, 2) = '0x'
      AND substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    transaction_hash TEXT NOT NULL CHECK (
      length(transaction_hash) = 66 AND substr(transaction_hash, 1, 2) = '0x'
      AND substr(transaction_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    block_number INTEGER NOT NULL CHECK (block_number >= 0),
    timestamp_ms INTEGER NOT NULL CHECK (timestamp_ms >= 0),
    scan_revision INTEGER NOT NULL CHECK (scan_revision > 0),
    observation TEXT NOT NULL CHECK (length(observation) <= 16384 AND json_valid(observation)),
    PRIMARY KEY (account_id, chain_id, transaction_hash)
  ) STRICT;
`;

export const onchainConfigFingerprint = (chain: EvmChainConfig) =>
  computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });

export type StoredOnchainObservation = OnchainObservation & {
  readonly chainId: Eip155ChainId;
};

type Row = {
  readonly chain_id: string;
  readonly config_fingerprint: string;
  readonly transaction_hash: string;
  readonly block_number: number;
  readonly timestamp_ms: number;
  readonly observation: string;
};

export async function listOnchainObservations(
  database: SQLiteDatabase,
  accountId: string,
  chains: readonly EvmChainConfig[],
): Promise<readonly StoredOnchainObservation[]> {
  const fingerprints = new Map(
    chains
      .filter((chain) => chain.enabled)
      .map((chain) => [
        chain.id as string,
        { chainId: chain.id, fingerprint: onchainConfigFingerprint(chain) },
      ]),
  );
  const rows = await database.getAllAsync<Row>(
    `SELECT chain_id, config_fingerprint, transaction_hash, block_number, timestamp_ms, observation
       FROM onchain_activity WHERE account_id = $accountId
       ORDER BY timestamp_ms DESC, chain_id, transaction_hash LIMIT ${MAX_ACCOUNT_RECORDS}`,
    { $accountId: accountId },
  );
  return rows.flatMap((row) => {
    const chain = fingerprints.get(row.chain_id);
    if (!chain || chain.fingerprint !== row.config_fingerprint) return [];
    return [parseObservation(row, chain.chainId)];
  });
}

function parseObservation(
  row: Row,
  chainId: Eip155ChainId,
): StoredOnchainObservation {
  const observation = onchainObservationSchema.parse(
    JSON.parse(row.observation),
  );
  if (
    observation.transactionHash !== row.transaction_hash ||
    observation.blockNumber !== row.block_number ||
    observation.timestampMs !== row.timestamp_ms
  )
    throw new Error("Stored Activity observation changed");
  return { ...observation, chainId };
}

export async function readOnchainObservation(
  database: SQLiteDatabase,
  accountId: string,
  chain: EvmChainConfig,
  transactionHash: string,
): Promise<StoredOnchainObservation | undefined> {
  if (!chain.enabled) return;
  const row = await database.getFirstAsync<Row>(
    `SELECT chain_id, config_fingerprint, transaction_hash, block_number, timestamp_ms, observation
       FROM onchain_activity WHERE account_id = $accountId AND chain_id = $chainId
       AND config_fingerprint = $fingerprint AND transaction_hash = $hash`,
    {
      $accountId: accountId,
      $chainId: chain.id,
      $fingerprint: onchainConfigFingerprint(chain),
      $hash: transactionHash,
    },
  );
  return row ? parseObservation(row, chain.id) : undefined;
}

export async function storeOnchainHistoryPage(
  database: SQLiteDatabase,
  account: Account,
  chain: EvmChainConfig,
  page: OnchainHistoryPage,
  signal: AbortSignal,
): Promise<void> {
  const assertActive = () => {
    if (signal.aborted) throw new Error("History search interrupted");
  };
  const fingerprint = onchainConfigFingerprint(chain);
  const scope = { $accountId: account.id, $chainId: chain.id };
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertActive();
    const { selected: currentAccount } =
      await readAccountRegistryInTransaction(transaction);
    const { selected: currentChain } =
      await readEvmChainRegistryInTransaction(transaction);
    if (
      currentAccount?.id !== account.id ||
      currentAccount.address !== account.address ||
      currentChain.id !== chain.id ||
      !currentChain.enabled ||
      onchainConfigFingerprint(currentChain) !== fingerprint
    )
      throw new Error("History search scope changed");
    assertActive();
    if (page.mode === "activity" && !page.partial) {
      await transaction.runAsync(
        `DELETE FROM onchain_activity WHERE account_id = $accountId AND chain_id = $chainId
           AND block_number BETWEEN $from AND $to`,
        { ...scope, $from: page.from, $to: page.to },
      );
    }
    // Retain a newly searched page even when its blocks predate the cache.
    const revision = await transaction.getFirstAsync<{ revision: number }>(
      "SELECT coalesce(max(scan_revision), 0) + 1 AS revision FROM onchain_activity WHERE account_id = $accountId",
      { $accountId: account.id },
    );
    if (!revision || !Number.isSafeInteger(revision.revision))
      throw new Error("History scan revision unavailable");
    for (const entry of page.observations) {
      assertActive();
      let approvals = entry.approvals;
      if (approvals.length === MAX_HISTORY_PERMISSIONS) {
        const prior = await readOnchainObservation(
          transaction,
          account.id,
          chain,
          entry.transactionHash,
        );
        if (prior?.blockHash === entry.blockHash && prior.success) {
          // A capped projection can omit permissions from the same receipt.
          const retained = new Map(
            [
              ...approvals.filter(({ token }) => token === page.contract),
              ...prior.approvals,
              ...approvals,
            ].map((permission) => [permissionKey(permission), permission]),
          );
          approvals = [...retained.values()].slice(0, MAX_HISTORY_PERMISSIONS);
        }
      }
      await transaction.runAsync(
        `INSERT INTO onchain_activity (
           account_id, chain_id, config_fingerprint, transaction_hash, block_number, timestamp_ms, scan_revision, observation
         ) VALUES ($accountId, $chainId, $fingerprint, $hash, $number, $timestamp, $revision, $observation)
         ON CONFLICT (account_id, chain_id, transaction_hash) DO UPDATE SET
           config_fingerprint = excluded.config_fingerprint, block_number = excluded.block_number,
           timestamp_ms = excluded.timestamp_ms, scan_revision = excluded.scan_revision, observation = excluded.observation`,
        {
          ...scope,
          $fingerprint: fingerprint,
          $hash: entry.transactionHash,
          $number: entry.blockNumber,
          $timestamp: entry.timestampMs,
          $revision: revision.revision,
          $observation: JSON.stringify({ ...entry, approvals }),
        },
      );
    }
    await transaction.runAsync(
      `DELETE FROM onchain_activity WHERE account_id = $accountId AND chain_id = $chainId
         AND transaction_hash IN (
           SELECT transaction_hash FROM onchain_activity WHERE account_id = $accountId AND chain_id = $chainId
           ORDER BY scan_revision DESC, block_number DESC, transaction_hash LIMIT -1 OFFSET ${MAX_SCOPE_RECORDS}
         )`,
      scope,
    );
    await transaction.runAsync(
      `DELETE FROM onchain_activity WHERE account_id = $accountId AND (chain_id, transaction_hash) IN (
         SELECT chain_id, transaction_hash FROM onchain_activity WHERE account_id = $accountId
         ORDER BY scan_revision DESC, timestamp_ms DESC, chain_id, transaction_hash LIMIT -1 OFFSET ${MAX_ACCOUNT_RECORDS}
       )`,
      { $accountId: account.id },
    );
    assertActive();
  });
}
