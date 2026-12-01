import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { Transaction, Wallet } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import {
  createSweepEvidence,
  snapshotSweepSelection,
  type SweepEvidence,
} from "../../domain/sweep";
import { migratePublicDatabase } from "./migrations";
import {
  admitSweepOperation,
  admitSweepReviewAndCall,
  MAX_SWEEP_OPERATIONS,
  readSweepOperation,
  settleSweepCallReceipt,
  validateSweepOperationsInTransaction,
} from "./sweepOperations";
import {
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  NATIVE_TRANSFER_TRANSACTION_PROFILE,
  beginTransactionSubmission,
  discardUnsubmittedTransactionInTransaction,
  markTransactionSubmissionUncertain,
  markTransactionSubmitted,
  readTransactionOperation,
  recordSignedTransaction,
} from "./transactionOperations";
import {
  admitTransactionReplacementLineage,
  TransactionReplacementPersistenceError,
} from "./transactionReplacement";

const SIGNER = new Wallet(
  "0xac0974bec39a17e36c1d19d4a2e9eb0ce3606eb48b7c4d8f7e53f3d6c92c6f12",
);
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TOKEN = "0x00000000000000000000000000000000000000A1";
const CONFIG = `0x${"a".repeat(64)}` as const;
const SWEEP_ID = `sweep:${"1".repeat(32)}` as const;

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

function evidence(): SweepEvidence {
  return createSweepEvidence({
    selection: snapshotSweepSelection({
      account: SIGNER.address,
      chainId: "eip155:1",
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

function unsigned(call: SweepEvidence["calls"][number], nonce: number) {
  return Transaction.from({
    type: 2,
    chainId: 1,
    nonce,
    to: call.to,
    data: call.data,
    value: call.value,
    gasLimit: 100_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
  }).unsignedSerialized;
}

function review(
  value: SweepEvidence,
  index: number,
  id: `txop:${string}`,
  createdAt: number,
) {
  const call = value.calls[index]!;
  return {
    operationId: id,
    profile:
      call.kind === "erc20-transfer"
        ? ERC20_TRANSFER_TRANSACTION_PROFILE
        : NATIVE_TRANSFER_TRANSACTION_PROFILE,
    chainId: value.chainId,
    configFingerprint: CONFIG,
    preflightFingerprint: value.fingerprint,
    signerId: `local:${"b".repeat(32)}:${SIGNER.address.toLowerCase()}`,
    signerAddress: SIGNER.address,
    unsignedTransaction: unsigned(call, index),
    createdAt,
    updatedAt: createdAt,
  } as const;
}

function admission(value: SweepEvidence) {
  return {
    sweepId: SWEEP_ID,
    evidence: value,
    configFingerprint: CONFIG,
    createdAt: 20,
  } as const;
}

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  return { sqlite, database };
}

async function submitFirst(database: SQLiteDatabase, value: SweepEvidence) {
  const operationId = `txop:${"2".repeat(32)}` as const;
  const raw = Transaction.from(unsigned(value.calls[0]!, 0));
  raw.signature = SIGNER.signingKey.sign(raw.unsignedHash);
  const signed = await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: 20,
    rawTransaction: raw.serialized,
    hash: raw.hash!,
    updatedAt: 21,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId,
    expectedState: "signed",
    expectedUpdatedAt: signed.updatedAt,
    updatedAt: 22,
  });
  return markTransactionSubmitted(database, {
    operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 23,
  });
}

async function settleFirst(
  database: SQLiteDatabase,
  value: SweepEvidence,
  status: "0x0" | "0x1" = "0x1",
): Promise<void> {
  const submitted = await submitFirst(database, value);
  await settleSweepCallReceipt(database, {
    sweepId: SWEEP_ID,
    callIndex: 0,
    receipt: {
      transactionHash: submitted.hash! as `0x${string}`,
      status,
      blockNumber: "0x10",
      blockHash: `0x${"c".repeat(64)}`,
    },
    updatedAt: 24,
  });
}

async function settleSecond(
  database: SQLiteDatabase,
  value: SweepEvidence,
): Promise<void> {
  const operationId = `txop:${"3".repeat(32)}` as const;
  const raw = Transaction.from(unsigned(value.calls[1]!, 1));
  raw.signature = SIGNER.signingKey.sign(raw.unsignedHash);
  const signed = await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: 25,
    rawTransaction: raw.serialized,
    hash: raw.hash!,
    updatedAt: 26,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId,
    expectedState: "signed",
    expectedUpdatedAt: signed.updatedAt,
    updatedAt: 27,
  });
  await markTransactionSubmitted(database, {
    operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 28,
  });
  await settleSweepCallReceipt(database, {
    sweepId: SWEEP_ID,
    callIndex: 1,
    receipt: {
      transactionHash: raw.hash! as `0x${string}`,
      status: "0x1",
      blockNumber: "0x11",
      blockHash: `0x${"d".repeat(64)}`,
    },
    updatedAt: 29,
  });
}

