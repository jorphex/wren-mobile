import type { SQLiteDatabase } from "expo-sqlite";

import {
  batchedAssetPortfolioRequestedAssetIds,
  type AssetPriceEvidence,
  type BatchedAssetPortfolioPriceSnapshot,
} from "../../application/assetPortfolioPriceBatches";
import type { AssetPortfolioSnapshot } from "../../application/assetPortfolio";
import type {
  AssetPortfolioPriceEntry,
  AssetPortfolioPriceUnavailableReason,
} from "../../domain/assetPortfolioPrice";

interface PriceObservationRow {
  readonly chain_id: string;
  readonly asset_id: string;
  readonly kind: string;
  readonly entry_phase: string;
  readonly current_usd_micros: string | null;
  readonly previous_usd_micros: string | null;
  readonly unavailable_reason: string | null;
  readonly retrieved_at: number;
}

const DECIMAL = /^(?:0|[1-9][0-9]{0,30})$/u;
const MAX_USD_MICRODOLLARS = 1_000_000_000_000_000n;

export async function saveAssetPriceObservations(
  database: SQLiteDatabase,
  snapshot: BatchedAssetPortfolioPriceSnapshot,
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    for (const chain of snapshot.chains) {
      for (const evidence of chain.assets) {
        if (evidence.phase !== "observed") continue;
        const entry = evidence.entry;
        // The retained format predates per-entry provenance. Pool quotes use
        // the provider's short-lived memory cache.
        if (entry.phase === "priced" && entry.source === "geckoterminal")
          continue;
        await transaction.runAsync(
          `INSERT INTO asset_price_observations (
             chain_id, asset_id, kind, entry_phase, current_usd_micros,
             previous_usd_micros, unavailable_reason, retrieved_at
           ) VALUES (
             $chainId, $assetId, $kind, $phase, $current,
             $previous, $reason, $retrievedAt
           ) ON CONFLICT(chain_id, asset_id) DO UPDATE SET
             kind = excluded.kind,
             entry_phase = excluded.entry_phase,
             current_usd_micros = excluded.current_usd_micros,
             previous_usd_micros = excluded.previous_usd_micros,
             unavailable_reason = excluded.unavailable_reason,
             retrieved_at = excluded.retrieved_at`,
          {
            $chainId: chain.chainId,
            $assetId: entry.assetId,
            $kind: entry.kind,
            $phase: entry.phase,
            $current:
              entry.phase === "priced"
                ? entry.currentUsdMicrodollars.toString()
                : null,
            $previous:
              entry.phase === "priced" && entry.previousUsdMicrodollars !== null
                ? entry.previousUsdMicrodollars.toString()
                : null,
            $reason: entry.phase === "unavailable" ? entry.reason : null,
            $retrievedAt: snapshot.refreshedAtMs,
          },
        );
      }
    }
    await transaction.runAsync(
      `DELETE FROM asset_price_observations
       WHERE rowid IN (
         SELECT rowid FROM asset_price_observations
         ORDER BY retrieved_at DESC, chain_id ASC, asset_id ASC
         LIMIT -1 OFFSET 5000
       )`,
    );
  });
}

export async function readCachedAssetPortfolioPrices(
  database: SQLiteDatabase,
  portfolio: AssetPortfolioSnapshot,
): Promise<BatchedAssetPortfolioPriceSnapshot | undefined> {
  const requested = batchedAssetPortfolioRequestedAssetIds([portfolio]);
  if (requested.length === 0) return undefined;
  const rows = await database.getAllAsync<PriceObservationRow>(
    `SELECT chain_id, asset_id, kind, entry_phase, current_usd_micros,
            previous_usd_micros, unavailable_reason, retrieved_at
     FROM asset_price_observations
     WHERE chain_id = $chainId
     ORDER BY asset_id ASC
     LIMIT 18`,
    { $chainId: portfolio.chain.id },
  );
  const decoded = new Map(
    rows.map((row) => [row.asset_id, decodePriceObservation(row)]),
  );
  const assets: AssetPriceEvidence[] = requested.map((assetId) => {
    const entry = decoded.get(assetId);
    return entry
      ? Object.freeze({
          assetId,
          kind: entry.kind,
          phase: "observed" as const,
          entry,
        })
      : Object.freeze({
          assetId,
          kind: assetId.endsWith("/native") ? "native" : "erc20",
          phase: "unavailable" as const,
        });
  });
  const observed = assets.filter(({ phase }) => phase === "observed").length;
  if (observed === 0) return undefined;
  const nativeEntry = decoded.get(`${portfolio.chain.id}/native`);
  return Object.freeze({
    chains: Object.freeze([
      Object.freeze({
        chainId: portfolio.chain.id,
        assets: Object.freeze(assets),
        ...(nativeEntry ? { nativeEntry } : {}),
        completedBatches: observed,
        failedBatches: requested.length - observed,
      }),
    ]),
    coverage: observed === requested.length ? "complete" : "partial",
    refreshedAtMs: Math.max(...rows.map(({ retrieved_at }) => retrieved_at)),
  });
}

function decodePriceObservation(
  row: PriceObservationRow,
): AssetPortfolioPriceEntry {
  if (
    row.chain_id.length === 0 ||
    row.asset_id.length === 0 ||
    (row.kind !== "native" && row.kind !== "erc20") ||
    !Number.isSafeInteger(row.retrieved_at) ||
    row.retrieved_at < 0
  ) {
    throw new Error("Cached asset price observation is corrupt");
  }
  const base = { assetId: row.asset_id, kind: row.kind } as const;
  if (row.entry_phase === "priced") {
    const current =
      row.current_usd_micros !== null && DECIMAL.test(row.current_usd_micros)
        ? BigInt(row.current_usd_micros)
        : null;
    const previous =
      row.previous_usd_micros === null
        ? null
        : DECIMAL.test(row.previous_usd_micros)
          ? BigInt(row.previous_usd_micros)
          : undefined;
    if (
      current === null ||
      current <= 0n ||
      current > MAX_USD_MICRODOLLARS ||
      previous === undefined ||
      (previous !== null &&
        (previous <= 0n || previous > MAX_USD_MICRODOLLARS)) ||
      row.unavailable_reason !== null
    ) {
      throw new Error("Cached asset price observation is corrupt");
    }
    return Object.freeze({
      ...base,
      phase: "priced",
      currentUsdMicrodollars: current,
      previousUsdMicrodollars: previous,
    });
  }
  if (
    row.entry_phase === "missing" &&
    row.current_usd_micros === null &&
    row.previous_usd_micros === null &&
    row.unavailable_reason === null
  ) {
    return Object.freeze({ ...base, phase: "missing" });
  }
  if (
    row.entry_phase === "unavailable" &&
    (row.unavailable_reason === "testnet" ||
      row.unavailable_reason === "unsupported-chain") &&
    row.current_usd_micros === null &&
    row.previous_usd_micros === null
  ) {
    return Object.freeze({
      ...base,
      phase: "unavailable",
      reason: row.unavailable_reason as AssetPortfolioPriceUnavailableReason,
    });
  }
  throw new Error("Cached asset price observation is corrupt");
}
