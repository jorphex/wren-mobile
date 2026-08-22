import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../rpc/router";
import { createErc20BalanceSnapshot } from "../../domain/asset";
import { createNativeBalanceSnapshot } from "../../domain/balance";
import { nativeAssetId } from "../../domain/nativeAssetPrice";
import {
  assetPortfolioTokenDefinition,
  type AssetPortfolioAuthority,
  type AssetPortfolioSnapshot,
} from "../../application/assetPortfolio";

interface BalanceObservationRow {
  readonly account_id: string;
  readonly account_address: string;
  readonly chain_id: string;
  readonly asset_id: string;
  readonly config_fingerprint: string;
  readonly kind: string;
  readonly base_units: string;
  readonly decimals: number;
  readonly block_number: string;
  readonly block_hash: string;
  readonly retrieved_at: number;
}

const DECIMAL_UINT256 = /^(?:0|[1-9][0-9]{0,77})$/u;
const HASH = /^0x[0-9a-f]{64}$/u;
const MAX_UINT256 = (1n << 256n) - 1n;

export async function saveAssetBalanceObservations(
  database: SQLiteDatabase,
  portfolio: AssetPortfolioSnapshot,
): Promise<void> {
  const account = portfolio.account;
  if (!account) return;
  const fingerprint = computeRpcConfigFingerprint({
    chainId: portfolio.chain.id,
    endpoints: portfolio.chain.rpcEndpoints,
  });
  const updatedAt = Date.now();
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const savedAssetIds = new Set<string>();
    const save = async (
      row: Omit<
        BalanceObservationRow,
        "account_id" | "account_address" | "chain_id" | "config_fingerprint"
      >,
    ) => {
      await transaction.runAsync(
        `INSERT INTO asset_balance_observations (
           account_id, account_address, chain_id, asset_id,
           config_fingerprint, kind, base_units, decimals,
           block_number, block_hash, retrieved_at, updated_at
         ) VALUES (
           $accountId, $accountAddress, $chainId, $assetId,
           $configFingerprint, $kind, $baseUnits, $decimals,
           $blockNumber, $blockHash, $retrievedAt, $updatedAt
         ) ON CONFLICT(account_id, chain_id, asset_id) DO UPDATE SET
           account_address = excluded.account_address,
           config_fingerprint = excluded.config_fingerprint,
           kind = excluded.kind,
           base_units = excluded.base_units,
           decimals = excluded.decimals,
           block_number = excluded.block_number,
           block_hash = excluded.block_hash,
           retrieved_at = excluded.retrieved_at,
           updated_at = excluded.updated_at`,
        {
          $accountId: account.id,
          $accountAddress: account.address,
          $chainId: portfolio.chain.id,
          $assetId: row.asset_id,
          $configFingerprint: fingerprint,
          $kind: row.kind,
          $baseUnits: row.base_units,
          $decimals: row.decimals,
          $blockNumber: row.block_number,
          $blockHash: row.block_hash,
          $retrievedAt: row.retrieved_at,
          $updatedAt: updatedAt,
        },
      );
      savedAssetIds.add(row.asset_id);
    };
    if (portfolio.nativeBalance.phase === "ready") {
      const { balance, anchor } = portfolio.nativeBalance.snapshot;
      await save({
        asset_id: nativeAssetId(portfolio.chain.id),
        kind: "native",
        base_units: balance.baseUnits.toString(),
        decimals: balance.currencyDecimals,
        block_number: anchor.number.toString(),
        block_hash: anchor.hash,
        retrieved_at: balance.retrievedAtMs,
      });
    }
    for (const token of portfolio.tokens) {
      if (token.balance.phase !== "ready") continue;
      const snapshot = token.balance.snapshot;
      await save({
        asset_id: snapshot.definition.assetId,
        kind: "erc20",
        base_units: snapshot.baseUnits.toString(),
        decimals: snapshot.definition.decimals,
        block_number: snapshot.anchor.number.toString(),
        block_hash: snapshot.anchor.hash,
        retrieved_at: snapshot.retrievedAtMs,
      });
    }
    for (const assetId of portfolio.balanceCoverage.assetIds) {
      if (savedAssetIds.has(assetId)) continue;
      await transaction.runAsync(
        `DELETE FROM asset_balance_observations
         WHERE account_id = $accountId
           AND chain_id = $chainId
           AND asset_id = $assetId
           AND config_fingerprint = $configFingerprint`,
        {
          $accountId: account.id,
          $chainId: portfolio.chain.id,
          $assetId: assetId,
          $configFingerprint: fingerprint,
        },
      );
    }
    await transaction.runAsync(
      `DELETE FROM asset_balance_observations
       WHERE rowid IN (
         SELECT rowid FROM asset_balance_observations
         ORDER BY updated_at DESC, account_id ASC, chain_id ASC, asset_id ASC
         LIMIT -1 OFFSET 5000
       )`,
    );
  });
}

