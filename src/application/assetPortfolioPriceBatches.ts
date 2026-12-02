import type { SQLiteDatabase } from "expo-sqlite";

import {
  ASSET_PORTFOLIO_PRICE_MAX_TOKENS,
  canRetainPortfolioPrice,
  readAssetPortfolioPrices,
  retainedAssetPoolQuote,
  type AssetPortfolioPriceReadOptions,
} from "../adapters/defiLlama/assetPortfolioPrice";
import {
  readStoredAssetPriceObservations,
  reserveAssetPriceObservationTime,
  saveAssetPriceObservations,
} from "../adapters/sqlite/assetPriceObservations";
import type { Erc20AssetDefinition } from "../domain/asset";
import {
  comparePriceObservations,
  comparePriceObservationTimes,
  MAX_PRICE_OBSERVATION_TIME_MS,
  revalidateAssetPortfolioPriceObservation,
  settledPriceObservationTime,
  type AssetPortfolioPriceEntry,
  type AssetPortfolioPriceObservation,
  type PriceObservationTime,
} from "../domain/assetPortfolioPrice";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import { assetPortfolioTokenDefinition } from "./assetPortfolio";
import type {
  AnchoredNativeBalanceSnapshot,
  AssetBalanceState,
  AssetPortfolioToken,
} from "./assetPortfolio";

const ASSET_PRICE_BATCH_SIZE = ASSET_PORTFOLIO_PRICE_MAX_TOKENS;
const ASSET_PRICE_BATCH_CONCURRENCY = 2;
export const ASSET_PRICE_BATCH_DEADLINE_MS = 30_000;
const ASSET_PRICE_BATCH_MAX_CHAINS = 32;
const ASSET_PRICE_BATCH_MAX_TOKENS = 1_000;

const ABORTED_GETTER = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)?.get;
const ADD_EVENT_LISTENER = AbortSignal.prototype.addEventListener;
const REMOVE_EVENT_LISTENER = AbortSignal.prototype.removeEventListener;

export interface PriceableAssetPortfolio {
  readonly chain: EvmChainConfig;
  readonly nativeBalance: AssetBalanceState<AnchoredNativeBalanceSnapshot>;
  readonly tokens: readonly AssetPortfolioToken[];
}

export type ObservedAssetPrice = PriceObservationTime &
  Readonly<{
    assetId: string;
    kind: "native" | "erc20";
    phase: "observed";
    entry: Exclude<AssetPortfolioPriceEntry, { phase: "unobserved" }>;
  }>;

export type AssetPriceEvidence =
  | ObservedAssetPrice
  | Readonly<{
      assetId: string;
      kind: "native" | "erc20";
      phase: "pending" | "unavailable";
    }>;

export interface BatchedAssetPortfolioPriceChain {
  readonly chainId: Eip155ChainId;
  readonly assets: readonly AssetPriceEvidence[];
  /** Fixed native quote returned by any successful token batch; not coverage. */
  readonly nativeQuote?: ObservedAssetPrice;
  readonly completedBatches: number;
  readonly failedBatches: number;
}

export interface BatchedAssetPortfolioPriceSnapshot {
  readonly chains: readonly BatchedAssetPortfolioPriceChain[];
  readonly coverage: "loading" | "complete" | "partial" | "unavailable";
  readonly refreshedAtMs: number;
  readonly fallbackPending?: true;
}

export function assetPortfolioPriceRefreshDelay(
  snapshot?: BatchedAssetPortfolioPriceSnapshot,
): number {
  return (snapshot?.fallbackPending ? 1 : 5) * 60_000;
}

