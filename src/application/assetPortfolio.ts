import type { SQLiteDatabase } from "expo-sqlite";

import {
  createRpcRouter,
  computeRpcConfigFingerprint,
} from "../adapters/rpc/router";
import {
  listCustomErc20DefinitionsInTransaction,
  type StoredCustomErc20Definition,
} from "../adapters/sqlite/customErc20Definitions";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import type { Account } from "../domain/account";
import type {
  Erc20AssetDefinition,
  Erc20BalanceSnapshot,
} from "../domain/asset";
import {
  createNativeBalanceSnapshot,
  formatBaseUnits,
  type NativeBalanceSnapshot,
} from "../domain/balance";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import {
  reviewedTokenCatalogForChain,
  type ReviewedTokenCatalogEntry,
} from "../domain/reviewedTokenCatalog";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import { readErc20AssetBalance } from "./erc20AssetBalance";
import { readReviewedTokenCatalogBalances } from "./reviewedTokenMulticallBalance";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

const NATIVE_BALANCE_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getBalance",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const TOKEN_READ_CONCURRENCY = 4;
const TOKEN_REFRESH_BUDGET_MS = 30_000;
export const ASSET_PORTFOLIO_MAX_TOKEN_READS_PER_CHAIN = 32;
/** A viewport may promote only one bounded page of known local asset IDs. */
export const ASSET_PORTFOLIO_MAX_REQUESTED_ASSET_IDS = 32;

export type AssetBalanceState<Snapshot> =
  | Readonly<{ phase: "ready"; snapshot: Snapshot }>
  | Readonly<{ phase: "unavailable" }>;

export interface AnchoredNativeBalanceSnapshot {
  readonly balance: NativeBalanceSnapshot;
  readonly anchor: Readonly<{ number: bigint; hash: `0x${string}` }>;
}

export type AssetPortfolioToken =
  | Readonly<{
      record: StoredCustomErc20Definition;
      catalog?: never;
      balance: AssetBalanceState<Erc20BalanceSnapshot>;
    }>
  | Readonly<{
      record?: never;
      catalog: ReviewedTokenCatalogEntry;
      balance: AssetBalanceState<Erc20BalanceSnapshot>;
    }>;

export function assetPortfolioTokenDefinition(
  token: AssetPortfolioToken,
): Erc20AssetDefinition {
  if (token.catalog) return token.catalog.definition;
  if (token.record) return token.record.observation.definition;
  throw new Error("Invalid portfolio token provenance");
}

export interface AssetPortfolioSnapshot {
  readonly account: Account | null;
  readonly chain: EvmChainConfig;
  readonly nativeBalance: AssetBalanceState<AnchoredNativeBalanceSnapshot>;
  readonly tokens: readonly AssetPortfolioToken[];
  /** Successful observations in this bounded page, including exact zero balances. */
  readonly balanceCoverage: AssetPortfolioBalanceCoverage;
  readonly refreshedAtMs: number;
}

export interface AssetPortfolioBalanceCoverage {
  readonly native: boolean;
  /** Token observations scheduled by this page, whether they succeeded or failed. */
  readonly scheduledAssetIds: readonly string[];
  /** Successful token observations, including exact zero. */
  readonly assetIds: readonly string[];
}

export type AssetPortfolioErrorCode =
  "cancelled" | "authority-changed" | "invalid-clock" | "load-failed";

export class AssetPortfolioError extends Error {
  constructor(readonly code: AssetPortfolioErrorCode) {
    super(`Asset portfolio refresh failed: ${code}`);
    this.name = "AssetPortfolioError";
  }
}

interface BlockAnchor {
  readonly number: bigint;
  readonly numberText: `0x${string}`;
  readonly hash: `0x${string}`;
}

export interface AssetPortfolioAuthority {
  readonly account: Account | null;
  readonly chain: EvmChainConfig;
  readonly records: readonly StoredCustomErc20Definition[];
  readonly catalog: readonly ReviewedTokenCatalogEntry[];
  readonly identity: string;
}

export interface AssetPortfolioReadOptions {
  /** Read-only route scope; never changes the saved signing network. */
  readonly chainId?: Eip155ChainId;
  readonly retainRequestedZeroBalances?: boolean;
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  /**
   * Known asset IDs requested by the focused UI, in stable visual order. This
   * is presentation scheduling only: unknown IDs never create RPC work.
   */
  readonly requestedAssetIds?: readonly string[];
}

