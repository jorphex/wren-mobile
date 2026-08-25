import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createEvmChain } from "../domain/chain";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  createDeferredChainRegistryNotification,
  deleteCustomChain,
  notifyChainRegistryChanged,
  readChainRegistry,
  selectActiveChain,
  setChainEnabled,
  subscribeToChainRegistry,
  verifyAndSaveCustomChain,
} from "./chainRegistry";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";

function nativeAuthority() {
  return new NativeAuthorityCoordinator({
    async lock() {},
    async reconcile() {
      return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
    },
    async getStatus() {
      return {
        schemaVersion: 8 as const,
        implementation: "foundation-core-canary" as const,
        coreAbiVersion: 1 as const,
        coreSelfTestPassed: true as const,
        locked: true as const,
        walletCount: 0 as const,
        qualificationBuild: false as const,
        canStoreSecrets: false as const,
        canImportKeystore: false as const,
        canDeriveSeedAccounts: false as const,
        canSignPersonalMessage: false as const,
        canSignEip712V3: false as const,
        canSignEip712V4: false as const,
        canSignNativeTransfer: false as const,
        canEditEip1559Fees: false as const,
        canSignContractCall: false as const,
        canTransferErc20: false as const,
        canRevokeEip7702: false as const,
        canSignEip1559Replacement: false as const,
        canSignSweepCall: false as const,
        canExecuteWalletCalls: false as const,
        canExecuteEarnWorkflow: false as const,
      };
    },
  });
}

function sqliteAdapter(
  database: DatabaseSync,
  afterCommit?: () => void,
): SQLiteDatabase {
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
        afterCommit?.();
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

function customChain() {
  return createEvmChain({
    id: "eip155:31337",
    name: "Local chain",
    nativeCurrency: { name: "Local Ether", symbol: "LETH", decimals: 18 },
    rpcEndpoints: [
      { id: "local", url: "https://rpc.local.example", enabled: true },
    ],
    source: "custom",
    enabled: true,
    testnet: true,
  });
}

describe("application chain registry", () => {
  test("can hold a committed refresh until route settlement", () => {
    const notification = createDeferredChainRegistryNotification();
    const origin = Object.freeze({ route: "network-editor" });
    const notifications: unknown[] = [];
    const unsubscribe = subscribeToChainRegistry((value) => {
      notifications.push(value);
    });
    try {
      notification.flush();
      notification.defer(origin);
      notification.defer(origin);
      assert.deepEqual(notifications, []);
      notification.flush();
      notification.flush();
      assert.deepEqual(notifications, [origin]);
    } finally {
      unsubscribe();
    }
  });

  test("exposes a post-commit-only refresh hook without leaking persistence into listeners", () => {
    let notifications = 0;
    const unsubscribe = subscribeToChainRegistry(() => {
      notifications += 1;
    });
    const unsubscribeThrowing = subscribeToChainRegistry(() => {
      throw new Error("mounted listener failure");
    });
    try {
      notifyChainRegistryChanged();
      assert.equal(notifications, 1);
    } finally {
      unsubscribe();
      unsubscribeThrowing();
    }
  });

  test("notifies when a transition is superseded after persistence commits", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const authority = nativeAuthority();
    const supersedingAdapter = sqliteAdapter(database, () => {
      authority.invalidate();
    });
    const notifications: unknown[] = [];
    const unsubscribe = subscribeToChainRegistry((origin) => {
      notifications.push(origin);
    });

    try {
      await assert.rejects(() =>
        setChainEnabled(supersedingAdapter, authority, "eip155:10", true),
      );
      assert.deepEqual(notifications, [undefined]);
      assert.equal(
        (await readChainRegistry(adapter)).chains.find(
          (chain) => chain.id === "eip155:10",
        )?.enabled,
        true,
      );
    } finally {
      unsubscribe();
      database.close();
    }
  });

  test("notifies only after successful mutations and supports unsubscribe", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    const authority = nativeAuthority();
    await migratePublicDatabase(adapter);
    const notifications: unknown[] = [];
    const unsubscribe = subscribeToChainRegistry((origin) => {
      notifications.push(origin);
    });
    const unsubscribeThrowing = subscribeToChainRegistry(() => {
      throw new Error("mounted listener failure");
    });
    const originalFetch = globalThis.fetch;

    try {
      await assert.rejects(() =>
        selectActiveChain(adapter, authority, "eip155:31337"),
      );
      assert.deepEqual(notifications, []);

      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x7a69" }),
        );
      const cancelled = new AbortController();
      cancelled.abort();
      await assert.rejects(() =>
        verifyAndSaveCustomChain(
          adapter,
          authority,
          customChain(),
          cancelled.signal,
        ),
      );
      assert.deepEqual(notifications, []);

      globalThis.fetch = (_input, init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        });
      const cancelling = new AbortController();
      const cancelledDuringProbe = verifyAndSaveCustomChain(
        adapter,
        authority,
        customChain(),
        cancelling.signal,
      );
      cancelling.abort();
      await assert.rejects(cancelledDuringProbe);
      assert.deepEqual(notifications, []);

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }));
      await assert.rejects(() =>
        verifyAndSaveCustomChain(adapter, authority, customChain()),
      );
      assert.deepEqual(notifications, []);

      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x7a69" }),
        );
      const walletConnectCommitOrigin = Object.freeze({});
      const chain = await verifyAndSaveCustomChain(
        adapter,
        authority,
        customChain(),
        undefined,
        walletConnectCommitOrigin,
      );
      await selectActiveChain(adapter, authority, chain.id);
      await setChainEnabled(adapter, authority, chain.id, false);
      await deleteCustomChain(adapter, authority, chain.id);
      assert.deepEqual(notifications, [
        walletConnectCommitOrigin,
        undefined,
        undefined,
        undefined,
      ]);

      const snapshot = await readChainRegistry(adapter);
      assert.ok(Object.isFrozen(snapshot));
      assert.ok(Object.isFrozen(snapshot.chains));
      assert.equal(snapshot.selected.id, "eip155:1");
      assert.equal(
        snapshot.chains.some((candidate) => candidate.id === chain.id),
        false,
      );

      unsubscribe();
      await selectActiveChain(adapter, authority, "eip155:1");
      assert.equal(notifications.length, 4);
    } finally {
      globalThis.fetch = originalFetch;
      unsubscribe();
      unsubscribeThrowing();
      database.close();
    }
  });
});