/** Keeps expired pool prices out of the previous presentation at refresh start. */
export function retainEligiblePriceChains(
  chains: readonly BatchedAssetPortfolioPriceChain[],
  deferPoolPrices = false,
): readonly BatchedAssetPortfolioPriceChain[] {
  let changed: BatchedAssetPortfolioPriceChain[] | undefined;
  for (let chainIndex = 0; chainIndex < chains.length; chainIndex++) {
    const chain = chains[chainIndex]!;
    let assets: AssetPriceEvidence[] | undefined;
    for (let assetIndex = 0; assetIndex < chain.assets.length; assetIndex++) {
      const asset = chain.assets[assetIndex]!;
      if (
        asset.phase !== "observed" ||
        asset.entry.phase !== "priced" ||
        asset.entry.source !== "geckoterminal"
      ) {
        continue;
      }
      const eligible = canRetainPortfolioPrice(chain.chainId, asset.entry);
      if (eligible && !deferPoolPrices) continue;
      assets ??= [...chain.assets];
      assets[assetIndex] = {
        assetId: asset.assetId,
        kind: asset.kind,
        phase: eligible ? "pending" : "unavailable",
      };
    }
    if (assets) {
      changed ??= [...chains];
      changed[chainIndex] = { ...chain, assets };
    }
  }
  return changed ?? chains;
}

/** Combines disk and in-memory quotes for the same selected-network request. */
export function mergeCachedAssetPortfolioPriceSnapshot(
  cached: BatchedAssetPortfolioPriceSnapshot,
  retained: BatchedAssetPortfolioPriceSnapshot | undefined,
): BatchedAssetPortfolioPriceSnapshot {
  const disk = cached.chains[0];
  const memory = retained?.chains[0];
  if (!retained || !disk || !memory || disk.chainId !== memory.chainId) {
    return cached;
  }

  const previousAssets = new Map(
    memory.assets.map((asset) => [asset.assetId, asset]),
  );
  let usedCache = false;
  const selectQuote = (
    persisted: ObservedAssetPrice | undefined,
    previous: AssetPriceEvidence | undefined,
  ): ObservedAssetPrice | undefined => {
    if (
      previous?.phase === "observed" &&
      (!persisted || comparePriceObservations(previous, persisted) >= 0) &&
      canRetainPortfolioPrice(disk.chainId, previous.entry)
    ) {
      return previous;
    }
    if (persisted) usedCache = true;
    return persisted;
  };

  const nativeQuote = selectQuote(disk.nativeQuote, memory.nativeQuote);
  let refreshedAtMs = nativeQuote
    ? (settledPriceObservationTime(nativeQuote) ?? nativeQuote.observedAtMs)
    : 0;
  let observed = 0;
  const assets = disk.assets.map((asset) => {
    const quote = selectQuote(
      asset.phase === "observed" ? asset : undefined,
      previousAssets.get(asset.assetId),
    );
    if (!quote) return asset;
    observed += 1;
    refreshedAtMs = Math.max(
      refreshedAtMs,
      settledPriceObservationTime(quote) ?? quote.observedAtMs,
    );
    return quote;
  });
  if (!usedCache) return retained;

  return Object.freeze({
    chains: Object.freeze([
      Object.freeze({
        chainId: disk.chainId,
        assets: Object.freeze(assets),
        ...(nativeQuote ? { nativeQuote } : {}),
        completedBatches: observed,
        failedBatches: assets.length - observed,
      }),
    ]),
    coverage: observed === assets.length ? "complete" : "partial",
    refreshedAtMs,
  });
}

/** Retain eligible prices for unresolved rows and replace superseded pool quotes. */
export function retainUnresolvedPriceQuotes(
  chains: readonly BatchedAssetPortfolioPriceChain[],
  previous: readonly BatchedAssetPortfolioPriceChain[] | undefined,
): readonly BatchedAssetPortfolioPriceChain[] {
  return mergePriceFallbacks(chains, previous).chains;
}

