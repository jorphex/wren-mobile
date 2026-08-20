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
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import { reviewedTokenCatalogForChain } from "../domain/reviewedTokenCatalog";
import {
  assetPortfolioTokenDefinition,
  readAnchoredNativeBalance,
  type AnchoredNativeBalanceSnapshot,
  type AssetBalanceState,
  type AssetPortfolioReadOptions,
  type AssetPortfolioToken,
} from "./assetPortfolio";
import { readErc20AssetBalance } from "./erc20AssetBalance";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

export const ENABLED_ASSET_PORTFOLIO_MAX_CHAINS = 32;
export const ENABLED_ASSET_PORTFOLIO_CONCURRENCY = 4;
export const ENABLED_ASSET_PORTFOLIO_DEADLINE_MS = 30_000;

const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const unavailable = Object.freeze({ phase: "unavailable" } as const);

export interface EnabledChainAssetPortfolio {
  readonly chain: EvmChainConfig;
  readonly nativeBalance: AssetBalanceState<AnchoredNativeBalanceSnapshot>;
  readonly tokens: readonly AssetPortfolioToken[];
}

export interface EnabledAssetPortfoliosSnapshot {
  readonly account: Account | null;
  readonly selectedChainId: Eip155ChainId;
  readonly chains: readonly EnabledChainAssetPortfolio[];
  /** Completion time only; each balance retains its own exact chain anchor. */
  readonly refreshedAtMs: number;
}

export type EnabledAssetPortfoliosErrorCode =
  | "cancelled"
  | "authority-changed"
  | "capacity-exceeded"
  | "invalid-clock"
  | "load-failed";

export class EnabledAssetPortfoliosError extends Error {
  constructor(readonly code: EnabledAssetPortfoliosErrorCode) {
    super(`Enabled asset portfolios refresh failed: ${code}`);
    this.name = "EnabledAssetPortfoliosError";
  }
}

export interface EnabledAssetPortfolioReadPorts {
  readonly readNative: (
    account: Account,
    chain: EvmChainConfig,
    options: AssetPortfolioReadOptions,
  ) => Promise<AnchoredNativeBalanceSnapshot>;
  readonly readToken: (
    account: Account,
    chain: EvmChainConfig,
    definition: Erc20AssetDefinition,
    options: AssetPortfolioReadOptions,
  ) => Promise<Erc20BalanceSnapshot>;
}

interface Authority {
  readonly account: Account | null;
  readonly selectedChainId: Eip155ChainId;
  readonly chains: readonly EvmChainConfig[];
  readonly tokensByChain: ReadonlyMap<string, readonly AssetPortfolioToken[]>;
  readonly identity: string;
}

interface NativeJob {
  readonly kind: "native";
  readonly chainIndex: number;
}

interface TokenJob {
  readonly kind: "token";
  readonly chainIndex: number;
  readonly tokenIndex: number;
}

type ReadJob = NativeJob | TokenJob;

interface MutableChainResult {
  readonly chain: EvmChainConfig;
  nativeBalance: AssetBalanceState<AnchoredNativeBalanceSnapshot>;
  readonly tokens: AssetPortfolioToken[];
}

function fail(code: EnabledAssetPortfoliosErrorCode): never {
  throw new EnabledAssetPortfoliosError(code);
}

function assertCallerActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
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

function chainIdentity(chain: EvmChainConfig): readonly unknown[] {
  return [
    chain.id,
    chain.name,
    chain.nativeCurrency.name,
    chain.nativeCurrency.symbol,
    chain.nativeCurrency.decimals,
    chain.explorer ?? null,
    chain.source,
    chain.testnet,
    computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
  ];
}

