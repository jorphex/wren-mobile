import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Transaction } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import { deriveEarnWorkflowStep } from "../../domain/earnWorkflow";
import { migratePublicDatabase } from "./migrations";
import {
  admitEarnWorkflowReviewAndStep,
  listEarnWorkflowPendingSteps,
} from "./earnWorkflowOperations";
import { EARN_WORKFLOW_TRANSACTION_PROFILE } from "./transactionOperations";
import { recoverEarnWorkflowOperations } from "../../application/earnWorkflowRecovery";
import type {
  RpcEndpointHealth,
  RpcPort,
  RpcReadSession,
} from "../../ports/rpc";

const OWNER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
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
