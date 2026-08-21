import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction, Wallet, keccak256 } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import {
  admitEarnWorkflowReviewAndStep,
  reconcileEarnWorkflowOutboxState,
} from "../adapters/sqlite/earnWorkflowOperations";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  EARN_WORKFLOW_TRANSACTION_PROFILE,
  beginTransactionSubmission,
  markTransactionSubmitted,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import { deriveEarnWorkflowStep } from "../domain/earnWorkflow";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import { recoverEarnWorkflowOperations } from "./earnWorkflowRecovery";

const SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const REQUEST = Object.freeze({
  vaultId: "ethereum-yvusds-1",
  variantId: "direct" as const,
  action: "deposit" as const,
  stage: "single" as const,
  amountBaseUnits: "7",
});
const FINGERPRINT = `0x${"a".repeat(64)}` as const;
const BLOCK_HASH = `0x${"b".repeat(64)}` as const;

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

class Session implements RpcReadSession {
  calls: string[] = [];
  closed = false;
  constructor(private readonly replies: readonly unknown[]) {}
  async request(method: string): Promise<unknown> {
    this.calls.push(method);
    const reply = this.replies[this.calls.length - 1];
    if (reply instanceof Error) throw reply;
    return reply;
  }
  close(): void {
    this.closed = true;
  }
}

class Rpc implements RpcPort {
  opens = 0;
  cancels = 0;
  onCancel: (() => void) | undefined;
  constructor(
    private readonly config: string,
    private readonly session: RpcReadSession,
  ) {}
  getChainId() {
    return "eip155:1";
  }
  getConfigFingerprint() {
    return this.config;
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
  cancelPending() {
    this.cancels += 1;
    this.onCancel?.();
  }
  async openReadSession(): Promise<RpcReadSession> {
    this.opens += 1;
    return this.session;
  }
  async request(): Promise<unknown> {
    throw new Error("ordinary RPC is forbidden");
  }
}

function unsigned(profile: "action" | "approval-reset" = "action") {
  const step = deriveEarnWorkflowStep(REQUEST, SIGNER.address, profile);
  return Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 1,
    to: step.target,
    data: step.data,
    value: 0n,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
}

function admittedInput(
  id = `earnwf:${"1".repeat(32)}`,
  operationId = `txop:${"2".repeat(32)}`,
  config = FINGERPRINT,
) {
  return {
    workflow: {
      workflowId: id,
      accountId: `local:${"a".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      accountAddress: SIGNER.address,
      request: REQUEST,
      configFingerprint: config,
      createdAt: 10,
    },
    review: {
      operationId,
      profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
      chainId: "eip155:1",
      configFingerprint: config,
      preflightFingerprint: FINGERPRINT,
      signerId: `local:${"a".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      signerAddress: SIGNER.address,
      unsignedTransaction: unsigned(),
      createdAt: 10,
      updatedAt: 10,
    },
    step: {
      workflowId: id,
      stepIndex: 0,
      profile: "action" as const,
      preflightFingerprint: FINGERPRINT,
      anchor: { number: "0x10", hash: FINGERPRINT },
      operationId,
      createdAt: 10,
    },
  };
}

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  return { sqlite, database };
}

async function submit(
  database: SQLiteDatabase,
  input: ReturnType<typeof admittedInput>,
) {
  const admitted = await admitEarnWorkflowReviewAndStep(database, input);
  const transaction = Transaction.from(input.review.unsignedTransaction);
  transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
  const signed = await recordSignedTransaction(database, {
    operationId: admitted.review.operationId,
    expectedUpdatedAt: admitted.review.updatedAt,
    rawTransaction: transaction.serialized,
    hash: keccak256(transaction.serialized),
    updatedAt: 11,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId: signed.operationId,
    expectedState: "signed",
    expectedUpdatedAt: signed.updatedAt,
    updatedAt: 12,
  });
  await markTransactionSubmitted(database, {
    operationId: submitting.operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 13,
  });
  await reconcileEarnWorkflowOutboxState(
    database,
    input.workflow.workflowId,
    0,
    14,
  );
  return { admitted, hash: keccak256(transaction.serialized) };
}

test("Earn restart removes signed-only Earn bytes and maps only process-local states without replay", async () => {
  const { sqlite, database } = await fixture();
  const review = admittedInput();
  const submitting = admittedInput(
    `earnwf:${"3".repeat(32)}`,
    `txop:${"4".repeat(32)}`,
  );
  const signed = admittedInput(
    `earnwf:${"5".repeat(32)}`,
    `txop:${"6".repeat(32)}`,
  );
  await admitEarnWorkflowReviewAndStep(database, review);
  const signedAdmission = await admitEarnWorkflowReviewAndStep(
    database,
    signed,
  );
  const raw = Transaction.from(signed.review.unsignedTransaction);
  raw.signature = SIGNER.signingKey.sign(raw.unsignedHash);
  await recordSignedTransaction(database, {
    operationId: signedAdmission.review.operationId,
    expectedUpdatedAt: 10,
    rawTransaction: raw.serialized,
    hash: keccak256(raw.serialized),
    updatedAt: 11,
  });
  const submitted = await submit(database, submitting);
  // Turn only this submitted row into the crash window; it is recovered to
  // uncertainty and then deliberately left for receipt-only reconciliation.
  sqlite
    .prepare(
      "UPDATE transaction_operations SET state = 'submitting' WHERE operation_id = ?",
    )
    .run(submitted.admitted.review.operationId);
  sqlite
    .prepare(
      "UPDATE earn_workflow_steps SET state = 'submitting' WHERE workflow_id = ?",
    )
    .run(submitting.workflow.workflowId);
  const rpc = new Rpc(FINGERPRINT, new Session([]));
  assert.equal(
    await recoverEarnWorkflowOperations({ database, rpc, nowMs: () => 20 }),
    0,
  );
  assert.deepEqual(
    sqlite
      .prepare(
        "SELECT workflow_id, state FROM earn_workflow_steps ORDER BY workflow_id",
      )
      .all()
      .map((row) => ({ ...row })),
    [
      { workflow_id: review.workflow.workflowId, state: "interrupted" },
      { workflow_id: submitting.workflow.workflowId, state: "uncertain" },
    ],
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS count FROM transaction_operations WHERE operation_id = ?",
      )
      .get(signed.review.operationId)?.count,
    0,
  );
  assert.equal(
    sqlite
      .prepare("SELECT state FROM earn_workflows WHERE workflow_id = ?")
      .get(signed.workflow.workflowId)?.state,
    "cancelled",
  );
  // Repeated startup recovery is idempotent and cannot resurrect/replay it.
  assert.equal(
    await recoverEarnWorkflowOperations({ database, rpc, nowMs: () => 30 }),
    0,
  );
  assert.equal(rpc.opens, 0);
  sqlite.close();
});

