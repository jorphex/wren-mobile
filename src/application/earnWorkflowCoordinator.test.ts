import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { createSecretAccount } from "../domain/account";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import { buildAdmittedEarnWorkflowPreflight } from "./earnWorkflowCoordinator";

const OWNER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH = `0x${"ab".repeat(32)}` as const;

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
  async request(method: string): Promise<unknown> {
    this.calls.push(method);
    if (method === "eth_getBlockByNumber")
      return { number: "0x10", hash: HASH };
    if (method === "eth_chainId") return "0x1";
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
  ) {}
  getChainId() {
    return "eip155:1";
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
