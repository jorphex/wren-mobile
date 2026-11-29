import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import {
  beginTransactionReview,
  interruptTransactionReview,
  readTransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { createSecretAccount } from "../domain/account";
import { createContractCallSigningRequest } from "../domain/contractCallExecution";
import { prepareEip1559FeeEdit } from "../domain/eip1559FeeEdit";
import type { SimulatedBalanceChanges } from "../domain/rpcEvidence";
import type {
  ContractCallSigningAuthorization,
  ContractCallSigningRequest,
} from "../domain/contractCallExecution";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import type { ContractCallSigningFlowPort } from "../ports/vault";
import {
  ContractCallExecutionAuthorityError,
  executeContractCall,
  executeAdmittedContractCallFeeEdit,
} from "./contractCallExecution";
import { buildContractCallPreflight } from "./contractCallPreflight";

const NOW = 2_000_000_000_000;
const SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ANCHOR_HASH = `0x${"a".repeat(64)}`;
const SIMULATION_HASH = `0x${"b".repeat(64)}`;
const RPC_ENDPOINT = Object.freeze({
  id: "rpc-1",
  url: "https://ethereum-rpc.publicnode.com",
  enabled: true,
});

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

class FakeReadSession implements RpcReadSession {
  readonly calls: string[] = [];
  readonly endpointId = "fake";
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

class FakeRpc implements RpcPort {
  openCalls = 0;

  constructor(readonly session: FakeReadSession) {}

  getChainId(): string {
    return "eip155:1";
  }

  getConfigFingerprint(): string {
    return computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [RPC_ENDPOINT],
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

function block() {
  return {
    number: "0x20",
    hash: ANCHOR_HASH,
    gasLimit: "0x1c9c380",
    baseFeePerGas: "0x3b9aca00",
  };
}

function feeHistory() {
  return {
    oldestBlock: "0xd",
    baseFeePerGas: Array.from({ length: 21 }, () => "0x3b9aca00"),
    gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
    reward: Array.from({ length: 20 }, () => ["0x3b9aca0", "0x77359400"]),
  };
}

function successfulReplies(): readonly unknown[] {
  return [
    block(),
    "0x1bc16d674ec80000",
    "0x2",
    "0x",
    "0x6000",
    "0x1bc16d674ec80000",
    "0x2",
    block(),
    feeHistory(),
    "0xc350",
    block(),
    [
      {
        number: "0x21",
        hash: SIMULATION_HASH,
        parentHash: ANCHOR_HASH,
        calls: [
          {
            status: "0x1",
            gasUsed: "0xc350",
            returnData: "0x",
            logs: [],
          },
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
  await admitSecretAccount(database.adapter, signer);
  return { database, signer };
}

function authority(requestIdentity = "topic:42") {
  return {
    requestIdentity,
    approvedChainId: "eip155:1",
    approvedAccount: SIGNER.address,
    expiresAt: Math.floor(NOW / 1_000) + 61,
  };
}

function params() {
  return [
    {
      version: "2.0.0",
      chainId: "0x1",
      atomicRequired: false,
      calls: [{ to: TARGET, value: "0x0", data: "0x1234" }],
    },
  ];
}

function randomBytes(value = 0xab) {
  return async (length: number): Promise<Uint8Array> => {
    assert.equal(length, 16);
    return new Uint8Array(length).fill(value);
  };
}

function signedResult(
  request: ContractCallSigningRequest,
): ContractCallSigningAuthorization {
  const transaction = Transaction.from(request.transaction.unsignedSerialized);
  transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
  return {
    outcome: "signed",
    phase: "signed-contract-call-evidence",
    profile: "single-contract-call-type2-v1",
    broadcastable: false,
    operationId: request.operationId,
    identity: request.operationId,
    rawTransaction: transaction.serialized as `0x02${string}`,
    transactionHash: keccak256(transaction.serialized) as `0x${string}`,
    preflightFingerprint: request.preflightFingerprint,
    intentFingerprint: request.intent.fingerprint,
    evidenceExpiresAtMs: request.evidenceExpiresAtMs,
  };
}

function port(
  implementation: (
    request: ContractCallSigningRequest,
    balanceChanges?: SimulatedBalanceChanges,
  ) => Promise<ContractCallSigningAuthorization>,
  showsBalancePreview = false,
): ContractCallSigningFlowPort {
  return { contractCall: implementation, showsBalancePreview };
}

async function reviewedFeeEditPreparation(
  database: SQLiteDatabase,
  requestAuthority = authority(),
  requestedGasLimit?: bigint,
) {
  const preflight = await buildContractCallPreflight(
    database,
    new FakeRpc(new FakeReadSession(successfulReplies())),
    requestAuthority,
    params(),
    {
      nowMs: () => NOW,
      ...(requestedGasLimit !== undefined && { requestedGasLimit }),
    },
  );
  const operationId = `txop:${"cd".repeat(16)}`;
  const request = createContractCallSigningRequest(preflight, operationId, NOW);
  const source = await beginTransactionReview(database, {
    operationId,
    profile: "single-contract-call-type2-v1",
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
        profile: source.profile,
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
        maxFeePerGas: preflight.fee.maxFeePerGas + 1n,
        maxPriorityFeePerGas: preflight.fee.maxPriorityFeePerGas,
      },
      observedAtMs: NOW,
      expiresAtMs: NOW + 60_000,
    }),
  });
}

describe("contract call execution orchestration", () => {
  test("persists the exact review before optional tracing and signed bytes before return", async (t) => {
    const { database } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    let proofClosed = false;
    let operationAtPreview: string | undefined;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const rpc = Object.assign(new FakeRpc(session), {
      async requestSimulationPreview() {
        proofClosed = session.closed;
        const operation = await readTransactionOperation(
          database.adapter,
          `txop:${"ab".repeat(16)}`,
        );
        operationAtPreview = operation?.state;
        t.mock.timers.tick(750);
        return undefined;
      },
    });
    let nativeCalls = 0;
    const result = await executeContractCall(
      database.adapter,
      rpc,
      port(async (request, balanceChanges) => {
        nativeCalls += 1;
        assert.equal(balanceChanges, undefined);
        const reviewing = await readTransactionOperation(
          database.adapter,
          request.operationId,
        );
        assert.equal(reviewing?.profile, "single-contract-call-type2-v1");
        assert.equal(reviewing?.state, "reviewing");
        assert.equal(
          reviewing?.unsignedTransaction,
          request.transaction.unsignedSerialized,
        );
        return signedResult(request);
      }, true),
      authority(),
      params(),
      { randomBytes: randomBytes(), nowMs: () => NOW, timeoutMs: 500 },
    );

    assert.equal(proofClosed, true);
    assert.equal(operationAtPreview, "reviewing");
    assert.equal(nativeCalls, 1);
    assert.equal(result.outcome, "signed");
    const operation = await readTransactionOperation(
      database.adapter,
      `txop:${"ab".repeat(16)}`,
    );
    assert.equal(operation?.profile, "single-contract-call-type2-v1");
    assert.equal(operation?.state, "signed");
    assert.equal(operation?.rawTransaction, result.rawTransaction);
    assert.equal(operation?.updatedAt, NOW + 1);
    database.sqlite.close();
  });

  test("signs through a bundle-style port without loading a balance preview", async () => {
    const { database } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    let previews = 0;
    const rpc = Object.assign(new FakeRpc(session), {
      async requestSimulationPreview() {
        previews += 1;
        return undefined;
      },
    });
    try {
      const result = await executeContractCall(
        database.adapter,
        rpc,
        { contractCall: async (request) => signedResult(request) },
        authority(),
        params(),
        { randomBytes: randomBytes(), nowMs: () => NOW },
      );
      assert.equal(result.outcome, "signed");
      assert.equal(previews, 0);
      assert.equal(
        session.calls.filter((method) => method === "eth_simulateV1").length,
        1,
      );
    } finally {
      database.sqlite.close();
    }
  });

  test("fences authority after durable preflight and before native signing", async () => {
    const { database } = await fixture();
    let nativeCalls = 0;
    const fence = new Error("WalletConnect authority changed during preflight");
    await assert.rejects(
      executeContractCall(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async () => {
          nativeCalls += 1;
          throw new Error("native signer must stay fenced");
        }),
        authority(),
        params(),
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
    test(`persists ${outcome} as an interrupted review`, async () => {
      const { database } = await fixture();
      const result = await executeContractCall(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => ({
          outcome,
          identity: request.operationId,
        })),
        authority(),
        params(),
        { randomBytes: randomBytes(), nowMs: () => NOW },
      );
      assert.equal(result.outcome, outcome);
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
  }

  test("interrupts a live review on a native failure or malformed result", async () => {
    for (const mode of ["throw", "malformed"] as const) {
      const { database } = await fixture();
      const failure = new Error("native unavailable");
      await assert.rejects(
        executeContractCall(
          database.adapter,
          new FakeRpc(new FakeReadSession(successfulReplies())),
          port(async () => {
            if (mode === "throw") throw failure;
            return {
              outcome: "rejected",
              identity: `txop:${"cd".repeat(16)}`,
            } as ContractCallSigningAuthorization;
          }),
          authority(),
          params(),
          { randomBytes: randomBytes(), nowMs: () => NOW },
        ),
        (error: unknown) =>
          mode === "throw"
            ? error === failure
            : error instanceof ContractCallExecutionAuthorityError &&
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
    }
  });

  test("never launches native when preflight, randomness, or operation storage fails", async () => {
    for (const mode of ["preflight", "random", "storage"] as const) {
      const { database } = await fixture();
      let nativeCalls = 0;
      if (mode === "storage") database.failNextExclusive();
      await assert.rejects(() =>
        executeContractCall(
          database.adapter,
          new FakeRpc(
            new FakeReadSession(
              mode === "preflight"
                ? [new Error("rpc unavailable")]
                : successfulReplies(),
            ),
          ),
          port(async (request) => {
            nativeCalls += 1;
            return { outcome: "rejected", identity: request.operationId };
          }),
          authority(),
          params(),
          {
            randomBytes:
              mode === "random"
                ? async () => new Uint8Array(15)
                : randomBytes(),
            nowMs: () => NOW,
          },
        ),
      );
      assert.equal(nativeCalls, 0);
      database.sqlite.close();
    }
  });

  test("does not release signed bytes when terminal persistence fails", async () => {
    const { database } = await fixture();
    await assert.rejects(() =>
      executeContractCall(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => {
          database.failNextExclusive();
          return signedResult(request);
        }),
        authority(),
        params(),
        { randomBytes: randomBytes(), nowMs: () => NOW },
      ),
    );
    const operation = await readTransactionOperation(
      database.adapter,
      `txop:${"ab".repeat(16)}`,
    );
    assert.equal(operation?.state, "reviewing");
    assert.equal(operation?.rawTransaction, null);
    database.sqlite.close();
  });

  test("consumes one reviewing source and preserves the dapp gas limit in the fee edit", async () => {
    const { database } = await fixture();
    const requestAuthority = authority(`wc:${"1".repeat(32)}:42`);
    const requestedGasLimit = 55_000n;
    const { source, preparation } = await reviewedFeeEditPreparation(
      database.adapter,
      requestAuthority,
      requestedGasLimit,
    );
    let nativeCalls = 0;
    const result = await executeAdmittedContractCallFeeEdit(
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
        assert.equal(
          request.transaction.maxPriorityFeePerGas,
          preparation.fees.maxPriorityFeePerGas.toString(),
        );
        assert.equal(
          request.transaction.gasLimit,
          requestedGasLimit.toString(),
        );
        assert.equal(
          request.reviewEvidence.requestedGasLimit,
          request.transaction.gasLimit,
        );
        return signedResult(request);
      }),
      requestAuthority,
      params(),
      preparation,
      { randomBytes: randomBytes(0xbc), nowMs: () => NOW, requestedGasLimit },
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

  test("rejects expired or revised fee-edit sources before opening fresh RPC", async () => {
    const expired = await fixture();
    const expiredSource = await reviewedFeeEditPreparation(
      expired.database.adapter,
    );
    const expiredRpc = new FakeRpc(new FakeReadSession([]));
    await assert.rejects(
      executeAdmittedContractCallFeeEdit(
        expired.database.adapter,
        expiredRpc,
        port(async () => {
          throw new Error("native must not run");
        }),
        authority(),
        params(),
        expiredSource.preparation,
        { randomBytes: randomBytes(0xbc), nowMs: () => NOW + 60_000 },
      ),
      (error: unknown) =>
        error instanceof ContractCallExecutionAuthorityError &&
        error.code === "fee-edit-invalid",
    );
    assert.equal(expiredRpc.openCalls, 0);
    expired.database.sqlite.close();

    const revised = await fixture();
    const revisedSource = await reviewedFeeEditPreparation(
      revised.database.adapter,
    );
    await interruptTransactionReview(revised.database.adapter, {
      operationId: revisedSource.source.operationId,
      expectedUpdatedAt: revisedSource.source.updatedAt,
      updatedAt: revisedSource.source.updatedAt + 1,
    });
    const revisedRpc = new FakeRpc(new FakeReadSession([]));
    await assert.rejects(() =>
      executeAdmittedContractCallFeeEdit(
        revised.database.adapter,
        revisedRpc,
        port(async () => {
          throw new Error("native must not run");
        }),
        authority(),
        params(),
        revisedSource.preparation,
        { randomBytes: randomBytes(0xbc), nowMs: () => NOW },
      ),
    );
    assert.equal(revisedRpc.openCalls, 0);
    revised.database.sqlite.close();
  });

  test("uses the ordinary pre-native lifecycle fence for an edited successor", async () => {
    const { database } = await fixture();
    const { source, preparation } = await reviewedFeeEditPreparation(
      database.adapter,
    );
    const fence = new Error("authority cancelled");
    let nativeCalls = 0;
    await assert.rejects(
      executeAdmittedContractCallFeeEdit(
        database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async () => {
          nativeCalls += 1;
          throw new Error("native must not run");
        }),
        authority(),
        params(),
        preparation,
        {
          randomBytes: randomBytes(0xbc),
          nowMs: () => NOW,
          beforeNativeSigning: async () => {
            throw fence;
          },
        },
      ),
      (error: unknown) => error === fence,
    );
    assert.equal(nativeCalls, 0);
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

  test("an admitted fee edit cancels only its contract-call operation and discards a late result", async () => {
    const { database } = await fixture();
    const { source, preparation } = await reviewedFeeEditPreparation(
      database.adapter,
    );
    const controller = new AbortController();
    let started: (() => void) | undefined;
    const nativeStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let resolveLate:
      ((value: ContractCallSigningAuthorization) => void) | undefined;
    const late = new Promise<ContractCallSigningAuthorization>((resolve) => {
      resolveLate = resolve;
    });
    let capturedRequest: ContractCallSigningRequest | undefined;
    const cancelled: string[] = [];
    const execution = executeAdmittedContractCallFeeEdit(
      database.adapter,
      new FakeRpc(new FakeReadSession(successfulReplies())),
      {
        contractCall: async (request) => {
          capturedRequest = request;
          started?.();
          return late;
        },
        cancelContractCall: async (operationId) => {
          cancelled.push(operationId);
        },
      },
      authority(),
      params(),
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
        error instanceof ContractCallExecutionAuthorityError &&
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

  test("captures options exactly without invoking ordinary getters", async () => {
    const { database } = await fixture();
    const options = new Proxy(
      { randomBytes: randomBytes(), nowMs: () => NOW },
      {
        get() {
          throw new Error("ordinary option reads are forbidden");
        },
      },
    );
    const result = await executeContractCall(
      database.adapter,
      new FakeRpc(new FakeReadSession(successfulReplies())),
      port(async (request) => ({
        outcome: "rejected",
        identity: request.operationId,
      })),
      authority(),
      params(),
      options,
    );
    assert.equal(result.outcome, "rejected");
    database.sqlite.close();

    const invalid = await fixture();
    const accessor = { randomBytes: randomBytes() } as Record<string, unknown>;
    Object.defineProperty(accessor, "nowMs", {
      enumerable: true,
      get: () => () => NOW,
    });
    await assert.rejects(
      executeContractCall(
        invalid.database.adapter,
        new FakeRpc(new FakeReadSession(successfulReplies())),
        port(async (request) => ({
          outcome: "rejected",
          identity: request.operationId,
        })),
        authority(),
        params(),
        accessor as unknown as Parameters<typeof executeContractCall>[5],
      ),
      (error: unknown) =>
        error instanceof ContractCallExecutionAuthorityError &&
        error.code === "invalid-options",
    );
    invalid.database.sqlite.close();
  });
});