function fail(code: AssetPortfolioErrorCode): never {
  throw new AssetPortfolioError(code);
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
}

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Cleanup cannot make already validated public evidence authoritative.
  }
}

function safeCancel(rpc: RpcPort): void {
  try {
    rpc.cancelPending();
  } catch {
    // Cleanup failure is deliberately not exposed to the screen.
  }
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
    value > MAX_DATE_MILLISECONDS
  ) {
    fail("invalid-clock");
  }
  return value;
}

/**
 * Promotes only locally known IDs and then fills the remaining bounded page
 * in normal inventory order. Callers never turn arbitrary IDs into reads.
 */
export function prioritizeAssetIds(
  requestedAssetIds: readonly string[] | undefined,
  normalAssetIds: readonly string[],
  maximum: number,
): readonly string[] {
  if (!Number.isSafeInteger(maximum) || maximum < 0) {
    throw new Error("Invalid asset request capacity");
  }
  const known = new Set(normalAssetIds);
  const selected = new Set<string>();
  const ordered: string[] = [];
  const add = (assetId: string) => {
    if (
      ordered.length >= maximum ||
      !known.has(assetId) ||
      selected.has(assetId)
    ) {
      return;
    }
    selected.add(assetId);
    ordered.push(assetId);
  };
  for (const assetId of (requestedAssetIds ?? []).slice(0, maximum)) {
    if (typeof assetId === "string" && assetId.length <= 256) add(assetId);
  }
  for (const assetId of normalAssetIds) add(assetId);
  return Object.freeze(ordered);
}

function captureRecord(candidate: unknown): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("block");
  }
  const prototype = Object.getPrototypeOf(candidate);
  const keys = Reflect.ownKeys(candidate);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > 128 ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("block");
  }
  const result = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("block");
    }
    result[key as string] = descriptor.value;
  }
  return result;
}

function parseBlockAnchor(candidate: unknown): BlockAnchor {
  const record = captureRecord(candidate);
  if (
    typeof record.number !== "string" ||
    record.number.length > 66 ||
    !QUANTITY.test(record.number) ||
    typeof record.hash !== "string" ||
    record.hash.length !== 66 ||
    !HASH.test(record.hash)
  ) {
    throw new Error("block");
  }
  const number = BigInt(record.number);
  if (number > MAX_UINT256) throw new Error("block");
  return Object.freeze({
    number,
    numberText: record.number as `0x${string}`,
    hash: record.hash as `0x${string}`,
  });
}

function parseChainId(candidate: unknown): bigint {
  if (
    typeof candidate !== "string" ||
    candidate.length > 66 ||
    !QUANTITY.test(candidate)
  ) {
    throw new Error("chain");
  }
  const chainId = BigInt(candidate);
  if (chainId > MAX_UINT256) throw new Error("chain");
  return chainId;
}