function mergePriceFallbacks(
  chains: readonly BatchedAssetPortfolioPriceChain[],
  previous: readonly BatchedAssetPortfolioPriceChain[] | undefined,
  cached?: ReadonlyMap<string, ObservedAssetPrice>,
) {
  if (!previous && !cached) return { chains, retainedPrices: false };
  const earlierChains = new Map(
    previous?.map((chain) => [chain.chainId, chain]),
  );
  let retained = false;
  let retainedPrices = false;
  const merged = chains.map((chain) => {
    const earlier = earlierChains.get(chain.chainId);
    if (!earlier && !cached) return chain;
    const earlierAssets = new Map(
      earlier?.assets.map((asset) => [asset.assetId, asset]),
    );
    const fallback = (
      assetId: string,
      prior: AssetPriceEvidence | undefined,
      pool?: ObservedAssetPrice,
    ) => {
      const stored = cached?.get(assetId);
      const quote =
        prior?.phase === "observed" &&
        (cached || pool || prior.entry.phase === "priced") &&
        (!stored || comparePriceObservations(prior, stored) >= 0) &&
        canRetainPortfolioPrice(chain.chainId, prior.entry)
          ? prior
          : stored;
      if (!quote || (pool && comparePriceObservationTimes(quote, pool) <= 0))
        return undefined;
      return quote;
    };
    const assets = chain.assets.map((asset) => {
      const observed = asset.phase === "observed" ? asset : undefined;
      if (
        observed &&
        (observed.entry.phase !== "priced" ||
          observed.entry.source !== "geckoterminal")
      )
        return asset;
      const quote = fallback(
        asset.assetId,
        earlierAssets.get(asset.assetId),
        observed,
      );
      if (!quote) return asset;
      retained = true;
      if (quote.entry.phase === "priced") retainedPrices = true;
      return quote;
    });
    const nativeQuote =
      chain.nativeQuote ??
      fallback(`${chain.chainId}/native`, earlier?.nativeQuote);
    retained ||= nativeQuote !== chain.nativeQuote;
    return { ...chain, assets, ...(nativeQuote ? { nativeQuote } : {}) };
  });
  return { chains: retained ? merged : chains, retainedPrices };
}

/** A completed refresh can have saved newer observations while providers were offline. */
export async function reconcileRetainedPriceQuotes(
  database: SQLiteDatabase,
  chains: readonly BatchedAssetPortfolioPriceChain[],
  previous: readonly BatchedAssetPortfolioPriceChain[] | undefined,
) {
  const requested = new Map<string, Eip155ChainId>();
  for (const { chainId, assets, nativeQuote } of chains) {
    if (!nativeQuote && assets.length > 0)
      requested.set(`${chainId}/native`, chainId);
    for (const asset of assets) {
      if (
        asset.phase !== "observed" ||
        (asset.entry.phase === "priced" &&
          asset.entry.source === "geckoterminal")
      ) {
        requested.set(asset.assetId, chainId);
      }
    }
  }
  if (requested.size === 0) return { chains, retainedPrices: false };
  const cached = await readStoredAssetPriceObservations(
    database,
    requested,
  ).catch(() => new Map<string, ObservedAssetPrice>());
  return mergePriceFallbacks(
    retainEligiblePriceChains(chains),
    previous,
    cached,
  );
}

export type BatchedAssetPortfolioPricesErrorCode =
  "cancelled" | "invalid-clock" | "invalid-request";

export class BatchedAssetPortfolioPricesError extends Error {
  constructor(readonly code: BatchedAssetPortfolioPricesErrorCode) {
    super("Asset portfolio prices are unavailable");
    this.name = "BatchedAssetPortfolioPricesError";
  }
}

export interface BatchedAssetPortfolioPriceReadOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  readonly onProgress?: (snapshot: BatchedAssetPortfolioPriceSnapshot) => void;
}

export type AssetPortfolioPriceBatchReader = (
  chain: EvmChainConfig,
  tokens: readonly Erc20AssetDefinition[],
  options: Readonly<{
    signal: AbortSignal;
    nowMs: () => number;
    deferHistory: NonNullable<AssetPortfolioPriceReadOptions["deferHistory"]>;
  }>,
  observationTime: PriceObservationTime,
) => Promise<AssetPortfolioPriceObservation>;