async function readAuthority(database: SQLiteDatabase): Promise<Authority> {
  let authority: Authority | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const registry = await readEvmChainRegistryInTransaction(transaction);
    const accountRegistry = await readAccountRegistryInTransaction(transaction);
    const allRecords =
      await listCustomErc20DefinitionsInTransaction(transaction);
    const accountCandidate = accountRegistry.selected;
    const account = accountCandidate
      ? revalidatePublicReadAccount(accountCandidate)
      : null;
    const chains = Object.freeze(
      registry.chains
        .filter((chain) => chain.enabled)
        .map(revalidatePublicReadChain),
    );
    if (chains.length > ENABLED_ASSET_PORTFOLIO_MAX_CHAINS) {
      fail("capacity-exceeded");
    }
    const enabledIds = new Set(chains.map((chain) => chain.id));
    const visibleRecords = allRecords.filter((record) =>
      enabledIds.has(record.observation.definition.chainId),
    );
    const mutableRecords = new Map<string, StoredCustomErc20Definition[]>();
    for (const chain of chains) mutableRecords.set(chain.id, []);
    for (const record of visibleRecords) {
      mutableRecords.get(record.observation.definition.chainId)?.push(record);
    }
    const tokensByChain = new Map<string, readonly AssetPortfolioToken[]>();
    for (const chain of chains) {
      const records = mutableRecords.get(chain.id) ?? [];
      const customAssetIds = new Set(
        records.map(({ observation }) => observation.definition.assetId),
      );
      tokensByChain.set(
        chain.id,
        Object.freeze([
          ...records.map((record) =>
            Object.freeze({ record, balance: unavailable }),
          ),
          ...reviewedTokenCatalogForChain(chain.id)
            .filter(({ definition }) => !customAssetIds.has(definition.assetId))
            .map((catalog) =>
              Object.freeze({ catalog, balance: unavailable }),
            ),
        ]),
      );
    }
    const selectedChainId = registry.selected.id;
    const identity = JSON.stringify({
      account: accountIdentity(account),
      selectedChainId,
      chains: chains.map(chainIdentity),
      records: visibleRecords.map((record) => [
        record.observation.definition.assetId,
        record.observation.evidenceFingerprint,
        record.updatedAtMs,
      ]),
      catalog: chains.flatMap((chain) =>
        reviewedTokenCatalogForChain(chain.id).map((entry) => [
          entry.definition.assetId,
          entry.catalogRevision,
          entry.catalogSource,
        ]),
      ),
    });
    authority = Object.freeze({
      account,
      selectedChainId,
      chains,
      tokensByChain,
      identity,
    });
  });
  if (!authority) fail("load-failed");
  return authority;
}

function initializeResults(authority: Authority): MutableChainResult[] {
  return authority.chains.map((chain) => ({
    chain,
    nativeBalance: unavailable,
    tokens: [...(authority.tokensByChain.get(chain.id) ?? [])],
  }));
}

/** Native reads precede a round-robin token queue so one dense chain cannot starve peers. */
function createJobs(
  results: readonly MutableChainResult[],
): readonly ReadJob[] {
  const jobs: ReadJob[] = results.map((_, chainIndex) => ({
    kind: "native" as const,
    chainIndex,
  }));
  const longest = results.reduce(
    (maximum, result) => Math.max(maximum, result.tokens.length),
    0,
  );
  for (let tokenIndex = 0; tokenIndex < longest; tokenIndex += 1) {
    for (let chainIndex = 0; chainIndex < results.length; chainIndex += 1) {
      if (results[chainIndex]?.tokens[tokenIndex]) {
        jobs.push({ kind: "token", chainIndex, tokenIndex });
      }
    }
  }
  return Object.freeze(jobs);
}

