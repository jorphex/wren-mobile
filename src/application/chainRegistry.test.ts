import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, toUtf8Bytes } from "ethers";

import { createEvmChain } from "../domain/chain";
import {
  readSigningRpcQualifications,
  saveEvmChainConfig,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { chainSigningProfile } from "../domain/chainSigningProfiles";
import {
  createDeferredChainRegistryNotification,
  deleteCustomChain,
  notifyChainRegistryChanged,
  readChainRegistry,
  readWithSigningProfiles,
  selectActiveChain,
  setChainEnabled,
  subscribeToChainRegistry,
  verifyAndSaveChainEndpoints,
  verifyAndSaveCustomChain,
  verifyConfiguredSigningRpc,
} from "./chainRegistry";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { walletConnectSigningChains } from "./signingReadSession";
import {
  createWalletConnectChainHandler,
  WALLET_CONNECT_CHAIN_SELECTION,
} from "./walletConnectChainSelection";

function nativeAuthority(lock: () => Promise<void> = async () => {}) {
  return new NativeAuthorityCoordinator({
    lock,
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
  beforeCommit?: () => void,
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
        beforeCommit?.();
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

const noProfile = async () => undefined;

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
          noProfile,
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
        noProfile,
        cancelling.signal,
      );
      cancelling.abort();
      await assert.rejects(cancelledDuringProbe);
      assert.deepEqual(notifications, []);

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }));
      await assert.rejects(() =>
        verifyAndSaveCustomChain(adapter, authority, customChain(), noProfile),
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
        noProfile,
        undefined,
        walletConnectCommitOrigin,
      );
      await selectActiveChain(adapter, authority, chain.id);
      await setChainEnabled(adapter, authority, chain.id, false);
      let retired = false;
      await deleteCustomChain(adapter, authority, chain.id, async (id) => {
        assert.equal(id, chain.id);
        assert.equal(database.isTransaction, false);
        assert.equal(
          database.prepare("SELECT id FROM chains WHERE id = ?").get(id),
          undefined,
        );
        retired = true;
      });
      assert.equal(retired, true);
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

  test("retires only after deletion commits and checks for an orphan before re-registering", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    const authority = nativeAuthority();
    const chain = customChain();
    const originalFetch = globalThis.fetch;
    const findChain = () =>
      database.prepare("SELECT id FROM chains WHERE id = ?").get(chain.id);
    let retired = 0;
    try {
      await migratePublicDatabase(adapter);
      await saveEvmChainConfig(adapter, chain);
      const failing = sqliteAdapter(database, undefined, () => {
        assert.equal(findChain(), undefined);
        throw new Error("Commit failed");
      });
      await assert.rejects(
        deleteCustomChain(failing, authority, chain.id, async () => {
          retired += 1;
        }),
        /Commit failed/,
      );
      assert.equal(retired, 0);
      assert.equal(findChain()?.id, chain.id);

      await deleteCustomChain(adapter, authority, chain.id, async () => {
        throw new Error("Retirement temporarily failed");
      });
      assert.equal(findChain(), undefined);
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x7a69" }),
        );
      await assert.rejects(
        verifyAndSaveCustomChain(adapter, authority, chain, async () => {
          assert.equal(findChain(), undefined);
          throw new Error("Retirement still unavailable");
        }),
        /Retirement still unavailable/,
      );
      assert.equal(findChain(), undefined);
      await verifyAndSaveCustomChain(adapter, authority, chain, async (id) => {
        assert.equal(id, chain.id);
        assert.equal(findChain(), undefined);
        retired += 1;
      });
      assert.equal(retired, 1);
      assert.equal(findChain()?.id, chain.id);
    } finally {
      globalThis.fetch = originalFetch;
      database.close();
    }
  });

  test("commits only a confirmed, still-current WalletConnect network selection", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    const authority = nativeAuthority();
    const target = "eip155:8453";
    const selected = () =>
      database.prepare("SELECT selected_chain_id FROM wallet_settings").get()
        ?.selected_chain_id;
    const observed: unknown[] = [];
    let approved = false;
    let expireBeforeCommit = false;
    let prompts = 0;
    const handler = createWalletConnectChainHandler(
      adapter,
      authority,
      async ({ chainId }) => {
        assert.equal(chainId, target);
        assert.equal(selected(), "eip155:1");
        prompts += 1;
        return approved;
      },
    );
    const request = {
      chainId: target,
      requester: { label: "Test app", url: null },
      assertCurrent() {
        if (expireBeforeCommit && selected() === target)
          throw new Error("Selection expired");
      },
    };
    const unsubscribe = subscribeToChainRegistry((origin) => {
      if (origin === WALLET_CONNECT_CHAIN_SELECTION) {
        assert.equal(selected(), target);
        observed.push(origin);
      }
    });
    try {
      await migratePublicDatabase(adapter);
      assert.equal(await handler.switchChain(request), "unknown-chain");
      await setChainEnabled(adapter, authority, target, true);
      assert.equal(await handler.switchChain(request), "rejected");
      assert.equal(selected(), "eip155:1");
      approved = true;
      expireBeforeCommit = true;
      await assert.rejects(handler.switchChain(request), /Selection expired/);
      assert.equal(selected(), "eip155:1");
      assert.deepEqual(observed, []);
      expireBeforeCommit = false;
      assert.equal(await handler.switchChain(request), "approved");
      assert.equal(selected(), target);
      assert.equal(await handler.switchChain(request), "unchanged");
      assert.equal(prompts, 3);
      assert.deepEqual(observed, [WALLET_CONNECT_CHAIN_SELECTION]);
    } finally {
      unsubscribe();
      database.close();
    }
  });

  test("an overlapping WalletConnect approval on the now selected chain completes without another lock", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    const target = "eip155:8453";
    await migratePublicDatabase(adapter);
    await setChainEnabled(adapter, nativeAuthority(), target, true);
    const releaseLock = Promise.withResolvers<void>();
    let locks = 0;
    const authority = nativeAuthority(async () => {
      locks += 1;
      await releaseLock.promise;
    });
    const prompts: ((approved: boolean) => void)[] = [];
    const handler = createWalletConnectChainHandler(
      adapter,
      authority,
      () => new Promise((resolve) => prompts.push(resolve)),
    );
    const request = {
      chainId: target,
      requester: { label: "Test app", url: null },
      assertCurrent() {},
    };
    const notifications: unknown[] = [];
    const unsubscribe = subscribeToChainRegistry((origin) =>
      notifications.push(origin),
    );
    try {
      const first = handler.switchChain(request);
      await nextTurn();
      assert.equal(prompts.length, 1);
      prompts[0]!(true);
      await nextTurn();
      assert.equal(locks, 1);

      const second = handler.switchChain(request);
      await nextTurn();
      assert.equal(prompts.length, 2);
      assert.equal((await readChainRegistry(adapter)).selected.id, "eip155:1");
      releaseLock.resolve();
      assert.equal(await first, "approved");

      prompts[1]!(true);
      assert.equal(await second, "unchanged");
      assert.equal(locks, 1);
      assert.deepEqual(notifications, [WALLET_CONNECT_CHAIN_SELECTION]);
    } finally {
      releaseLock.resolve();
      unsubscribe();
      database.close();
    }
  });

  test("a target persisted during the vault lock does not produce a second WalletConnect switch", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    const target = "eip155:8453";
    await migratePublicDatabase(adapter);
    await setChainEnabled(adapter, nativeAuthority(), target, true);
    const authority = nativeAuthority(async () => {
      await setSelectedEvmChain(adapter, target);
    });
    const handler = createWalletConnectChainHandler(
      adapter,
      authority,
      async () => true,
    );
    const notifications: unknown[] = [];
    const unsubscribe = subscribeToChainRegistry((origin) =>
      notifications.push(origin),
    );
    try {
      assert.equal(
        await handler.switchChain({
          chainId: target,
          requester: { label: "Test app", url: null },
          assertCurrent() {},
        }),
        "unchanged",
      );
      assert.equal((await readChainRegistry(adapter)).selected.id, target);
      assert.deepEqual(notifications, []);
    } finally {
      unsubscribe();
      database.close();
    }
  });

  test("a saved edit needs exact signing proof, which survives a later RPC outage", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    const authority = nativeAuthority();
    const originalFetch = globalThis.fetch;
    try {
      await migratePublicDatabase(adapter);
      const original = (await readChainRegistry(adapter)).selected;
      const profile = chainSigningProfile(original.id);
      assert.ok(profile?.referenceHash);
      const primary = {
        id: "primary",
        url: "https://primary.example/rpc",
        enabled: true,
      };
      const standby = {
        id: "standby",
        url: "https://standby.example/rpc",
        enabled: true,
      };
      const edited = createEvmChain({
        ...original,
        rpcEndpoints: [primary, standby],
      });
      let ready = false;
      let completeSimulation = false;
      const calls: string[] = [];
      const hash = `0x${"a".repeat(64)}`;
      globalThis.fetch = async (url, init) => {
        const { id, method, params } = JSON.parse(String(init?.body));
        const isPrimary = String(url) === primary.url;
        const replies: Record<string, unknown> = {
          eth_chainId: "0x1",
          eth_getBlockByNumber:
            params?.[0] === "0x0"
              ? { number: "0x0", hash: profile.referenceHash }
              : {
                  number: "0x20",
                  hash,
                  baseFeePerGas: "0x3b9aca00",
                  gasLimit: "0x1c9c380",
                },
          eth_getBalance: "0x0",
          eth_getTransactionCount: "0x0",
          eth_getCode: "0x",
          eth_call: "0x",
          eth_feeHistory: {
            oldestBlock: "0xd",
            baseFeePerGas: Array.from({ length: 21 }, () => "0x3b9aca00"),
            gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
            reward: Array.from({ length: 20 }, () => [
              "0x3b9aca0",
              "0x77359400",
            ]),
          },
          eth_estimateGas: "0x5208",
          eth_simulateV1: [
            {
              number: "0x21",
              hash: `0x${"b".repeat(64)}`,
              parentHash: hash,
              calls: [
                {
                  status: "0x1",
                  gasUsed: "0x5208",
                  ...(completeSimulation && { logs: [], returnData: "0x" }),
                },
              ],
            },
          ],
        };
        calls.push(
          `${isPrimary ? "primary" : "standby"}:${method}:${params?.[0] ?? ""}`,
        );
        if (
          method !== "eth_chainId" &&
          (!ready || (isPrimary && method === "eth_simulateV1"))
        ) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: "Method not found" },
            }),
          );
        }
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id, result: replies[method] }),
        );
      };
      const grants = async (chain = edited) =>
        walletConnectSigningChains(
          [chain],
          await readSigningRpcQualifications(adapter),
        );
      assert.deepEqual(await grants(original), ["eip155:1"]);
      await verifyAndSaveChainEndpoints(
        adapter,
        authority,
        original,
        edited,
        undefined,
        { qualifyForSigning: true },
      );
      assert.deepEqual(await grants(), []);
      assert.deepEqual(await readSigningRpcQualifications(adapter), []);

      ready = true;
      const signal = new AbortController().signal;
      assert.equal(
        await verifyConfiguredSigningRpc(
          adapter,
          authority,
          edited,
          profile,
          signal,
        ),
        false,
      );
      assert.deepEqual(await grants(), []);
      completeSimulation = true;
      calls.length = 0;
      let published = 0;
      let concurrentRead: Promise<number> | undefined;
      assert.equal(
        await verifyConfiguredSigningRpc(
          adapter,
          authority,
          edited,
          profile,
          signal,
          async () => {
            concurrentRead = readWithSigningProfiles(async () => {
              assert.equal(
                (await readSigningRpcQualifications(adapter)).length,
                1,
              );
              return published;
            });
            return () => {
              assert.ok(
                database
                  .prepare("SELECT chain_id FROM signing_rpc_qualifications")
                  .get(),
              );
              published += 1;
            };
          },
        ),
        true,
      );
      assert.equal(published, 1);
      assert.equal(await concurrentRead, 1);
      assert.ok(
        calls.some((call) => call.startsWith("primary:eth_simulateV1:")),
      );
      assert.ok(calls.includes("standby:eth_getBlockByNumber:0x0"));
      assert.ok(calls.includes("standby:eth_getBlockByNumber:latest"));
      assert.deepEqual(await grants(), ["eip155:1"]);
      const [proof] = await readSigningRpcQualifications(adapter);
      assert.ok(proof);
      assert.deepEqual(
        walletConnectSigningChains(
          [edited],
          [
            {
              ...proof,
              profileFingerprint: keccak256(
                toUtf8Bytes(JSON.stringify(profile)),
              ),
            },
          ],
        ),
        [],
      );
      const reversed = createEvmChain({
        ...edited,
        rpcEndpoints: [standby, primary],
      });
      assert.deepEqual(await grants(reversed), []);
      await verifyAndSaveChainEndpoints(
        adapter,
        authority,
        edited,
        reversed,
        undefined,
        { qualifyForSigning: true },
      );
      assert.deepEqual(await grants(reversed), ["eip155:1"]);
      assert.deepEqual(await grants(), []);

      database.exec(`CREATE TEMP TRIGGER reject_qualification BEFORE INSERT ON signing_rpc_qualifications
        BEGIN SELECT RAISE(ABORT, 'proof write failed'); END;`);
      let failurePublications = 0;
      const unsubscribe = subscribeToChainRegistry(() => {
        failurePublications = published;
      });
      try {
        await assert.rejects(
          verifyConfiguredSigningRpc(
            adapter,
            authority,
            reversed,
            profile,
            signal,
            async () => () => {
              published += 1;
            },
          ),
          /proof write failed/,
        );
        assert.equal(published, 2);
        assert.equal(failurePublications, 2);
      } finally {
        unsubscribe();
        database.exec("DROP TRIGGER reject_qualification");
      }

      globalThis.fetch = async () => {
        throw new Error("offline");
      };
      assert.equal(
        await verifyConfiguredSigningRpc(
          adapter,
          authority,
          reversed,
          profile,
          signal,
        ),
        false,
      );
      assert.deepEqual(await grants(reversed), ["eip155:1"]);
    } finally {
      globalThis.fetch = originalFetch;
      database.close();
    }
  });
});
