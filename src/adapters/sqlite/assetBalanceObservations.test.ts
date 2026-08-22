import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import {
  readAssetPortfolioAuthority,
  type AssetPortfolioSnapshot,
} from "../../application/assetPortfolio";
import { createWatchOnlyAccount } from "../../domain/account";
import { createErc20BalanceSnapshot } from "../../domain/asset";
import { createNativeBalanceSnapshot } from "../../domain/balance";
import { createEvmChain } from "../../domain/chain";
import { migratePublicDatabase } from "./migrations";
import {
  saveWatchOnlyAccount,
  removeWatchOnlyAccount,
} from "./watchOnlyAccounts";
import {
  readCachedAssetPortfolio,
  saveAssetBalanceObservations,
} from "./assetBalanceObservations";
import {
  readCachedAssetPortfolioPrices,
  saveAssetPriceObservations,
} from "./assetPriceObservations";

function adapter(database: DatabaseSync): SQLiteDatabase {
  const sqlite = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(sqlite as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return sqlite as unknown as SQLiteDatabase;
}

test("publishes only exact-account, chain, and RPC-matched cached balances", async () => {
  const native = new DatabaseSync(":memory:");
  const database = adapter(native);
  await migratePublicDatabase(database);
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  await saveWatchOnlyAccount(database, account);
  const authority = await readAssetPortfolioAuthority(database);
  const balance = createNativeBalanceSnapshot({
    address: account.address,
    chainId: authority.chain.id,
    quantity: "0x2a",
    currencySymbol: authority.chain.nativeCurrency.symbol,
    currencyDecimals: authority.chain.nativeCurrency.decimals,
    block: "0x10",
    retrievedAtMs: 100,
  });
  const portfolio: AssetPortfolioSnapshot = Object.freeze({
    account,
    chain: authority.chain,
    nativeBalance: {
      phase: "ready" as const,
      snapshot: {
        balance,
        anchor: {
          number: 16n,
          hash: `0x${"11".repeat(32)}` as `0x${string}`,
        },
      },
    },
    balanceCoverage: { native: true, scheduledAssetIds: [], assetIds: [] },
    tokens: [],
    refreshedAtMs: 100,
  });
  await saveAssetBalanceObservations(database, portfolio);
  const cached = await readCachedAssetPortfolio(database, authority);
  assert.ok(cached && cached.nativeBalance.phase === "ready");
  assert.equal(cached.nativeBalance.snapshot.balance.baseUnits, 42n);
  const entry = {
    assetId: `${authority.chain.id}/native`,
    kind: "native" as const,
    phase: "priced" as const,
    currentUsdMicrodollars: 3_000_000_000n,
    previousUsdMicrodollars: 2_900_000_000n,
  };
  await saveAssetPriceObservations(database, {
    chains: [
      {
        chainId: authority.chain.id,
        assets: [
          {
            assetId: entry.assetId,
            kind: entry.kind,
            phase: "observed",
            entry,
          },
        ],
        nativeEntry: entry,
        completedBatches: 1,
        failedBatches: 0,
      },
    ],
    coverage: "complete",
    refreshedAtMs: 101,
  });
  const cachedPrices = await readCachedAssetPortfolioPrices(
    database,
    portfolio,
  );
  assert.equal(
    cachedPrices?.chains[0]?.nativeEntry?.phase === "priced"
      ? cachedPrices.chains[0].nativeEntry.currentUsdMicrodollars
      : undefined,
    3_000_000_000n,
  );
  const changedChain = createEvmChain({
    ...authority.chain,
    rpcEndpoints: [
      { id: "changed", url: "https://changed.example/", enabled: true },
    ],
  });
  assert.equal(
    await readCachedAssetPortfolio(database, {
      ...authority,
      chain: changedChain,
    }),
    undefined,
  );
  await removeWatchOnlyAccount(database, account);
  assert.equal(
    native
      .prepare("SELECT count(*) AS count FROM asset_balance_observations")
      .get()?.count,
    0,
  );
  native.close();
});

test("covered catalog zero retires persisted balance while failed coverage preserves it", async () => {
  const native = new DatabaseSync(":memory:");
  const database = adapter(native);
  await migratePublicDatabase(database);
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  await saveWatchOnlyAccount(database, account);
  const authority = await readAssetPortfolioAuthority(database);
  const catalog = authority.catalog[0];
  assert.ok(catalog);
  const nativeSnapshot = createNativeBalanceSnapshot({
    address: account.address,
    chainId: authority.chain.id,
    quantity: "0x1",
    currencySymbol: authority.chain.nativeCurrency.symbol,
    currencyDecimals: authority.chain.nativeCurrency.decimals,
    block: "0x10",
    retrievedAtMs: 100,
  });
  const base = Object.freeze({
    account,
    chain: authority.chain,
    nativeBalance: Object.freeze({
      phase: "ready" as const,
      snapshot: Object.freeze({
        balance: nativeSnapshot,
        anchor: Object.freeze({
          number: 16n,
          hash: `0x${"11".repeat(32)}` as `0x${string}`,
        }),
      }),
    }),
    refreshedAtMs: 100,
  });
  await saveAssetBalanceObservations(database, {
    ...base,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [catalog.definition.assetId],
    },
    tokens: [
      Object.freeze({
        catalog,
        balance: Object.freeze({
          phase: "ready" as const,
          snapshot: createErc20BalanceSnapshot({
            definition: catalog.definition,
            accountAddress: account.address,
            baseUnits: 7n,
            anchor: {
              number: 16n,
              hash: `0x${"11".repeat(32)}` as `0x${string}`,
            },
            retrievedAtMs: 100,
          }),
        }),
      }),
    ],
  });

  await saveAssetBalanceObservations(database, {
    ...base,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [],
    },
    tokens: [],
  });
  assert.equal(
    (await readCachedAssetPortfolio(database, authority))?.tokens.length,
    1,
  );

  const changedChain = createEvmChain({
    ...authority.chain,
    rpcEndpoints: [
      { id: "changed", url: "https://changed.example/", enabled: true },
    ],
  });
  await saveAssetBalanceObservations(database, {
    ...base,
    chain: changedChain,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [catalog.definition.assetId],
    },
    tokens: [],
  });
  assert.equal(
    (await readCachedAssetPortfolio(database, authority))?.tokens.length,
    1,
  );

  await saveAssetBalanceObservations(database, {
    ...base,
    balanceCoverage: {
      native: true,
      scheduledAssetIds: [catalog.definition.assetId],
      assetIds: [catalog.definition.assetId],
    },
    tokens: [],
  });
  assert.equal(
    (await readCachedAssetPortfolio(database, authority))?.tokens.length,
    0,
  );
  assert.equal(
    native
      .prepare(
        "SELECT count(*) AS count FROM asset_balance_observations WHERE asset_id = ?",
      )
      .get(catalog.definition.assetId)?.count,
    0,
  );
  native.close();
});