function cloneSweepWithTwoCalls(
  sqlite: DatabaseSync,
  sourceSweepId: string,
  sourceOperationIds: readonly [string, string],
  cloneIndex: number,
): void {
  const cloneSweepId = `sweep:${cloneIndex.toString(16).padStart(32, "0")}`;
  const cloneOperationIds = [
    `txop:${(cloneIndex * 2).toString(16).padStart(32, "0")}`,
    `txop:${(cloneIndex * 2 + 1).toString(16).padStart(32, "0")}`,
  ] as const;
  const cloneOperation = sqlite.prepare(`
    INSERT INTO transaction_operations (
      operation_id, profile, chain_id, config_fingerprint,
      preflight_fingerprint, signer_id, signer_address,
      unsigned_transaction, state, raw_transaction, hash, created_at, updated_at
    ) SELECT ?, profile, chain_id, config_fingerprint,
             preflight_fingerprint, signer_id, signer_address,
             unsigned_transaction, state, raw_transaction, hash, created_at, updated_at
        FROM transaction_operations WHERE operation_id = ?
  `);
  cloneOperation.run(cloneOperationIds[0], sourceOperationIds[0]);
  cloneOperation.run(cloneOperationIds[1], sourceOperationIds[1]);
  sqlite
    .prepare(
      `
      INSERT INTO sweep_operations (
        sweep_id, account, chain_id, recipient, call_count,
        evidence_fingerprint, evidence_json, config_fingerprint,
        created_at, updated_at, expires_at
      ) SELECT ?, account, chain_id, recipient, call_count,
               evidence_fingerprint, evidence_json, config_fingerprint,
               created_at, updated_at, expires_at
          FROM sweep_operations WHERE sweep_id = ?
    `,
    )
    .run(cloneSweepId, sourceSweepId);
  const cloneCall = sqlite.prepare(`
    INSERT INTO sweep_operation_calls (
      sweep_id, call_index, call_fingerprint, transaction_operation_id,
      receipt_transaction_hash, receipt_status, receipt_block_number,
      receipt_block_hash, created_at, updated_at
    ) SELECT ?, call_index, call_fingerprint, ?, receipt_transaction_hash,
             receipt_status, receipt_block_number, receipt_block_hash,
             created_at, updated_at
        FROM sweep_operation_calls WHERE sweep_id = ? AND call_index = ?
  `);
  cloneCall.run(cloneSweepId, cloneOperationIds[0], sourceSweepId, 0);
  cloneCall.run(cloneSweepId, cloneOperationIds[1], sourceSweepId, 1);
}

test("Sweep parent, exact reviewing outbox, and call association commit atomically", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const persisted = await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, `txop:${"2".repeat(32)}`, 20),
    callIndex: 0,
  });
  assert.equal(persisted.review.state, "reviewing");
  assert.equal(persisted.call.callFingerprint.length, 66);
  assert.deepEqual(persisted.sweep.recovery, {
    status: "stopped-requires-fresh-review",
    confirmedCount: 0,
    confirmedPrefix: [],
    nextIndex: 0,
    automaticallyContinue: false,
  });
  sqlite.close();
});

test("a non-matching outbox profile rolls back parent admission and review", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  await assert.rejects(() =>
    admitSweepReviewAndCall(database, {
      operation: admission(value),
      review: {
        ...review(value, 0, `txop:${"2".repeat(32)}`, 20),
        profile: NATIVE_TRANSFER_TRANSACTION_PROFILE,
      },
      callIndex: 0,
    }),
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM sweep_operations").get()
      ?.count,
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM transaction_operations").get()
      ?.count,
    0,
  );
  sqlite.close();
});

