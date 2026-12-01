import type { SQLiteDatabase } from "expo-sqlite";

import type {
  AssetPriceEvidence,
  BatchedAssetPortfolioPriceSnapshot,
  ObservedAssetPrice,
} from "../../application/assetPortfolioPriceBatches";
import {
  assetPortfolioPriceKind,
  MAX_PRICE_OBSERVATION_TIME_MS,
  type PriceObservationTime,
} from "../../domain/assetPortfolioPrice";
import type { Eip155ChainId } from "../../domain/chain";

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
const MAX_PRICE_OBSERVATIONS = 5_000;

interface PendingPriceObservation {
  readonly chainId: Eip155ChainId;
  readonly entry: ObservedAssetPrice["entry"];
  readonly localTime: number;
  writing?: Promise<void>;
}

interface PriceObservationClock {
  latest: number;
  offset?: number;
  firstProvisional?: number;
  seed: Promise<void> | undefined;
  readonly pending: Map<string, PendingPriceObservation>;
}

const priceObservationClocks = new WeakMap<
  SQLiteDatabase,
  PriceObservationClock
>();

function isCachedPriceTime(timestamp: number): boolean {
  return (
    Number.isSafeInteger(timestamp) &&
    timestamp >= 0 &&
    timestamp <= MAX_PRICE_OBSERVATION_TIME_MS
  );
}

function seedPriceObservationClock(
  database: SQLiteDatabase,
  clock: PriceObservationClock,
): Promise<void> {
  const readLatest = async () =>
    database.getFirstAsync<{ readonly latest: number | null }>(
      `SELECT MAX(retrieved_at) AS latest FROM asset_price_observations
       WHERE retrieved_at <= ${MAX_PRICE_OBSERVATION_TIME_MS}`,
    );
  return (clock.seed ??= readLatest()
    .catch(readLatest)
    .then((row) => {
      const latest = row?.latest ?? 0;
      if (!isCachedPriceTime(latest))
        throw new Error("Invalid price cache time");
      if (clock.firstProvisional === undefined) {
        const localBase = Math.max(0, Math.min(latest, Date.now()));
        clock.latest = Math.max(clock.latest, localBase);
        clock.offset = latest - localBase;
      } else {
        // Shift every pending request by the same amount, even if they finish out of order.
        clock.offset = Math.max(0, latest + 1 - clock.firstProvisional);
      }
    })
    .catch(() => {
      clock.seed = undefined;
    }));
}

/** Both scopes share the runtime-owned database handle. Reserve before fetching so late writes keep their original order. */
export async function reserveAssetPriceObservationTime(
  database: SQLiteDatabase,
): Promise<
  PriceObservationTime & {
    readonly localTime: number;
    readonly resolve?: () => Promise<number | undefined>;
  }
> {
  const clock = priceObservationClocks.get(database) ?? {
    latest: 0,
    seed: undefined,
    pending: new Map<string, PendingPriceObservation>(),
  };
  priceObservationClocks.set(database, clock);
  await seedPriceObservationClock(database, clock);

  const localTime = Math.max(
    Date.now() - (clock.offset ?? 0),
    clock.latest + 1,
  );
  clock.latest = localTime;
  const readSettledObservationTime = () => {
    if (clock.offset === undefined) return undefined;
    const time = localTime + clock.offset;
    return isCachedPriceTime(time) ? time : undefined;
  };
  const observedAtMs = readSettledObservationTime();
  if (observedAtMs !== undefined) return { localTime, observedAtMs };
  if (clock.offset === undefined) clock.firstProvisional ??= localTime;
  return {
    localTime,
    observedAtMs: localTime,
    readSettledObservationTime,
    async resolve() {
      await seedPriceObservationClock(database, clock);
      return readSettledObservationTime();
    },
  };
}