/** Reads native balance against one canonical block hash and verifies the anchor. */
export async function readAnchoredNativeBalance(
  rpc: RpcPort,
  accountCandidate: Account,
  chainCandidate: EvmChainConfig,
  options: AssetPortfolioReadOptions = {},
): Promise<AnchoredNativeBalanceSnapshot> {
  let account: Account;
  let chain: EvmChainConfig;
  try {
    account = revalidatePublicReadAccount(accountCandidate);
    chain = revalidatePublicReadChain(chainCandidate);
  } catch {
    return fail("load-failed");
  }
  let session: RpcReadSession | undefined;
  let acquiring = false;
  const abortWork = () => {
    if (session) safeClose(session);
    else if (acquiring) safeCancel(rpc);
  };
  options.signal?.addEventListener("abort", abortWork, { once: true });
  try {
    assertNotCancelled(options.signal);
    if (
      rpc.getChainId() !== chain.id ||
      rpc.getConfigFingerprint() !==
        computeRpcConfigFingerprint({
          chainId: chain.id,
          endpoints: chain.rpcEndpoints,
        })
    ) {
      fail("authority-changed");
    }
    acquiring = true;
    try {
      session = await rpc.openReadSession(NATIVE_BALANCE_METHODS);
    } finally {
      acquiring = false;
    }
    assertNotCancelled(options.signal);
    const anchor = parseBlockAnchor(
      await session.request("eth_getBlockByNumber", ["latest", false]),
    );
    assertNotCancelled(options.signal);
    const quantity = await session.request("eth_getBalance", [
      account.address,
      { blockHash: anchor.hash, requireCanonical: true },
    ]);
    assertNotCancelled(options.signal);
    const reread = parseBlockAnchor(
      await session.request("eth_getBlockByNumber", [anchor.numberText, false]),
    );
    if (reread.number !== anchor.number || reread.hash !== anchor.hash) {
      fail("authority-changed");
    }
    const finalChainId = parseChainId(await session.request("eth_chainId", []));
    assertNotCancelled(options.signal);
    if (
      finalChainId.toString() !== chain.id.slice("eip155:".length) ||
      rpc.getChainId() !== chain.id ||
      rpc.getConfigFingerprint() !==
        computeRpcConfigFingerprint({
          chainId: chain.id,
          endpoints: chain.rpcEndpoints,
        })
    ) {
      fail("authority-changed");
    }
    const balance = createNativeBalanceSnapshot({
      address: account.address,
      chainId: chain.id,
      quantity,
      currencySymbol: chain.nativeCurrency.symbol,
      currencyDecimals: chain.nativeCurrency.decimals,
      block: anchor.numberText,
      retrievedAtMs: readTime(options.nowMs ?? Date.now),
    });
    assertNotCancelled(options.signal);
    return Object.freeze({
      balance,
      anchor: Object.freeze({ number: anchor.number, hash: anchor.hash }),
    });
  } catch (error) {
    assertNotCancelled(options.signal);
    if (error instanceof AssetPortfolioError) throw error;
    return fail("load-failed");
  } finally {
    options.signal?.removeEventListener("abort", abortWork);
    safeClose(session);
  }
}

function accountIdentity(account: Account | null): readonly unknown[] | null {
  if (!account) return null;
  return account.type === "watch"
    ? [account.id, account.type, account.address]
    : [
        account.id,
        account.type,
        account.address,
        account.vaultId,
        account.derivationPath,
      ];
}

export async function readAssetPortfolioAuthority(
  database: SQLiteDatabase,
  chainId?: Eip155ChainId,
): Promise<AssetPortfolioAuthority> {
  let captured:
    | Readonly<{
        registry: Awaited<ReturnType<typeof readEvmChainRegistryInTransaction>>;
        accounts: Awaited<ReturnType<typeof readAccountRegistryInTransaction>>;
        allRecords: readonly StoredCustomErc20Definition[];
      }>
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const [registry, accounts, allRecords] = await Promise.all([
      readEvmChainRegistryInTransaction(transaction),
      readAccountRegistryInTransaction(transaction),
      listCustomErc20DefinitionsInTransaction(transaction),
    ]);
    captured = Object.freeze({ registry, accounts, allRecords });
  });
  if (!captured) throw new Error("Asset portfolio authority is missing");
  const { registry, accounts, allRecords } = captured;
  const candidate = chainId
    ? registry.chains.find((entry) => entry.id === chainId && entry.enabled)
    : registry.selected;
  if (!candidate) throw new Error("Asset network is unavailable");
  const chain = revalidatePublicReadChain(candidate);
  const accountCandidate = accounts.selected;
  const account = accountCandidate
    ? revalidatePublicReadAccount(accountCandidate)
    : null;
  const catalog = reviewedTokenCatalogForChain(chain.id);
  const reviewedAssetIds = new Set(
    catalog.map(({ definition }) => definition.assetId),
  );
  // Keep custom-token management history in storage, but present and execute
  // the stronger bundled identity when a later catalog revision recognizes
  // the same contract. This also keeps Portfolio and Send provenance aligned.
  const records = Object.freeze(
    allRecords.filter(
      (record) =>
        record.observation.definition.chainId === chain.id &&
        !reviewedAssetIds.has(record.observation.definition.assetId),
    ),
  );
  const identity = JSON.stringify({
    account: accountIdentity(account),
    chain: [
      chain.id,
      chain.name,
      chain.nativeCurrency.name,
      chain.nativeCurrency.symbol,
      chain.nativeCurrency.decimals,
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
    ],
    records: records.map((record) => [
      record.observation.definition.assetId,
      record.observation.evidenceFingerprint,
      record.updatedAtMs,
    ]),
    catalog: catalog.map((entry) => [
      entry.definition.assetId,
      entry.catalogRevision,
      entry.catalogSource,
    ]),
  });
  return Object.freeze({ account, chain, records, catalog, identity });
}