interface CanonicalChain {
  readonly chain: EvmChainConfig;
  readonly nativeRequested: boolean;
  readonly tokens: readonly Erc20AssetDefinition[];
  readonly requestedAssets: readonly Readonly<{
    assetId: string;
    kind: "native" | "erc20";
  }>[];
}

interface BatchJob {
  readonly chainIndex: number;
  readonly ordinal: number;
  readonly tokens: readonly Erc20AssetDefinition[];
}

interface MutableChainResult {
  readonly canonical: CanonicalChain;
  readonly tokenEvidence: Map<string, ObservedAssetPrice>;
  readonly terminalAssetIds: Set<string>;
  readonly pendingCurrentBatches: Set<number>;
  completedBatches: number;
  failedBatches: number;
  totalBatches: number;
  native?: { readonly ordinal: number; readonly quote: ObservedAssetPrice };
}

function fail(code: BatchedAssetPortfolioPricesErrorCode): never {
  throw new BatchedAssetPortfolioPricesError(code);
}

function readTime(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    return fail("invalid-clock");
  }
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_PRICE_OBSERVATION_TIME_MS
  ) {
    fail("invalid-clock");
  }
  return value;
}

function assertCallerActive(signal: AbortSignal | undefined): void {
  if (!signal) return;
  try {
    if (!ABORTED_GETTER || ABORTED_GETTER.call(signal) === true) {
      fail("cancelled");
    }
  } catch (error) {
    if (error instanceof BatchedAssetPortfolioPricesError) throw error;
    fail("invalid-request");
  }
}

function bindCallerAbort(
  signal: AbortSignal | undefined,
  listener: EventListener,
): void {
  if (!signal) return;
  try {
    ADD_EVENT_LISTENER.call(signal, "abort", listener, { once: true });
  } catch {
    fail("invalid-request");
  }
}

function unbindCallerAbort(
  signal: AbortSignal | undefined,
  listener: EventListener,
): void {
  if (!signal) return;
  try {
    REMOVE_EVENT_LISTENER.call(signal, "abort", listener);
  } catch {
    // Cleanup never changes already validated public price evidence.
  }
}

function canonicalize(
  portfolios: readonly PriceableAssetPortfolio[],
): readonly CanonicalChain[] {
  if (portfolios.length > ASSET_PRICE_BATCH_MAX_CHAINS) {
    fail("invalid-request");
  }
  const chainIds = new Set<string>();
  const assetIds = new Set<string>();
  let tokenCount = 0;
  const result = portfolios.map((portfolio) => {
    if (chainIds.has(portfolio.chain.id)) fail("invalid-request");
    chainIds.add(portfolio.chain.id);
    tokenCount += portfolio.tokens.length;
    if (tokenCount > ASSET_PRICE_BATCH_MAX_TOKENS) fail("invalid-request");
    const tokens: Erc20AssetDefinition[] = [];
    for (const candidate of portfolio.tokens) {
      const token = assetPortfolioTokenDefinition(candidate);
      if (token.chainId !== portfolio.chain.id || assetIds.has(token.assetId)) {
        fail("invalid-request");
      }
      assetIds.add(token.assetId);
      const { balance } = candidate;
      if (balance.phase === "ready" && balance.snapshot.baseUnits > 0n) {
        tokens.push(token);
      }
    }
    tokens.sort((left, right) => left.assetId.localeCompare(right.assetId));
    const nativeRequested = portfolio.nativeBalance.phase === "ready";
    const requestedAssets = Object.freeze([
      ...(nativeRequested
        ? [
            Object.freeze({
              assetId: `${portfolio.chain.id}/native`,
              kind: "native" as const,
            }),
          ]
        : []),
      ...tokens.map((token) =>
        Object.freeze({ assetId: token.assetId, kind: "erc20" as const }),
      ),
    ]);
    return Object.freeze({
      chain: portfolio.chain,
      nativeRequested,
      tokens: Object.freeze(tokens),
      requestedAssets,
    });
  });
  return Object.freeze(
    result.sort((left, right) => left.chain.id.localeCompare(right.chain.id)),
  );
}

