import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { createSecretAccount } from "../domain/account";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  readEip7702Awareness,
  type Eip7702AwarenessDependencies,
} from "./eip7702Awareness";

const ADDRESS = "0x000000000000000000000000000000000000dEaD";
const DELEGATE = "0x1234567890abcdef1234567890abcdef12345678";
const DESIGNATOR = `0xef0100${DELEGATE.slice(2)}`;
const HASH = `0x${"a".repeat(64)}`;

function sqliteAdapter(raw: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      raw.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        raw.exec("COMMIT");
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

type RpcCall = Readonly<{ readonly method: string; readonly params: unknown }>;

class FakeSession implements RpcReadSession {
  readonly calls: RpcCall[] = [];
  closed = false;

  constructor(
    private readonly replies: readonly unknown[],
    private readonly onRequest?: (call: RpcCall) => Promise<void> | void,
  ) {}

  async request(method: string, params?: unknown): Promise<unknown> {
    const call = Object.freeze({ method, params });
    this.calls.push(call);
    await this.onRequest?.(call);
    const reply = this.replies[this.calls.length - 1];
    if (reply instanceof Error) throw reply;
    return reply;
  }

  close(): void {
    this.closed = true;
  }
}

class FakeRpc implements RpcPort {
  allowedMethods: readonly string[] = [];
  cancelCount = 0;

  constructor(readonly session: FakeSession) {}

  getChainId() {
    return "eip155:1";
  }

  getConfigFingerprint() {
    return computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [
        {
          id: "rpc-1",
          url: "https://ethereum-rpc.publicnode.com",
          enabled: true,
        },
      ],
    });
  }

  probe(): Promise<readonly RpcEndpointHealth[]> {
    return Promise.resolve([]);
  }

  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }

  getActiveEndpointId(): string | null {
    return "rpc-1";
  }

  cancelPending() {
    this.cancelCount += 1;
  }

  async openReadSession(methods: readonly string[]) {
    this.allowedMethods = methods;
    return this.session;
  }

  async request(): Promise<unknown> {
    throw new Error("ordinary RPC request must not be used");
  }
}

async function fixture() {
  const raw = new DatabaseSync(":memory:");
  const database = sqliteAdapter(raw);
  await migratePublicDatabase(database as never);
  const account = createSecretAccount({
    type: "seed",
    address: ADDRESS,
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/0'/0/0",
  });
  await admitSecretAccount(database as never, account);
  return { account, database, raw };
}

function anchor() {
  return { number: "0x10", hash: HASH };
}

test("reads one first delegate hop from one anchored configured-RPC session", async () => {
  const { account, database } = await fixture();
  const session = new FakeSession([
    anchor(),
    DESIGNATOR,
    "0x6000",
    "0x1",
    anchor(),
  ]);
  const rpc = new FakeRpc(session);
  const dependencies: Eip7702AwarenessDependencies = { createRpc: () => rpc };

  const observation = await readEip7702Awareness(database, account.id, {
    dependencies,
  });

  assert.equal(observation.status, "delegated");
  assert.equal(
    observation.status === "delegated" ? observation.delegate : undefined,
    "0x1234567890AbcdEF1234567890aBcdef12345678",
  );
  assert.deepEqual(rpc.allowedMethods, [
    "eth_getBlockByNumber",
    "eth_getCode",
    "eth_chainId",
  ]);
  assert.deepEqual(
    session.calls.map(({ method }) => method),
    [
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getCode",
      "eth_chainId",
      "eth_getBlockByNumber",
    ],
  );
  assert.deepEqual(session.calls[1]?.params, [
    ADDRESS.toLowerCase(),
    {
      blockHash: HASH,
      requireCanonical: true,
    },
  ]);
  assert.deepEqual(session.calls[2]?.params, [
    DELEGATE,
    {
      blockHash: HASH,
      requireCanonical: true,
    },
  ]);
  assert.equal(session.closed, true);
  assert.equal(rpc.cancelCount, 1);
});

test("does not follow a nested delegate and distinguishes empty delegate code", async () => {
  const { account, database } = await fixture();
  const nested = new FakeSession([
    anchor(),
    DESIGNATOR,
    DESIGNATOR,
    "0x1",
    anchor(),
  ]);
  const nestedRpc = new FakeRpc(nested);
  const nestedObservation = await readEip7702Awareness(database, account.id, {
    dependencies: { createRpc: () => nestedRpc },
  });
  assert.equal(nestedObservation.status, "nested");
  assert.equal(
    nested.calls.filter(({ method }) => method === "eth_getCode").length,
    2,
  );

  const empty = new FakeSession([anchor(), DESIGNATOR, "0x", "0x1", anchor()]);
  const emptyObservation = await readEip7702Awareness(database, account.id, {
    dependencies: { createRpc: () => new FakeRpc(empty) },
  });
  assert.equal(emptyObservation.status, "empty-delegate-code");
});

test("fails closed and clears the pinned session when canonical evidence or authority changes", async () => {
  const { account, database, raw } = await fixture();
  const drifted = new FakeSession([
    anchor(),
    DESIGNATOR,
    "0x6000",
    "0x1",
    { number: "0x10", hash: `0x${"b".repeat(64)}` },
  ]);
  const driftRpc = new FakeRpc(drifted);
  await assert.rejects(() =>
    readEip7702Awareness(database, account.id, {
      dependencies: { createRpc: () => driftRpc },
    }),
  );
  assert.equal(drifted.closed, true);

  const changed = new FakeSession(
    [anchor(), DESIGNATOR, "0x6000", "0x1", anchor()],
    (call) => {
      if (call.method === "eth_chainId") {
        raw.prepare("DELETE FROM accounts WHERE id = ?").run(account.id);
      }
    },
  );
  await assert.rejects(() =>
    readEip7702Awareness(database, account.id, {
      dependencies: { createRpc: () => new FakeRpc(changed) },
    }),
  );
  assert.equal(changed.closed, true);
});

test("aborts before publishing an observation", async () => {
  const { account, database } = await fixture();
  let release: (() => void) | undefined;
  let started: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const readingCode = new Promise<void>((resolve) => {
    started = resolve;
  });
  const session = new FakeSession(
    [anchor(), DESIGNATOR, "0x6000", "0x1", anchor()],
    async (call) => {
      if (call.method === "eth_getCode") {
        started?.();
        await pending;
      }
    },
  );
  const controller = new AbortController();
  const read = readEip7702Awareness(database, account.id, {
    dependencies: { createRpc: () => new FakeRpc(session) },
    signal: controller.signal,
  });
  await readingCode;
  controller.abort();
  release?.();
  await assert.rejects(() => read);
  assert.equal(session.closed, true);
});