const productionPorts: EnabledAssetPortfolioReadPorts = Object.freeze({
  readNative(
    account: Account,
    chain: EvmChainConfig,
    options: AssetPortfolioReadOptions,
  ) {
    const rpc = createRpcRouter({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
    return readAnchoredNativeBalance(rpc, account, chain, options);
  },
  readToken(
    account: Account,
    chain: EvmChainConfig,
    definition: Erc20AssetDefinition,
    options: AssetPortfolioReadOptions,
  ) {
    const rpc = createRpcRouter({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
    return readErc20AssetBalance(
      rpc,
      account,
      chain,
      definition,
      options,
    );
  },
});

/**
 * Creates a bounded reader. The factory is an explicit test seam; production
 * uses freshly owned routers for every native or ERC-20 evidence job.
 */
export function createEnabledAssetPortfoliosReader(
  ports: EnabledAssetPortfolioReadPorts,
) {
  return async function read(
    database: SQLiteDatabase,
    options: AssetPortfolioReadOptions = {},
  ): Promise<EnabledAssetPortfoliosSnapshot> {
    assertCallerActive(options.signal);
    const nowMs = options.nowMs ?? Date.now;
    readTime(nowMs);
    let initial: Authority;
    try {
      initial = await readAuthority(database);
    } catch (error) {
      if (error instanceof EnabledAssetPortfoliosError) throw error;
      return fail("load-failed");
    }
    assertCallerActive(options.signal);
    const results = initializeResults(initial);

    const account = initial.account;
    if (account) {
      const jobs = createJobs(results);
      const deadline = new AbortController();
      let timedOut = false;
      const onCallerAbort = () => deadline.abort();
      options.signal?.addEventListener("abort", onCallerAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        deadline.abort();
      }, ENABLED_ASSET_PORTFOLIO_DEADLINE_MS);
      let nextJob = 0;
      const worker = async () => {
        while (!deadline.signal.aborted && nextJob < jobs.length) {
          const job = jobs[nextJob];
          nextJob += 1;
          if (!job) continue;
          const result = results[job.chainIndex];
          if (!result) continue;
          try {
            if (job.kind === "native") {
              const snapshot = await ports.readNative(account, result.chain, {
                signal: deadline.signal,
                nowMs,
              });
              result.nativeBalance = Object.freeze({
                phase: "ready",
                snapshot,
              });
            } else {
              const token = result.tokens[job.tokenIndex];
              if (!token) continue;
              const definition = assetPortfolioTokenDefinition(token);
              const snapshot = await ports.readToken(
                account,
                result.chain,
                definition,
                { signal: deadline.signal, nowMs },
              );
              const balance = Object.freeze({ phase: "ready" as const, snapshot });
              result.tokens[job.tokenIndex] = token.catalog
                ? Object.freeze({ catalog: token.catalog, balance })
                : Object.freeze({ record: token.record!, balance });
            }
          } catch {
            assertCallerActive(options.signal);
            if (timedOut) return;
            // One unavailable RPC observation does not erase other exact rows.
          }
        }
      };
      try {
        // AbortSignal does not replay an abort that races listener binding.
        assertCallerActive(options.signal);
        await Promise.all(
          Array.from(
            {
              length: Math.min(
                ENABLED_ASSET_PORTFOLIO_CONCURRENCY,
                jobs.length,
              ),
            },
            worker,
          ),
        );
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onCallerAbort);
        deadline.abort();
      }
    }

    assertCallerActive(options.signal);
    let finalAuthority: Authority;
    try {
      finalAuthority = await readAuthority(database);
    } catch (error) {
      if (error instanceof EnabledAssetPortfoliosError) throw error;
      return fail("load-failed");
    }
    assertCallerActive(options.signal);
    if (finalAuthority.identity !== initial.identity) {
      fail("authority-changed");
    }
    return Object.freeze({
      account: initial.account,
      selectedChainId: initial.selectedChainId,
      chains: Object.freeze(
        results.map((result) =>
          Object.freeze({
            chain: result.chain,
            nativeBalance: result.nativeBalance,
            tokens: Object.freeze(
              result.tokens.filter(
                (token) =>
                  token.record !== undefined ||
                  (token.balance.phase === "ready" &&
                    token.balance.snapshot.baseUnits > 0n),
              ),
            ),
          }),
        ),
      ),
      refreshedAtMs: readTime(nowMs),
    });
  };
}

export const readEnabledAssetPortfolios =
  createEnabledAssetPortfoliosReader(productionPorts);
