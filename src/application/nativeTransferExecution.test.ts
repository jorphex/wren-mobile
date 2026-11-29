import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { insertContact } from "../adapters/sqlite/contacts";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import {
  beginTransactionReview,
  readTransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { createSecretAccount } from "../domain/account";
import { createContact } from "../domain/contact";
import { createNativeTransferSigningRequest } from "../domain/nativeTransferExecution";
import { prepareEip1559FeeEdit } from "../domain/eip1559FeeEdit";
import type {
  NativeTransferSigningAuthorization,
  NativeTransferSigningRequest,
} from "../domain/nativeTransferExecution";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import type { NativeTransferSigningFlowPort } from "../ports/vault";
import { resolveSendRecipient } from "./sendRecipient";
import {
  executeNativeTransfer,
  executeAdmittedNativeTransferFeeEdit,
  NativeTransferExecutionAuthorityError,
} from "./nativeTransferExecution";
import { buildNativeTransferPreflight } from "./nativeTransferPreflight";

const NOW = 2_000_000_000_000;
const ANCHOR_HASH = `0x${"a".repeat(64)}`;
const SIMULATION_HASH = `0x${"b".repeat(64)}`;
const RECIPIENT_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);

interface TestDatabase {
  readonly sqlite: DatabaseSync;
  readonly adapter: SQLiteDatabase;
  failNextExclusive(): void;
}

function sqliteAdapter(sqlite: DatabaseSync): TestDatabase {
  let failExclusive = false;
  const adapter = {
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
      if (failExclusive) {
        failExclusive = false;
        throw new Error("injected storage failure");
      }
      sqlite.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return {
    sqlite,
    adapter: adapter as unknown as SQLiteDatabase,
    failNextExclusive() {
      failExclusive = true;
    },
  };
}

type RpcCall = Readonly<{ method: string; params: unknown }>;

class FakeReadSession implements RpcReadSession {
  readonly calls: RpcCall[] = [];
  closed = false;

  constructor(private readonly replies: readonly unknown[]) {}

  async request(method: string, params?: unknown): Promise<unknown> {
    this.calls.push(Object.freeze({ method, params }));
    const reply = this.replies[this.calls.length - 1];
    if (reply instanceof Error) throw reply;
    return reply;
  }

  close(): void {
    this.closed = true;
  }
}

class FakeRpc implements RpcPort {
  openCalls = 0;

  constructor(readonly session: FakeReadSession) {}

  getChainId(): string {
    return "eip155:1";
  }

  getConfigFingerprint(): string {
    return computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [
        {
          id: "rpc-1",
          url: "https://ethereum-rpc.publicnode.com",
          enabled: true,
        },
      ],
    });
  }

  probe(): Promise<readonly RpcEndpointHealth[]> {
    return Promise.resolve([]);
  }

  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }

  getActiveEndpointId(): string | null {
    return "fake";
  }

  cancelPending(): void {}

  async openReadSession(): Promise<RpcReadSession> {
    this.openCalls += 1;
    return this.session;
  }

  async request(): Promise<unknown> {
    throw new Error("ordinary RPC is forbidden");
  }
}

function feeHistory() {
  return {
    oldestBlock: "0xd",
    baseFeePerGas: Array.from({ length: 21 }, () => "0x3b9aca00"),
    gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
    reward: Array.from({ length: 20 }, () => ["0x3b9aca0", "0x77359400"]),
  };
}

function block() {
  return {
    number: "0x20",
    hash: ANCHOR_HASH,
    gasLimit: "0x1c9c380",
    baseFeePerGas: "0x3b9aca00",
  };
}

function successfulReplies(): readonly unknown[] {
  return [
    block(),
    "0x1bc16d674ec80000",
    "0x2",
    "0x",
    "0x",
    "0x1bc16d674ec80000",
    "0x2",
    block(),
    feeHistory(),
    "0x5208",
    block(),
    [
      {
        number: "0x21",
        hash: SIMULATION_HASH,
        parentHash: ANCHOR_HASH,
        calls: [
          { status: "0x1", gasUsed: "0x5208", returnData: "0x", logs: [] },
        ],
      },
    ],
    block(),
    "0x1",
  ];
}

