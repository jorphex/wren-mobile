import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, toBeHex, Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  saveEvmChainConfig,
  setEvmChainEnabled,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  beginTransactionReview,
  beginTransactionSubmission,
  markTransactionSubmissionUncertain,
  markTransactionSubmitted,
  readTransactionOperation,
  recordSignedTransaction,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import { activityAssetChangePresentation } from "../components/activity/activityAssetPresentation";
import type {
  RpcEndpointHealth,
  RpcPort,
  RpcReadSession,
  RpcReadSessionOptions,
} from "../ports/rpc";
import { readActivityDetail } from "./activityDetail";
import {
  listPublicTransactionActivity,
  refreshPublicTransactionActivity,
  TransactionActivityObserverError,
  type PublicTransactionActivity,
  type TransactionActivityReadPorts,
} from "./transactionActivity";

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

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const signerId = `local:${"ab".repeat(16)}:${signer.address.toLowerCase()}`;
const operationId = `txop:${"56".repeat(16)}`;
const unsignedTransaction = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 7,
  to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  value: 1n,
  gasLimit: 21_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
  accessList: [],
}).unsignedSerialized;
const signedTransaction = Transaction.from(unsignedTransaction);
signedTransaction.signature = signer.signingKey.sign(
  signedTransaction.unsignedHash,
);
const rawTransaction = signedTransaction.serialized;
const transactionHash = keccak256(rawTransaction) as `0x${string}`;
const receiptHash = `0x${"77".repeat(32)}`;

function chainFingerprint(chain: EvmChainConfig): `0x${string}` {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

interface Fixture {
  readonly sqlite: DatabaseSync;
  readonly database: SQLiteDatabase;
  readonly chain: EvmChainConfig;
  readonly operation: TransactionOperation;
}

async function fixture(
  transaction = signedTransaction,
  profile: TransactionOperation["profile"] = "native-transfer-type2-v1",
): Promise<Fixture> {
  const { hash } = transaction;
  assert.ok(hash);
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const registry = await readEvmChainRegistry(database);
  const chain = registry.chains.find(
    (candidate) => candidate.id === "eip155:1",
  );
  assert.ok(chain);
  const reviewing = await beginTransactionReview(database, {
    operationId,
    profile,
    chainId: chain.id,
    configFingerprint: chainFingerprint(chain),
    preflightFingerprint: `0x${"34".repeat(32)}`,
    signerId,
    signerAddress: signer.address,
    unsignedTransaction: transaction.unsignedSerialized,
    createdAt: 100,
    updatedAt: 100,
  });
  const operation = await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: reviewing.updatedAt,
    rawTransaction: transaction.serialized,
    hash,
    updatedAt: 101,
  });
  return { sqlite, database, chain, operation };
}

async function makeUncertain(value: Fixture): Promise<TransactionOperation> {
  const submitting = await beginTransactionSubmission(value.database, {
    operationId,
    expectedState: "signed",
    expectedUpdatedAt: 101,
    updatedAt: 102,
  });
  return markTransactionSubmissionUncertain(value.database, {
    operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 103,
  });
}

type Reply = (
  method: string,
  params: unknown,
  call: number,
) => Promise<unknown> | unknown;

class FakeReadPort implements RpcPort {
  cancelCalls = 0;
  closeCalls = 0;
  readonly requests: { readonly method: string; readonly params: unknown }[] =
    [];
  allowedMethods: readonly string[] | null = null;
  options: RpcReadSessionOptions | undefined;

  constructor(
    private readonly chain: EvmChainConfig,
    private readonly reply: Reply,
    private readonly fingerprintOverride?: string,
  ) {}

