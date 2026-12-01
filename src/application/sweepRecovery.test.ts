import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { Transaction, Wallet } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  saveEvmChainConfig,
} from "../adapters/sqlite/chains";
import {
  admitSweepReviewAndCall,
  readSweepOperation,
} from "../adapters/sqlite/sweepOperations";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  beginTransactionReview,
  beginTransactionSubmission,
  markTransactionSubmissionUncertain,
  readTransactionOperation,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import {
  createSweepEvidence,
  snapshotSweepSelection,
  type SweepEvidence,
} from "../domain/sweep";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import { recoverAdmittedSweepOperations } from "./sweepRecovery";

const SIGNER = new Wallet(
  "0xac0974bec39a17e36c1d19d4a2e9eb0ce3606eb48b7c4d8f7e53f3d6c92c6f12",
);
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TOKEN = "0x00000000000000000000000000000000000000A1";
const SWEEP_ID = `sweep:${"1".repeat(32)}` as const;
const BLOCK_HASH = `0x${"c".repeat(64)}` as const;

function adapter(sqlite: DatabaseSync): SQLiteDatabase {
  const value = {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = sqlite.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = sqlite.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = sqlite.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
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
  return value as unknown as SQLiteDatabase;
}

function evidence(chainId: `eip155:${string}` = "eip155:1"): SweepEvidence {
  return createSweepEvidence({
    selection: snapshotSweepSelection({
      account: SIGNER.address,
      chainId,
      recipient: RECIPIENT,
      tokens: [TOKEN],
      includeNative: true,
    }),
    tokenBalances: [7n],
    nativeBalance: 100n,
    fees: [
      { executionMaximumFee: 10n, l1Fee: 0n },
      { executionMaximumFee: 10n, l1Fee: 0n },
    ],
    observedAtMs: 10,
    expiresAtMs: 1000,
  });
}

class Session implements RpcReadSession {
  #index = 0;
  constructor(private readonly replies: readonly unknown[]) {}
  async request(): Promise<unknown> {
    return this.replies[this.#index++];
  }
  close(): void {}
}

class Rpc implements RpcPort {
  constructor(
    private readonly fingerprint: `0x${string}`,
    private readonly session: RpcReadSession,
    private readonly chainId: `eip155:${string}` = "eip155:1",
    private readonly onCancel: () => void = () => undefined,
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
  cancelPending(): void {
    this.onCancel();
  }
  async openReadSession(): Promise<RpcReadSession> {
    return this.session;
  }
  request(): Promise<unknown> {
    throw new Error("ordinary RPC is forbidden");
  }
}

async function admitUncertainSweep(
  database: SQLiteDatabase,
  input: Readonly<{
    value: SweepEvidence;
    sweepId: `sweep:${string}`;
    operationId: `txop:${string}`;
    config: `0x${string}`;
  }>,
): Promise<`0x${string}`> {
  const call = input.value.calls[0]!;
  const unsigned = Transaction.from({
    type: 2,
    chainId: BigInt(input.value.chainId.slice("eip155:".length)),
    nonce: 0,
    to: call.to,
    data: call.data,
    value: call.value,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
  await admitSweepReviewAndCall(database, {
    operation: {
      sweepId: input.sweepId,
      evidence: input.value,
      configFingerprint: input.config,
      createdAt: 20,
    },
    review: {
      operationId: input.operationId,
      profile: ERC20_TRANSFER_TRANSACTION_PROFILE,
      chainId: input.value.chainId,
      configFingerprint: input.config,
      preflightFingerprint: input.value.fingerprint,
      signerId: `local:${"b".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      signerAddress: SIGNER.address,
      unsignedTransaction: unsigned,
      createdAt: 20,
      updatedAt: 20,
    },
    callIndex: 0,
  });
  const transaction = Transaction.from(unsigned);
  transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
  const signed = await recordSignedTransaction(database, {
    operationId: input.operationId,
    expectedUpdatedAt: 20,
    rawTransaction: transaction.serialized,
    hash: transaction.hash!,
    updatedAt: 21,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId: input.operationId,
    expectedState: "signed",
    expectedUpdatedAt: signed.updatedAt,
    updatedAt: 22,
  });
  await markTransactionSubmissionUncertain(database, {
    operationId: input.operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 23,
  });
  return transaction.hash! as `0x${string}`;
}

test("restart reconciles an uncertain exact hash only from a configured-RPC receipt and never starts the suffix", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const value = evidence();
  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  assert.ok(mainnet);
  const config = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  const call = value.calls[0]!;
  const unsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 0,
    to: call.to,
    data: call.data,
    value: call.value,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
  const operationId = `txop:${"2".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: config,
      createdAt: 20,
    },
    review: {
      operationId,
      profile: ERC20_TRANSFER_TRANSACTION_PROFILE,
      chainId: "eip155:1",
      configFingerprint: config,
      preflightFingerprint: value.fingerprint,
      signerId: `local:${"b".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      signerAddress: SIGNER.address,
      unsignedTransaction: unsigned,
      createdAt: 20,
      updatedAt: 20,
    },
    callIndex: 0,
  });
  const transaction = Transaction.from(unsigned);
  transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
  const signed = await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: 20,
    rawTransaction: transaction.serialized,
    hash: transaction.hash!,
    updatedAt: 21,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId,
    expectedState: "signed",
    expectedUpdatedAt: signed.updatedAt,
    updatedAt: 22,
  });
  await markTransactionSubmissionUncertain(database, {
    operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 23,
  });
  await database.execAsync(
    "UPDATE chains SET enabled = 1 WHERE id = 'eip155:11155111'; " +
      "UPDATE wallet_settings SET selected_chain_id = 'eip155:11155111' WHERE singleton = 1;",
  );
  const receipt = {
    transactionHash: transaction.hash!,
    status: "0x1",
    blockNumber: "0x10",
    blockHash: BLOCK_HASH,
  };
  const safe = { number: "0x20", hash: `0x${"d".repeat(64)}` };
  const block = { number: "0x10", hash: BLOCK_HASH };
  const recover = (finalSafe: typeof safe) =>
    recoverAdmittedSweepOperations({
      database,
      createRpc: () =>
        new Rpc(
          config,
          new Session([receipt, safe, block, receipt, finalSafe, block]),
        ),
      nowMs: () => 30,
    });
  const conflicting = await recover({ ...safe, hash: `0x${"e".repeat(64)}` });
  assert.equal(conflicting.reconciled, 0);
  assert.equal(
    (await readSweepOperation(database, SWEEP_ID))?.calls[0]?.receipt,
    "not-observed",
  );
  const count = await recover(safe);
  assert.equal(count.reconciled, 1);
  const persisted = await readSweepOperation(database, SWEEP_ID);
  assert.equal(persisted?.calls[0]?.receipt, "succeeded");
  assert.equal(persisted?.calls.length, 1);
  assert.equal(persisted?.recovery.status, "stopped-requires-fresh-review");
  sqlite.close();
});

test("one recovery pass routes mixed candidates through each persisted configured chain", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  await database.execAsync(
    "UPDATE chains SET enabled = 1 WHERE id = 'eip155:11155111'",
  );
  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  const sepolia = registry.chains.find(
    (chain) => chain.id === "eip155:11155111",
  );
  assert.ok(mainnet);
  assert.ok(sepolia);
  const mainnetConfig = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  const sepoliaConfig = computeRpcConfigFingerprint({
    chainId: sepolia.id,
    endpoints: sepolia.rpcEndpoints,
  }) as `0x${string}`;
  const mainnetSweepId = `sweep:${"4".repeat(32)}` as const;
  const sepoliaSweepId = `sweep:${"5".repeat(32)}` as const;
  const mainnetHash = await admitUncertainSweep(database, {
    value: evidence("eip155:1"),
    sweepId: mainnetSweepId,
    operationId: `txop:${"6".repeat(32)}`,
    config: mainnetConfig,
  });
  const sepoliaHash = await admitUncertainSweep(database, {
    value: evidence("eip155:11155111"),
    sweepId: sepoliaSweepId,
    operationId: `txop:${"7".repeat(32)}`,
    config: sepoliaConfig,
  });
  const seen: string[] = [];
  const receiptReplies = (
    transactionHash: `0x${string}`,
    blockHash: `0x${string}`,
  ) => [
    {
      transactionHash,
      status: "0x1",
      blockNumber: "0x10",
      blockHash,
    },
    { number: "0x20", hash: `0x${"d".repeat(64)}` },
    { number: "0x10", hash: blockHash },
    {
      transactionHash,
      status: "0x1",
      blockNumber: "0x10",
      blockHash,
    },
    { number: "0x20", hash: `0x${"d".repeat(64)}` },
    { number: "0x10", hash: blockHash },
  ];
  const reconciled = await recoverAdmittedSweepOperations({
    database,
    createRpc: (chain) => {
      seen.push(chain.id);
      if (chain.id === "eip155:1") {
        return new Rpc(
          mainnetConfig,
          new Session(receiptReplies(mainnetHash, `0x${"a".repeat(64)}`)),
          chain.id,
        );
      }
      return new Rpc(
        sepoliaConfig,
        new Session(receiptReplies(sepoliaHash, `0x${"b".repeat(64)}`)),
        chain.id,
      );
    },
    nowMs: () => 30,
  });
  assert.equal(reconciled.reconciled, 2);
  assert.deepEqual(seen.sort(), ["eip155:1", "eip155:11155111"].sort());
  assert.equal(
    (await readSweepOperation(database, mainnetSweepId))?.calls[0]?.receipt,
    "succeeded",
  );
  assert.equal(
    (await readSweepOperation(database, sepoliaSweepId))?.calls[0]?.receipt,
    "succeeded",
  );
  sqlite.close();
});

test("a missing receipt allows a fresh Sweep only after a canonical safe nonce advances", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  try {
    await migratePublicDatabase(database);
    const { selected: chain } = await readEvmChainRegistry(database);
    const config = computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }) as `0x${string}`;
    const operationId = `txop:${"2".repeat(32)}` as const;
    const hash = await admitUncertainSweep(database, {
      value: evidence(),
      sweepId: SWEEP_ID,
      operationId,
      config,
    });
    const safe = { number: "0x20", hash: BLOCK_HASH };
    const receipt = {
      transactionHash: hash,
      status: "0x1",
      blockNumber: "0x20",
      blockHash: BLOCK_HASH,
    };
    for (const { replies, consumed } of [
      { replies: [null, safe, "0x0"], consumed: false },
      { replies: [null, safe, "0x1", receipt], consumed: false },
      {
        replies: [
          null,
          safe,
          "0x1",
          null,
          safe,
          { ...safe, hash: `0x${"d".repeat(64)}` },
        ],
        consumed: false,
      },
      {
        replies: [null, safe, "0x1", null, { ...safe, number: "0x1f" }],
        consumed: false,
      },
      {
        replies: [
          null,
          safe,
          "0x1",
          null,
          { ...safe, hash: `0x${"d".repeat(64)}` },
          safe,
        ],
        consumed: false,
      },
      { replies: [null, safe, "0x1", null, safe, safe], consumed: true },
    ]) {
      const requests: [string, unknown][] = [];
      const session: RpcReadSession = {
        async request(method, params) {
          requests.push([method, params]);
          return replies[requests.length - 1];
        },
        close() {},
      };
      const result = await recoverAdmittedSweepOperations({
        database,
        sweepId: SWEEP_ID,
        createRpc: () => new Rpc(config, session),
        nowMs: () => 30,
      });
      assert.deepEqual(result, {
        reconciled: 0,
        nonceConsumedOperationId: consumed ? operationId : null,
      });
      assert.deepEqual(requests[2], [
        "eth_getTransactionCount",
        [SIGNER.address, { blockHash: BLOCK_HASH, requireCanonical: true }],
      ]);
    }
    const operation = await readSweepOperation(database, SWEEP_ID);
    assert.equal(operation?.recovery.status, "receipt-reconciliation-required");
    assert.equal(operation?.calls[0]?.receipt, "not-observed");
    assert.equal(operation?.calls[0]?.transactionHash, hash);
  } finally {
    sqlite.close();
  }
});

test("a saved RPC edit allows a pinned nonce check without settling the old Sweep", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  try {
    await migratePublicDatabase(database);
    const { selected: chain } = await readEvmChainRegistry(database);
    const configFingerprint = (config: typeof chain) =>
      computeRpcConfigFingerprint({
        chainId: config.id,
        endpoints: config.rpcEndpoints,
      }) as `0x${string}`;
    const originalFingerprint = configFingerprint(chain);
    const operationId = `txop:${"2".repeat(32)}` as const;
    const oldHash = await admitUncertainSweep(database, {
      value: evidence(),
      sweepId: SWEEP_ID,
      operationId,
      config: originalFingerprint,
    });
    const saveEndpoint = (url: string) =>
      saveEvmChainConfig(database, {
        ...chain,
        rpcEndpoints: [{ id: "edited", enabled: true, url }],
      });
    const edited = await saveEndpoint("https://rpc.example.com");
    const editedFingerprint = configFingerprint(edited);
    assert.notEqual(editedFingerprint, originalFingerprint);
    let opened = 0;
    const methods: string[] = [];
    const safe = { number: "0x20", hash: BLOCK_HASH };
    let nonce = "0x0";
    let editDuringRead = false;
    const read = {
      database,
      nowMs: () => 30,
      createRpc(current: typeof chain) {
        assert.equal(configFingerprint(current), editedFingerprint);
        opened += 1;
        return new Rpc(editedFingerprint, {
          async request(method, params) {
            methods.push(method);
            if (method === "eth_getBlockByNumber") return safe;
            assert.equal(method, "eth_getTransactionCount");
            assert.deepEqual(params, [
              SIGNER.address,
              { blockHash: BLOCK_HASH, requireCanonical: true },
            ]);
            if (editDuringRead)
              await saveEndpoint("https://other-rpc.example.com");
            return nonce;
          },
          close() {},
        });
      },
    };
    assert.equal((await recoverAdmittedSweepOperations(read)).reconciled, 0);
    assert.equal(opened, 0);
    const inspect = () =>
      recoverAdmittedSweepOperations({ ...read, sweepId: SWEEP_ID });
    assert.equal((await inspect()).nonceConsumedOperationId, null);
    nonce = "0x1";
    const consumed = await inspect();
    assert.deepEqual(consumed, {
      reconciled: 0,
      nonceConsumedOperationId: operationId,
    });
    assert.deepEqual(methods, [
      "eth_getBlockByNumber",
      "eth_getTransactionCount",
      "eth_getBlockByNumber",
      "eth_getTransactionCount",
      "eth_getBlockByNumber",
      "eth_getBlockByNumber",
    ]);
    editDuringRead = true;
    assert.equal((await inspect()).nonceConsumedOperationId, null);

    const operation = await readSweepOperation(database, SWEEP_ID);
    assert.equal(operation?.configFingerprint, originalFingerprint);
    assert.equal(operation?.recovery.status, "receipt-reconciliation-required");
    assert.equal(operation?.calls[0]?.transactionHash, oldHash);
    assert.equal(operation?.calls[0]?.receipt, "not-observed");
  } finally {
    sqlite.close();
  }
});

test("background cancellation fences a late receipt and cancels the active RPC", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  assert.ok(mainnet);
  const config = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  const value = evidence();
  const hash = await admitUncertainSweep(database, {
    value,
    sweepId: SWEEP_ID,
    operationId: `txop:${"2".repeat(32)}`,
    config,
  });
  let resolveLate: ((value: unknown) => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const late = new Promise<unknown>((resolve) => {
    resolveLate = resolve;
  });
  const lateSession: RpcReadSession = {
    request() {
      markStarted?.();
      return late;
    },
    close() {},
  };
  let cancellations = 0;
  const controller = new AbortController();
  const recovery = recoverAdmittedSweepOperations({
    database,
    createRpc: () =>
      new Rpc(config, lateSession, "eip155:1", () => {
        cancellations += 1;
      }),
    nowMs: () => 30,
    signal: controller.signal,
  });
  await started;
  controller.abort();
  resolveLate?.({
    transactionHash: hash,
    status: "0x1",
    blockNumber: "0x10",
    blockHash: BLOCK_HASH,
  });
  assert.equal((await recovery).reconciled, 0);
  assert.ok(cancellations >= 1);
  const persisted = await readSweepOperation(database, SWEEP_ID);
  assert.equal(persisted?.calls[0]?.receipt, "not-observed");
  assert.equal(persisted?.recovery.status, "receipt-reconciliation-required");
  sqlite.close();
});

test("repeated receipt passes never mutate unrelated reviewing or signed outbox rows", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const value = evidence();
  const call = value.calls[0]!;
  const unsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 0,
    to: call.to,
    data: call.data,
    value: call.value,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
  const reviewingId = `txop:${"a".repeat(32)}` as const;
  const signedId = `txop:${"b".repeat(32)}` as const;
  const reviewInput = (operationId: `txop:${string}`) => ({
    operationId,
    profile: ERC20_TRANSFER_TRANSACTION_PROFILE,
    chainId: "eip155:1" as const,
    configFingerprint: `0x${"e".repeat(64)}`,
    preflightFingerprint: `0x${"f".repeat(64)}`,
    signerId: `local:${"b".repeat(32)}:${SIGNER.address.toLowerCase()}`,
    signerAddress: SIGNER.address,
    unsignedTransaction: unsigned,
    createdAt: 20,
    updatedAt: 20,
  });
  await beginTransactionReview(database, reviewInput(reviewingId));
  await beginTransactionReview(database, reviewInput(signedId));
  const signedTransaction = Transaction.from(unsigned);
  signedTransaction.signature = SIGNER.signingKey.sign(
    signedTransaction.unsignedHash,
  );
  await recordSignedTransaction(database, {
    operationId: signedId,
    expectedUpdatedAt: 20,
    rawTransaction: signedTransaction.serialized,
    hash: signedTransaction.hash!,
    updatedAt: 21,
  });

  for (let pass = 0; pass < 2; pass += 1) {
    assert.equal(
      (
        await recoverAdmittedSweepOperations({
          database,
          createRpc: () => {
            throw new Error("unrelated rows must not open RPC");
          },
          nowMs: () => 30 + pass,
        })
      ).reconciled,
      0,
    );
  }

  const reviewing = await readTransactionOperation(database, reviewingId);
  const signed = await readTransactionOperation(database, signedId);
  assert.equal(reviewing?.state, "reviewing");
  assert.equal(reviewing?.updatedAt, 20);
  assert.equal(signed?.state, "signed");
  assert.equal(signed?.updatedAt, 21);
  sqlite.close();
});
