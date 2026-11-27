import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  saveEvmChainConfig,
} from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { createSecretAccount } from "../domain/account";
import { createEvmChain } from "../domain/chain";
import { ACTIVE_EARN_CATALOG } from "../domain/earn";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import { buildAdmittedEarnWorkflowPreflight } from "./earnWorkflowCoordinator";
import { EarnWorkflowPreflightError } from "./earnWorkflowPreflight";

const OWNER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH = `0x${"ab".repeat(32)}` as const;

function metadata(): EarnCatalogMetadataEvidence {
  return {
    phase: "untrusted-earn-catalog-metadata",
    trust: "third-party-unverified",
    source: "yearn-kong",
    catalogVersion: 2,
    fetchedAtMs: 1_000,
    products: ACTIVE_EARN_CATALOG.map((vault) => ({
      vaultId: vault.id,
      chainId: vault.chainId,
      address: vault.address,
      eligibility: "eligible" as const,
      reason: "eligible" as const,
      observation: null,
      variants: [],
    })),
  };
}

function adapter(sqlite: DatabaseSync) {
  const value = {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? sqlite.prepare(sql).run()
        : sqlite.prepare(sql).run(parameters as never);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? sqlite.prepare(sql).get()
        : sqlite.prepare(sql).get(parameters as never);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? sqlite.prepare(sql).all()
        : sqlite.prepare(sql).all(parameters as never);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      sqlite.exec("BEGIN EXCLUSIVE");
      try {
        await operation(value as unknown as SQLiteDatabase);
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return value;
}

class Session implements RpcReadSession {
  readonly calls: string[] = [];
  closed = false;
  constructor(
    private readonly rpcChainId = "0x1",
    private readonly assetDecimals = 18,
    private readonly allowance = 7,
  ) {}
  async request(
    method: string,
    params: readonly unknown[] = [],
  ): Promise<unknown> {
    this.calls.push(method);
    if (method === "eth_getBlockByNumber")
      return { number: "0x10", hash: HASH };
    if (method === "eth_chainId") return this.rpcChainId;
    if (method === "eth_getCode") return "0x6000";
    if (
      method === "eth_call" &&
      (params[0] as { readonly data?: unknown } | undefined)?.data ===
        "0x313ce567"
    ) {
      return `0x${this.assetDecimals.toString(16).padStart(64, "0")}`;
    }
    if (
      method === "eth_call" &&
      (params[0] as { readonly data?: unknown } | undefined)?.data
        ?.toString()
        .startsWith("0xdd62ed3e")
    ) {
      return `0x${this.allowance.toString(16).padStart(64, "0")}`;
    }
    return `0x${"0".repeat(63)}7`;
  }
  close() {
    this.closed = true;
  }
}

class Rpc implements RpcPort {
  constructor(
    private readonly fingerprint: string,
    readonly session: Session,
    private readonly chainId = "eip155:1",
  ) {}
  getChainId() {
    return this.chainId;
  }
  getConfigFingerprint() {
    return this.fingerprint;
  }
  probe(): Promise<readonly RpcEndpointHealth[]> {
    return Promise.resolve([]);
  }
  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }
  getActiveEndpointId(): string | null {
    return "test";
  }
  cancelPending() {}
  async openReadSession(methods: readonly string[]) {
    assert.deepEqual(methods, [
      "eth_getBlockByNumber",
      "eth_call",
      "eth_chainId",
      "eth_getCode",
    ]);
    return this.session;
  }
  async request(): Promise<unknown> {
    throw new Error("outside session");
  }
}

test("coordinator obtains fresh configured-RPC evidence and closes its pinned session", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database as never);
  await admitSecretAccount(
    database as never,
    createSecretAccount({
      type: "seed",
      address: OWNER,
      vaultId: "1".repeat(32),
      derivationPath: "m/44'/60'/0'/0/0",
    }),
  );
  const chain = (await readEvmChainRegistry(database as never)).selected;
  const rpc = new Rpc(
    computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    new Session(),
  );
  const preflight = await buildAdmittedEarnWorkflowPreflight(
    database as never,
    rpc,
    {
      vaultId: "ethereum-yvusds-1",
      variantId: "direct",
      action: "deposit",
      stage: "single",
      amountBaseUnits: "7",
    },
    "action",
    () => 1_000,
    undefined,
    { metadata: metadata() },
  );
  assert.equal(preflight.confirmable, false);
  assert.equal(preflight.anchor.hash, HASH);
  assert.ok(
    rpc.session.calls.filter((method) => method === "eth_getBlockByNumber")
      .length >= 2,
  );
  assert.equal(rpc.session.closed, true);
  sqlite.close();
});