async function fixture() {
  const database = sqliteAdapter(new DatabaseSync(":memory:"));
  await migratePublicDatabase(database.adapter);
  const signer = createSecretAccount({
    type: "seed",
    address: SIGNER.address,
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/0'/0/0",
  });
  const contact = createContact({
    id: `contact:${"2".repeat(32)}`,
    label: "Recipient",
    address: RECIPIENT_ADDRESS,
    createdAt: 1,
    updatedAt: 1,
  });
  await admitSecretAccount(database.adapter, signer);
  await insertContact(database.adapter, contact);
  const input = Object.freeze({
    signerId: signer.id,
    recipient: resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    ),
    amountDecimal: "1",
  });
  return { database, input };
}

function randomBytes(value = 0xab) {
  return async (length: number): Promise<Uint8Array> => {
    assert.equal(length, 16);
    return new Uint8Array(length).fill(value);
  };
}

function signedResult(
  request: NativeTransferSigningRequest,
): NativeTransferSigningAuthorization {
  const transaction = Transaction.from(request.transaction.unsignedSerialized);
  transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
  const rawTransaction = transaction.serialized;
  return Object.freeze({
    outcome: "signed",
    phase: "signed-transaction-evidence",
    broadcastable: false,
    operationId: request.operationId,
    identity: request.operationId,
    rawTransaction,
    transactionHash: keccak256(rawTransaction),
    preflightFingerprint: request.preflightFingerprint,
    evidenceExpiresAtMs: request.evidenceExpiresAtMs,
  });
}

function port(
  implementation: (
    request: NativeTransferSigningRequest,
    recipientCodeHash?: string,
  ) => Promise<NativeTransferSigningAuthorization>,
): NativeTransferSigningFlowPort {
  return { nativeTransfer: implementation };
}

async function reviewedFeeEditPreparation(
  database: SQLiteDatabase,
  input: Awaited<ReturnType<typeof fixture>>["input"],
) {
  const preflight = await buildNativeTransferPreflight(
    database,
    new FakeRpc(new FakeReadSession(successfulReplies())),
    input,
    () => NOW,
  );
  const operationId = `txop:${"cd".repeat(16)}`;
  const request = createNativeTransferSigningRequest(
    preflight,
    operationId,
    NOW,
  );
  const source = await beginTransactionReview(database, {
    operationId,
    profile: "native-transfer-type2-v1",
    chainId: request.chain.id,
    configFingerprint: request.configFingerprint,
    preflightFingerprint: request.preflightFingerprint,
    signerId: request.signer.id,
    signerAddress: request.signer.address,
    unsignedTransaction: request.transaction.unsignedSerialized,
    createdAt: NOW,
    updatedAt: NOW,
  });
  return Object.freeze({
    source,
    preparation: prepareEip1559FeeEdit({
      source: {
        operationId: source.operationId,
        profile: "native-transfer-type2-v1",
        chainId: source.chainId,
        configFingerprint: source.configFingerprint,
        preflightFingerprint: source.preflightFingerprint,
        signerId: source.signerId,
        signerAddress: source.signerAddress,
        unsignedTransaction: source.unsignedTransaction,
        state: "reviewing",
        createdAt: source.createdAt,
        updatedAt: source.updatedAt,
      },
      fees: {
        maxFeePerGas:
          preflight.fee.kind === "eip1559"
            ? preflight.fee.maxFeePerGas + 1n
            : 0n,
        maxPriorityFeePerGas:
          preflight.fee.kind === "eip1559"
            ? preflight.fee.maxPriorityFeePerGas
            : 0n,
      },
      observedAtMs: NOW,
      expiresAtMs: NOW + 60_000,
    }),
  });
}