export async function saveAssetPriceObservations(
  database: SQLiteDatabase,
  snapshot: BatchedAssetPortfolioPriceSnapshot,
  mode: "all" | "quotes-and-misses",
  { localTime, defer }: Readonly<{ localTime: number; defer: boolean }>,
): Promise<void> {
  const clock = priceObservationClocks.get(database);
  if (!clock) throw new Error("Missing price observation reservation");
  const { pending } = clock;
  for (const { chainId, assets, nativeQuote } of snapshot.chains) {
    const candidates =
      nativeQuote &&
      !assets.some(
        (asset) =>
          asset.phase === "observed" && asset.assetId === nativeQuote.assetId,
      )
        ? [nativeQuote, ...assets]
        : assets;
    for (const evidence of candidates) {
      if (evidence.phase !== "observed") continue;
      const entry = evidence.entry;
      if (mode === "quotes-and-misses" && entry.phase === "unavailable") {
        continue;
      }
      // The retained format predates per-entry provenance. Pool quotes use
      // the provider's short-lived memory cache.
      if (entry.phase === "priced" && entry.source === "geckoterminal")
        continue;
      const previous = pending.get(entry.assetId);
      if (!previous || previous.localTime < localTime) {
        pending.set(entry.assetId, { chainId, entry, localTime });
      }
    }
  }

  const excess = pending.size - MAX_PRICE_OBSERVATIONS;
  if (excess > 0) {
    const oldest = [...pending.values()].sort(
      (left, right) => left.localTime - right.localTime,
    );
    for (const { entry } of oldest.slice(0, excess)) {
      pending.delete(entry.assetId);
    }
  }
  if (defer) return;

  const requested = new Set<string>();
  for (const { chainId, assets } of snapshot.chains) {
    requested.add(`${chainId}/native`);
    for (const { assetId } of assets) requested.add(assetId);
  }
  try {
    await flushPendingPriceObservations(database, requested, "requested");
  } finally {
    // Reconciliation can proceed while unrelated cache writes retry.
    void flushPendingPriceObservations(
      database,
      requested,
      "unrequested",
    ).catch(() => undefined);
  }
}

function hasRequestedPriceWrites(
  clock: PriceObservationClock,
  requested: ReadonlySet<string>,
): boolean {
  for (const assetId of requested) {
    if (clock.pending.has(assetId)) return true;
  }
  return false;
}

async function flushPendingPriceObservations(
  database: SQLiteDatabase,
  requested: ReadonlySet<string>,
  scope: "requested" | "unrequested",
): Promise<void> {
  const clock = priceObservationClocks.get(database);
  if (!clock || clock.pending.size === 0) return;
  const requestedOnly = scope === "requested";
  if (requestedOnly && !hasRequestedPriceWrites(clock, requested)) return;
  await seedPriceObservationClock(database, clock);
  const offset = clock.offset;
  if (offset === undefined) return;

  const pending: PendingPriceObservation[] = [];
  const writes = new Set<Promise<void>>();
  for (const [assetId, item] of clock.pending) {
    if (requested.has(assetId) !== requestedOnly) continue;
    if (item.writing) {
      if (requestedOnly) writes.add(item.writing);
    } else {
      pending.push(item);
    }
  }

  if (pending.length > 0) {
    const write = writePriceObservations(database, pending, offset)
      .then(() => {
        for (const item of pending) {
          const { assetId } = item.entry;
          // A newer observation can write without waiting for an older one.
          if (clock.pending.get(assetId) === item)
            clock.pending.delete(assetId);
        }
      })
      .finally(() => {
        for (const item of pending) delete item.writing;
      });
    for (const item of pending) item.writing = write;
    writes.add(write);
  }
  const results = await Promise.allSettled(writes);
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

async function writePriceObservations(
  database: SQLiteDatabase,
  observations: readonly PendingPriceObservation[],
  offset: number,
): Promise<void> {
  const validObservations = observations.filter(({ localTime }) =>
    isCachedPriceTime(localTime + offset),
  );
  if (validObservations.length === 0) return;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await transaction.execAsync("PRAGMA busy_timeout = 1500");
    for (const { chainId, entry, localTime } of validObservations) {
      // A queued observation can outlive its custom network.
      await transaction.runAsync(
        `INSERT INTO asset_price_observations (
             chain_id, asset_id, kind, entry_phase, current_usd_micros,
             previous_usd_micros, unavailable_reason, retrieved_at
           )
           SELECT $chainId, $assetId, $kind, $phase, $current,
                  $previous, $reason, $retrievedAt
           WHERE EXISTS (SELECT 1 FROM chains WHERE id = $chainId)
           ON CONFLICT(chain_id, asset_id) DO UPDATE SET
             kind = excluded.kind,
             entry_phase = excluded.entry_phase,
             current_usd_micros = excluded.current_usd_micros,
             previous_usd_micros = excluded.previous_usd_micros,
             unavailable_reason = excluded.unavailable_reason,
             retrieved_at = excluded.retrieved_at
           WHERE excluded.retrieved_at > asset_price_observations.retrieved_at
              OR asset_price_observations.retrieved_at > ${MAX_PRICE_OBSERVATION_TIME_MS}`,
        {
          $chainId: chainId,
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
          $retrievedAt: localTime + offset,
        },
      );
    }
    await transaction.runAsync(
      `DELETE FROM asset_price_observations
       WHERE rowid IN (
         SELECT rowid FROM asset_price_observations
         ORDER BY (retrieved_at <= ${MAX_PRICE_OBSERVATION_TIME_MS}) DESC,
                  retrieved_at DESC, chain_id ASC, asset_id ASC
         LIMIT -1 OFFSET ${MAX_PRICE_OBSERVATIONS}
       )`,
    );
  });
}