test("an empty initial scan still recovers work submitted before a later foreground", async () => {
  const { sqlite, database } = await fixture();
  const emptyRpc = new Rpc(FINGERPRINT, new Session([]));
  assert.equal(
    await recoverEarnWorkflowOperations({
      database,
      rpc: emptyRpc,
      nowMs: () => 20,
    }),
    0,
  );
  assert.equal(emptyRpc.opens, 0);

  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  assert.ok(mainnet);
  const config = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  const input = admittedInput(undefined, undefined, config);
  const submitted = await submit(database, input);
  const receipt = {
    transactionHash: submitted.hash,
    status: "0x1",
    blockNumber: "0x20",
    blockHash: BLOCK_HASH,
  };
  const laterRpc = new Rpc(
    config,
    new Session([receipt, { hash: BLOCK_HASH }, receipt]),
  );
  assert.equal(
    await recoverEarnWorkflowOperations({
      database,
      rpc: laterRpc,
      nowMs: () => 30,
    }),
    1,
  );
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "confirmed",
  );
  sqlite.close();
});

test("Earn receipt recovery uses enabled Mainnet configuration even when Home selected another chain", async () => {
  const { sqlite, database } = await fixture();
  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  const base = registry.chains.find((chain) => chain.id === "eip155:8453");
  assert.ok(mainnet && base);
  await database.runAsync("UPDATE chains SET enabled = 1 WHERE id = $id", {
    $id: base.id,
  });
  const config = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  await setSelectedEvmChain(database, base.id);
  const input = admittedInput(undefined, undefined, config);
  const result = await submit(database, input);
  const receipt = {
    transactionHash: result.hash,
    status: "0x1",
    blockNumber: "0x20",
    blockHash: BLOCK_HASH,
  };
  const session = new Session([receipt, { hash: BLOCK_HASH }, receipt]);
  const rpc = new Rpc(config, session);
  assert.equal(
    await recoverEarnWorkflowOperations({ database, rpc, nowMs: () => 20 }),
    1,
  );
  assert.deepEqual(session.calls, [
    "eth_getTransactionReceipt",
    "eth_getBlockByNumber",
    "eth_getTransactionReceipt",
  ]);
  assert.equal(session.closed, true);
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "confirmed",
  );
  sqlite.close();
});

test("Earn receipt recovery never settles after configuration drift or a noncanonical reread", async () => {
  const { sqlite, database } = await fixture();
  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  assert.ok(mainnet);
  const config = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  const input = admittedInput(undefined, undefined, config);
  const result = await submit(database, input);
  const receipt = {
    transactionHash: result.hash,
    status: "0x1",
    blockNumber: "0x20",
    blockHash: BLOCK_HASH,
  };
  const session = new Session([
    receipt,
    { hash: BLOCK_HASH },
    { ...receipt, blockHash: FINGERPRINT },
  ]);
  const rpc = new Rpc(config, session);
  assert.equal(
    await recoverEarnWorkflowOperations({ database, rpc, nowMs: () => 20 }),
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "submitted",
  );
  sqlite.close();
});

test("Earn recovery aborts its total wait, cancels pending RPC, and discards a late receipt", async () => {
  const { sqlite, database } = await fixture();
  const registry = await readEvmChainRegistry(database);
  const mainnet = registry.chains.find((chain) => chain.id === "eip155:1");
  assert.ok(mainnet);
  const config = computeRpcConfigFingerprint({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
  }) as `0x${string}`;
  const input = admittedInput(undefined, undefined, config);
  const result = await submit(database, input);
  let began: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    began = resolve;
  });
  let resolveReceipt: ((receipt: unknown) => void) | undefined;
  const session: RpcReadSession = {
    async request() {
      began?.();
      return new Promise((resolve) => {
        resolveReceipt = resolve;
      });
    },
    close() {},
  };
  const rpc = new Rpc(config, session);
  rpc.onCancel = () => resolveReceipt?.(null);
  const controller = new AbortController();
  const recovery = recoverEarnWorkflowOperations({
    database,
    rpc,
    nowMs: () => 20,
    signal: controller.signal,
  });
  await waiting;
  controller.abort();
  const finished = await Promise.race([
    recovery.then(() => true),
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 25)),
  ]);
  assert.equal(
    finished,
    true,
    "recovery must not await an ignored late RPC result",
  );
  assert.equal(rpc.cancels, 1);
  resolveReceipt?.({
    transactionHash: result.hash,
    status: "0x1",
    blockNumber: "0x20",
    blockHash: BLOCK_HASH,
  });
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "submitted",
  );
  sqlite.close();
});