describe("native transfer execution orchestration", () => {
  test("persists review before one native call and signed bytes before return", async () => {
    const { database, input } = await fixture();
    const rpc = new FakeRpc(new FakeReadSession(successfulReplies()));
    let nativeCalls = 0;
    const result = await executeNativeTransfer(
      database.adapter,
      rpc,
      port(async (request, recipientCodeHash) => {
        nativeCalls += 1;
        assert.equal(recipientCodeHash, undefined);
        const journal = await readTransactionOperation(
          database.adapter,
          request.operationId,
        );
        assert.equal(journal?.state, "reviewing");
        assert.equal(
          journal?.unsignedTransaction,
          request.transaction.unsignedSerialized,
        );
        return signedResult(request);
      }),
      input,
      { randomBytes: randomBytes(), nowMs: () => NOW },
    );

    assert.equal(nativeCalls, 1);
    assert.equal(result.outcome, "signed");
    assert.equal(result.broadcastable, false);
    const journal = await readTransactionOperation(
      database.adapter,
      `txop:${"ab".repeat(16)}`,
    );
    assert.equal(journal?.state, "signed");
    assert.equal(journal?.rawTransaction, result.rawTransaction);
    assert.equal(journal?.updatedAt, NOW + 1);
    database.sqlite.close();
  });

  test("passes the anchored recipient code hash to the protected review without changing the signed fields", async () => {
    const { database, input } = await fixture();
    const code = "0x60006000f3";
    const replies = [...successfulReplies()];
    replies[4] = code;
    const session = new FakeReadSession(replies);
    try {
      const result = await executeNativeTransfer(
        database.adapter,
        new FakeRpc(session),
        port(async (request, recipientCodeHash) => {
          assert.deepEqual(session.calls[4], {
            method: "eth_getCode",
            params: [
              RECIPIENT_ADDRESS,
              { blockHash: ANCHOR_HASH, requireCanonical: true },
            ],
          });
          assert.equal(recipientCodeHash, keccak256(code));
          assert.equal(request.transaction.to, RECIPIENT_ADDRESS);
          assert.equal(request.transaction.data, "0x");
          assert.equal(request.reviewEvidence.recipientCode, "contract");
          return signedResult(request);
        }),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      );
      assert.equal(result.outcome, "signed");
    } finally {
      database.sqlite.close();
    }
  });

  test("atomically consumes an edited source without re-admitting its successor", async () => {
    const { database, input } = await fixture();
    const { source, preparation } = await reviewedFeeEditPreparation(
      database.adapter,
      input,
    );
    let nativeCalls = 0;
    const result = await executeAdmittedNativeTransferFeeEdit(
      database.adapter,
      new FakeRpc(new FakeReadSession(successfulReplies())),
      port(async (request) => {
        nativeCalls += 1;
        assert.equal(
          request.reviewEvidence.feeEdit?.fingerprint,
          preparation.fingerprint,
        );
        assert.equal(
          request.transaction.maxFeePerGas,
          preparation.fees.maxFeePerGas.toString(),
        );
        return signedResult(request);
      }),
      input,
      preparation,
      { randomBytes: randomBytes(0xbc), nowMs: () => NOW },
    );
    assert.equal(result.outcome, "signed");
    assert.equal(nativeCalls, 1);
    assert.equal(
      (await readTransactionOperation(database.adapter, source.operationId))
        ?.state,
      "interrupted",
    );
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"bc".repeat(16)}`,
        )
      )?.state,
      "signed",
    );
    database.sqlite.close();
  });

  test("interrupts an edited native successor on native failure while source stays retired", async () => {
    const { database, input } = await fixture();
    const { source, preparation } = await reviewedFeeEditPreparation(
      database.adapter,
      input,
    );
    const failure = new Error("native review cancelled");
    await assert.rejects(
      executeAdmittedNativeTransferFeeEdit(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async () => Promise.reject(failure)),
        input,
        preparation,
        { randomBytes: randomBytes(0xbc), nowMs: () => NOW },
      ),
      (error: unknown) => error === failure,
    );
    assert.equal(
      (await readTransactionOperation(database.adapter, source.operationId))
        ?.state,
      "interrupted",
    );
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"bc".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    database.sqlite.close();
  });

  test("an admitted fee edit cancels only its native operation and discards a late result", async () => {
    const { database, input } = await fixture();
    const { source, preparation } = await reviewedFeeEditPreparation(
      database.adapter,
      input,
    );
    const controller = new AbortController();
    let started: (() => void) | undefined;
    const nativeStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let resolveLate:
      ((value: NativeTransferSigningAuthorization) => void) | undefined;
    const late = new Promise<NativeTransferSigningAuthorization>((resolve) => {
      resolveLate = resolve;
    });
    let capturedRequest: NativeTransferSigningRequest | undefined;
    const cancelled: string[] = [];
    const execution = executeAdmittedNativeTransferFeeEdit(
      database.adapter,
      new FakeRpc(new FakeReadSession(successfulReplies())),
      {
        nativeTransfer: async (request) => {
          capturedRequest = request;
          started?.();
          return late;
        },
        cancelNativeTransfer: async (operationId) => {
          cancelled.push(operationId);
        },
      },
      input,
      preparation,
      {
        randomBytes: randomBytes(0xfa),
        nowMs: () => NOW,
        signal: controller.signal,
      },
    );
    await nativeStarted;
    controller.abort();
    await assert.rejects(
      execution,
      (error: unknown) =>
        error instanceof NativeTransferExecutionAuthorityError &&
        error.code === "unavailable",
    );
    assert.deepEqual(cancelled, [`txop:${"fa".repeat(16)}`]);
    assert.equal(
      (await readTransactionOperation(database.adapter, source.operationId))
        ?.state,
      "interrupted",
    );
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"fa".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    assert.ok(capturedRequest);
    resolveLate?.(signedResult(capturedRequest));
    await Promise.resolve();
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"fa".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    database.sqlite.close();
  });

  test("fences authority after durable preflight and before native signing", async () => {
    const { database, input } = await fixture();
    let nativeCalls = 0;
    const fence = new Error("WalletConnect authority changed during preflight");
    await assert.rejects(
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async () => {
          nativeCalls += 1;
          throw new Error("native signer must stay fenced");
        }),
        input,
        {
          randomBytes: randomBytes(),
          nowMs: () => NOW,
          beforeNativeSigning: async (nonce) => {
            const review = await readTransactionOperation(
              database.adapter,
              `txop:${"ab".repeat(16)}`,
            );
            assert.equal(review?.state, "reviewing");
            assert.equal(
              nonce,
              String(Transaction.from(review!.unsignedTransaction).nonce),
            );
            throw fence;
          },
        },
      ),
      (error: unknown) => error === fence,
    );
    assert.equal(nativeCalls, 0);
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"ab".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    database.sqlite.close();
  });

  for (const outcome of ["rejected", "expired", "interrupted"] as const) {
    test(`persists ${outcome} as an interrupted terminal review`, async () => {
      const { database, input } = await fixture();
      const result = await executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) =>
          Object.freeze({ outcome, identity: request.operationId }),
        ),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      );

      assert.equal(result.outcome, outcome);
      const journal = await readTransactionOperation(
        database.adapter,
        `txop:${"ab".repeat(16)}`,
      );
      assert.equal(journal?.state, "interrupted");
      assert.equal(journal?.updatedAt, NOW + 1);
      database.sqlite.close();
    });
  }

  test("interrupts the exact review and rethrows a native failure", async () => {
    const { database, input } = await fixture();
    const failure = new Error("native unavailable");
    let calls = 0;
    await assert.rejects(
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async () => {
          calls += 1;
          throw failure;
        }),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
      (error: unknown) => error === failure,
    );
    assert.equal(calls, 1);
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"ab".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    database.sqlite.close();
  });

  test("rejects a mismatched native identity and interrupts its live review", async () => {
    const { database, input } = await fixture();
    await assert.rejects(
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(
          async () =>
            ({
              outcome: "rejected",
              identity: `txop:${"cd".repeat(16)}`,
            }) as NativeTransferSigningAuthorization,
        ),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
      (error: unknown) =>
        error instanceof NativeTransferExecutionAuthorityError &&
        error.code === "invalid-native-result",
    );
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"ab".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    database.sqlite.close();
  });

  test("snapshots one immutable native-result discriminant", async () => {
    const { database, input } = await fixture();
    let outcomeReads = 0;
    await assert.rejects(
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => {
          const signed = signedResult(request) as unknown as Record<
            string,
            unknown
          >;
          return new Proxy(signed, {
            getOwnPropertyDescriptor(target, property) {
              const descriptor = Object.getOwnPropertyDescriptor(
                target,
                property,
              );
              if (property !== "outcome" || !descriptor) return descriptor;
              outcomeReads += 1;
              return {
                ...descriptor,
                value: outcomeReads === 1 ? "signed" : "rejected",
              };
            },
          }) as NativeTransferSigningAuthorization;
        }),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
      (error: unknown) =>
        error instanceof NativeTransferExecutionAuthorityError &&
        error.code === "invalid-native-result",
    );
    assert.equal(
      (
        await readTransactionOperation(
          database.adapter,
          `txop:${"ab".repeat(16)}`,
        )
      )?.state,
      "interrupted",
    );
    database.sqlite.close();
  });

  test("still interrupts a terminal review when the wall clock becomes unavailable", async () => {
    const { database, input } = await fixture();
    let clockCalls = 0;
    await assert.rejects(
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) =>
          Object.freeze({
            outcome: "rejected" as const,
            identity: request.operationId,
          }),
        ),
        input,
        {
          randomBytes: randomBytes(),
          nowMs: () => {
            clockCalls += 1;
            if (clockCalls === 4) throw new Error("clock unavailable");
            return NOW;
          },
        },
      ),
      (error: unknown) =>
        error instanceof NativeTransferExecutionAuthorityError &&
        error.code === "invalid-clock",
    );
    const journal = await readTransactionOperation(
      database.adapter,
      `txop:${"ab".repeat(16)}`,
    );
    assert.equal(journal?.state, "interrupted");
    assert.equal(journal?.updatedAt, NOW + 1);
    database.sqlite.close();
  });

  test("never launches native when operation persistence fails or collides", async () => {
    const first = await fixture();
    first.database.failNextExclusive();
    let storageFailureCalls = 0;
    await assert.rejects(() =>
      executeNativeTransfer(
        first.database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => {
          storageFailureCalls += 1;
          return Object.freeze({
            outcome: "rejected",
            identity: request.operationId,
          });
        }),
        first.input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
    );
    assert.equal(storageFailureCalls, 0);
    first.database.sqlite.close();

    const second = await fixture();
    let collisionCalls = 0;
    const rejectingPort = port(async (request) => {
      collisionCalls += 1;
      return Object.freeze({
        outcome: "rejected" as const,
        identity: request.operationId,
      });
    });
    await executeNativeTransfer(
      second.database.adapter,
      new FakeRpc(new FakeReadSession(successfulReplies())),
      rejectingPort,
      second.input,
      { randomBytes: randomBytes(), nowMs: () => NOW },
    );
    await assert.rejects(() =>
      executeNativeTransfer(
        second.database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        rejectingPort,
        second.input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
    );
    assert.equal(collisionCalls, 1);
    second.database.sqlite.close();
  });

  test("leaves reviewing and never returns raw bytes when signed persistence fails", async () => {
    const { database, input } = await fixture();
    let calls = 0;
    await assert.rejects(() =>
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => {
          calls += 1;
          database.failNextExclusive();
          return signedResult(request);
        }),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
    );
    assert.equal(calls, 1);
    const journal = await readTransactionOperation(
      database.adapter,
      `txop:${"ab".repeat(16)}`,
    );
    assert.equal(journal?.state, "reviewing");
    assert.equal(journal?.rawTransaction, null);
    await assert.rejects(
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => {
          calls += 1;
          return signedResult(request);
        }),
        input,
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
      (error: unknown) =>
        error instanceof NativeTransferExecutionAuthorityError &&
        error.code === "operation-collision",
    );
    assert.equal(calls, 1);
    database.sqlite.close();
  });

  test("fails closed on unavailable or malformed randomness before native review", async () => {
    for (const random of [
      async () => {
        throw new Error("unavailable");
      },
      async () => new Uint8Array(15),
    ]) {
      const { database, input } = await fixture();
      let calls = 0;
      await assert.rejects(
        executeNativeTransfer(
          database.adapter,
          new FakeRpc(new FakeReadSession(successfulReplies())),
          port(async (request) => {
            calls += 1;
            return Object.freeze({
              outcome: "rejected",
              identity: request.operationId,
            });
          }),
          input,
          { randomBytes: random, nowMs: () => NOW },
        ),
        (error: unknown) =>
          error instanceof NativeTransferExecutionAuthorityError &&
          error.code === "secure-random-unavailable",
      );
      assert.equal(calls, 0);
      database.sqlite.close();
    }
  });

  test("does not generate an identity or launch native when fresh preflight fails", async () => {
    const { database, input } = await fixture();
    let randomCalls = 0;
    let nativeCalls = 0;
    await assert.rejects(() =>
      executeNativeTransfer(
        database.adapter,
        new FakeRpc(new FakeReadSession([new Error("RPC unavailable")])),
        port(async (request) => {
          nativeCalls += 1;
          return Object.freeze({
            outcome: "rejected",
            identity: request.operationId,
          });
        }),
        input,
        {
          randomBytes: async (length) => {
            randomCalls += 1;
            return new Uint8Array(length);
          },
          nowMs: () => NOW,
        },
      ),
    );
    assert.equal(randomCalls, 0);
    assert.equal(nativeCalls, 0);
    database.sqlite.close();
  });
});
