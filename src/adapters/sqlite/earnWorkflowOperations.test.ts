import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Transaction, Wallet, keccak256 } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import { deriveEarnWorkflowStep } from "../../domain/earnWorkflow";
import { migratePublicDatabase } from "./migrations";
import {
  admitEarnWorkflowReviewAndStep,
  listEarnLockedExitHandoffs,
  listEarnWorkflowPendingSteps,
  reconcileEarnWorkflowOutboxState,
  settleEarnWorkflowStep,
} from "./earnWorkflowOperations";
import {
  EARN_WORKFLOW_TRANSACTION_PROFILE,
  beginTransactionSubmission,
  markTransactionSubmitted,
  recordSignedTransaction,
} from "./transactionOperations";
import { recoverEarnWorkflowOperations } from "../../application/earnWorkflowRecovery";
import type {
  RpcEndpointHealth,
  RpcPort,
  RpcReadSession,
} from "../../ports/rpc";

const SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const OWNER = SIGNER.address;
const REQUEST = {
  vaultId: "ethereum-yvusds-1",
  variantId: "direct",
  action: "deposit",
  stage: "single",
  amountBaseUnits: "7",
} as const;
const FINGERPRINT = `0x${"a".repeat(64)}` as const;
const CONFIG = `0x${"b".repeat(64)}` as const;

function adapter(sqlite: DatabaseSync): SQLiteDatabase {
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
  return value as unknown as SQLiteDatabase;
}

function unsigned(profile: "action" | "approval-reset" = "action") {
  const step = deriveEarnWorkflowStep(REQUEST, OWNER, profile);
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

function input(serialized = unsigned()) {
  const workflowId = `earnwf:${"1".repeat(32)}`;
  const operationId = `txop:${"2".repeat(32)}`;
  return {
    workflow: {
      workflowId,
      accountId: `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      accountAddress: OWNER,
      request: REQUEST,
      configFingerprint: CONFIG,
      createdAt: 10,
    },
    review: {
      operationId,
      profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
      chainId: "eip155:1",
      configFingerprint: CONFIG,
      preflightFingerprint: FINGERPRINT,
      signerId: `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      signerAddress: OWNER,
      unsignedTransaction: serialized,
      createdAt: 10,
      updatedAt: 10,
    },
    step: {
      workflowId,
      stepIndex: 0,
      profile: "action" as const,
      preflightFingerprint: FINGERPRINT,
      anchor: { number: "0x10", hash: FINGERPRINT },
      operationId,
      createdAt: 10,
    },
  };
}

test("Earn workflow, reviewing outbox, and step association commit atomically", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const persisted = await admitEarnWorkflowReviewAndStep(database, input());
  assert.equal(persisted.review.state, "reviewing");
  assert.deepEqual(await listEarnWorkflowPendingSteps(database), [
    {
      workflowId: persisted.workflow.workflowId,
      stepIndex: 0,
      state: "reviewing",
    },
  ]);
  sqlite.close();
});

test("a failed fixed-step association rolls back workflow and outbox admission", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  await assert.rejects(() =>
    admitEarnWorkflowReviewAndStep(database, input(unsigned("approval-reset"))),
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM earn_workflows").get()?.count,
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM transaction_operations").get()
      ?.count,
    0,
  );
  sqlite.close();
});

test("persistence rejects cross-chain drift even if a corrupt row bypasses SQLite checks", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  await admitEarnWorkflowReviewAndStep(database, input());
  // v26 accepts only mainnet and the approved v27 widens the SQL CHECK. This
  // corruption seam proves the TypeScript reader still binds a row's chain to
  // the immutable request-derived catalog route instead of trusting the row.
  sqlite.exec(
    "PRAGMA ignore_check_constraints = ON; UPDATE earn_workflows SET chain_id = 'eip155:8453'; PRAGMA ignore_check_constraints = OFF;",
  );
  await assert.rejects(
    admitEarnWorkflowReviewAndStep(database, input()),
    /workflow policy/u,
  );
  sqlite.close();
});

test("restart reconciliation cancels an interrupted native-review workflow without replaying it", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const persisted = await admitEarnWorkflowReviewAndStep(database, input());
  let opens = 0;
  const rpc: RpcPort = {
    getChainId: () => "eip155:1",
    getConfigFingerprint: () => CONFIG,
    probe: async (): Promise<readonly RpcEndpointHealth[]> => [],
    getHealth: () => [],
    getActiveEndpointId: () => null,
    cancelPending() {},
    async openReadSession(): Promise<RpcReadSession> {
      opens += 1;
      throw new Error("must not observe review");
    },
    async request(): Promise<unknown> {
      throw new Error("must not request");
    },
  };
  assert.equal(
    await recoverEarnWorkflowOperations({ database, rpc, nowMs: () => 20 }),
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT state FROM transaction_operations").get()?.state,
    "interrupted",
  );
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "interrupted",
  );
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflows").get()?.state,
    "cancelled",
  );
  assert.equal(opens, 0);
  assert.equal(persisted.workflow.workflowId, `earnwf:${"1".repeat(32)}`);
  sqlite.close();
});