export async function readCachedAssetPortfolioPrices(
  database: SQLiteDatabase,
  chainId: Eip155ChainId,
  requested: readonly string[],
  onCommitted?: (
    snapshot: BatchedAssetPortfolioPriceSnapshot | undefined,
  ) => void,
): Promise<BatchedAssetPortfolioPriceSnapshot | undefined> {
  if (requested.length === 0) return undefined;
  const assetIds = new Set([...requested, `${chainId}/native`]);
  const clock = priceObservationClocks.get(database);
  const recovery = flushPendingPriceObservations(
    database,
    assetIds,
    "requested",
  ).catch(() => undefined);
  if (onCommitted && clock && hasRequestedPriceWrites(clock, assetIds)) {
    await readCommittedAssetPortfolioPriceSnapshot(
      database,
      chainId,
      requested,
      assetIds,
    ).then(onCommitted, () => undefined);
  }
  await recovery;
  return readCommittedAssetPortfolioPriceSnapshot(
    database,
    chainId,
    requested,
    assetIds,
  );
}

async function readCommittedAssetPortfolioPriceSnapshot(
  database: SQLiteDatabase,
  chainId: Eip155ChainId,
  requested: readonly string[],
  assetIds: ReadonlySet<string>,
): Promise<BatchedAssetPortfolioPriceSnapshot | undefined> {
  const nativeId = `${chainId}/native`;
  const decoded = await readStoredAssetPriceObservations(
    database,
    new Map(Array.from(assetIds, (assetId) => [assetId, chainId])),
  );
  let refreshedAtMs = 0;
  for (const { observedAtMs } of decoded.values()) {
    refreshedAtMs = Math.max(refreshedAtMs, observedAtMs);
  }
  const assets = requested.map(
    (assetId): AssetPriceEvidence =>
      decoded.get(assetId) ??
      Object.freeze({
        assetId,
        kind: assetId === nativeId ? "native" : "erc20",
        phase: "unavailable",
      }),
  );
  const observed = assets.filter(({ phase }) => phase === "observed").length;
  if (observed === 0) return undefined;
  const nativeQuote = decoded.get(nativeId);
  return Object.freeze({
    chains: Object.freeze([
      Object.freeze({
        chainId,
        assets: Object.freeze(assets),
        ...(nativeQuote ? { nativeQuote } : {}),
        completedBatches: observed,
        failedBatches: requested.length - observed,
      }),
    ]),
    coverage: observed === requested.length ? "complete" : "partial",
    refreshedAtMs,
  });
}

/** Reads committed observations independently of pending writes. */
export async function readStoredAssetPriceObservations(
  database: SQLiteDatabase,
  requested: ReadonlyMap<string, Eip155ChainId>,
): Promise<ReadonlyMap<string, ObservedAssetPrice>> {
  const decoded = new Map<string, ObservedAssetPrice>();
  if (requested.size === 0) return decoded;
  const chainIds = [...new Set(requested.values())];
  const assetIds = [...requested.keys()];
  const rows = await database.getAllAsync<PriceObservationRow>(
    `SELECT chain_id, asset_id, kind, entry_phase, current_usd_micros,
            previous_usd_micros, unavailable_reason, retrieved_at
     FROM asset_price_observations
     WHERE chain_id IN (${chainIds.map(() => "?").join(", ")})
       AND asset_id IN (${assetIds.map(() => "?").join(", ")})
       AND retrieved_at <= ${MAX_PRICE_OBSERVATION_TIME_MS}`,
    [...chainIds, ...assetIds],
  );
  for (const row of rows) {
    const chainId = requested.get(row.asset_id);
    if (!chainId) continue;
    const entry = decodePriceObservation(row, chainId);
    if (!entry) continue;
    decoded.set(
      entry.assetId,
      Object.freeze({
        assetId: entry.assetId,
        kind: entry.kind,
        phase: "observed",
        entry,
        observedAtMs: row.retrieved_at,
      }),
    );
  }
  return decoded;
}

function decodePriceObservation(
  row: PriceObservationRow,
  chainId: Eip155ChainId,
): ObservedAssetPrice["entry"] | undefined {
  const kind = assetPortfolioPriceKind(chainId, row.asset_id);
  if (
    row.chain_id !== chainId ||
    !kind ||
    row.kind !== kind ||
    !isCachedPriceTime(row.retrieved_at)
  ) {
    return undefined;
  }
  const base = { assetId: row.asset_id, kind };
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
      return undefined;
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
      reason: row.unavailable_reason,
    });
  }
  return undefined;
}