function chunks(tokens: readonly Erc20AssetDefinition[]) {
  const result: Erc20AssetDefinition[][] = [];
  for (let index = 0; index < tokens.length; index += ASSET_PRICE_BATCH_SIZE) {
    result.push(tokens.slice(index, index + ASSET_PRICE_BATCH_SIZE));
  }
  return result;
}

function createJobs(chains: readonly CanonicalChain[]): readonly BatchJob[] {
  const chunksByChain = chains.map((chain) => {
    const tokenChunks = chunks(chain.tokens);
    if (tokenChunks.length === 0 && chain.nativeRequested) tokenChunks.push([]);
    return tokenChunks;
  });
  const maximum = Math.max(0, ...chunksByChain.map((value) => value.length));
  const jobs: BatchJob[] = [];
  for (let ordinal = 0; ordinal < maximum; ordinal += 1) {
    for (let chainIndex = 0; chainIndex < chains.length; chainIndex += 1) {
      const tokens = chunksByChain[chainIndex]?.[ordinal];
      if (tokens) {
        jobs.push(
          Object.freeze({
            chainIndex,
            ordinal,
            tokens: Object.freeze(tokens),
          }),
        );
      }
    }
  }
  return Object.freeze(jobs);
}

function validateObservation(
  candidate: unknown,
  chain: CanonicalChain,
  job: BatchJob,
  sampledAtMs: number,
): AssetPortfolioPriceObservation {
  const observation = revalidateAssetPortfolioPriceObservation(candidate);
  const expectedIds = [
    `${chain.chain.id}/native`,
    ...job.tokens.map((token) => token.assetId),
  ];
  if (
    observation.chainId !== chain.chain.id ||
    observation.entries.length !== expectedIds.length ||
    observation.entries.some(
      (entry, index) => entry.assetId !== expectedIds[index],
    ) ||
    (observation.observedAtMs !== null &&
      observation.observedAtMs !== sampledAtMs)
  ) {
    fail("invalid-request");
  }
  return observation;
}

function snapshotFrom(
  results: readonly MutableChainResult[],
  refreshedAtMs: number,
  fallbackPending = false,
): BatchedAssetPortfolioPriceSnapshot {
  let observed = 0;
  let pending = 0;
  let requested = 0;
  const chains = results.map((result) => {
    const firstPending = result.pendingCurrentBatches.values().next().value;
    const native = result.native;
    // Every batch can return the native asset. An earlier batch can still replace this candidate.
    const nativeQuote =
      native && (firstPending === undefined || native.ordinal < firstPending)
        ? native.quote
        : undefined;
    const assets = result.canonical.requestedAssets.map((asset) => {
      requested += 1;
      const evidence =
        asset.kind === "native"
          ? nativeQuote
          : result.tokenEvidence.get(asset.assetId);
      if (
        evidence &&
        canRetainPortfolioPrice(result.canonical.chain.id, evidence.entry)
      ) {
        observed += 1;
        return evidence;
      }
      const terminal =
        asset.kind === "erc20"
          ? result.terminalAssetIds.has(asset.assetId)
          : result.completedBatches + result.failedBatches ===
            result.totalBatches;
      if (!terminal) pending += 1;
      return Object.freeze({
        assetId: asset.assetId,
        kind: asset.kind,
        phase: terminal ? ("unavailable" as const) : ("pending" as const),
      });
    });
    return Object.freeze({
      chainId: result.canonical.chain.id,
      assets: Object.freeze(assets),
      ...(nativeQuote ? { nativeQuote } : {}),
      completedBatches: result.completedBatches,
      failedBatches: result.failedBatches,
    });
  });
  const coverage =
    pending > 0
      ? "loading"
      : requested === 0 || observed === requested
        ? "complete"
        : observed === 0
          ? "unavailable"
          : "partial";
  return Object.freeze({
    chains: Object.freeze(chains),
    coverage,
    refreshedAtMs,
    ...(fallbackPending ? { fallbackPending: true as const } : {}),
  });
}