export async function readCachedAssetPortfolio(
  database: SQLiteDatabase,
  authority: AssetPortfolioAuthority,
): Promise<AssetPortfolioSnapshot | undefined> {
  const account = authority.account;
  if (!account) return undefined;
  const fingerprint = computeRpcConfigFingerprint({
    chainId: authority.chain.id,
    endpoints: authority.chain.rpcEndpoints,
  });
  const rows = await database.getAllAsync<BalanceObservationRow>(
    `SELECT account_id, account_address, chain_id, asset_id,
            config_fingerprint, kind, base_units, decimals,
            block_number, block_hash, retrieved_at
     FROM asset_balance_observations
     WHERE account_id = $accountId
       AND account_address = $accountAddress
       AND chain_id = $chainId
       AND config_fingerprint = $configFingerprint
     ORDER BY asset_id ASC
     LIMIT 1006`,
    {
      $accountId: account.id,
      $accountAddress: account.address,
      $chainId: authority.chain.id,
      $configFingerprint: fingerprint,
    },
  );
  if (rows.length === 0 || rows.length > 1_005) return undefined;
  const byAsset = new Map(rows.map((row) => [row.asset_id, decodeRow(row)]));
  const native = byAsset.get(nativeAssetId(authority.chain.id));
  const nativeBalance =
    native?.kind === "native" &&
    native.decimals === authority.chain.nativeCurrency.decimals
      ? Object.freeze({
          phase: "ready" as const,
          snapshot: Object.freeze({
            balance: createNativeBalanceSnapshot({
              address: account.address,
              chainId: authority.chain.id,
              quantity: `0x${native.baseUnits.toString(16)}`,
              currencySymbol: authority.chain.nativeCurrency.symbol,
              currencyDecimals: authority.chain.nativeCurrency.decimals,
              block: `0x${native.blockNumber.toString(16)}`,
              retrievedAtMs: native.retrievedAt,
            }),
            anchor: Object.freeze({
              number: native.blockNumber,
              hash: native.blockHash,
            }),
          }),
        })
      : Object.freeze({ phase: "unavailable" as const });
  const customTokens = authority.records.map((record) => {
    const definition = record.observation.definition;
    const row = byAsset.get(definition.assetId);
    return Object.freeze({
      record,
      balance:
        row?.kind === "erc20" && row.decimals === definition.decimals
          ? Object.freeze({
              phase: "ready" as const,
              snapshot: createErc20BalanceSnapshot({
                definition,
                accountAddress: account.address,
                baseUnits: row.baseUnits,
                anchor: {
                  number: row.blockNumber,
                  hash: row.blockHash,
                },
                retrievedAtMs: row.retrievedAt,
              }),
            })
          : Object.freeze({ phase: "unavailable" as const }),
    });
  });
  const catalogTokens = authority.catalog.flatMap((catalog) => {
    const definition = catalog.definition;
    const row = byAsset.get(definition.assetId);
    return row?.kind === "erc20" &&
      row.decimals === definition.decimals &&
      row.baseUnits > 0n
      ? [
          Object.freeze({
            catalog,
            balance: Object.freeze({
              phase: "ready" as const,
              snapshot: createErc20BalanceSnapshot({
                definition,
                accountAddress: account.address,
                baseUnits: row.baseUnits,
                anchor: {
                  number: row.blockNumber,
                  hash: row.blockHash,
                },
                retrievedAtMs: row.retrievedAt,
              }),
            }),
          }),
        ]
      : [];
  });
  const tokens = Object.freeze([...customTokens, ...catalogTokens]);
  const refreshedAtMs = Math.max(
    ...rows.map(({ retrieved_at }) => retrieved_at),
  );
  return Object.freeze({
    account,
    chain: authority.chain,
    nativeBalance,
    balanceCoverage: Object.freeze({
      native: nativeBalance.phase === "ready",
      scheduledAssetIds: Object.freeze(
        tokens.flatMap((token) =>
          token.balance.phase === "ready"
            ? [assetPortfolioTokenDefinition(token).assetId]
            : [],
        ),
      ),
      assetIds: Object.freeze(
        tokens.flatMap((token) =>
          token.balance.phase === "ready"
            ? [assetPortfolioTokenDefinition(token).assetId]
            : [],
        ),
      ),
    }),
    tokens,
    refreshedAtMs,
  });
}

function decodeRow(row: BalanceObservationRow) {
  if (
    row.account_id.length === 0 ||
    row.account_address.length !== 42 ||
    row.chain_id.length === 0 ||
    row.config_fingerprint.length !== 66 ||
    (row.kind !== "native" && row.kind !== "erc20") ||
    !DECIMAL_UINT256.test(row.base_units) ||
    !DECIMAL_UINT256.test(row.block_number) ||
    !HASH.test(row.block_hash) ||
    !Number.isInteger(row.decimals) ||
    row.decimals < 0 ||
    row.decimals > 255 ||
    !Number.isSafeInteger(row.retrieved_at) ||
    row.retrieved_at < 0
  ) {
    throw new Error("Cached asset balance observation is corrupt");
  }
  const baseUnits = BigInt(row.base_units);
  const blockNumber = BigInt(row.block_number);
  if (baseUnits > MAX_UINT256 || blockNumber > MAX_UINT256) {
    throw new Error("Cached asset balance observation is corrupt");
  }
  return Object.freeze({
    kind: row.kind,
    baseUnits,
    decimals: row.decimals,
    blockNumber,
    blockHash: row.block_hash as `0x${string}`,
    retrievedAt: row.retrieved_at,
  });
}