test("a confirmed locked exit creates a receipt-only handoff for a fresh child workflow", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const parentRequest = {
    vaultId: "ethereum-yvusd",
    variantId: "locked",
    action: "withdraw",
    stage: "locked-unlock",
    amountBaseUnits: "7",
  } as const;
  const parentWorkflowId = `earnwf:${"3".repeat(32)}`;
  const parentOperationId = `txop:${"4".repeat(32)}`;
  const parentStep = deriveEarnWorkflowStep(parentRequest, OWNER, "action");
  const parentUnsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 2,
    to: parentStep.target,
    data: parentStep.data,
    value: 0n,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
  const parent = await admitEarnWorkflowReviewAndStep(database, {
    workflow: {
      workflowId: parentWorkflowId,
      accountId: `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      accountAddress: OWNER,
      request: parentRequest,
      configFingerprint: CONFIG,
      createdAt: 10,
    },
    review: {
      operationId: parentOperationId,
      profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
      chainId: "eip155:1",
      configFingerprint: CONFIG,
      preflightFingerprint: FINGERPRINT,
      signerId: `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      signerAddress: OWNER,
      unsignedTransaction: parentUnsigned,
      createdAt: 10,
      updatedAt: 10,
    },
    step: {
      workflowId: parentWorkflowId,
      stepIndex: 0,
      profile: "action",
      preflightFingerprint: FINGERPRINT,
      anchor: { number: "0x10", hash: FINGERPRINT },
      operationId: parentOperationId,
      createdAt: 10,
    },
  });
  const signed = Transaction.from(parentUnsigned);
  signed.signature = SIGNER.signingKey.sign(signed.unsignedHash);
  const hash = keccak256(signed.serialized);
  const stored = await recordSignedTransaction(database, {
    operationId: parent.review.operationId,
    expectedUpdatedAt: parent.review.updatedAt,
    rawTransaction: signed.serialized,
    hash,
    updatedAt: 11,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId: stored.operationId,
    expectedState: "signed",
    expectedUpdatedAt: stored.updatedAt,
    updatedAt: 12,
  });
  await markTransactionSubmitted(database, {
    operationId: submitting.operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 13,
  });
  await reconcileEarnWorkflowOutboxState(database, parentWorkflowId, 0, 14);
  await settleEarnWorkflowStep(database, {
    workflowId: parentWorkflowId,
    stepIndex: 0,
    status: "0x1",
    blockNumber: "0x11",
    blockHash: FINGERPRINT,
    transactionHash: hash,
    updatedAt: 15,
  });
  const handoffs = await listEarnLockedExitHandoffs(
    database,
    `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
  );
  assert.equal(handoffs.length, 1);
  assert.equal(handoffs[0]?.parentWorkflowId, parentWorkflowId);
  assert.equal(handoffs[0]?.receipt.transactionHash, hash);
  const childRequest = {
    vaultId: "ethereum-yvusd",
    variantId: "unlocked",
    action: "withdraw",
    stage: "single",
    amountBaseUnits: "3",
  } as const;
  const childWorkflowId = `earnwf:${"5".repeat(32)}`;
  const childOperationId = `txop:${"6".repeat(32)}`;
  const childStep = deriveEarnWorkflowStep(childRequest, OWNER, "action");
  const childUnsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 3,
    to: childStep.target,
    data: childStep.data,
    value: 0n,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
  await admitEarnWorkflowReviewAndStep(database, {
    workflow: {
      workflowId: childWorkflowId,
      accountId: `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      accountAddress: OWNER,
      request: childRequest,
      configFingerprint: CONFIG,
      createdAt: 16,
    },
    review: {
      operationId: childOperationId,
      profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
      chainId: "eip155:1",
      configFingerprint: CONFIG,
      preflightFingerprint: FINGERPRINT,
      signerId: `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      signerAddress: OWNER,
      unsignedTransaction: childUnsigned,
      createdAt: 16,
      updatedAt: 16,
    },
    step: {
      workflowId: childWorkflowId,
      stepIndex: 0,
      profile: "action",
      preflightFingerprint: FINGERPRINT,
      anchor: { number: "0x11", hash: FINGERPRINT },
      operationId: childOperationId,
      createdAt: 16,
    },
    lockedExitParentWorkflowId: parentWorkflowId,
  });
  assert.equal(
    (
      await listEarnLockedExitHandoffs(
        database,
        `local:${"a".repeat(32)}:${OWNER.toLowerCase()}`,
      )
    ).length,
    0,
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT child_workflow_id FROM earn_locked_exit_handoffs WHERE parent_workflow_id = ?",
      )
      .get(parentWorkflowId)?.child_workflow_id,
    childWorkflowId,
  );
  sqlite.close();
});