const unavailable = Object.freeze({ phase: "unavailable" } as const);

async function readTokenBalances(
  authority: AssetPortfolioAuthority,
  signal: AbortSignal | undefined,
  nowMs: () => number,
  requestedAssetIds: readonly string[] | undefined,
): Promise<
  Readonly<{
    tokens: readonly AssetPortfolioToken[];
    coveredAssetIds: readonly string[];
    scheduledAssetIds: readonly string[];
  }>
> {
  if (!authority.account) {
    return Object.freeze({
      tokens: Object.freeze(
        authority.records.map((record) =>
          Object.freeze({ record, balance: unavailable }),
        ),
      ),
      coveredAssetIds: Object.freeze([]),
      scheduledAssetIds: Object.freeze([]),
    });
  }
  const account = authority.account;
  const results: AssetPortfolioToken[] = authority.records.map((record) =>
    Object.freeze({ record, balance: unavailable }),
  );
  const allAssetIds = Object.freeze([
    ...authority.records.map(
      ({ observation }) => observation.definition.assetId,
    ),
    ...authority.catalog.map(({ definition }) => definition.assetId),
  ]);
  const selectedAssetIds = prioritizeAssetIds(
    requestedAssetIds,
    allAssetIds,
    ASSET_PORTFOLIO_MAX_TOKEN_READS_PER_CHAIN,
  );
  const selectedIds = new Set(selectedAssetIds);
  const coveredIds = new Set<string>();
  const customIndexes = authority.records.flatMap((record, index) =>
    selectedIds.has(record.observation.definition.assetId) ? [index] : [],
  );
  const catalog = authority.catalog.filter(({ definition }) =>
    selectedIds.has(definition.assetId),
  );
  const customReadCount = customIndexes.length;
  const deadline = new AbortController();
  const onCallerAbort = () => deadline.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => deadline.abort(), TOKEN_REFRESH_BUDGET_MS);
  let nextIndex = 0;
  const worker = async () => {
    while (!deadline.signal.aborted && nextIndex < customIndexes.length) {
      assertNotCancelled(signal);
      const index = customIndexes[nextIndex];
      nextIndex += 1;
      if (index === undefined) continue;
      const record = authority.records[index];
      if (!record) continue;
      let balance: AssetBalanceState<Erc20BalanceSnapshot> = unavailable;
      try {
        const rpc = createRpcRouter({
          chainId: authority.chain.id,
          endpoints: authority.chain.rpcEndpoints,
        });
        const snapshot = await readErc20AssetBalance(
          rpc,
          account,
          authority.chain,
          record.observation.definition,
          { signal: deadline.signal, nowMs },
        );
        balance = Object.freeze({ phase: "ready", snapshot });
        coveredIds.add(record.observation.definition.assetId);
      } catch {
        assertNotCancelled(signal);
      }
      results[index] = Object.freeze({ record, balance });
    }
  };
  try {
    await Promise.all(
      Array.from(
        {
          length: Math.min(TOKEN_READ_CONCURRENCY, customReadCount),
        },
        worker,
      ),
    );
    let catalogTokens: readonly AssetPortfolioToken[] = Object.freeze([]);
    if (catalog.length > 0 && !deadline.signal.aborted) {
      try {
        const rpc = createRpcRouter({
          chainId: authority.chain.id,
          endpoints: authority.chain.rpcEndpoints,
        });
        const snapshots = await readReviewedTokenCatalogBalances(
          rpc,
          account,
          authority.chain,
          catalog,
          { signal: deadline.signal, nowMs },
        );
        catalogTokens = Object.freeze(
          catalog.flatMap((catalog, index) => {
            const snapshot = snapshots[index];
            if (snapshot) coveredIds.add(catalog.definition.assetId);
            return snapshot && snapshot.baseUnits > 0n
              ? [
                  Object.freeze({
                    catalog,
                    balance: { phase: "ready" as const, snapshot },
                  }),
                ]
              : [];
          }),
        );
      } catch {
        assertNotCancelled(signal);
      }
    }
    return Object.freeze({
      tokens: Object.freeze([...results, ...catalogTokens]),
      coveredAssetIds: Object.freeze(
        selectedAssetIds.filter((assetId) => coveredIds.has(assetId)),
      ),
      scheduledAssetIds: selectedAssetIds,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onCallerAbort);
    deadline.abort();
  }
}