  getChainId(): string {
    return this.chain.id;
  }
  getConfigFingerprint(): string {
    return this.fingerprintOverride ?? chainFingerprint(this.chain);
  }
  probe(): Promise<readonly RpcEndpointHealth[]> {
    return Promise.resolve([]);
  }
  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }
  getActiveEndpointId(): string | null {
    return null;
  }
  cancelPending(): void {
    this.cancelCalls += 1;
  }
  async openReadSession(
    allowedMethods: readonly string[],
    options?: RpcReadSessionOptions,
  ): Promise<RpcReadSession> {
    this.allowedMethods = Object.freeze([...allowedMethods]);
    this.options = options;
    return {
      request: async (method, params) => {
        const call = this.requests.length;
        this.requests.push({ method, params });
        return this.reply(method, params, call);
      },
      close: () => {
        this.closeCalls += 1;
      },
    };
  }
  request(method: string, params?: unknown): Promise<unknown> {
    return Promise.resolve(this.reply(method, params, this.requests.length));
  }
}

function ports(
  read: FakeReadPort,
  seen: EvmChainConfig[] = [],
): TransactionActivityReadPorts {
  return {
    createReadPort(chain) {
      seen.push(chain);
      return read;
    },
  };
}

function receipt(status: "0x0" | "0x1" = "0x1") {
  return {
    transactionHash,
    blockHash: receiptHash,
    blockNumber: "0x64",
    status,
  };
}

const receivedToken = `0x${"ab".repeat(20)}`;

function tokenReceipt(amount: bigint) {
  return {
    ...receipt(),
    logs: [
      {
        ...receipt(),
        address: receivedToken,
        logIndex: "0x0",
        topics: [
          "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
          `0x${"00".repeat(32)}`,
          `0x${signer.address.slice(2).toLowerCase().padStart(64, "0")}`,
        ],
        data: toBeHex(amount, 32),
      },
    ],
  };
}

function confirmedReply(method: string, _params: unknown, call: number) {
  if (method === "eth_getTransactionReceipt") return receipt();
  if (method === "eth_getBlockByNumber" && call === 1) {
    return { number: "0x64", hash: receiptHash };
  }
  if (method === "eth_getBlockByNumber") {
    return { number: "0x64", hash: receiptHash };
  }
  throw new Error("unexpected activity request");
}

function assertObserverError(code: TransactionActivityObserverError["code"]) {
  return (error: unknown) => {
    assert.ok(error instanceof TransactionActivityObserverError);
    assert.equal(error.code, code);
    return true;
  };
}

