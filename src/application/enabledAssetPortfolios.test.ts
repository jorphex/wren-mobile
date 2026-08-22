import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress, toBeHex } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { insertAcceptedCustomErc20Definition } from "../adapters/sqlite/customErc20Definitions";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  saveEvmChainConfig,
  setEvmChainEnabled,
} from "../adapters/sqlite/chains";
import { saveWatchOnlyAccount } from "../adapters/sqlite/watchOnlyAccounts";
import { createWatchOnlyAccount, type Account } from "../domain/account";
import {
  createErc20BalanceSnapshot,
  createUnverifiedErc20AssetDefinition,
} from "../domain/asset";
import { createCustomErc20MetadataObservation } from "../domain/customErc20Metadata";
import { createNativeBalanceSnapshot } from "../domain/balance";
import { createEvmChain, DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { EvmChainConfig } from "../domain/chain";
import type { Erc20AssetDefinition } from "../domain/asset";
import type { EnabledAssetPortfolioReadPorts } from "./enabledAssetPortfolios";
import {
  createEnabledAssetPortfoliosReader,
  EnabledAssetPortfoliosError,
} from "./enabledAssetPortfolios";

const NOW = 1_787_116_000_000;
const HASH = `0x${"ab".repeat(32)}` as const;
const ethereum = DEFAULT_EVM_CHAINS[0]!;
const base = createEvmChain({ ...DEFAULT_EVM_CHAINS[4]!, enabled: true });
const account = createWatchOnlyAccount(
  "0x1111111111111111111111111111111111111111",
);

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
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
        await operation(adapter as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

function observation(chain: EvmChainConfig, index: number) {
  const contractAddress = getAddress(toBeHex(index, 20));
  const definition = createUnverifiedErc20AssetDefinition({
    chainId: chain.id,
    contractAddress,
    name: `Token ${index}`,
    symbol: `T${index}`,
    decimals: 18,
  });
  return createCustomErc20MetadataObservation({
    definition,
    totalSupplyBaseUnits: 1_000_000n,
    configFingerprint: computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    anchor: { number: 1n, hash: HASH },
    observedAtMs: NOW,
  });
}

async function fixture(withAccount = true) {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  await setEvmChainEnabled(database, base.id, true);
  if (withAccount) await saveWatchOnlyAccount(database, account);
  for (const [chain, index] of [
    [ethereum, 1],
    [ethereum, 2],
    [base, 3],
    [base, 4],
  ] as const) {
    const observed = observation(chain, index);
    await insertAcceptedCustomErc20Definition(
      database,
      observed,
      observed.observedAtMs + index,
    );
  }
  return { sqlite, database };
}

function nativeSnapshot(owner: Account, chain: EvmChainConfig) {
  return Object.freeze({
    balance: createNativeBalanceSnapshot({
      address: owner.address,
      chainId: chain.id,
      quantity: "0x2a",
      currencySymbol: chain.nativeCurrency.symbol,
      currencyDecimals: chain.nativeCurrency.decimals,
      block: "0x1",
      retrievedAtMs: NOW,
    }),
    anchor: Object.freeze({ number: 1n, hash: HASH }),
  });
}

function ports(
  onRead?: (
    kind: "native" | "token" | "catalog",
    chain: EvmChainConfig,
    definition?: Erc20AssetDefinition,
  ) => Promise<void> | void,
): EnabledAssetPortfolioReadPorts {
  return {
    async readNative(owner, chain) {
      await onRead?.("native", chain);
      return nativeSnapshot(owner, chain);
    },
    async readToken(owner, chain, definition) {
      await onRead?.("token", chain, definition);
      return createErc20BalanceSnapshot({
        definition,
        accountAddress: owner.address,
        baseUnits: definition.symbol.startsWith("T")
          ? BigInt(definition.symbol.slice(1))
          : 0n,
        anchor: { number: 1n, hash: HASH },
        retrievedAtMs: NOW,
      });
    },
    async readCatalog(owner, chain, catalog) {
      await onRead?.("catalog", chain);
      return catalog.map((entry) =>
        createErc20BalanceSnapshot({
          definition: entry.definition,
          accountAddress: owner.address,
          baseUnits: 0n,
          anchor: { number: 1n, hash: HASH },
          retrievedAtMs: NOW,
        }),
      );
    },
  };
}

describe("enabled asset portfolios", () => {
  test("reads all enabled chains with native-first, round-robin token scheduling", async () => {
    const { sqlite, database } = await fixture();
    const calls: string[] = [];
    let active = 0;
    let maximum = 0;
    const reader = createEnabledAssetPortfoliosReader(
      ports(async (kind, chain, definition) => {
        calls.push(`${kind}:${chain.id}:${definition?.symbol ?? "native"}`);
        active += 1;
        maximum = Math.max(maximum, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active -= 1;
      }),
    );

    const snapshot = await reader(database, { nowMs: () => NOW });

    assert.equal(snapshot.account?.id, account.id);
    assert.equal(snapshot.selectedChainId, ethereum.id);
    assert.deepEqual(
      snapshot.chains.map(({ chain }) => chain.id),
      [ethereum.id, base.id].sort(),
    );
    assert.equal(maximum <= 4, true);
    assert.equal(
      calls.slice(0, 2).every((call) => call.startsWith("native")),
      true,
    );
    assert.equal(calls.length, 8);
    assert.equal(calls.filter((call) => call.startsWith("catalog")).length, 2);
    const catalogIndex = calls.findIndex((call) => call.startsWith("catalog"));
    assert.equal(
      calls.slice(0, catalogIndex).filter((call) => call.startsWith("token"))
        .length,
      4,
    );
    assert.equal(
      snapshot.chains.every(
        (chain) =>
          chain.nativeBalance.phase === "ready" &&
          chain.balanceCoverage.native &&
          chain.tokens.length === 2 &&
          chain.tokens.every(({ balance }) => balance.phase === "ready") &&
          chain.balanceCoverage.assetIds.length > chain.tokens.length,
      ),
      true,
    );
    sqlite.close();
  });

  test("does no RPC work without an account and preserves exact inventory", async () => {
    const { sqlite, database } = await fixture(false);
    let reads = 0;
    const reader = createEnabledAssetPortfoliosReader(
      ports(() => {
        reads += 1;
      }),
    );
    const snapshot = await reader(database, { nowMs: () => NOW });
    assert.equal(snapshot.account, null);
    assert.equal(reads, 0);
    assert.equal(snapshot.chains.length, 2);
    assert.equal(
      snapshot.chains.every(
        (chain) =>
          chain.nativeBalance.phase === "unavailable" &&
          chain.tokens.every(({ balance }) => balance.phase === "unavailable"),
      ),
      true,
    );
    sqlite.close();
  });

  test("reads the reviewed catalog as one bounded batch and keeps only nonzero rows", async () => {
    const { sqlite, database } = await fixture();
    const catalogReads: Erc20AssetDefinition[][] = [];
    const reader = createEnabledAssetPortfoliosReader({
      ...ports(),
      async readCatalog(owner, _chain, catalog) {
        catalogReads.push(catalog.map(({ definition }) => definition));
        return catalog.map((entry) =>
          entry.definition.symbol === "USDC"
            ? createErc20BalanceSnapshot({
                definition: entry.definition,
                accountAddress: owner.address,
                baseUnits: 7n,
                anchor: { number: 1n, hash: HASH },
                retrievedAtMs: NOW,
              })
            : undefined,
        );
      },
    });
    const snapshot = await reader(database, { nowMs: () => NOW });
    assert.equal(catalogReads.length, 2);
    assert.deepEqual(
      catalogReads
        .map((catalog) => catalog.length)
        .sort((left, right) => left - right),
      [16, 25],
    );
    assert.equal(
      catalogReads.every((catalog) =>
        catalog.some(({ symbol }) => symbol === "USDC"),
      ),
      true,
    );
    assert.deepEqual(
      snapshot.chains
        .find(({ chain }) => chain.id === ethereum.id)
        ?.tokens.map((token) =>
          token.record
            ? token.record.observation.definition.symbol
            : token.catalog.definition.symbol,
        ),
      ["T1", "T2", "USDC"],
    );
    sqlite.close();
  });

  test("caps per-chain reads at thirty-two while retaining unqueried custom rows", async () => {
    const { sqlite, database } = await fixture();
    for (let index = 100; index < 131; index += 1) {
      const observed = observation(ethereum, index);
      await insertAcceptedCustomErc20Definition(
        database,
        observed,
        observed.observedAtMs + index,
      );
    }
    let ethereumCustomReads = 0;
    let catalogReads = 0;
    const snapshot = await createEnabledAssetPortfoliosReader({
      ...ports(),
      async readToken(owner, chain, definition) {
        if (chain.id === ethereum.id) ethereumCustomReads += 1;
        return createErc20BalanceSnapshot({
          definition,
          accountAddress: owner.address,
          baseUnits: 1n,
          anchor: { number: 1n, hash: HASH },
          retrievedAtMs: NOW,
        });
      },
      async readCatalog() {
        catalogReads += 1;
        return [];
      },
    })(database, { nowMs: () => NOW });
    const ethereumTokens = snapshot.chains.find(
      ({ chain }) => chain.id === ethereum.id,
    )?.tokens;
    assert.equal(ethereumCustomReads, 32);
    assert.equal(catalogReads, 1);
    assert.equal(ethereumTokens?.length, 33);
    assert.equal(
      ethereumTokens?.filter(({ balance }) => balance.phase === "unavailable")
        .length,
      1,
    );
    assert.equal(
      snapshot.chains.find(({ chain }) => chain.id === ethereum.id)
        ?.balanceCoverage.assetIds.length,
      32,
    );
    sqlite.close();
  });

  test("promotes a visible later custom token without increasing the per-chain cap", async () => {
    const { sqlite, database } = await fixture();
    let requestedAssetId = "";
    for (let index = 100; index < 132; index += 1) {
      const observed = observation(ethereum, index);
      if (index === 131) requestedAssetId = observed.definition.assetId;
      await insertAcceptedCustomErc20Definition(
        database,
        observed,
        observed.observedAtMs + index,
      );
    }
    const ethereumSymbols: string[] = [];
    await createEnabledAssetPortfoliosReader({
      ...ports(),
      async readToken(owner, chain, definition) {
        if (chain.id === ethereum.id) ethereumSymbols.push(definition.symbol);
        return createErc20BalanceSnapshot({
          definition,
          accountAddress: owner.address,
          baseUnits: 1n,
          anchor: { number: 1n, hash: HASH },
          retrievedAtMs: NOW,
        });
      },
      async readCatalog() {
        return [];
      },
    })(database, {
      nowMs: () => NOW,
      requestedAssetIds: [requestedAssetId],
    });
    assert.equal(ethereumSymbols.length, 32);
    assert.equal(ethereumSymbols.includes("T131"), true);
    sqlite.close();
  });

  test("isolates one RPC failure but rejects a changed final authority", async () => {
    const first = await fixture();
    const partial = await createEnabledAssetPortfoliosReader({
      ...ports(),
      readNative(owner, chain) {
        return chain.id === base.id
          ? Promise.reject(new Error("offline"))
          : Promise.resolve(nativeSnapshot(owner, chain));
      },
    })(first.database, { nowMs: () => NOW });
    assert.equal(
      partial.chains.find(({ chain }) => chain.id === base.id)?.nativeBalance
        .phase,
      "unavailable",
    );
    assert.equal(
      partial.chains.find(({ chain }) => chain.id === base.id)?.balanceCoverage
        .native,
      false,
    );
    assert.equal(
      partial.chains.find(({ chain }) => chain.id === ethereum.id)
        ?.nativeBalance.phase,
      "ready",
    );
    assert.equal(
      partial.chains.find(({ chain }) => chain.id === ethereum.id)
        ?.balanceCoverage.native,
      true,
    );
    first.sqlite.close();

    const changed = await fixture();
    let mutated = false;
    const staleReader = createEnabledAssetPortfoliosReader(
      ports(async () => {
        if (mutated) return;
        mutated = true;
        await setEvmChainEnabled(changed.database, base.id, false);
      }),
    );
    await assert.rejects(
      () => staleReader(changed.database, { nowMs: () => NOW }),
      (error: unknown) =>
        error instanceof EnabledAssetPortfoliosError &&
        error.code === "authority-changed",
    );
    changed.sqlite.close();
  });

  test("caller cancellation wins active work and suppresses a snapshot", async () => {
    const { sqlite, database } = await fixture();
    const controller = new AbortController();
    const reader = createEnabledAssetPortfoliosReader(
      ports((_kind, _chain) => {
        controller.abort();
      }),
    );
    await assert.rejects(
      () => reader(database, { signal: controller.signal, nowMs: () => NOW }),
      (error: unknown) =>
        error instanceof EnabledAssetPortfoliosError &&
        error.code === "cancelled",
    );
    sqlite.close();
  });

  test("detects caller cancellation that races abort-listener binding", async () => {
    const { sqlite, database } = await fixture();
    const controller = new AbortController();
    const originalAdd = controller.signal.addEventListener.bind(
      controller.signal,
    );
    Object.defineProperty(controller.signal, "addEventListener", {
      value: (...parameters: Parameters<AbortSignal["addEventListener"]>) => {
        controller.abort();
        originalAdd(...parameters);
      },
    });
    let reads = 0;
    await assert.rejects(
      () =>
        createEnabledAssetPortfoliosReader(
          ports(() => {
            reads += 1;
          }),
        )(database, { signal: controller.signal, nowMs: () => NOW }),
      (error: unknown) =>
        error instanceof EnabledAssetPortfoliosError &&
        error.code === "cancelled",
    );
    assert.equal(reads, 0);
    sqlite.close();
  });

  test("fails closed instead of truncating more than 32 enabled chains", async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    for (let index = 0; index < 32; index += 1) {
      await saveEvmChainConfig(
        database,
        createEvmChain({
          id: `eip155:${9_000_000 + index}`,
          name: `Custom ${index}`,
          nativeCurrency: { name: "Custom", symbol: "CUS", decimals: 18 },
          rpcEndpoints: [
            {
              id: "rpc-1",
              url: `https://rpc-${index}.example.com`,
              enabled: true,
            },
          ],
          source: "custom",
          enabled: true,
          testnet: false,
        }),
      );
    }
    await assert.rejects(
      () =>
        createEnabledAssetPortfoliosReader(ports())(database, {
          nowMs: () => NOW,
        }),
      (error: unknown) =>
        error instanceof EnabledAssetPortfoliosError &&
        error.code === "capacity-exceeded",
    );
    sqlite.close();
  });

  test("production source keeps reviewed discovery RPC-local and non-authorizing", () => {
    const source = readFileSync(
      new URL("./enabledAssetPortfolios.ts", import.meta.url),
      "utf8",
    );
    assert.match(source, /ENABLED_ASSET_PORTFOLIO_CONCURRENCY = 4/u);
    assert.match(source, /ENABLED_ASSET_PORTFOLIO_DEADLINE_MS = 30_000/u);
    assert.match(source, /readNative[\s\S]*createRpcRouter/u);
    assert.match(source, /readToken[\s\S]*createRpcRouter/u);
    assert.match(source, /reviewedTokenCatalogForChain/u);
    assert.match(source, /snapshot\.baseUnits > 0n/u);
    assert.doesNotMatch(
      source,
      /selectHomeChain|setSelectedEvmChain|eth_getLogs|indexer|logoURI|eth_send/u,
    );
  });
});
