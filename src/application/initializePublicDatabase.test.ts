import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { createEip1559ReplacementIntent } from "../domain/eip1559Envelope";

import {
  migratePublicDatabase,
  PUBLIC_DATABASE_SCHEMA_VERSION,
} from "../adapters/sqlite/migrations";
import { admitEarnWorkflowReviewAndStep } from "../adapters/sqlite/earnWorkflowOperations";
import {
  admitTransactionReplacementLineage,
  beginTransactionReplacementAttempt,
  beginTransactionReplacementSubmission,
  readTransactionReplacementAttempt,
  recordSignedTransactionReplacementAttempt,
} from "../adapters/sqlite/transactionReplacement";
import {
  EARN_WORKFLOW_TRANSACTION_PROFILE,
  beginTransactionReview,
  beginTransactionSubmission,
  interruptTransactionReview,
  listTransactionOperations,
  markTransactionSubmitted,
  recordSignedTransaction,
} from "../adapters/sqlite/transactionOperations";
import { deriveEarnWorkflowStep } from "../domain/earnWorkflow";
import { initializePublicDatabase } from "./initializePublicDatabase";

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
const signed = Transaction.from(unsignedTransaction);
signed.signature = signer.signingKey.sign(signed.unsignedHash);
const rawTransaction = signed.serialized;
const hash = keccak256(rawTransaction);
const EARN_REQUEST = Object.freeze({
  vaultId: "ethereum-yvusds-1",
  variantId: "direct" as const,
  action: "deposit" as const,
  stage: "single" as const,
  amountBaseUnits: "7",
});

function earnAdmissionInput(index: number) {
  const workflowId = `earnwf:${index.toString(16).padStart(32, "0")}`;
  const operationId = `txop:${(200 + index).toString(16).padStart(32, "0")}`;
  const step = deriveEarnWorkflowStep(EARN_REQUEST, signer.address, "action");
  const unsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 100 + index,
    to: step.target,
    data: step.data,
    value: 0n,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
  return {
    workflow: {
      workflowId,
      accountId: signerId,
      accountAddress: signer.address,
      request: EARN_REQUEST,
      configFingerprint: `0x${"33".repeat(32)}`,
      createdAt: 10,
    },
    review: {
      operationId,
      profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
      chainId: step.chainId,
      configFingerprint: `0x${"33".repeat(32)}`,
      preflightFingerprint: `0x${"44".repeat(32)}`,
      signerId,
      signerAddress: signer.address,
      unsignedTransaction: unsigned,
      createdAt: 10,
      updatedAt: 10,
    },
    step: {
      workflowId,
      stepIndex: 0,
      profile: "action" as const,
      preflightFingerprint: `0x${"44".repeat(32)}`,
      anchor: {
        number: "0x10",
        hash: `0x${"55".repeat(32)}`,
      },
      operationId,
      createdAt: 10,
    },
  };
}