test("a submitted Sweep call cannot start an Activity replacement lineage", async () => {
  const { sqlite, database } = await fixture();
  try {
    const value = evidence();
    await admitSweepReviewAndCall(database, {
      operation: admission(value),
      review: review(value, 0, `txop:${"2".repeat(32)}`, 20),
      callIndex: 0,
    });
    const submitted = await submitFirst(database, value);
    await assert.rejects(
      admitTransactionReplacementLineage(database, {
        originalOperationId: submitted.operationId,
        createdAt: submitted.updatedAt + 1,
      }),
      (error) =>
        error instanceof TransactionReplacementPersistenceError &&
        error.code === "original-managed-by-sweep",
    );
  } finally {
    sqlite.close();
  }
});

test("only a succeeded exact receipt can unlock the next immutable association", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, `txop:${"2".repeat(32)}`, 20),
    callIndex: 0,
  });
  await assert.rejects(() =>
    admitSweepReviewAndCall(database, {
      operation: admission(value),
      review: review(value, 1, `txop:${"3".repeat(32)}`, 25),
      callIndex: 1,
    }),
  );
  await settleFirst(database, value);
  const second = await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 1, `txop:${"3".repeat(32)}`, 25),
    callIndex: 1,
  });
  assert.equal(second.call.index, 1);
  assert.equal(second.sweep.recovery.status, "stopped-requires-fresh-review");
  sqlite.close();
});

test("receipt evidence is exact, append-once, and cannot be rewritten", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, `txop:${"2".repeat(32)}`, 20),
    callIndex: 0,
  });
  await settleFirst(database, value);
  await assert.rejects(() =>
    settleSweepCallReceipt(database, {
      sweepId: SWEEP_ID,
      callIndex: 0,
      receipt: {
        transactionHash: `0x${"d".repeat(64)}`,
        status: "0x1",
        blockNumber: "0x10",
        blockHash: `0x${"c".repeat(64)}`,
      },
      updatedAt: 25,
    }),
  );
  const stored = await readSweepOperation(database, SWEEP_ID);
  assert.equal(stored?.calls[0]?.receiptEvidence?.status, "0x1");
  assert.equal(stored?.recovery.status, "stopped-requires-fresh-review");
  sqlite.close();
});

