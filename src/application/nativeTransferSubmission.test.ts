import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { clearCompletedActivityHistory } from "../adapters/sqlite/activityArchive";
import { rememberSubmittedOutboundTarget } from "../adapters/sqlite/outboundTargetMemory";
import { assessOutboundAddresses } from "./addressSafety";
import {
  readEvmChainRegistry,
  setEvmChainEnabled,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import {
  migratePublicDatabase,
  migratePublicDatabaseThroughV35,
} from "../adapters/sqlite/migrations";
import {
  beginTransactionReview,
  beginTransactionSubmission,
  interruptTransactionReview,
  markTransactionSubmissionUncertain,
  readTransactionOperation,
  recordSignedTransaction,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type {
  ExactRawTransactionSubmissionInput,
  ExactRawTransactionSubmissionPort,
  ExactRawTransactionSubmissionResult,
} from "../ports/rawTransactionSubmission";
import type {
  RpcEndpointHealth,
  RpcPort,
  RpcReadSession,
  RpcReadSessionOptions,
  RpcReferenceBlock,
} from "../ports/rpc";
import {
  NativeTransferSubmissionError,
  reconcileUncertainTransaction,
  retryUncertainTransaction,
  submitSignedTransaction,
  type NativeTransferSubmissionPorts,
} from "./nativeTransferSubmission";

function sqliteAdapter(
  database: DatabaseSync,
  commit = () => database.exec("COMMIT"),
): SQLiteDatabase {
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
        commit();
      } catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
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
const operationId = `txop:${"12".repeat(16)}`;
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
const transactionHash = keccak256(rawTransaction) as `0x${string}`;
const erc20UnsignedTransaction = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 7,
  to: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  value: 0n,
  gasLimit: 65_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: `0xa9059cbb${"00".repeat(12)}d8da6bf26964af9d7eed9e03e53415d37aa96045${"00".repeat(31)}01`,
  accessList: [],
}).unsignedSerialized;
const erc20Signed = Transaction.from(erc20UnsignedTransaction);
erc20Signed.signature = signer.signingKey.sign(erc20Signed.unsignedHash);
const erc20RawTransaction = erc20Signed.serialized;
const erc20TransactionHash = keccak256(erc20RawTransaction) as `0x${string}`;