/**
 * Loads locally admitted definitions plus the small reviewed discovery catalog.
 * Catalog candidates are returned only for exact nonzero balance observations.
 * A final repository reread prevents stale authority surviving registry edits.
 */
export async function readAssetPortfolio(
  database: SQLiteDatabase,
  options: AssetPortfolioReadOptions = {},
): Promise<AssetPortfolioSnapshot> {
  assertNotCancelled(options.signal);
  const nowMs = options.nowMs ?? Date.now;
  let initial: AssetPortfolioAuthority;
  try {
    initial = await readAssetPortfolioAuthority(database, options.chainId);
  } catch {
    return fail("load-failed");
  }
  assertNotCancelled(options.signal);

  let nativeBalance: AssetBalanceState<AnchoredNativeBalanceSnapshot> =
    unavailable;
  if (initial.account) {
    try {
      const rpc = createRpcRouter({
        chainId: initial.chain.id,
        endpoints: initial.chain.rpcEndpoints,
      });
      const snapshot = await readAnchoredNativeBalance(
        rpc,
        initial.account,
        initial.chain,
        options.signal ? { signal: options.signal, nowMs } : { nowMs },
      );
      nativeBalance = Object.freeze({ phase: "ready", snapshot });
    } catch {
      assertNotCancelled(options.signal);
    }
  }
  const tokenResult = await readTokenBalances(
    initial,
    options.signal,
    nowMs,
    options.requestedAssetIds,
  );
  assertNotCancelled(options.signal);
  let finalAuthority: AssetPortfolioAuthority;
  try {
    finalAuthority = await readAssetPortfolioAuthority(
      database,
      options.chainId,
    );
  } catch {
    return fail("load-failed");
  }
  assertNotCancelled(options.signal);
  if (finalAuthority.identity !== initial.identity) fail("authority-changed");
  return Object.freeze({
    account: initial.account,
    chain: initial.chain,
    nativeBalance,
    balanceCoverage: Object.freeze({
      native: nativeBalance.phase === "ready",
      scheduledAssetIds: tokenResult.scheduledAssetIds,
      assetIds: tokenResult.coveredAssetIds,
    }),
    tokens: Object.freeze(
      tokenResult.tokens.filter(
        (token) =>
          token.record !== undefined ||
          (token.balance.phase === "ready" &&
            (token.balance.snapshot.baseUnits > 0n ||
              (options.retainRequestedZeroBalances === true &&
                options.requestedAssetIds?.includes(
                  assetPortfolioTokenDefinition(token).assetId,
                )))),
      ),
    ),
    refreshedAtMs: readTime(nowMs),
  });
}

/** Grouped base-unit presentation with bounded rounded precision; no fiat implication. */
export function formatAssetAmount(
  baseUnits: bigint,
  decimals: number,
  symbol: string,
  fractionDigits = 6,
): string {
  if (
    !Number.isInteger(fractionDigits) ||
    fractionDigits < 0 ||
    fractionDigits > 18
  ) {
    throw new Error("Invalid asset display precision");
  }
  const exact = formatBaseUnits(baseUnits, decimals);
  const [whole = "0", fraction = ""] = exact.split(".");
  const scale = 10n ** BigInt(fractionDigits);
  const retained = fraction
    .padEnd(fractionDigits, "0")
    .slice(0, fractionDigits);
  let scaled = BigInt(whole) * scale + BigInt(retained || "0");
  if ((fraction[fractionDigits] ?? "0") >= "5") scaled += 1n;
  if (baseUnits > 0n && scaled === 0n) {
    return fractionDigits === 0
      ? `<1 ${symbol}`
      : `<0.${"0".repeat(fractionDigits - 1)}1 ${symbol}`;
  }
  const groupedWhole = (scaled / scale)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const roundedFraction = (scaled % scale)
    .toString()
    .padStart(fractionDigits, "0")
    .replace(/0+$/u, "");
  return `${groupedWhole}${roundedFraction ? `.${roundedFraction}` : ""} ${symbol}`;
}