test("coordinator preserves zero-allowance evidence for automatic approval planning", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database as never);
  await admitSecretAccount(
    database as never,
    createSecretAccount({
      type: "seed",
      address: OWNER,
      vaultId: "5".repeat(32),
      derivationPath: "m/44'/60'/0'/0/0",
    }),
  );
  const chain = (await readEvmChainRegistry(database as never)).selected;
  const rpc = new Rpc(
    computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    new Session("0x1", 18, 0),
  );
  await assert.rejects(
    buildAdmittedEarnWorkflowPreflight(
      database as never,
      rpc,
      {
        vaultId: "ethereum-yvusds-1",
        variantId: "direct",
        action: "deposit",
        stage: "single",
        amountBaseUnits: "7",
      },
      "approval-reset",
      () => 1_000,
      undefined,
      { metadata: metadata() },
    ),
    (error) =>
      error instanceof EarnWorkflowPreflightError &&
      error.code === "evidence-mismatch",
  );
  sqlite.close();
});

test("new capital needs fresh matching Kong eligibility but an exit does not", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database as never);
  await admitSecretAccount(
    database as never,
    createSecretAccount({
      type: "seed",
      address: OWNER,
      vaultId: "2".repeat(32),
      derivationPath: "m/44'/60'/0'/0/0",
    }),
  );
  const chain = (await readEvmChainRegistry(database as never)).selected;
  const rpc = new Rpc(
    computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    new Session(),
  );
  await assert.rejects(
    buildAdmittedEarnWorkflowPreflight(
      database as never,
      rpc,
      {
        vaultId: "ethereum-yvusds-1",
        variantId: "direct",
        action: "deposit",
        stage: "single",
        amountBaseUnits: "7",
      },
      "action",
      () => 1_000,
    ),
    /metadata-unavailable/u,
  );
  await assert.doesNotReject(
    buildAdmittedEarnWorkflowPreflight(
      database as never,
      rpc,
      {
        vaultId: "ethereum-yvusds-1",
        variantId: "direct",
        action: "withdraw",
        stage: "redeem",
        amountBaseUnits: "7",
      },
      "action",
      () => 1_000,
    ),
  );
  sqlite.close();
});

test("coordinator preserves fixed Base and legacy Katana exit authority", async () => {
  for (const [chainId, rpcChainId, vaultId, decimals] of [
    ["eip155:8453", "0x2105", "base-yvusdc-h", 6],
    ["eip155:747474", "0xb67f2", "katana-yvvbeth", 18],
  ] as const) {
    const sqlite = new DatabaseSync(":memory:");
    const database = adapter(sqlite);
    await migratePublicDatabase(database as never);
    if (chainId === "eip155:747474") {
      await saveEvmChainConfig(
        database as never,
        createEvmChain({
          id: chainId,
          name: "Katana",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcEndpoints: [
            { id: "rpc-1", url: "https://katana.example/", enabled: true },
          ],
          source: "custom",
          enabled: true,
          testnet: false,
        }),
      );
    }
    await admitSecretAccount(
      database as never,
      createSecretAccount({
        type: "seed",
        address: OWNER,
        vaultId: (decimals === 6 ? "3" : "4").repeat(32),
        derivationPath: "m/44'/60'/0'/0/0",
      }),
    );
    sqlite.exec(
      `UPDATE chains SET enabled = 1 WHERE id = '${chainId}'; UPDATE wallet_settings SET selected_chain_id = '${chainId}' WHERE singleton = 1;`,
    );
    const chain = (await readEvmChainRegistry(database as never)).selected;
    const rpc = new Rpc(
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
      new Session(rpcChainId, decimals),
      chain.id,
    );
    const preflight = await buildAdmittedEarnWorkflowPreflight(
      database as never,
      rpc,
      {
        vaultId,
        variantId: "direct",
        action: "withdraw",
        stage: "redeem",
        amountBaseUnits: "7",
      },
      "action",
      () => 1_000,
    );
    assert.equal(preflight.chainId, chainId);
    assert.equal(preflight.step.chainId, chainId);
    assert.equal(rpc.session.closed, true);
    sqlite.close();
  }
});