/**
 * Batches account-free price reads without weakening the strict per-response
 * boundary. Wren sends only proven-nonzero ERC-20 identifiers plus the
 * adapter's fixed native identifier; it never sends account or balance data.
 */
export function createBatchedAssetPortfolioPricesReader(
  readBatch: AssetPortfolioPriceBatchReader,
  deadlineMs = ASSET_PRICE_BATCH_DEADLINE_MS,
) {
  return async function read(
    portfolios: readonly PriceableAssetPortfolio[],
    options: BatchedAssetPortfolioPriceReadOptions = {},
    cacheObservationTime?: PriceObservationTime,
  ): Promise<BatchedAssetPortfolioPriceSnapshot> {
    assertCallerActive(options.signal);
    const sampledAtMs = readTime(options.nowMs ?? Date.now);
    const observationTime = cacheObservationTime ?? {
      observedAtMs: sampledAtMs,
    };
    const chains = canonicalize(portfolios);
    const jobs = createJobs(chains);
    const results: MutableChainResult[] = chains.map((canonical) => ({
      canonical,
      tokenEvidence: new Map(),
      terminalAssetIds: new Set(),
      pendingCurrentBatches: new Set(),
      completedBatches: 0,
      failedBatches: 0,
      totalBatches: 0,
    }));
    // Jobs are added in ordinal order within each chain.
    for (const job of jobs) {
      const result = results[job.chainIndex]!;
      result.totalBatches += 1;
      result.pendingCurrentBatches.add(job.ordinal);
    }
    if (jobs.length === 0) return snapshotFrom(results, sampledAtMs);

    const deadline = new AbortController();
    const onCallerAbort = () => deadline.abort();
    bindCallerAbort(options.signal, onCallerAbort);
    const timer = setTimeout(() => deadline.abort(), deadlineMs);
    const enrichments: {
      load: () => Promise<void>;
      finish: () => void;
      oldestDueFallbackAttempt: () => number;
    }[] = [];
    const runWorkers = async <Item>(
      queue: readonly Item[],
      work: (item: Item) => Promise<void>,
    ) => {
      let next = 0;
      const worker = async () => {
        while (!deadline.signal.aborted && next < queue.length) {
          await work(queue[next++]!);
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(ASSET_PRICE_BATCH_CONCURRENCY, queue.length) },
          worker,
        ),
      );
      return next;
    };
    const finishJob = (job: BatchJob, hasEvidence: boolean) => {
      const result = results[job.chainIndex]!;
      result.pendingCurrentBatches.delete(job.ordinal);
      if (hasEvidence) result.completedBatches += 1;
      else result.failedBatches += 1;
      for (const token of job.tokens)
        result.terminalAssetIds.add(token.assetId);
    };
    const publish = () => {
      const notify = options.onProgress;
      if (!notify) return;
      const snapshot = snapshotFrom(results, sampledAtMs);
      try {
        notify(snapshot);
      } catch {
        // View callbacks cannot invalidate independently verified price evidence.
      }
    };
    const readCurrent = async (job: BatchJob) => {
      const chain = chains[job.chainIndex];
      const result = results[job.chainIndex];
      if (!chain || !result) return;
      const commit = (
        candidate: AssetPortfolioPriceObservation,
        stage: "current" | "history",
      ) => {
        const observation = validateObservation(
          candidate,
          chain,
          job,
          sampledAtMs,
        );
        const native = observation.entries[0];
        const previous = result.native;
        let hasEvidence = native !== undefined && native.phase !== "unobserved";
        if (
          native &&
          native.phase !== "unobserved" &&
          (!previous || job.ordinal <= previous.ordinal)
        ) {
          const quote = Object.freeze({
            assetId: native.assetId,
            kind: "native" as const,
            phase: "observed" as const,
            entry: native,
            ...observationTime,
          });
          if (
            stage === "current" ||
            (previous?.ordinal === job.ordinal &&
              comparePriceObservations(quote, previous.quote) > 0)
          ) {
            result.native = { ordinal: job.ordinal, quote };
          }
        }
        for (let index = 0; index < job.tokens.length; index += 1) {
          const entry = observation.entries[index + 1];
          if (!entry) continue;
          if (entry.phase === "unobserved") {
            const prior = result.tokenEvidence.get(entry.assetId);
            // Enrichment can withdraw a provisional pool quote as its cache expires.
            if (
              prior?.entry.phase === "priced" &&
              prior.entry.source === "geckoterminal"
            ) {
              result.tokenEvidence.delete(entry.assetId);
            } else if (prior) {
              hasEvidence = true;
            }
            continue;
          }
          hasEvidence = true;
          result.terminalAssetIds.add(entry.assetId);
          const pool =
            entry.phase === "priced" && entry.source === "geckoterminal"
              ? retainedAssetPoolQuote(chain.chain.id, entry.assetId)
              : undefined;
          result.tokenEvidence.set(
            entry.assetId,
            Object.freeze({
              assetId: entry.assetId,
              kind: "erc20",
              phase: "observed",
              entry,
              ...(pool?.observationTime ?? observationTime),
            }),
          );
        }
        return hasEvidence;
      };
      let loadHistory:
        (() => Promise<AssetPortfolioPriceObservation>) | undefined;
      let oldestDueFallbackAttempt = () => Infinity;
      let hasEvidence: boolean;
      try {
        const current = await readBatch(
          chain.chain,
          job.tokens,
          {
            signal: deadline.signal,
            nowMs: () => sampledAtMs,
            deferHistory: (load, oldestDueAttempt) => {
              loadHistory = load;
              if (oldestDueAttempt) oldestDueFallbackAttempt = oldestDueAttempt;
            },
          },
          observationTime,
        );
        if (deadline.signal.aborted) {
          finishJob(job, false);
          return;
        }
        hasEvidence = commit(current, "current");
      } catch {
        finishJob(job, false);
        if (!deadline.signal.aborted) publish();
        return;
      }
      const load = loadHistory;
      const finish = () => {
        finishJob(job, hasEvidence);
        if (!deadline.signal.aborted) publish();
      };
      if (!load) {
        finish();
        return;
      }
      result.pendingCurrentBatches.delete(job.ordinal);
      publish();
      enrichments.push({
        oldestDueFallbackAttempt,
        finish,
        async load() {
          try {
            const enriched = await load();
            if (!deadline.signal.aborted)
              hasEvidence = commit(enriched, "history");
          } catch {
            // Keep validated current quotes when optional enrichment fails.
          } finally {
            finish();
          }
        },
      });
    };
    try {
      // AbortSignal does not replay an abort that races listener binding.
      assertCallerActive(options.signal);
      const started = await runWorkers(jobs, readCurrent);
      assertCallerActive(options.signal);
      for (const job of jobs.slice(started)) finishJob(job, false);
      const queue = enrichments
        .map((job) => ({ ...job, priority: job.oldestDueFallbackAttempt() }))
        .sort((a, b) =>
          a.priority === b.priority ? 0 : a.priority - b.priority,
        );
      const enriched = await runWorkers(queue, ({ load }) => load());
      for (const { finish } of queue.slice(enriched)) finish();
      assertCallerActive(options.signal);
      const fallbackPending = queue.some(({ oldestDueFallbackAttempt }) =>
        Number.isFinite(oldestDueFallbackAttempt()),
      );
      return snapshotFrom(results, sampledAtMs, fallbackPending);
    } finally {
      clearTimeout(timer);
      unbindCallerAbort(options.signal, onCallerAbort);
      deadline.abort();
    }
  };
}