test("receipt-proven reverts remain grouped while the outbox is under capacity", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const revertedOperationId = `txop:${"2".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, revertedOperationId, 20),
    callIndex: 0,
  });
  await settleFirst(database, value, "0x0");
  assert.equal(
    (await readSweepOperation(database, SWEEP_ID))?.recovery.status,
    "confirmed-reverted",
  );

  await admitSweepReviewAndCall(database, {
    operation: {
      ...admission(value),
      sweepId: `sweep:${"7".repeat(32)}`,
    },
    review: review(value, 0, `txop:${"6".repeat(32)}`, 20),
    callIndex: 0,
  });

  assert.equal(
    (await readSweepOperation(database, SWEEP_ID))?.recovery.status,
    "confirmed-reverted",
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS count FROM transaction_operations WHERE operation_id = ?",
      )
      .get(revertedOperationId)?.count,
    1,
  );
  sqlite.close();
});

test("an under-cap outbox review preserves every terminal Sweep grouping", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const firstOperationId = `txop:${"2".repeat(32)}` as const;
  const secondOperationId = `txop:${"3".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, firstOperationId, 20),
    callIndex: 0,
  });
  await settleFirst(database, value);
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 1, secondOperationId, 25),
    callIndex: 1,
  });
  await settleSecond(database, value);
  const newerSweepId = `sweep:${(1_000).toString(16).padStart(32, "0")}`;
  cloneSweepWithTwoCalls(
    sqlite,
    SWEEP_ID,
    [firstOperationId, secondOperationId],
    1_000,
  );
  sqlite
    .prepare("UPDATE sweep_operations SET updated_at = 100 WHERE sweep_id = ?")
    .run(newerSweepId);

  const nextSweepId = `sweep:${"7".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: {
      ...admission(value),
      sweepId: nextSweepId,
    },
    review: review(value, 0, `txop:${"6".repeat(32)}`, 20),
    callIndex: 0,
  });

  assert.equal(
    (await readSweepOperation(database, SWEEP_ID))?.recovery.status,
    "completed",
  );
  assert.equal(
    (await readSweepOperation(database, newerSweepId))?.recovery.status,
    "completed",
  );
  assert.ok(await readSweepOperation(database, nextSweepId));
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM sweep_operations").get()
      ?.count,
    3,
  );
  sqlite.close();
});

test("an outbox-capacity retry releases only the oldest terminal Sweep grouping", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const firstOperationId = `txop:${"2".repeat(32)}` as const;
  const secondOperationId = `txop:${"3".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, firstOperationId, 20),
    callIndex: 0,
  });
  await settleFirst(database, value);
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 1, secondOperationId, 25),
    callIndex: 1,
  });
  await settleSecond(database, value);
  const newerSweepId = `sweep:${(1_000).toString(16).padStart(32, "0")}`;
  cloneSweepWithTwoCalls(
    sqlite,
    SWEEP_ID,
    [firstOperationId, secondOperationId],
    1_000,
  );
  sqlite
    .prepare("UPDATE sweep_operations SET updated_at = 100 WHERE sweep_id = ?")
    .run(newerSweepId);

  const cloneReview = sqlite.prepare(`
    INSERT INTO transaction_operations (
      operation_id, profile, chain_id, config_fingerprint,
      preflight_fingerprint, signer_id, signer_address,
      unsigned_transaction, state, raw_transaction, hash, created_at, updated_at
    ) SELECT ?, profile, chain_id, config_fingerprint,
             preflight_fingerprint, signer_id, signer_address,
             unsigned_transaction, 'reviewing', NULL, NULL, 10, 10
        FROM transaction_operations WHERE operation_id = ?
  `);
  for (let index = 0; index < 996; index += 1) {
    cloneReview.run(
      `txop:${(100_000 + index).toString(16).padStart(32, "0")}`,
      firstOperationId,
    );
  }
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM transaction_operations").get()
      ?.count,
    1_000,
  );

  const nextSweepId = `sweep:${"7".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: {
      ...admission(value),
      sweepId: nextSweepId,
    },
    review: review(value, 0, `txop:${"6".repeat(32)}`, 200),
    callIndex: 0,
  });

  assert.equal(await readSweepOperation(database, SWEEP_ID), null);
  assert.equal(
    (await readSweepOperation(database, newerSweepId))?.recovery.status,
    "completed",
  );
  assert.ok(await readSweepOperation(database, nextSweepId));
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS count FROM sweep_operation_calls WHERE sweep_id = ?",
      )
      .get(newerSweepId)?.count,
    2,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM transaction_operations").get()
      ?.count,
    999,
  );
  sqlite.close();
});

test("the migration integrity seam decodes Sweep state without writing it", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, `txop:${"2".repeat(32)}`, 20),
    callIndex: 0,
  });
  const before = sqlite
    .prepare("SELECT updated_at FROM sweep_operations WHERE sweep_id = ?")
    .get(SWEEP_ID)?.updated_at;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    await validateSweepOperationsInTransaction(transaction);
  });
  assert.equal(
    sqlite
      .prepare("SELECT updated_at FROM sweep_operations WHERE sweep_id = ?")
      .get(SWEEP_ID)?.updated_at,
    before,
  );
  sqlite.close();
});

test("capacity retention removes the oldest receipt-proven terminal Sweep and preserves uncertain authority", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const uncertainSweepId = `sweep:${"9".repeat(32)}` as const;
  const uncertainOperationId = `txop:${"8".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: {
      ...admission(value),
      sweepId: uncertainSweepId,
    },
    review: review(value, 0, uncertainOperationId, 20),
    callIndex: 0,
  });
  const uncertainRaw = Transaction.from(unsigned(value.calls[0]!, 0));
  uncertainRaw.signature = SIGNER.signingKey.sign(uncertainRaw.unsignedHash);
  const uncertainSigned = await recordSignedTransaction(database, {
    operationId: uncertainOperationId,
    expectedUpdatedAt: 20,
    rawTransaction: uncertainRaw.serialized,
    hash: uncertainRaw.hash!,
    updatedAt: 21,
  });
  const uncertainSubmitting = await beginTransactionSubmission(database, {
    operationId: uncertainOperationId,
    expectedState: "signed",
    expectedUpdatedAt: uncertainSigned.updatedAt,
    updatedAt: 22,
  });
  await markTransactionSubmissionUncertain(database, {
    operationId: uncertainOperationId,
    expectedUpdatedAt: uncertainSubmitting.updatedAt,
    updatedAt: 23,
  });

  const firstOperationId = `txop:${"2".repeat(32)}` as const;
  const secondOperationId = `txop:${"3".repeat(32)}` as const;
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 0, firstOperationId, 20),
    callIndex: 0,
  });
  await settleFirst(database, value);
  await admitSweepReviewAndCall(database, {
    operation: admission(value),
    review: review(value, 1, secondOperationId, 25),
    callIndex: 1,
  });
  await settleSecond(database, value);
  assert.equal(
    (await readSweepOperation(database, SWEEP_ID))?.recovery.status,
    "completed",
  );

  for (
    let index = 1_000;
    index < 1_000 + MAX_SWEEP_OPERATIONS - 2;
    index += 1
  ) {
    cloneSweepWithTwoCalls(
      sqlite,
      SWEEP_ID,
      [firstOperationId, secondOperationId],
      index,
    );
  }
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM sweep_operations").get()
      ?.count,
    MAX_SWEEP_OPERATIONS,
  );

  const newSweepId = `sweep:${"f".repeat(32)}` as const;
  await admitSweepOperation(database, {
    ...admission(value),
    sweepId: newSweepId,
  });

  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM sweep_operations").get()
      ?.count,
    MAX_SWEEP_OPERATIONS,
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS count FROM sweep_operations WHERE sweep_id = ?",
      )
      .get(uncertainSweepId)?.count,
    1,
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT count(*) AS count FROM sweep_operation_calls WHERE transaction_operation_id = ?",
      )
      .get(uncertainOperationId)?.count,
    1,
  );
  assert.equal(
    (await readSweepOperation(database, uncertainSweepId))?.recovery.status,
    "receipt-reconciliation-required",
  );
  assert.ok(await readSweepOperation(database, newSweepId));
  sqlite.close();
});