async function replacementCrashFixture(
  database: SQLiteDatabase,
  index: number,
  state: "reviewing" | "signed" | "submitting",
) {
  const unsigned = Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 20 + index,
    to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    value: 1n,
    gasLimit: 21_000n,
    maxFeePerGas: 100n,
    maxPriorityFeePerGas: 10n,
    data: "0x",
    accessList: [],
  }).unsignedSerialized;
  const sourceReview = await beginTransactionReview(database, {
    ...reviewInput(100 + index, 1_000 + index * 10),
    unsignedTransaction: unsigned,
  });
  const sourcePayload = Transaction.from(unsigned);
  sourcePayload.signature = signer.signingKey.sign(sourcePayload.unsignedHash);
  const sourceSigned = await recordSignedTransaction(database, {
    operationId: sourceReview.operationId,
    expectedUpdatedAt: sourceReview.updatedAt,
    rawTransaction: sourcePayload.serialized,
    hash: keccak256(sourcePayload.serialized),
    updatedAt: sourceReview.updatedAt + 1,
  });
  const sourceSubmitting = await beginTransactionSubmission(database, {
    operationId: sourceSigned.operationId,
    expectedState: "signed",
    expectedUpdatedAt: sourceSigned.updatedAt,
    updatedAt: sourceSigned.updatedAt + 1,
  });
  await markTransactionSubmitted(database, {
    operationId: sourceSubmitting.operationId,
    expectedUpdatedAt: sourceSubmitting.updatedAt,
    updatedAt: sourceSubmitting.updatedAt + 1,
  });
  const observedAtMs = 2_000 + index * 100;
  const lineage = await admitTransactionReplacementLineage(database, {
    originalOperationId: sourceReview.operationId,
    createdAt: observedAtMs,
  });
  const intent = createEip1559ReplacementIntent({
    kind: "speed-up",
    originalHash: lineage.originalHash as `0x${string}`,
    original: lineage.original,
    signer: lineage.signerAddress,
    configFingerprint: lineage.configFingerprint as `0x${string}`,
    observedAtMs,
    expiresAtMs: observedAtMs + 30_000,
    originalReceipt: null,
    latestNonce: BigInt(20 + index),
    replacementLifecycle: "available",
    liveSameNonce: [lineage.original],
    market: { maxBaseFeePerGas: 90n, maxPriorityFeePerGas: 10n },
    additionalFee: { kind: "none" },
  });
  let attempt = await beginTransactionReplacementAttempt(database, {
    attemptId: `txra:${index.toString(16).padStart(32, "0")}`,
    lineageId: lineage.lineageId,
    intent,
    candidateUnsignedTransactions: [lineage.original.unsignedSerialized],
    createdAt: observedAtMs + 1,
    updatedAt: observedAtMs + 1,
  });
  if (state !== "reviewing") {
    const replacement = Transaction.from(
      attempt.replacement.unsignedSerialized,
    );
    replacement.signature = signer.signingKey.sign(replacement.unsignedHash);
    attempt = await recordSignedTransactionReplacementAttempt(database, {
      attemptId: attempt.attemptId,
      expectedUpdatedAt: attempt.updatedAt,
      rawTransaction: replacement.serialized,
      hash: keccak256(replacement.serialized),
      updatedAt: attempt.updatedAt + 1,
    });
  }
  if (state === "submitting") {
    attempt = await beginTransactionReplacementSubmission(database, {
      attemptId: attempt.attemptId,
      expectedUpdatedAt: attempt.updatedAt,
      updatedAt: attempt.updatedAt + 1,
    });
  }
  return attempt.attemptId;
}

function reviewInput(index: number, updatedAt: number) {
  return {
    operationId: `txop:${index.toString(16).padStart(32, "0")}`,
    profile: "native-transfer-type2-v1" as const,
    chainId: "eip155:1",
    configFingerprint: `0x${"11".repeat(32)}`,
    preflightFingerprint: `0x${"22".repeat(32)}`,
    signerId,
    signerAddress: signer.address,
    unsignedTransaction,
    createdAt: updatedAt,
    updatedAt,
  };
}

async function setup() {
  const database = new DatabaseSync(":memory:");
  const adapter = sqliteAdapter(database);
  await migratePublicDatabase(adapter);
  return { database, adapter };
}