const readBatchedAssetPortfolioPrices = createBatchedAssetPortfolioPricesReader(
  readAssetPortfolioPrices,
);

function settlePriceObservationTimes(
  snapshot: BatchedAssetPortfolioPriceSnapshot,
): BatchedAssetPortfolioPriceSnapshot {
  const update = (asset: ObservedAssetPrice) => {
    const { readSettledObservationTime, ...observation } = asset;
    const observedAtMs = readSettledObservationTime?.();
    return observedAtMs === undefined
      ? asset
      : Object.freeze({ ...observation, observedAtMs });
  };
  return Object.freeze({
    ...snapshot,
    chains: Object.freeze(
      snapshot.chains.map((chain) =>
        Object.freeze({
          ...chain,
          assets: Object.freeze(
            chain.assets.map((asset) =>
              asset.phase === "observed" ? update(asset) : asset,
            ),
          ),
          ...(chain.nativeQuote
            ? { nativeQuote: update(chain.nativeQuote) }
            : {}),
        }),
      ),
    ),
  });
}

/** Both wallet scopes persist settled observations through the same cache. */
export async function refreshBatchedAssetPortfolioPrices(
  database: SQLiteDatabase,
  portfolios: readonly PriceableAssetPortfolio[],
  options: BatchedAssetPortfolioPriceReadOptions & {
    readonly canPersist?: () => boolean;
  } = {},
): Promise<BatchedAssetPortfolioPriceSnapshot> {
  assertCallerActive(options.signal);
  const reservation = await reserveAssetPriceObservationTime(database);
  const { observedAtMs, readSettledObservationTime } = reservation;
  const observationTime = readSettledObservationTime
    ? { observedAtMs, readSettledObservationTime }
    : { observedAtMs };
  let progress: BatchedAssetPortfolioPriceSnapshot | undefined;
  let completed: BatchedAssetPortfolioPriceSnapshot | undefined;
  try {
    completed = await readBatchedAssetPortfolioPrices(
      portfolios,
      {
        ...options,
        onProgress: (snapshot) => {
          progress = snapshot;
          options.onProgress?.(snapshot);
        },
      },
      observationTime,
    );
  } finally {
    const snapshot = completed ?? progress;
    if (snapshot) {
      try {
        const observedAtMs = reservation.resolve
          ? await reservation.resolve()
          : reservation.observedAtMs;
        if (
          completed &&
          readSettledObservationTime &&
          observedAtMs !== undefined
        ) {
          completed = settlePriceObservationTimes(completed);
        }
        // Verified prices and misses survive cancellation while history is pending.
        const persistFull =
          completed &&
          !options.signal?.aborted &&
          (options.canPersist?.() ?? true);
        await saveAssetPriceObservations(
          database,
          snapshot,
          persistFull ? "all" : "quotes-and-misses",
          {
            localTime: reservation.localTime,
            defer: observedAtMs === undefined,
          },
        );
      } catch {
        // A cache write failure does not invalidate the live observations.
      }
    }
  }
  return completed;
}

/** Keys public quotes by network and requested assets, independent of the account. */
export function describeAssetPortfolioPriceRequest(
  portfolios: readonly PriceableAssetPortfolio[],
) {
  const requestedAssetIds: string[] = [];
  const chains = canonicalize(portfolios).map((chain) => {
    const assetIds = chain.requestedAssets.map((asset) => asset.assetId);
    requestedAssetIds.push(...assetIds);
    return [chain.chain.id, chain.chain.source, chain.chain.testnet, assetIds];
  });
  return Object.freeze({
    identity: JSON.stringify(chains),
    requestedAssetIds: Object.freeze(requestedAssetIds),
  });
}

export function batchedAssetPortfolioPendingAssetIds(
  snapshot: BatchedAssetPortfolioPriceSnapshot,
): readonly string[] {
  return Object.freeze(
    snapshot.chains.flatMap((chain) =>
      chain.assets.flatMap((asset) =>
        asset.phase === "pending" ? [asset.assetId] : [],
      ),
    ),
  );
}