function chainFingerprint(chain: EvmChainConfig): `0x${string}` {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

class FakeReadPort implements RpcPort {
  cancelCalls = 0;
  closeCalls = 0;
  readonly requests: { readonly method: string; readonly params: unknown }[] =
    [];
  allowedMethods: readonly string[] | null = null;
  referenceBlock: RpcReferenceBlock | undefined;

  constructor(
    private readonly chain: EvmChainConfig,
    private readonly reply: (method: string) => Promise<unknown> | unknown,
    private readonly fingerprintOverride?: string,
  ) {}

  getChainId() {
    return this.chain.id;
  }
  getConfigFingerprint() {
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
    this.allowedMethods = [...allowedMethods];
    this.referenceBlock = options?.referenceBlock;
    return {
      request: async (method, params) => {
        this.requests.push({ method, params });
        return this.reply(method);
      },
      close: () => {
        this.closeCalls += 1;
      },
    };
  }
  request(method: string): Promise<unknown> {
    return Promise.resolve(this.reply(method));
  }
}

class FakeSubmissionPort implements ExactRawTransactionSubmissionPort {
  cancelCalls = 0;
  readonly calls: ExactRawTransactionSubmissionInput[] = [];

  constructor(
    private readonly chain: EvmChainConfig,
    private readonly submit: (
      input: ExactRawTransactionSubmissionInput,
    ) => Promise<unknown> | unknown,
    private readonly fingerprintOverride?: `0x${string}`,
  ) {}

  getChainId() {
    return this.chain.id;
  }
  getConfigFingerprint() {
    return this.fingerprintOverride ?? chainFingerprint(this.chain);
  }
  cancelPending(): void {
    this.cancelCalls += 1;
  }
  async submitExact(
    input: ExactRawTransactionSubmissionInput,
  ): Promise<ExactRawTransactionSubmissionResult> {
    this.calls.push(input);
    return (await this.submit(input)) as ExactRawTransactionSubmissionResult;
  }
}

interface Fixture {
  readonly sqlite: DatabaseSync;
  readonly database: SQLiteDatabase;
  readonly chain: EvmChainConfig;
  readonly operation: TransactionOperation;
}

async function fixture(
  profile: TransactionOperation["profile"] = "native-transfer-type2-v1",
  signed = true,
  migrate: (
    database: SQLiteDatabase,
  ) => Promise<unknown> = migratePublicDatabase,
): Promise<Fixture> {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migrate(database);
  const registry = await readEvmChainRegistry(database);
  const chain = registry.chains.find(
    (candidate) => candidate.id === "eip155:1",
  );
  assert.ok(chain);
  const transaction =
    profile === "erc20-transfer-type2-v1"
      ? {
          unsignedTransaction: erc20UnsignedTransaction,
          rawTransaction: erc20RawTransaction,
          transactionHash: erc20TransactionHash,
        }
      : {
          unsignedTransaction,
          rawTransaction,
          transactionHash,
        };
  const reviewing = await beginTransactionReview(database, {
    operationId,
    profile,
    chainId: chain.id,
    configFingerprint: chainFingerprint(chain),
    preflightFingerprint: `0x${"34".repeat(32)}`,
    signerId,
    signerAddress: signer.address,
    unsignedTransaction: transaction.unsignedTransaction,
    createdAt: 100,
    updatedAt: 100,
  });
  const operation = signed
    ? await recordSignedTransaction(database, {
        operationId,
        expectedUpdatedAt: reviewing.updatedAt,
        rawTransaction: transaction.rawTransaction,
        hash: transaction.transactionHash,
        updatedAt: 101,
      })
    : reviewing;
  return { sqlite, database, chain, operation };
}

function ports(
  read: FakeReadPort,
  submission: FakeSubmissionPort,
  seen: EvmChainConfig[] = [],
): NativeTransferSubmissionPorts {
  return {
    createReadPort(chain) {
      seen.push(chain);
      return read;
    },
    createSubmissionPort(chain) {
      seen.push(chain);
      return submission;
    },
  };
}

async function makeUncertain(value: Fixture): Promise<TransactionOperation> {
  const submitting = await beginTransactionSubmission(value.database, {
    operationId,
    expectedState: "signed",
    expectedUpdatedAt: value.operation.updatedAt,
    updatedAt: 102,
  });
  return markTransactionSubmissionUncertain(value.database, {
    operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 103,
  });
}

function assertCode(code: NativeTransferSubmissionError["code"]) {
  return (error: unknown) =>
    error instanceof NativeTransferSubmissionError && error.code === code;
}

describe("native transfer submission and reconciliation", () => {
  test("submits once from the enabled operation chain even when it is not selected", async () => {
    const value = await fixture();
    await setEvmChainEnabled(value.database, "eip155:11155111", true);
    await setSelectedEvmChain(value.database, "eip155:11155111");
    const read = new FakeReadPort(value.chain, () => null);
    let clockReads = 0;
    const submission = new FakeSubmissionPort(value.chain, () => {
      assert.equal(clockReads, 2);
      return { transactionHash };
    });
    const seen: EvmChainConfig[] = [];
    const result = await submitSignedTransaction(
      value.database,
      operationId,
      ports(read, submission, seen),
      {
        nowMs: (() => {
          let time = 200;
          return () => {
            clockReads += 1;
            return time++;
          };
        })(),
      },
    );

    assert.equal(result.state, "submitted");
    assert.equal(result.updatedAt, 201);
    assert.deepEqual(submission.calls, [
      { rawTransaction, expectedHash: transactionHash },
    ]);
    assert.equal(seen[0], seen[1]);
    assert.ok(read.cancelCalls > 0);
    assert.ok(submission.cancelCalls > 0);
    value.sqlite.close();
  });

  test("rejects an unsafe reserved timestamp before ports or transport", async () => {
    const value = await fixture();
    let factoryCalls = 0;
    const factories: NativeTransferSubmissionPorts = {
      createReadPort: () => {
        factoryCalls += 1;
        return new FakeReadPort(value.chain, () => null);
      },
      createSubmissionPort: () => {
        factoryCalls += 1;
        return new FakeSubmissionPort(value.chain, () => ({ transactionHash }));
      },
    };
    await assert.rejects(
      submitSignedTransaction(value.database, operationId, factories, {
        nowMs: () => Number.MAX_SAFE_INTEGER,
      }),
      assertCode("invalid-clock"),
    );
    assert.equal(factoryCalls, 0);
    assert.equal(
      (await readTransactionOperation(value.database, operationId))?.state,
      "signed",
    );
    value.sqlite.close();
  });

  test("settles a single accepted submission even when address history rolls back its transaction", async () => {
    const value = await fixture();
    try {
      value.sqlite.exec(`CREATE TEMP TRIGGER fail_address_history
        BEFORE INSERT ON outbound_target_memory
        BEGIN SELECT RAISE(ROLLBACK, 'address history write failed'); END`);
      const submission = new FakeSubmissionPort(value.chain, () => ({
        transactionHash,
      }));
      const completed = await submitSignedTransaction(
        value.database,
        operationId,
        ports(new FakeReadPort(value.chain, () => null), submission),
        { nowMs: () => 200 },
      );
      assert.equal(completed.state, "submitted");
      assert.equal(submission.calls.length, 1);
      assert.equal(
        (await readTransactionOperation(value.database, operationId))?.state,
        "submitted",
      );
    } finally {
      value.sqlite.close();
    }
  });

  for (const commitApplied of [false, true]) {
    test(`settles one accepted broadcast when the address-history commit ${commitApplied ? "loses its acknowledgment" : "fails before it applies"}`, async () => {
      const value = await fixture();
      try {
        const vaultId = "ab".repeat(16);
        value.sqlite
          .prepare("INSERT INTO vaults VALUES (?, 'private-key', 1, NULL)")
          .run(vaultId);
        value.sqlite
          .prepare(
            "INSERT INTO accounts VALUES (?, 'private-key', ?, ?, NULL, 1)",
          )
          .run(signerId, signer.address, vaultId);
        const countHistory = value.sqlite.prepare(
          "SELECT count(*) AS count FROM outbound_target_memory",
        );
        let injected = false;
        const database = sqliteAdapter(value.sqlite, () => {
          if (!injected && countHistory.get()?.count === 1) {
            injected = true;
            if (commitApplied) value.sqlite.exec("COMMIT");
            throw new Error("address history commit failed");
          }
          value.sqlite.exec("COMMIT");
        });
        const submission = new FakeSubmissionPort(value.chain, () => ({
          transactionHash,
        }));
        const completed = await submitSignedTransaction(
          database,
          operationId,
          ports(new FakeReadPort(value.chain, () => null), submission),
          { nowMs: () => 200 },
        );
        assert.equal(injected, true);
        assert.equal(completed.state, "submitted");
        assert.equal(submission.calls.length, 1);
        assert.deepEqual(
          await readTransactionOperation(database, operationId),
          completed,
        );
        assert.equal(countHistory.get()?.count, commitApplied ? 1 : 0);
      } finally {
        value.sqlite.close();
      }
    });
  }

  test("uses accepted outbound recipients for address warnings and honors Activity clear", async () => {
    const value = await fixture("erc20-transfer-type2-v1");
    try {
      const vaultId = "ab".repeat(16);
      value.sqlite
        .prepare("INSERT INTO vaults VALUES (?, 'private-key', 1, NULL)")
        .run(vaultId);
      value.sqlite
        .prepare(
          "INSERT INTO accounts VALUES (?, 'private-key', ?, ?, NULL, 1)",
        )
        .run(signerId, signer.address, vaultId);
      const recipient = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
      const similar = `0xd8da${"b".repeat(32)}6045`;
      const addresses = [recipient, similar];
      assert.deepEqual(
        await assessOutboundAddresses(value.database, signerId, addresses, 100),
        [],
      );
      await submitSignedTransaction(
        value.database,
        operationId,
        ports(
          new FakeReadPort(value.chain, () => null),
          new FakeSubmissionPort(value.chain, () => ({
            transactionHash: erc20TransactionHash,
          })),
        ),
        { nowMs: () => 200 },
      );
      assert.deepEqual(
        await assessOutboundAddresses(value.database, signerId, addresses, 300),
        [
          { address: recipient, matchingPositions: [] },
          { address: similar, matchingPositions: [0, 1, 2, 3, 36, 37, 38, 39] },
        ],
      );
      const repeatedTarget = `0x${"22".repeat(20)}`;
      const insertRepeated = value.sqlite
        .prepare(`INSERT INTO transaction_operations (
        operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
        signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash,
        created_at, updated_at
      ) VALUES (?, 'native-transfer-type2-v1', ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?)`);
      for (let index = 0; index < 128; index++) {
        const transaction = Transaction.from(unsignedTransaction);
        transaction.to = repeatedTarget;
        transaction.nonce = 8 + index;
        const request = transaction.unsignedSerialized;
        transaction.signature = signer.signingKey.sign(
          transaction.unsignedHash,
        );
        insertRepeated.run(
          `txop:${(1_000 + index).toString(16).padStart(32, "0")}`,
          value.chain.id,
          value.operation.configFingerprint,
          value.operation.preflightFingerprint,
          signerId,
          signer.address,
          request,
          transaction.serialized,
          transaction.hash,
          300 + index,
          301 + index,
        );
      }
      await rememberSubmittedOutboundTarget(value.database, {
        accountId: signerId,
        chainId: value.chain.id,
        profile: "native-transfer-type2-v1",
        targetAddress: repeatedTarget,
        submittedAtMs: 428,
      });
      assert.deepEqual(
        await assessOutboundAddresses(value.database, signerId, [similar], 500),
        [{ address: similar, matchingPositions: [0, 1, 2, 3, 36, 37, 38, 39] }],
      );
      assert.deepEqual(
        await assessOutboundAddresses(
          value.database,
          `local:${"22".repeat(16)}:${signer.address.toLowerCase()}`,
          addresses,
          300,
        ),
        [],
      );
      await clearCompletedActivityHistory(value.database, []);
      assert.equal(
        (await readTransactionOperation(value.database, operationId))?.state,
        "submitted",
      );
      assert.deepEqual(
        await assessOutboundAddresses(value.database, signerId, addresses, 500),
        [],
      );
    } finally {
      value.sqlite.close();
    }
  });

  test("persists uncertainty for thrown, malformed, mismatched, and cancelled sends", async () => {
    const cases: readonly [
      string,
      (controller: AbortController) => Promise<unknown> | unknown,
      string,
    ][] = [
      [
        "throw",
        () => Promise.reject(new Error("post-dispatch")),
        "submission-uncertain",
      ],
      ["malformed", () => ({ hash: transactionHash }), "submission-uncertain"],
      [
        "mismatch",
        () => ({ transactionHash: `0x${"99".repeat(32)}` }),
        "submission-uncertain",
      ],
      [
        "cancel",
        (controller) => {
          controller.abort();
          return { transactionHash };
        },
        "cancelled",
      ],
    ];
    for (const [label, implementation, code] of cases) {
      const value = await fixture();
      const controller = new AbortController();
      const submission = new FakeSubmissionPort(value.chain, () =>
        implementation(controller),
      );
      await assert.rejects(
        submitSignedTransaction(
          value.database,
          operationId,
          ports(new FakeReadPort(value.chain, () => null), submission),
          { nowMs: () => 200, signal: controller.signal },
        ),
        assertCode(code as NativeTransferSubmissionError["code"]),
        label,
      );
      assert.equal(
        (await readTransactionOperation(value.database, operationId))?.state,
        "submission-uncertain",
      );
      assert.equal(submission.calls.length, 1);
      value.sqlite.close();
    }
  });

  test("ERC-20 native-review interruption is terminal before any submission", async () => {
    const value = await fixture("erc20-transfer-type2-v1", false);
    const interrupted = await interruptTransactionReview(value.database, {
      operationId,
      expectedUpdatedAt: value.operation.updatedAt,
      updatedAt: 101,
    });
    assert.equal(interrupted.profile, "erc20-transfer-type2-v1");
    assert.equal(interrupted.state, "interrupted");
    assert.equal(interrupted.rawTransaction, null);
    assert.equal(interrupted.hash, null);
    value.sqlite.close();
  });

  test("ERC-20 cancellation and restart recovery retain only its exact signed bytes", async () => {
    const value = await fixture("erc20-transfer-type2-v1");
    const controller = new AbortController();
    const submission = new FakeSubmissionPort(value.chain, () => {
      controller.abort();
      return { transactionHash: value.operation.hash };
    });
    await assert.rejects(
      submitSignedTransaction(
        value.database,
        operationId,
        ports(new FakeReadPort(value.chain, () => null), submission),
        { nowMs: () => 200, signal: controller.signal },
      ),
      assertCode("cancelled"),
    );
    const uncertain = await readTransactionOperation(
      value.database,
      operationId,
    );
    assert.equal(uncertain?.profile, "erc20-transfer-type2-v1");
    assert.equal(uncertain?.state, "submission-uncertain");
    assert.equal(uncertain?.hash, value.operation.hash);
    assert.deepEqual(submission.calls, [
      {
        rawTransaction: value.operation.rawTransaction,
        expectedHash: value.operation.hash,
      },
    ]);

    // Simulated process restart: recovery receives no recipient, amount, or
    // token metadata and checks only the durable profile/hash pair.
    const recoveryRead = new FakeReadPort(value.chain, (method) => {
      assert.equal(method, "eth_getTransactionReceipt");
      return { transactionHash: value.operation.hash, status: "0x1" };
    });
    const recoverySubmission = new FakeSubmissionPort(value.chain, () => {
      throw new Error("recovery must not submit again");
    });
    const recovered = await reconcileUncertainTransaction(
      value.database,
      operationId,
      ports(recoveryRead, recoverySubmission),
      { nowMs: () => 300 },
    );
    assert.equal(recovered.profile, "erc20-transfer-type2-v1");
    assert.equal(recovered.state, "submitted");
    assert.equal(recovered.hash, value.operation.hash);
    assert.equal(recoverySubmission.calls.length, 0);
    value.sqlite.close();
  });

  test("keeps durable submitting but exposes only uncertainty when both terminal writes fail", async () => {
    const submissionFailure = await fixture();
    submissionFailure.sqlite.exec(`
      CREATE TRIGGER fail_submission_terminal_writes
      BEFORE UPDATE OF state ON transaction_operations
      WHEN NEW.state IN ('submitted', 'submission-uncertain')
      BEGIN SELECT RAISE(ABORT, 'injected terminal write failure'); END
    `);
    await assert.rejects(
      submitSignedTransaction(
        submissionFailure.database,
        operationId,
        ports(
          new FakeReadPort(submissionFailure.chain, () => null),
          new FakeSubmissionPort(submissionFailure.chain, () => ({
            transactionHash,
          })),
        ),
        { nowMs: () => 250 },
      ),
      assertCode("submission-uncertain"),
    );
    assert.equal(
      (await readTransactionOperation(submissionFailure.database, operationId))
        ?.state,
      "submitting",
    );
    submissionFailure.sqlite.close();

    const reconciliationFailure = await fixture();
    await makeUncertain(reconciliationFailure);
    reconciliationFailure.sqlite.exec(`
      CREATE TRIGGER fail_reconciliation_terminal_writes
      BEFORE UPDATE OF state ON transaction_operations
      WHEN NEW.state IN ('submitted', 'submission-uncertain')
      BEGIN SELECT RAISE(ABORT, 'injected terminal write failure'); END
    `);
    await assert.rejects(
      reconcileUncertainTransaction(
        reconciliationFailure.database,
        operationId,
        ports(
          new FakeReadPort(reconciliationFailure.chain, () => ({
            transactionHash,
          })),
          new FakeSubmissionPort(reconciliationFailure.chain, () => ({
            transactionHash,
          })),
        ),
        { nowMs: () => 350 },
      ),
      assertCode("reconciliation-uncertain"),
    );
    assert.equal(
      (
        await readTransactionOperation(
          reconciliationFailure.database,
          operationId,
        )
      )?.state,
      "submitting",
    );
    reconciliationFailure.sqlite.close();
  });

  test("rejects stale adapter provenance and a configuration race before mutation", async () => {
    const stale = await fixture();
    const staleRead = new FakeReadPort(
      stale.chain,
      () => null,
      `0x${"99".repeat(32)}`,
    );
    const staleSubmission = new FakeSubmissionPort(stale.chain, () => ({
      transactionHash,
    }));
    await assert.rejects(
      submitSignedTransaction(
        stale.database,
        operationId,
        ports(staleRead, staleSubmission),
      ),
      assertCode("network-changed"),
    );
    assert.equal(
      (await readTransactionOperation(stale.database, operationId))?.state,
      "signed",
    );
    assert.equal(staleSubmission.calls.length, 0);
    stale.sqlite.close();

    const raced = await fixture();
    await setEvmChainEnabled(raced.database, "eip155:11155111", true);
    await setSelectedEvmChain(raced.database, "eip155:11155111");
    const read = new FakeReadPort(raced.chain, () => null);
    const submission = new FakeSubmissionPort(raced.chain, () => ({
      transactionHash,
    }));
    const factories: NativeTransferSubmissionPorts = {
      createReadPort: () => read,
      createSubmissionPort: () => {
        raced.sqlite.exec(
          `UPDATE rpc_endpoints
           SET url = 'https://changed-mainnet.example'
           WHERE chain_id = 'eip155:1' AND position = 0`,
        );
        return submission;
      },
    };
    await assert.rejects(
      submitSignedTransaction(raced.database, operationId, factories),
      assertCode("network-changed"),
    );
    assert.equal(
      (await readTransactionOperation(raced.database, operationId))?.state,
      "signed",
    );
    assert.equal(submission.calls.length, 0);
    raced.sqlite.close();
  });

  test("explicit retry sends only the identical persisted bytes", async () => {
    const value = await fixture();
    await makeUncertain(value);
    const submission = new FakeSubmissionPort(value.chain, () => ({
      transactionHash,
    }));
    const factories = ports(
      new FakeReadPort(value.chain, () => null),
      submission,
    );
    const result = await retryUncertainTransaction(
      value.database,
      operationId,
      {
        ...factories,
        createSubmissionPort(chain, referenceBlock) {
          assert.ok(value.operation.rpcReference);
          assert.deepEqual(referenceBlock, value.operation.rpcReference);
          return factories.createSubmissionPort(chain, referenceBlock);
        },
      },
      { nowMs: () => 300 },
    );
    assert.equal(result.state, "submitted");
    assert.deepEqual(submission.calls, [
      { rawTransaction, expectedHash: transactionHash },
    ]);
    value.sqlite.close();
  });

  test("reconciles a crash-restored submitting operation through exact receipt evidence", async () => {
    const value = await fixture();
    await beginTransactionSubmission(value.database, {
      operationId,
      expectedState: "signed",
      expectedUpdatedAt: value.operation.updatedAt,
      updatedAt: 102,
    });
    const read = new FakeReadPort(value.chain, (method) => {
      assert.equal(method, "eth_getTransactionReceipt");
      return { transactionHash, status: "0x0" };
    });
    const result = await reconcileUncertainTransaction(
      value.database,
      operationId,
      ports(
        read,
        new FakeSubmissionPort(value.chain, () => ({ transactionHash })),
      ),
      { nowMs: () => 300 },
    );
    assert.equal(result.state, "submitted");
    assert.deepEqual(read.allowedMethods, [
      "eth_getTransactionReceipt",
      "eth_getTransactionByHash",
    ]);
    assert.ok(value.operation.rpcReference);
    assert.deepEqual(read.referenceBlock, value.operation.rpcReference);
    assert.deepEqual(read.requests, [
      { method: "eth_getTransactionReceipt", params: [transactionHash] },
    ]);
    assert.ok(read.closeCalls > 0);
    value.sqlite.close();
  });

  test("recovers a pre-reference outbox row using its trusted chain reference", async () => {
    const value = await fixture(
      "native-transfer-type2-v1",
      true,
      migratePublicDatabaseThroughV35,
    );
    await makeUncertain(value);
    value.sqlite.exec(
      "ALTER TABLE transaction_operations DROP COLUMN rpc_reference; PRAGMA user_version = 33;",
    );
    await migratePublicDatabase(value.database);
    const read = new FakeReadPort(value.chain, () => ({ transactionHash }));
    const result = await reconcileUncertainTransaction(
      value.database,
      operationId,
      ports(
        read,
        new FakeSubmissionPort(value.chain, () => ({ transactionHash })),
      ),
      { nowMs: () => 300 },
    );
    assert.equal(result.state, "submitted");
    assert.ok(value.operation.rpcReference);
    assert.deepEqual(read.referenceBlock, value.operation.rpcReference);
    value.sqlite.close();
  });

  test("treats two null reconciliation reads as absence, never rejection", async () => {
    const value = await fixture();
    await makeUncertain(value);
    const read = new FakeReadPort(value.chain, () => null);
    const result = await reconcileUncertainTransaction(
      value.database,
      operationId,
      ports(
        read,
        new FakeSubmissionPort(value.chain, () => ({ transactionHash })),
      ),
      { nowMs: () => 300 },
    );
    assert.equal(result.state, "submission-uncertain");
    assert.deepEqual(
      read.requests.map((call) => call.method),
      ["eth_getTransactionReceipt", "eth_getTransactionByHash"],
    );
    value.sqlite.close();
  });

  test("fails closed on mismatched reconciliation evidence and optimistic overlap", async () => {
    const mismatch = await fixture();
    await makeUncertain(mismatch);
    const read = new FakeReadPort(mismatch.chain, () => ({
      transactionHash: `0x${"99".repeat(32)}`,
    }));
    await assert.rejects(
      reconcileUncertainTransaction(
        mismatch.database,
        operationId,
        ports(
          read,
          new FakeSubmissionPort(mismatch.chain, () => ({ transactionHash })),
        ),
        { nowMs: () => 300 },
      ),
      assertCode("reconciliation-uncertain"),
    );
    assert.equal(
      (await readTransactionOperation(mismatch.database, operationId))?.state,
      "submission-uncertain",
    );
    mismatch.sqlite.close();

    const concurrent = await fixture();
    let release:
      ((value: ExactRawTransactionSubmissionResult) => void) | undefined;
    let entered: (() => void) | undefined;
    const submissionEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const pending = new Promise<ExactRawTransactionSubmissionResult>(
      (resolve) => {
        release = resolve;
      },
    );
    const submission = new FakeSubmissionPort(concurrent.chain, () => {
      entered?.();
      return pending;
    });
    const first = submitSignedTransaction(
      concurrent.database,
      operationId,
      ports(new FakeReadPort(concurrent.chain, () => null), submission),
      { nowMs: () => 400 },
    );
    await submissionEntered;
    await assert.rejects(
      submitSignedTransaction(
        concurrent.database,
        operationId,
        ports(new FakeReadPort(concurrent.chain, () => null), submission),
      ),
      assertCode("operation-unavailable"),
    );
    release?.({ transactionHash });
    assert.equal((await first).state, "submitted");
    assert.equal(submission.calls.length, 1);
    concurrent.sqlite.close();
  });
});