test("discarded Sweep groups release capacity and preserve the settled prefix in Activity", async () => {
  const { sqlite, database } = await fixture();
  try {
    const value = evidence();
    const firstId = `txop:${"2".repeat(32)}` as const;
    const secondId = `txop:${"3".repeat(32)}` as const;
    await admitSweepReviewAndCall(database, {
      operation: admission(value),
      review: review(value, 0, firstId, 20),
      callIndex: 0,
    });
    await settleFirst(database, value);
    await admitSweepReviewAndCall(database, {
      operation: admission(value),
      review: review(value, 1, secondId, 25),
      callIndex: 1,
    });
    const raw = Transaction.from(unsigned(value.calls[1]!, 1));
    raw.signature = SIGNER.signingKey.sign(raw.unsignedHash);
    const signed = await recordSignedTransaction(database, {
      operationId: secondId,
      expectedUpdatedAt: 25,
      rawTransaction: raw.serialized,
      hash: raw.hash!,
      updatedAt: 26,
    });
    await database.withExclusiveTransactionAsync(async (transaction) => {
      await discardUnsubmittedTransactionInTransaction(transaction, {
        operationId: secondId,
        expectedUpdatedAt: signed.updatedAt,
        updatedAt: 27,
      });
    });
    for (let i = 1; i < MAX_SWEEP_OPERATIONS; i++) {
      cloneSweepWithTwoCalls(sqlite, SWEEP_ID, [firstId, secondId], i);
    }
    const oldestId = `sweep:${"1".padStart(32, "0")}`;
    const newId = `sweep:${"f".repeat(32)}` as const;
    assert.equal(
      (await readSweepOperation(database, oldestId))?.recovery.confirmedCount,
      1,
    );
    await admitSweepOperation(database, {
      ...admission(value),
      sweepId: newId,
    });
    assert.equal(await readSweepOperation(database, oldestId), null);
    assert.ok(await readSweepOperation(database, newId));
    const oldestConfirmedId = `txop:${"2".padStart(32, "0")}`;
    assert.equal(
      (await readTransactionOperation(database, oldestConfirmedId))?.state,
      "submitted",
    );
  } finally {
    sqlite.close();
  }
});