describe("public database initialization", () => {
  test("runs the complete migration before recovery", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);

    await initializePublicDatabase(adapter, () => 100);

    assert.equal(
      database.prepare("PRAGMA user_version").get()?.user_version,
      PUBLIC_DATABASE_SCHEMA_VERSION,
    );
    assert.equal(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'transaction_operations'",
        )
        .get()?.name,
      "transaction_operations",
    );
    database.close();
  });

  test("atomically recovers crash-restored reviews and submissions", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(adapter, reviewInput(1, 10));

    const signedReview = await beginTransactionReview(
      adapter,
      reviewInput(2, 20),
    );
    const signedOperation = await recordSignedTransaction(adapter, {
      operationId: signedReview.operationId,
      expectedUpdatedAt: signedReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 21,
    });

    const terminalReview = await beginTransactionReview(
      adapter,
      reviewInput(3, 30),
    );
    const terminalOperation = await interruptTransactionReview(adapter, {
      operationId: terminalReview.operationId,
      expectedUpdatedAt: terminalReview.updatedAt,
      updatedAt: 31,
    });
    const submissionReview = await beginTransactionReview(
      adapter,
      reviewInput(4, 40),
    );
    const submissionSigned = await recordSignedTransaction(adapter, {
      operationId: submissionReview.operationId,
      expectedUpdatedAt: submissionReview.updatedAt,
      rawTransaction,
      hash,
      updatedAt: 41,
    });
    const submittingOperation = await beginTransactionSubmission(adapter, {
      operationId: submissionSigned.operationId,
      expectedState: "signed",
      expectedUpdatedAt: submissionSigned.updatedAt,
      updatedAt: 42,
    });

    await initializePublicDatabase(adapter, () => 100);

    const operations = await listTransactionOperations(adapter);
    assert.deepEqual(
      operations.find(
        (operation) => operation.operationId === reviewing.operationId,
      ),
      { ...reviewing, state: "interrupted", updatedAt: 100 },
    );
    assert.deepEqual(
      operations.find(
        (operation) => operation.operationId === signedOperation.operationId,
      ),
      signedOperation,
    );
    assert.deepEqual(
      operations.find(
        (operation) => operation.operationId === terminalOperation.operationId,
      ),
      terminalOperation,
    );
    assert.deepEqual(
      operations.find(
        (operation) =>
          operation.operationId === submittingOperation.operationId,
      ),
      {
        ...submittingOperation,
        state: "submission-uncertain",
        updatedAt: 100,
      },
    );
    database.close();
  });

  test("finishes ordered generic and Earn crash cleanup before initialization resolves", async () => {
    const { database, adapter } = await setup();
    const reviewing = earnAdmissionInput(1);
    const signed = earnAdmissionInput(2);
    const submitting = earnAdmissionInput(3);
    await admitEarnWorkflowReviewAndStep(adapter, reviewing);

    const signedAdmission = await admitEarnWorkflowReviewAndStep(
      adapter,
      signed,
    );
    const signedPayload = Transaction.from(signed.review.unsignedTransaction);
    signedPayload.signature = signer.signingKey.sign(
      signedPayload.unsignedHash,
    );
    await recordSignedTransaction(adapter, {
      operationId: signedAdmission.review.operationId,
      expectedUpdatedAt: signedAdmission.review.updatedAt,
      rawTransaction: signedPayload.serialized,
      hash: keccak256(signedPayload.serialized),
      updatedAt: 11,
    });

    const submittingAdmission = await admitEarnWorkflowReviewAndStep(
      adapter,
      submitting,
    );
    const submittingPayload = Transaction.from(
      submitting.review.unsignedTransaction,
    );
    submittingPayload.signature = signer.signingKey.sign(
      submittingPayload.unsignedHash,
    );
    const submittingSigned = await recordSignedTransaction(adapter, {
      operationId: submittingAdmission.review.operationId,
      expectedUpdatedAt: submittingAdmission.review.updatedAt,
      rawTransaction: submittingPayload.serialized,
      hash: keccak256(submittingPayload.serialized),
      updatedAt: 11,
    });
    await beginTransactionSubmission(adapter, {
      operationId: submittingSigned.operationId,
      expectedState: "signed",
      expectedUpdatedAt: submittingSigned.updatedAt,
      updatedAt: 12,
    });

    await initializePublicDatabase(adapter, () => 100);

    assert.deepEqual(
      database
        .prepare(
          "SELECT workflow.workflow_id, workflow.state AS workflow_state, step.state AS step_state, operation.state AS operation_state FROM earn_workflows AS workflow LEFT JOIN earn_workflow_steps AS step ON step.workflow_id = workflow.workflow_id LEFT JOIN transaction_operations AS operation ON operation.operation_id = step.operation_id ORDER BY workflow.workflow_id",
        )
        .all()
        .map((row) => ({ ...row })),
      [
        {
          workflow_id: reviewing.workflow.workflowId,
          workflow_state: "cancelled",
          step_state: "interrupted",
          operation_state: "interrupted",
        },
        {
          workflow_id: signed.workflow.workflowId,
          workflow_state: "cancelled",
          step_state: null,
          operation_state: null,
        },
        {
          workflow_id: submitting.workflow.workflowId,
          workflow_state: "active",
          step_state: "uncertain",
          operation_state: "submission-uncertain",
        },
      ],
    );
    database.close();
  });

  test("advances beyond a restored future timestamp", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(
      adapter,
      reviewInput(4, 1_000),
    );

    await initializePublicDatabase(adapter, () => 100);

    const restored = (await listTransactionOperations(adapter)).find(
      (operation) => operation.operationId === reviewing.operationId,
    );
    assert.equal(restored?.state, "interrupted");
    assert.equal(restored?.updatedAt, 1_001);
    database.close();
  });

  test("recovers independent replacement review, signed, and submitting states", async () => {
    const { database, adapter } = await setup();
    const reviewingId = await replacementCrashFixture(adapter, 1, "reviewing");
    const signedId = await replacementCrashFixture(adapter, 2, "signed");
    const submittingId = await replacementCrashFixture(
      adapter,
      3,
      "submitting",
    );

    await initializePublicDatabase(adapter, () => 100_000);

    assert.equal(
      (await readTransactionReplacementAttempt(adapter, reviewingId))?.state,
      "interrupted",
    );
    assert.equal(
      (await readTransactionReplacementAttempt(adapter, signedId))?.state,
      "signed-resolution-required",
    );
    assert.equal(
      (await readTransactionReplacementAttempt(adapter, submittingId))?.state,
      "submission-uncertain",
    );
    database.close();
  });

  test("does not let an unrelated terminal timestamp block review recovery", async () => {
    const { database, adapter } = await setup();
    const reviewing = await beginTransactionReview(adapter, reviewInput(8, 10));
    const terminalReview = await beginTransactionReview(
      adapter,
      reviewInput(9, 20),
    );
    await interruptTransactionReview(adapter, {
      operationId: terminalReview.operationId,
      expectedUpdatedAt: terminalReview.updatedAt,
      updatedAt: 21,
    });
    database
      .prepare(
        "UPDATE transaction_operations SET updated_at = ? WHERE operation_id = ?",
      )
      .run(Number.MAX_SAFE_INTEGER, terminalReview.operationId);

    await initializePublicDatabase(adapter, () => 100);

    const operations = await listTransactionOperations(adapter);
    assert.equal(
      operations.find(
        (operation) => operation.operationId === reviewing.operationId,
      )?.state,
      "interrupted",
    );
    assert.equal(
      operations.find(
        (operation) => operation.operationId === terminalReview.operationId,
      )?.updatedAt,
      Number.MAX_SAFE_INTEGER,
    );
    database.close();
  });

  test("fails before mutation when a recovery timestamp cannot advance", async () => {
    const { database, adapter } = await setup();
    await beginTransactionReview(adapter, reviewInput(5, 10));
    await beginTransactionReview(
      adapter,
      reviewInput(6, Number.MAX_SAFE_INTEGER),
    );

    await assert.rejects(
      () => initializePublicDatabase(adapter, () => 100),
      /cannot advance safely/,
    );

    assert.deepEqual(
      (await listTransactionOperations(adapter)).map((operation) => ({
        state: operation.state,
        updatedAt: operation.updatedAt,
      })),
      [
        { state: "reviewing", updatedAt: 10 },
        { state: "reviewing", updatedAt: Number.MAX_SAFE_INTEGER },
      ],
    );
    database.close();
  });

  test("does not read the clock or mutate when no crash state is restored", async () => {
    const { database, adapter } = await setup();
    const review = await beginTransactionReview(adapter, reviewInput(7, 50));
    const terminal = await interruptTransactionReview(adapter, {
      operationId: review.operationId,
      expectedUpdatedAt: review.updatedAt,
      updatedAt: 51,
    });

    await initializePublicDatabase(adapter, () => {
      throw new Error("clock must not be read");
    });

    assert.deepEqual(await listTransactionOperations(adapter), [terminal]);
    database.close();
  });
});
