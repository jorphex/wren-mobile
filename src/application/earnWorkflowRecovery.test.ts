import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction, Wallet, keccak256 } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readEvmChainRegistry,
  setEvmChainEnabled,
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
import {
  deriveEarnWorkflowStep,
  type EarnWorkflowChainId,
  type EarnWorkflowRequest,
} from "../domain/earnWorkflow";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  recoverEarnWorkflowForegroundReceipts,
  recoverEarnWorkflowLocalState,
  recoverEarnWorkflowOperations,
  recoverEarnWorkflowReceipts,
  recoverEarnWorkflowStartupState,
} from "./earnWorkflowRecovery";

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
const BASE_REQUEST = Object.freeze({
  vaultId: "base-yvusdc-h",
  variantId: "direct" as const,
  action: "deposit" as const,
  stage: "single" as const,
  amountBaseUnits: "7",
});
const KATANA_REQUEST = Object.freeze({
  vaultId: "katana-yvvbusdc",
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
    private readonly chainId: EarnWorkflowChainId = "eip155:1",
  ) {}
  getChainId() {
    return this.chainId;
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

function unsigned(
  profile: "action" | "approval-reset" = "action",
  request: EarnWorkflowRequest = REQUEST,
) {
  const step = deriveEarnWorkflowStep(request, SIGNER.address, profile);
  return Transaction.from({
    type: 2,
    chainId: BigInt(step.chainId.slice("eip155:".length)),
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
  request: EarnWorkflowRequest = REQUEST,
) {
  const fixedStep = deriveEarnWorkflowStep(request, SIGNER.address, "action");
  return {
    workflow: {
      workflowId: id,
      accountId: `local:${"a".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      accountAddress: SIGNER.address,
      request,
      configFingerprint: config,
      createdAt: 10,
    },
    review: {
      operationId,
      profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
      chainId: fixedStep.chainId,
      configFingerprint: config,
      preflightFingerprint: FINGERPRINT,
      signerId: `local:${"a".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      signerAddress: SIGNER.address,
      unsignedTransaction: unsigned("action", request),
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

test("local startup cleanup interrupts a reviewing-only Earn workflow without RPC authority", async () => {
  const { sqlite, database } = await fixture();
  await admitEarnWorkflowReviewAndStep(database, admittedInput());
  assert.equal(
    await recoverEarnWorkflowLocalState({ database, nowMs: () => 20 }),
    true,
  );
  assert.deepEqual(
    {
      ...sqlite
        .prepare(
          "SELECT operation.state AS operation_state, step.state AS step_state, workflow.state AS workflow_state FROM transaction_operations AS operation JOIN earn_workflow_steps AS step ON step.operation_id = operation.operation_id JOIN earn_workflows AS workflow ON workflow.workflow_id = step.workflow_id",
        )
        .get(),
    },
    {
      operation_state: "interrupted",
      step_state: "interrupted",
      workflow_state: "cancelled",
    },
  );
  sqlite.close();
});

test("local startup cleanup removes a signed-only Earn payload without opening an RPC seam", async () => {
  const { sqlite, database } = await fixture();
  const input = admittedInput();
  const admitted = await admitEarnWorkflowReviewAndStep(database, input);
  const signedTransaction = Transaction.from(input.review.unsignedTransaction);
  signedTransaction.signature = SIGNER.signingKey.sign(
    signedTransaction.unsignedHash,
  );
  await recordSignedTransaction(database, {
    operationId: admitted.review.operationId,
    expectedUpdatedAt: admitted.review.updatedAt,
    rawTransaction: signedTransaction.serialized,
    hash: keccak256(signedTransaction.serialized),
    updatedAt: 11,
  });

  assert.equal(
    await recoverEarnWorkflowLocalState({ database, nowMs: () => 20 }),
    true,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM transaction_operations").get()
      ?.count,
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM earn_workflow_steps").get()
      ?.count,
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflows").get()?.state,
    "cancelled",
  );
  sqlite.close();
});

test("receipt-only recovery cannot mutate reviewing or signed Earn rows", async () => {
  const { sqlite, database } = await fixture();
  const reviewing = admittedInput();
  const signed = admittedInput(
    `earnwf:${"3".repeat(32)}`,
    `txop:${"4".repeat(32)}`,
  );
  await admitEarnWorkflowReviewAndStep(database, reviewing);
  const signedAdmission = await admitEarnWorkflowReviewAndStep(
    database,
    signed,
  );
  const signedTransaction = Transaction.from(signed.review.unsignedTransaction);
  signedTransaction.signature = SIGNER.signingKey.sign(
    signedTransaction.unsignedHash,
  );
  await recordSignedTransaction(database, {
    operationId: signedAdmission.review.operationId,
    expectedUpdatedAt: signedAdmission.review.updatedAt,
    rawTransaction: signedTransaction.serialized,
    hash: keccak256(signedTransaction.serialized),
    updatedAt: 11,
  });
  await reconcileEarnWorkflowOutboxState(
    database,
    signed.workflow.workflowId,
    0,
    12,
  );
  const rpc = new Rpc(FINGERPRINT, new Session([]));

  assert.equal(
    await recoverEarnWorkflowReceipts({ database, rpc, nowMs: () => 20 }),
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
      { workflow_id: reviewing.workflow.workflowId, state: "reviewing" },
      { workflow_id: signed.workflow.workflowId, state: "signed" },
    ],
  );
  assert.equal(rpc.opens, 0);
  sqlite.close();
});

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

test("foreground receipt recovery reconciles each distinct persisted Mainnet, Base, and Katana chain", async () => {
  const { sqlite, database } = await fixture();
  for (const chainId of [
    "eip155:8453",
    "eip155:747474",
    "eip155:11155111",
  ] as const) {
    await setEvmChainEnabled(database, chainId, true);
  }
  await setSelectedEvmChain(database, "eip155:11155111");
  const registry = await readEvmChainRegistry(database);
  const recoveryChains = ["eip155:1", "eip155:8453", "eip155:747474"] as const;
  const configs = new Map<EarnWorkflowChainId, `0x${string}`>();
  for (const chainId of recoveryChains) {
    const chain = registry.chains.find((candidate) => candidate.id === chainId);
    assert.ok(chain?.enabled);
    configs.set(
      chainId,
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }) as `0x${string}`,
    );
  }

  const mainnetConfig = configs.get("eip155:1");
  const baseConfig = configs.get("eip155:8453");
  const katanaConfig = configs.get("eip155:747474");
  assert.ok(mainnetConfig && baseConfig && katanaConfig);
  const inputs = [
    admittedInput(
      `earnwf:${"1".repeat(32)}`,
      `txop:${"2".repeat(32)}`,
      mainnetConfig,
      REQUEST,
    ),
    admittedInput(
      `earnwf:${"3".repeat(32)}`,
      `txop:${"4".repeat(32)}`,
      baseConfig,
      BASE_REQUEST,
    ),
    admittedInput(
      `earnwf:${"5".repeat(32)}`,
      `txop:${"6".repeat(32)}`,
      katanaConfig,
      KATANA_REQUEST,
    ),
  ];
  const submitted: Awaited<ReturnType<typeof submit>>[] = [];
  for (const input of inputs) submitted.push(await submit(database, input));
  const sessions = new Map<EarnWorkflowChainId, Session>();
  for (const [index, chainId] of recoveryChains.entries()) {
    const receipt = {
      transactionHash: submitted[index]?.hash,
      status: "0x1",
      blockNumber: `0x${(32 + index).toString(16)}`,
      blockHash: BLOCK_HASH,
    };
    sessions.set(
      chainId,
      new Session([receipt, { hash: BLOCK_HASH }, receipt]),
    );
  }
  const created: Rpc[] = [];
  const createdChainIds: EarnWorkflowChainId[] = [];
  const controller = new AbortController();

  assert.equal(
    await recoverEarnWorkflowForegroundReceipts({
      database,
      nowMs: () => 20,
      signal: controller.signal,
      createRpc(chain) {
        const chainId = chain.id as EarnWorkflowChainId;
        const config = configs.get(chainId);
        const session = sessions.get(chainId);
        assert.ok(config && session);
        assert.notEqual(chain.id, registry.selected.id);
        const rpc = new Rpc(config, session, chainId);
        created.push(rpc);
        createdChainIds.push(chainId);
        return rpc;
      },
    }),
    3,
  );

  assert.deepEqual(createdChainIds, [...recoveryChains]);
  assert.deepEqual(
    sqlite
      .prepare(
        "SELECT workflow.chain_id, step.state FROM earn_workflows AS workflow JOIN earn_workflow_steps AS step ON step.workflow_id = workflow.workflow_id ORDER BY workflow.workflow_id",
      )
      .all()
      .map((row) => ({ ...row })),
    recoveryChains.map((chainId) => ({
      chain_id: chainId,
      state: "confirmed",
    })),
  );
  assert.deepEqual(
    created.map((rpc) => rpc.cancels),
    [1, 1, 1],
  );
  for (const session of sessions.values()) {
    assert.deepEqual(session.calls, [
      "eth_getTransactionReceipt",
      "eth_getBlockByNumber",
      "eth_getTransactionReceipt",
    ]);
    assert.equal(session.closed, true);
  }

  const unexpectedRpcs: string[] = [];
  assert.equal(
    await recoverEarnWorkflowForegroundReceipts({
      database,
      nowMs: () => {
        throw new Error("terminal workflows must not read the clock");
      },
      signal: controller.signal,
      createRpc(chain) {
        unexpectedRpcs.push(chain.id);
        throw new Error("terminal workflows must not open another RPC");
      },
    }),
    0,
  );
  assert.deepEqual(unexpectedRpcs, []);
  sqlite.close();
});

test("a delayed foreground receipt pass cannot recover live rows created after startup", async () => {
  const { sqlite, database } = await fixture();
  await recoverEarnWorkflowStartupState({
    database,
    nowMs: () => {
      throw new Error("empty startup must not read the clock");
    },
  });

  const reviewing = admittedInput(
    `earnwf:${"1".repeat(32)}`,
    `txop:${"2".repeat(32)}`,
  );
  const signed = admittedInput(
    `earnwf:${"3".repeat(32)}`,
    `txop:${"4".repeat(32)}`,
  );
  const submitting = admittedInput(
    `earnwf:${"5".repeat(32)}`,
    `txop:${"6".repeat(32)}`,
  );
  await admitEarnWorkflowReviewAndStep(database, reviewing);

  const signedAdmission = await admitEarnWorkflowReviewAndStep(
    database,
    signed,
  );
  const signedPayload = Transaction.from(signed.review.unsignedTransaction);
  signedPayload.signature = SIGNER.signingKey.sign(signedPayload.unsignedHash);
  await recordSignedTransaction(database, {
    operationId: signedAdmission.review.operationId,
    expectedUpdatedAt: signedAdmission.review.updatedAt,
    rawTransaction: signedPayload.serialized,
    hash: keccak256(signedPayload.serialized),
    updatedAt: 11,
  });
  await reconcileEarnWorkflowOutboxState(
    database,
    signed.workflow.workflowId,
    0,
    12,
  );

  const submittingAdmission = await admitEarnWorkflowReviewAndStep(
    database,
    submitting,
  );
  const submittingPayload = Transaction.from(
    submitting.review.unsignedTransaction,
  );
  submittingPayload.signature = SIGNER.signingKey.sign(
    submittingPayload.unsignedHash,
  );
  const submittingSigned = await recordSignedTransaction(database, {
    operationId: submittingAdmission.review.operationId,
    expectedUpdatedAt: submittingAdmission.review.updatedAt,
    rawTransaction: submittingPayload.serialized,
    hash: keccak256(submittingPayload.serialized),
    updatedAt: 11,
  });
  await beginTransactionSubmission(database, {
    operationId: submittingSigned.operationId,
    expectedState: "signed",
    expectedUpdatedAt: submittingSigned.updatedAt,
    updatedAt: 12,
  });
  await reconcileEarnWorkflowOutboxState(
    database,
    submitting.workflow.workflowId,
    0,
    13,
  );

  const before = sqlite
    .prepare(
      "SELECT operation.operation_id, operation.state AS operation_state, step.state AS step_state FROM transaction_operations AS operation JOIN earn_workflow_steps AS step ON step.operation_id = operation.operation_id ORDER BY operation.operation_id",
    )
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(before, [
    {
      operation_id: reviewing.review.operationId,
      operation_state: "reviewing",
      step_state: "reviewing",
    },
    {
      operation_id: signed.review.operationId,
      operation_state: "signed",
      step_state: "signed",
    },
    {
      operation_id: submitting.review.operationId,
      operation_state: "submitting",
      step_state: "submitting",
    },
  ]);

  assert.equal(
    await recoverEarnWorkflowForegroundReceipts({
      database,
      nowMs: () => {
        throw new Error("live rows are outside receipt authority");
      },
      createRpc() {
        throw new Error("live rows must not open RPC");
      },
    }),
    0,
  );
  assert.deepEqual(
    sqlite
      .prepare(
        "SELECT operation.operation_id, operation.state AS operation_state, step.state AS step_state FROM transaction_operations AS operation JOIN earn_workflow_steps AS step ON step.operation_id = operation.operation_id ORDER BY operation.operation_id",
      )
      .all()
      .map((row) => ({ ...row })),
    before,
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
