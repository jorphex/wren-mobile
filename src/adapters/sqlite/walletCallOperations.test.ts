import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { migratePublicDatabase } from "./migrations";
import {
  beginTransactionSubmission,
  beginTransactionReview,
  recordSignedTransaction,
} from "./transactionOperations";
import {
  admitWalletCallBundle,
  attachWalletCallOperation,
  listWalletCallReconciliationCandidates,
  readWalletCallOperationStatus,
  settleWalletCallOperation,
  MAX_WALLET_CALL_OPERATIONS_PER_APP_SENDER,
} from "./walletCallOperations";

function adapter(database: DatabaseSync): SQLiteDatabase {
  const value = {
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
        await operation(value as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return value as unknown as SQLiteDatabase;
}

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const scope = {
  topic: "a".repeat(64),
  account: signer.address,
  chainId: "eip155:1" as const,
  authorityExpiresAt: 100,
};
const unsignedTransaction = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 1,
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
const transactionHash = keccak256(rawTransaction);

async function setup() {
  const database = new DatabaseSync(":memory:");
  const sqlite = adapter(database);
  await migratePublicDatabase(sqlite);
  const reviewing = await beginTransactionReview(sqlite, {
    operationId: `txop:${"1".repeat(32)}`,
    profile: "native-transfer-type2-v1",
    chainId: "eip155:1",
    configFingerprint: `0x${"1".repeat(64)}`,
    preflightFingerprint: `0x${"2".repeat(64)}`,
    signerId: `local:${"a".repeat(32)}:${signer.address.toLowerCase()}`,
    signerAddress: signer.address,
    unsignedTransaction,
    createdAt: 1,
    updatedAt: 1,
  });
  const operation = await recordSignedTransaction(sqlite, {
    operationId: reviewing.operationId,
    expectedUpdatedAt: reviewing.updatedAt,
    rawTransaction,
    hash: transactionHash,
    updatedAt: 2,
  });
  return { database, sqlite, operation };
}

describe("durable wallet-call operations", () => {
  test("caps one app and sender without consuming another scope", async () => {
    const { database, sqlite } = await setup();
    for (
      let index = 0;
      index < MAX_WALLET_CALL_OPERATIONS_PER_APP_SENDER;
      index += 1
    ) {
      assert.equal(
        (
          await admitWalletCallBundle(sqlite, {
            scope,
            requestedId: `bundle-${index}`,
            callCount: 1,
            nowSeconds: 1,
            randomBytes: async () => new Uint8Array(32),
          })
        ).state,
        "admitted",
      );
    }
    assert.equal(
      (
        await admitWalletCallBundle(sqlite, {
          scope,
          requestedId: "over-cap",
          callCount: 1,
          nowSeconds: 1,
          randomBytes: async () => new Uint8Array(32),
        })
      ).state,
      "capacity",
    );
    assert.equal(
      (
        await admitWalletCallBundle(sqlite, {
          scope: { ...scope, topic: "b".repeat(64) },
          requestedId: "other-app",
          callCount: 1,
          nowSeconds: 1,
          randomBytes: async () => new Uint8Array(32),
        })
      ).state,
      "admitted",
    );
    database.close();
  });

  test("reserves before review and attaches only the next signed operation", async () => {
    const { database, sqlite, operation } = await setup();
    const admitted = await admitWalletCallBundle(sqlite, {
      scope,
      requestedId: "bundle",
      callCount: 1,
      nowSeconds: 1,
      randomBytes: async () => new Uint8Array(32),
    });
    assert.equal(admitted.state, "admitted");
    assert.deepEqual(
      await attachWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        callIndex: 0,
        operationId: operation.operationId,
        nowSeconds: 2,
      }),
      { state: "attached" },
    );
    assert.deepEqual(
      await attachWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        callIndex: 0,
        operationId: operation.operationId,
        nowSeconds: 2,
      }),
      { state: "duplicate" },
    );
    assert.ok(operation.rpcReference);
    assert.deepEqual(await listWalletCallReconciliationCandidates(sqlite, 2), [
      {
        scope,
        id: "bundle",
        callCount: 1,
        operations: [
          {
            callIndex: 0,
            operationId: operation.operationId,
            hash: operation.hash,
            rpcReference: operation.rpcReference,
            state: "signed",
          },
        ],
      },
    ]);
    assert.equal(
      (
        await settleWalletCallOperation(sqlite, {
          scope,
          id: "bundle",
          status: 400,
          nowSeconds: 3,
        })
      )?.status,
      400,
    );
    database.close();
  });

  test("never settles an attached submitting operation as off-chain failure", async () => {
    const { database, sqlite, operation } = await setup();
    await admitWalletCallBundle(sqlite, {
      scope,
      requestedId: "bundle",
      callCount: 1,
      nowSeconds: 1,
      randomBytes: async () => new Uint8Array(32),
    });
    await attachWalletCallOperation(sqlite, {
      scope,
      id: "bundle",
      callIndex: 0,
      operationId: operation.operationId,
      nowSeconds: 2,
    });
    await beginTransactionSubmission(sqlite, {
      operationId: operation.operationId,
      expectedState: "signed",
      expectedUpdatedAt: operation.updatedAt,
      updatedAt: operation.updatedAt + 1,
    });
    await assert.rejects(() =>
      settleWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        status: 400,
        nowSeconds: 4,
      }),
    );
    database.close();
  });

  test("projects an ordered confirmed receipt from the attached exact scope", async () => {
    const { database, sqlite, operation } = await setup();
    assert.ok(operation.hash);
    const admitted = await admitWalletCallBundle(sqlite, {
      scope,
      requestedId: "bundle",
      callCount: 1,
      nowSeconds: 1,
      randomBytes: async () => new Uint8Array(32),
    });
    assert.equal(admitted.state, "admitted");
    await attachWalletCallOperation(sqlite, {
      scope,
      id: "bundle",
      callIndex: 0,
      operationId: operation.operationId,
      nowSeconds: 1,
    });
    const receipt = {
      logs: [
        {
          address: "0x000000000000000000000000000000000000dead" as const,
          data: "0xabcd" as const,
          topics: [`0x${"5".repeat(64)}` as const],
        },
      ],
      status: "0x1" as const,
      blockHash: `0x${"3".repeat(64)}` as const,
      blockNumber: "0x1" as const,
      gasUsed: "0x5208" as const,
      transactionHash: operation.hash,
    };
    const settled = await settleWalletCallOperation(sqlite, {
      scope,
      id: "bundle",
      status: 200,
      receipts: [receipt],
      nowSeconds: 2,
    });
    assert.deepEqual(settled, {
      version: "2.0.0",
      id: "bundle",
      chainId: "0x1",
      status: 200,
      atomic: false,
      receipts: [receipt],
    });
    assert.deepEqual(
      await readWalletCallOperationStatus(sqlite, scope, "bundle", 3),
      settled,
    );
    assert.equal(
      await readWalletCallOperationStatus(
        sqlite,
        { ...scope, topic: "b".repeat(64) },
        "bundle",
        3,
      ),
      undefined,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipt_logs")
        .get()?.count,
      1,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipt_log_topics")
        .get()?.count,
      1,
    );
    database.exec("DELETE FROM wallet_call_bundles");
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipt_logs")
        .get()?.count,
      0,
    );
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_receipt_log_topics")
        .get()?.count,
      0,
    );
    database.exec("DELETE FROM transaction_operations");
    assert.equal(
      database
        .prepare("SELECT count(*) AS count FROM wallet_call_bundle_operations")
        .get()?.count,
      0,
    );
    database.close();
  });

  test("rejects an app-provided id reused by the same app and sender on another chain", async () => {
    const { database, sqlite } = await setup();
    assert.equal(
      (
        await admitWalletCallBundle(sqlite, {
          scope,
          requestedId: "shared-id",
          callCount: 1,
          nowSeconds: 1,
          randomBytes: async () => new Uint8Array(32),
        })
      ).state,
      "admitted",
    );
    assert.equal(
      (
        await admitWalletCallBundle(sqlite, {
          scope: { ...scope, chainId: "eip155:11155111" },
          requestedId: "shared-id",
          callCount: 1,
          nowSeconds: 1,
          randomBytes: async () => new Uint8Array(32),
        })
      ).state,
      "duplicate",
    );
    assert.equal(
      await readWalletCallOperationStatus(
        sqlite,
        { ...scope, chainId: "eip155:11155111" },
        "shared-id",
        2,
      ),
      undefined,
    );
    database.close();
  });

  test("rejects terminal receipt corruption and transaction scope mismatches", async () => {
    const { database, sqlite, operation } = await setup();
    await admitWalletCallBundle(sqlite, {
      scope,
      requestedId: "bundle",
      callCount: 1,
      nowSeconds: 1,
      randomBytes: async () => new Uint8Array(32),
    });
    assert.deepEqual(
      await attachWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        callIndex: 0,
        operationId: `txop:${"f".repeat(32)}`,
        nowSeconds: 1,
      }),
      { state: "conflict" },
    );
    await attachWalletCallOperation(sqlite, {
      scope,
      id: "bundle",
      callIndex: 0,
      operationId: operation.operationId,
      nowSeconds: 1,
    });
    await assert.rejects(() =>
      settleWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        status: 200,
        receipts: [],
        nowSeconds: 2,
      }),
    );
    await assert.rejects(() =>
      settleWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        status: 500,
        receipts: [
          {
            logs: [],
            status: "0x0",
            blockHash: `0x${"3".repeat(64)}`,
            blockNumber: "0x1",
            gasUsed: "0x5208",
            transactionHash: `0x${"4".repeat(64)}`,
          },
        ],
        nowSeconds: 2,
      }),
    );
    database.close();
  });

  test("rejects receipts reordered across attached transaction operations", async () => {
    const { database, sqlite, operation } = await setup();
    const secondUnsigned = Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 2,
      to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
      value: 2n,
      gasLimit: 21_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      data: "0x",
      accessList: [],
    }).unsignedSerialized;
    const secondSigned = Transaction.from(secondUnsigned);
    secondSigned.signature = signer.signingKey.sign(secondSigned.unsignedHash);
    const secondReview = await beginTransactionReview(sqlite, {
      operationId: `txop:${"2".repeat(32)}`,
      profile: "native-transfer-type2-v1",
      chainId: "eip155:1",
      configFingerprint: `0x${"1".repeat(64)}`,
      preflightFingerprint: `0x${"3".repeat(64)}`,
      signerId: `local:${"a".repeat(32)}:${signer.address.toLowerCase()}`,
      signerAddress: signer.address,
      unsignedTransaction: secondUnsigned,
      createdAt: 2,
      updatedAt: 2,
    });
    const secondOperation = await recordSignedTransaction(sqlite, {
      operationId: secondReview.operationId,
      expectedUpdatedAt: secondReview.updatedAt,
      rawTransaction: secondSigned.serialized,
      hash: keccak256(secondSigned.serialized),
      updatedAt: 3,
    });
    const firstHash = operation.hash;
    const secondHash = secondOperation.hash;
    assert.ok(firstHash);
    assert.ok(secondHash);
    await admitWalletCallBundle(sqlite, {
      scope,
      requestedId: "bundle",
      callCount: 2,
      nowSeconds: 1,
      randomBytes: async () => new Uint8Array(32),
    });
    for (const [callIndex, attached] of [
      operation,
      secondOperation,
    ].entries()) {
      assert.deepEqual(
        await attachWalletCallOperation(sqlite, {
          scope,
          id: "bundle",
          callIndex,
          operationId: attached.operationId,
          nowSeconds: 3,
        }),
        { state: "attached" },
      );
    }
    const receipt = (transactionHash: `0x${string}`) => ({
      logs: [],
      status: "0x1" as const,
      blockHash: `0x${"3".repeat(64)}` as const,
      blockNumber: "0x1" as const,
      gasUsed: "0x5208" as const,
      transactionHash,
    });
    await assert.rejects(() =>
      settleWalletCallOperation(sqlite, {
        scope,
        id: "bundle",
        status: 200,
        receipts: [receipt(secondHash), receipt(firstHash)],
        nowSeconds: 4,
      }),
    );
    database.close();
  });

  test("retains post-admission status authority after the session expires", async () => {
    const { database, sqlite } = await setup();
    await admitWalletCallBundle(sqlite, {
      scope,
      requestedId: "bundle",
      callCount: 1,
      nowSeconds: 1,
      randomBytes: async () => new Uint8Array(32),
    });
    const settled = await settleWalletCallOperation(sqlite, {
      scope,
      id: "bundle",
      status: 400,
      nowSeconds: 101,
    });
    assert.equal(settled?.status, 400);
    assert.equal(
      (await readWalletCallOperationStatus(sqlite, scope, "bundle", 102))
        ?.status,
      400,
    );
    database.close();
  });
});