describe("public transaction activity observer", () => {
  test("detail reads signer-relative changes from the same canonical receipt", async () => {
    const value = await fixture();
    try {
      await makeUncertain(value);
      const read = new FakeReadPort(value.chain, (method, params, call) =>
        method === "eth_getTransactionReceipt"
          ? tokenReceipt(9n)
          : confirmedReply(method, params, call),
      );
      const snapshot = await readActivityDetail(value.database, operationId, {
        dependencies: { createReadPort: () => read, nowMs: () => 1_000 },
      });
      assert.equal(snapshot.detail?.status, "confirmed");
      assert.deepEqual(snapshot.detail?.balanceChanges, {
        tokens: [{ token: receivedToken, delta: "9" }],
      });
      assert.equal(read.requests.length, 4);
      assert.ok(snapshot.detail);
      const changes = activityAssetChangePresentation(snapshot.detail);
      assert.deepEqual(
        changes.rows.map(({ label }) => label),
        ["You send", "You receive"],
      );
      assert.equal(changes.note, undefined);

      const previous = await refreshPublicTransactionActivity(
        value.database,
        operationId,
        ports(read),
        {
          includeBalanceChanges: true,
          nowMs: () => 1_000,
        },
      );
      const stale = await refreshPublicTransactionActivity(
        value.database,
        operationId,
        ports(
          new FakeReadPort(value.chain, () => {
            throw new Error("RPC unavailable");
          }),
        ),
        { previous, includeBalanceChanges: true },
      );
      assert.equal(stale.freshness, "stale");
      assert.deepEqual(stale.balanceChanges, previous.balanceChanges);

      const reorged = await refreshPublicTransactionActivity(
        value.database,
        operationId,
        ports(new FakeReadPort(value.chain, () => null)),
        { previous: stale, includeBalanceChanges: true },
      );
      assert.equal(reorged.activity.status, "reorged");
      assert.equal(reorged.balanceChanges, undefined);
    } finally {
      value.sqlite.close();
    }
  });

  test("keeps confirmation and withholds inconsistent receipt asset movements", async () => {
    const value = await fixture();
    try {
      await makeUncertain(value);
      const read = new FakeReadPort(value.chain, (method, params, call) =>
        method === "eth_getTransactionReceipt"
          ? tokenReceipt(call === 0 ? 9n : 13n)
          : confirmedReply(method, params, call),
      );
      const snapshot = await readActivityDetail(value.database, operationId, {
        dependencies: { createReadPort: () => read, nowMs: () => 1_000 },
      });
      assert.equal(snapshot.detail?.status, "confirmed");
      assert.equal(snapshot.detail?.balanceChanges, undefined);
      assert.equal(read.requests.length, 4);
    } finally {
      value.sqlite.close();
    }
  });

  test("keeps zero token movement only when both receipt reads agree on the token", async () => {
    const accountWord = signer.address.slice(2).toLowerCase().padStart(64, "0");
    const transaction = Transaction.from(unsignedTransaction);
    transaction.to = receivedToken;
    transaction.data = `0xa9059cbb${accountWord}${toBeHex(9n, 32).slice(2)}`;
    transaction.gasLimit = 60_000n;
    transaction.value = 0n;
    transaction.signature = signer.signingKey.sign(transaction.unsignedHash);
    const identity = { ...receipt(), transactionHash: transaction.hash };
    const value = await fixture(transaction, "erc20-transfer-type2-v1");
    try {
      await makeUncertain(value);
      for (const conflicting of [false, true]) {
        const read = new FakeReadPort(value.chain, (method, params, call) =>
          method === "eth_getTransactionReceipt"
            ? {
                ...identity,
                logs: [
                  {
                    ...identity,
                    address:
                      conflicting && call !== 0
                        ? `0x${"ac".repeat(20)}`
                        : receivedToken,
                    logIndex: "0x0",
                    topics: [
                      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
                      `0x${accountWord}`,
                      `0x${accountWord}`,
                    ],
                    data: toBeHex(9n, 32),
                  },
                ],
              }
            : confirmedReply(method, params, call),
        );
        const { detail } = await readActivityDetail(
          value.database,
          operationId,
          {
            dependencies: { createReadPort: () => read, nowMs: () => 1_000 },
          },
        );
        assert.equal(detail?.status, "confirmed");
        assert.deepEqual(
          detail.balanceChanges,
          conflicting
            ? undefined
            : { tokens: [], zeroTokenChanges: [receivedToken] },
        );
        const presentation = activityAssetChangePresentation(detail);
        assert.deepEqual(presentation.rows, []);
        assert.equal(
          presentation.note,
          conflicting
            ? "No balance changes could be determined from this receipt."
            : "No token balance changes observed. Native balance change is unavailable from this receipt.",
        );
      }
    } finally {
      value.sqlite.close();
    }
  });

  test("lists only validated signed transaction rows newest first", async () => {
    const value = await fixture();
    await beginTransactionReview(value.database, {
      operationId: `txop:${"57".repeat(16)}`,
      profile: "native-transfer-type2-v1",
      chainId: value.chain.id,
      configFingerprint: chainFingerprint(value.chain),
      preflightFingerprint: `0x${"35".repeat(32)}`,
      signerId,
      signerAddress: signer.address,
      unsignedTransaction,
      createdAt: 102,
      updatedAt: 102,
    });

    const activity = await listPublicTransactionActivity(value.database);
    assert.equal(activity.length, 1);
    assert.equal(activity[0]?.activity.operationId, operationId);
    assert.equal(activity[0]?.activity.status, "signed");
    assert.equal(activity[0]?.freshness, "durable-only");
    assert.equal(activity[0]?.observedConfigFingerprint, null);
    assert.ok(Object.isFrozen(activity));
    assert.ok(Object.isFrozen(activity[0]));
    value.sqlite.close();
  });

  test("does not open a port for a signed transaction that was never submitted", async () => {
    const value = await fixture();
    let factoryCalls = 0;
    const observed = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      {
        createReadPort() {
          factoryCalls += 1;
          throw new Error("must not run");
        },
      },
    );
    assert.equal(observed.activity.status, "signed");
    assert.equal(observed.freshness, "durable-only");
    assert.equal(factoryCalls, 0);
    value.sqlite.close();
  });

  test("uses one exact pinned session and releases stable canonical receipt evidence", async () => {
    const value = await fixture();
    await makeUncertain(value);
    await setEvmChainEnabled(value.database, "eip155:11155111", true);
    await setSelectedEvmChain(value.database, "eip155:11155111");
    const read = new FakeReadPort(value.chain, confirmedReply);
    const seen: EvmChainConfig[] = [];

    const observed = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(read, seen),
      { nowMs: () => 1_000 },
    );

    assert.equal(observed.activity.status, "confirmed");
    assert.equal(observed.activity.confirmations, 1n);
    assert.equal(observed.activity.receipt?.blockHash, receiptHash);
    assert.equal(observed.freshness, "fresh");
    assert.equal(
      observed.observedConfigFingerprint,
      chainFingerprint(value.chain),
    );
    assert.equal(seen[0]?.id, "eip155:1");
    assert.ok(value.operation.rpcReference);
    assert.deepEqual(
      read.options?.referenceBlock,
      value.operation.rpcReference,
    );
    assert.deepEqual(read.allowedMethods, [
      "eth_getTransactionReceipt",
      "eth_getTransactionByHash",
      "eth_getBlockByNumber",
    ]);
    assert.deepEqual(read.requests, [
      {
        method: "eth_getTransactionReceipt",
        params: [transactionHash],
      },
      {
        method: "eth_getBlockByNumber",
        params: ["0x64", false],
      },
      {
        method: "eth_getBlockByNumber",
        params: ["latest", false],
      },
      {
        method: "eth_getTransactionReceipt",
        params: [transactionHash],
      },
    ]);
    assert.equal(read.closeCalls, 1);
    assert.equal(read.cancelCalls, 1);
    value.sqlite.close();
  });

  test("uses only an exact transaction lookup when an uncertain receipt is absent", async () => {
    const value = await fixture();
    await makeUncertain(value);
    const read = new FakeReadPort(value.chain, (method) => {
      if (method === "eth_getTransactionReceipt") return null;
      if (method === "eth_getTransactionByHash") {
        return {
          hash: transactionHash,
          blockHash: null,
          blockNumber: null,
          transactionIndex: null,
        };
      }
      throw new Error("unexpected activity request");
    });

    const observed = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(read),
      { nowMs: () => 1_000 },
    );
    assert.equal(observed.activity.status, "submitted");
    assert.deepEqual(
      read.requests.map(({ method }) => method),
      ["eth_getTransactionReceipt", "eth_getTransactionByHash"],
    );
    assert.equal(
      (await readTransactionOperation(value.database, operationId))?.state,
      "submission-uncertain",
    );
    value.sqlite.close();
  });

  test("retains only matching prior evidence as stale on RPC or parser failure", async () => {
    const value = await fixture();
    await makeUncertain(value);
    const prior = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, confirmedReply)),
      { nowMs: () => 1_000 },
    );
    const operationBefore = await readTransactionOperation(
      value.database,
      operationId,
    );
    const malformed = new FakeReadPort(value.chain, () => ({
      transactionHash: `0x${"00".repeat(32)}`,
    }));

    const stale = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(malformed),
      { previous: prior, nowMs: () => 1_100 },
    );
    assert.equal(stale.freshness, "stale");
    assert.notEqual(stale.activity, prior.activity);
    assert.deepEqual(stale.activity, prior.activity);
    assert.deepEqual(
      await readTransactionOperation(value.database, operationId),
      operationBefore,
    );

    const staleAgain = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, () => Promise.reject(new Error()))),
      { previous: stale },
    );
    assert.equal(staleAgain.freshness, "stale");
    assert.deepEqual(staleAgain.activity, stale.activity);

    const unrelated: PublicTransactionActivity = Object.freeze({
      ...prior,
      operationConfigFingerprint: `0x${"00".repeat(32)}`,
    });
    const durable = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, () => Promise.reject(new Error()))),
      { previous: unrelated },
    );
    assert.equal(durable.freshness, "durable-only");
    assert.equal(durable.activity.status, "uncertain");
    value.sqlite.close();
  });

  test("accepts only observer-issued prior evidence and never invokes copy getters", async () => {
    const value = await fixture();
    await makeUncertain(value);
    const prior = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, confirmedReply)),
      { nowMs: () => 1_000 },
    );
    const failingPorts = () =>
      ports(new FakeReadPort(value.chain, () => Promise.reject(new Error())));

    let getterCalls = 0;
    const accessor = Object.defineProperties(
      {},
      {
        activity: {
          enumerable: true,
          get() {
            getterCalls += 1;
            return prior.activity;
          },
        },
        operationConfigFingerprint: {
          enumerable: true,
          value: prior.operationConfigFingerprint,
        },
        observedConfigFingerprint: {
          enumerable: true,
          value: prior.observedConfigFingerprint,
        },
        freshness: { enumerable: true, value: prior.freshness },
      },
    ) as PublicTransactionActivity;
    const accessorResult = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      failingPorts(),
      { previous: accessor },
    );
    assert.equal(getterCalls, 0);
    assert.equal(accessorResult.freshness, "durable-only");

    let ordinaryReads = 0;
    const proxy = new Proxy(prior, {
      get() {
        ordinaryReads += 1;
        throw new Error("ordinary property access is forbidden");
      },
    }) as PublicTransactionActivity;
    const proxyResult = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      failingPorts(),
      { previous: proxy },
    );
    assert.equal(ordinaryReads, 0);
    assert.equal(proxyResult.freshness, "durable-only");
    assert.equal(proxyResult.activity.status, "uncertain");

    assert.ok(prior.activity.receipt);
    const copiedConfirmed = Object.freeze({
      activity: Object.freeze({
        ...prior.activity,
        receipt: Object.freeze({ ...prior.activity.receipt }),
      }),
      operationConfigFingerprint: prior.operationConfigFingerprint,
      observedConfigFingerprint: prior.observedConfigFingerprint,
      freshness: "stale" as const,
    });
    const copiedResult = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      failingPorts(),
      { previous: copiedConfirmed },
    );
    assert.equal(copiedResult.freshness, "durable-only");
    assert.equal(copiedResult.activity.status, "uncertain");

    const alteredLocalField = Object.freeze({
      ...copiedConfirmed,
      activity: Object.freeze({
        ...copiedConfirmed.activity,
        to: signer.address,
      }),
    });
    const alteredResult = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      failingPorts(),
      { previous: alteredLocalField },
    );
    assert.equal(alteredResult.freshness, "durable-only");
    assert.equal(alteredResult.activity.to, signedTransaction.to);
    value.sqlite.close();
  });

  test("rebases stale display on a newer durable outbox transition", async () => {
    const value = await fixture();
    const uncertain = await makeUncertain(value);
    const prior = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, () => null)),
      { nowMs: () => 1_000 },
    );
    assert.equal(prior.activity.status, "uncertain");
    const submitting = await beginTransactionSubmission(value.database, {
      operationId,
      expectedState: "submission-uncertain",
      expectedUpdatedAt: uncertain.updatedAt,
      updatedAt: 104,
    });
    await markTransactionSubmitted(value.database, {
      operationId,
      expectedUpdatedAt: submitting.updatedAt,
      updatedAt: 105,
    });

    const stale = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, () => Promise.reject(new Error()))),
      { previous: prior },
    );
    assert.equal(stale.freshness, "stale");
    assert.equal(stale.activity.status, "submitted");
    assert.equal(stale.activity.updatedAt, 105);
    value.sqlite.close();
  });

  test("returns durable-only when the operation chain is disabled or changes during observation", async () => {
    const disabled = await fixture();
    await makeUncertain(disabled);
    await setEvmChainEnabled(disabled.database, "eip155:11155111", true);
    await setSelectedEvmChain(disabled.database, "eip155:11155111");
    await setEvmChainEnabled(disabled.database, "eip155:1", false);
    let factoryCalls = 0;
    const disabledResult = await refreshPublicTransactionActivity(
      disabled.database,
      operationId,
      {
        createReadPort() {
          factoryCalls += 1;
          throw new Error("must not run");
        },
      },
    );
    assert.equal(disabledResult.freshness, "durable-only");
    assert.equal(factoryCalls, 0);
    disabled.sqlite.close();

    const changed = await fixture();
    await makeUncertain(changed);
    let observerTransactions = 0;
    const observedDatabase = {
      ...changed.database,
      async withExclusiveTransactionAsync(
        operation: (transaction: SQLiteDatabase) => Promise<void>,
      ) {
        observerTransactions += 1;
        return changed.database.withExclusiveTransactionAsync(operation);
      },
    } as SQLiteDatabase;
    let changedConfig = false;
    const read = new FakeReadPort(changed.chain, async (method) => {
      if (!changedConfig) {
        changedConfig = true;
        await saveEvmChainConfig(changed.database, {
          ...changed.chain,
          rpcEndpoints: [
            {
              id: "changed",
              url: "https://changed.example/rpc",
              enabled: true,
            },
          ],
        });
      }
      if (method === "eth_getTransactionReceipt") return null;
      throw new Error("unexpected activity request");
    });
    const changedResult = await refreshPublicTransactionActivity(
      observedDatabase,
      operationId,
      ports(read),
    );
    assert.equal(changedResult.freshness, "durable-only");
    assert.equal(changedResult.observedConfigFingerprint, null);
    assert.equal(observerTransactions, 3);
    changed.sqlite.close();
  });

  test("does not carry prior RPC evidence across a configuration change", async () => {
    const value = await fixture();
    await makeUncertain(value);
    const prior = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(value.chain, confirmedReply)),
      { nowMs: () => 1_000 },
    );
    assert.equal(prior.freshness, "fresh");

    await saveEvmChainConfig(value.database, {
      ...value.chain,
      rpcEndpoints: [
        {
          id: "replacement",
          url: "https://replacement.example/rpc",
          enabled: true,
        },
      ],
    });
    const registry = await readEvmChainRegistry(value.database);
    const replacement = registry.chains.find(
      (candidate) => candidate.id === value.chain.id,
    );
    assert.ok(replacement);

    const observed = await refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(new FakeReadPort(replacement, () => Promise.reject(new Error()))),
      { previous: prior },
    );
    assert.equal(observed.freshness, "durable-only");
    assert.equal(observed.activity.status, "uncertain");
    assert.equal(observed.observedConfigFingerprint, null);
    value.sqlite.close();
  });

  test("rejects overlap and cancellation while closing and cancelling work", async () => {
    const value = await fixture();
    await makeUncertain(value);
    let rejectPending!: (error: Error) => void;
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    const read = new FakeReadPort(value.chain, () => {
      requestStarted();
      return new Promise<unknown>((_, reject) => {
        rejectPending = reject;
      });
    });
    const controller = new AbortController();
    const pending = refreshPublicTransactionActivity(
      value.database,
      operationId,
      ports(read),
      { signal: controller.signal },
    );
    await started;
    await assert.rejects(
      () =>
        refreshPublicTransactionActivity(
          value.database,
          operationId,
          ports(read),
        ),
      assertObserverError("refresh-active"),
    );
    controller.abort();
    rejectPending(new Error("cancelled transport"));
    await assert.rejects(() => pending, assertObserverError("cancelled"));
    assert.equal(read.closeCalls >= 1, true);
    assert.equal(read.cancelCalls >= 1, true);
    value.sqlite.close();
  });
});
