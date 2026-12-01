import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test from "node:test";

import { keccak256, Transaction, Wallet } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import {
  readSweepOperation,
  settleSweepCallReceipt,
} from "../adapters/sqlite/sweepOperations";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  NATIVE_TRANSFER_TRANSACTION_PROFILE,
  readTransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import {
  createSweepEvidence,
  snapshotSweepSelection,
  type SweepEvidence,
} from "../domain/sweep";
import {
  SWEEP_EXECUTION_ENABLED,
  executeAdmittedSweepCall,
  executeProductionSweepCall,
  type SweepNativeContinuationPort,
  type SweepNativeCallReviewRequest,
} from "./sweepExecution";

const SIGNER = new Wallet(
  "0xac0974bec39a17e36c1d19d4a2e9eb0ce3606eb48b7c4d8f7e53f3d6c92c6f12",
);
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TOKEN = "0x00000000000000000000000000000000000000A1";
const CONFIG = `0x${"a".repeat(64)}` as const;
const SWEEP_ID = `sweep:${"1".repeat(32)}` as const;
const SESSION_ID = "00000000-0000-4000-8000-000000000000";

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

function prepare(value: SweepEvidence, callIndex: number) {
  const call = value.calls[callIndex]!;
  return {
    operationId: `txop:${"2".repeat(31)}${callIndex}`,
    profile:
      call.kind === "erc20-transfer"
        ? ERC20_TRANSFER_TRANSACTION_PROFILE
        : NATIVE_TRANSFER_TRANSACTION_PROFILE,
    chainId: value.chainId,
    configFingerprint: CONFIG,
    preflightFingerprint: value.fingerprint,
    signerId: `local:${"b".repeat(32)}:${SIGNER.address.toLowerCase()}`,
    signerAddress: SIGNER.address,
    unsignedTransaction: Transaction.from({
      type: 2,
      chainId: 1,
      nonce: callIndex,
      to: call.to,
      data: call.data,
      value: call.value,
      gasLimit: 100_000n,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    }).unsignedSerialized,
    createdAt: 20,
    updatedAt: 20,
  } as const;
}

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  return { sqlite, database };
}

function continuation(): SweepNativeContinuationPort {
  let current:
    | Readonly<{
        readonly sweepId: `sweep:${string}`;
        readonly evidenceFingerprint: `0x${string}`;
        readonly configFingerprint: `0x${string}`;
        readonly nextCallIndex: number;
        readonly continuationSessionId: string;
      }>
    | undefined;
  return Object.freeze({
    continuationSessionId(input) {
      if (
        !current ||
        current.sweepId !== input.sweepId ||
        current.evidenceFingerprint !== input.evidenceFingerprint ||
        current.configFingerprint !== input.configFingerprint ||
        current.nextCallIndex !== input.callIndex
      )
        return null;
      return current.continuationSessionId;
    },
    recordSignedContinuation(input) {
      current =
        input.callIndex + 1 < input.callCount &&
        input.continuationSessionId !== null
          ? Object.freeze({
              sweepId: input.sweepId,
              evidenceFingerprint: input.evidenceFingerprint,
              configFingerprint: input.configFingerprint,
              nextCallIndex: input.callIndex + 1,
              continuationSessionId: input.continuationSessionId,
            })
          : undefined;
    },
    clearContinuation(continuationSessionId: string) {
      if (current?.continuationSessionId === continuationSessionId)
        current = undefined;
    },
    clearContinuations() {
      current = undefined;
    },
  } satisfies SweepNativeContinuationPort);
}

function dependencies(
  value: SweepEvidence,
  submitted: { count: number },
  nativeContinuation: SweepNativeContinuationPort = continuation(),
) {
  return {
    nowMs: () => 20,
    quote: async () => ({ evidence: value, configFingerprint: CONFIG }),
    finalCheck: async () => ({ evidence: value, configFingerprint: CONFIG }),
    prepareReview: async ({
      call,
    }: {
      readonly call: SweepEvidence["calls"][number];
    }) => {
      const review = prepare(value, call.index);
      return {
        review,
        preflight: {
          kind: "sweep-call-preflight-v1" as const,
          evidenceFingerprint: value.fingerprint,
          configFingerprint: CONFIG,
          callIndex: call.index,
          profile: review.profile,
          anchor: { number: 1n, hash: `0x${"3".repeat(64)}` as const },
          nonce: BigInt(call.index),
          nativeBalance: { anchored: 100n, pending: 100n },
          code: {
            senderHash: keccak256("0x") as `0x${string}`,
            targetHash: keccak256("0x01") as `0x${string}`,
          },
          token:
            call.kind === "erc20-transfer"
              ? {
                  address: call.to,
                  balance: value.tokens[call.index]!.balance,
                  decimals: 18,
                  allowance: "not-applicable-direct-transfer" as const,
                }
              : null,
          fee: {
            gasEstimate: 1n,
            gasLimit: 1n,
            maxFeePerGas: value.fees[call.index]!.executionMaximumFee,
            maxPriorityFeePerGas: 1n,
            executionMaximumFee: value.fees[call.index]!.executionMaximumFee,
            l1Fee: value.fees[call.index]!.l1Fee,
          },
          simulation: {
            source: "eth-simulate-v1" as const,
            blockNumber: 2n,
            blockHash: `0x${"4".repeat(64)}` as const,
            parentHash: `0x${"3".repeat(64)}` as const,
            gasUsed: 1n,
            succeeded: true as const,
            returnData: "0x" as const,
          },
          unsignedTransaction: review.unsignedTransaction as `0x02${string}`,
          observedAtMs: value.observedAtMs,
          expiresAtMs: value.expiresAtMs,
        },
      };
    },
    nativeReview: {
      clearSweepContinuation() {},
      async reviewAndSign(request: SweepNativeCallReviewRequest) {
        const transaction = Transaction.from(
          request.review.unsignedTransaction,
        );
        transaction.signature = SIGNER.signingKey.sign(
          transaction.unsignedHash,
        );
        return {
          outcome: "signed",
          identity: request.review.operationId,
          operationId: request.review.operationId,
          rawTransaction: transaction.serialized,
          transactionHash: transaction.hash,
          evidenceFingerprint: request.evidence.fingerprint,
          evidenceExpiresAtMs: request.evidence.expiresAtMs,
          profile: request.profile,
          unsignedTransaction: request.review.unsignedTransaction,
          callIndex: request.callIndex,
          callCount: request.callCount,
          continuationSessionId:
            request.callIndex + 1 < request.callCount ? SESSION_ID : null,
          configFingerprint: request.chain.configFingerprint,
          broadcastable: false,
        };
      },
    },
    nativeContinuation,
    submission: {
      getChainId: () => "eip155:1" as const,
      getConfigFingerprint: () => CONFIG,
      cancelPending() {},
      async submitExact(input: {
        readonly rawTransaction: string;
        readonly expectedHash: string;
      }) {
        submitted.count += 1;
        assert.equal(
          Transaction.from(input.rawTransaction).hash,
          input.expectedHash,
        );
        return { transactionHash: input.expectedHash as `0x${string}` };
      },
    },
  };
}

test("one explicit Sweep action reviews and submits only its current call", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const outcome = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    dependencies(value, submitted),
  );
  assert.equal(outcome.outcome, "submitted");
  assert.equal(outcome.automaticallyContinue, false);
  assert.equal(submitted.count, 1);
  const persisted = await readSweepOperation(database, SWEEP_ID);
  assert.equal(persisted?.calls.length, 1);
  assert.equal(persisted?.calls[0]?.state, "submitted");
  assert.equal(
    (await readTransactionOperation(database, persisted!.calls[0]!.operationId))
      ?.state,
    "submitted",
  );
  sqlite.close();
});

test("a native rejection interrupts its exact outbox and never submits", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const ports = dependencies(value, submitted);
  const result = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    {
      ...ports,
      nativeReview: {
        clearSweepContinuation() {},
        async reviewAndSign(request) {
          return { outcome: "rejected", identity: request.review.operationId };
        },
      },
    },
  );
  assert.equal(result.outcome, "rejected");
  assert.equal(submitted.count, 0);
  assert.equal(result.sweep?.calls[0]?.state, "interrupted");
  sqlite.close();
});

test("post-sign persistence failure destroys the native continuation before returning", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const cleared: string[] = [];
  const mirror = continuation();
  const nativeContinuation: SweepNativeContinuationPort = Object.freeze({
    continuationSessionId: mirror.continuationSessionId,
    recordSignedContinuation: mirror.recordSignedContinuation,
    clearContinuation(continuationSessionId: string) {
      cleared.push(continuationSessionId);
      mirror.clearContinuation(continuationSessionId);
    },
    clearContinuations: mirror.clearContinuations,
  });
  const ports = dependencies(value, submitted, nativeContinuation);
  const result = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    {
      ...ports,
      nativeReview: {
        clearSweepContinuation() {},
        async reviewAndSign(request) {
          return {
            outcome: "signed",
            identity: request.review.operationId,
            operationId: request.review.operationId,
            // The exact result decoder intentionally leaves transaction-byte
            // validation to durable recordSignedTransaction.
            rawTransaction: "0x02aa",
            transactionHash: `0x${"c".repeat(64)}`,
            evidenceFingerprint: request.evidence.fingerprint,
            evidenceExpiresAtMs: request.evidence.expiresAtMs,
            profile: request.profile,
            unsignedTransaction: request.review.unsignedTransaction,
            callIndex: request.callIndex,
            callCount: request.callCount,
            continuationSessionId: SESSION_ID,
            configFingerprint: request.chain.configFingerprint,
            broadcastable: false,
          };
        },
      },
    },
  );
  assert.equal(result.outcome, "unavailable");
  assert.deepEqual(cleared, [SESSION_ID]);
  assert.equal(submitted.count, 0);
  sqlite.close();
});

test("native-session loss stops a confirmed prefix before any suffix review", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const nativeContinuation = continuation();
  const ports = dependencies(value, submitted, nativeContinuation);
  let nativeReviews = 0;
  const nativeReview = ports.nativeReview;
  const guarded = {
    ...ports,
    nativeReview: {
      ...nativeReview,
      async reviewAndSign(request: SweepNativeCallReviewRequest) {
        nativeReviews += 1;
        return nativeReview.reviewAndSign(request);
      },
    },
  };
  const first = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    guarded,
  );
  assert.equal(first.outcome, "submitted");
  const persisted = await readSweepOperation(database, SWEEP_ID);
  assert.ok(persisted?.calls[0]?.transactionHash);
  await settleSweepCallReceipt(database, {
    sweepId: SWEEP_ID,
    callIndex: 0,
    receipt: {
      transactionHash: persisted.calls[0].transactionHash,
      status: "0x1",
      blockNumber: "0x10",
      blockHash: `0x${"d".repeat(64)}`,
    },
    updatedAt: 30,
  });
  nativeContinuation.clearContinuations();

  const second = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 1,
    },
    guarded,
  );
  assert.equal(second.outcome, "unavailable");
  assert.equal(nativeReviews, 1);
  assert.equal(second.sweep?.calls.length, 1);
  assert.equal(second.sweep?.recovery.status, "stopped-requires-fresh-review");
  assert.equal(second.automaticallyContinue, false);
  sqlite.close();
});

test("a changed final configured-RPC recheck leaves no durable review to sign", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const changed = createSweepEvidence({
    selection: snapshotSweepSelection({
      account: SIGNER.address,
      chainId: "eip155:1",
      recipient: RECIPIENT,
      tokens: [TOKEN],
      includeNative: true,
    }),
    tokenBalances: [8n],
    nativeBalance: 100n,
    fees: [
      { executionMaximumFee: 10n, l1Fee: 0n },
      { executionMaximumFee: 10n, l1Fee: 0n },
    ],
    observedAtMs: 10,
    expiresAtMs: 1000,
  });
  const submitted = { count: 0 };
  const ports = dependencies(value, submitted);
  const result = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    {
      ...ports,
      finalCheck: async () => ({
        evidence: changed,
        configFingerprint: CONFIG,
      }),
    },
  );
  assert.equal(result.outcome, "changed");
  assert.equal(submitted.count, 0);
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM sweep_operations").get()
      ?.count,
    0,
  );
  sqlite.close();
});

test("an ERC-20 Sweep call cannot be relabeled as a native-transfer review", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const ports = dependencies(value, submitted);
  let nativeReviews = 0;
  const outcome = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    {
      ...ports,
      async prepareReview(input) {
        const prepared = await ports.prepareReview(input);
        return {
          review: {
            ...prepared.review,
            profile: NATIVE_TRANSFER_TRANSACTION_PROFILE,
          },
          preflight: {
            ...prepared.preflight,
            profile: NATIVE_TRANSFER_TRANSACTION_PROFILE,
          },
        };
      },
      nativeReview: {
        clearSweepContinuation() {},
        async reviewAndSign() {
          nativeReviews += 1;
          throw new Error("mislabeled review reached native");
        },
      },
    },
  );
  assert.equal(outcome.outcome, "unavailable");
  assert.equal(nativeReviews, 0);
  assert.equal(submitted.count, 0);
  assert.equal(
    sqlite.prepare("SELECT count(*) AS count FROM sweep_operations").get()
      ?.count,
    0,
  );
  sqlite.close();
});

test("the production entry gate is literal false before database or dependency access", async () => {
  assert.equal(SWEEP_EXECUTION_ENABLED, false);
  let databaseReads = 0;
  let dependencyReads = 0;
  const outcome = await executeProductionSweepCall(
    new Proxy(
      {},
      {
        get() {
          databaseReads += 1;
          throw new Error("database accessed");
        },
      },
    ) as SQLiteDatabase,
    {
      sweepId: SWEEP_ID,
      evidence: null,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    new Proxy(
      {},
      {
        get() {
          dependencyReads += 1;
          throw new Error("dependency accessed");
        },
      },
    ) as unknown as ReturnType<typeof dependencies>,
  );
  assert.equal(outcome.outcome, "unavailable");
  assert.equal(databaseReads, 0);
  assert.equal(dependencyReads, 0);
});

test("only the qualification runtime composes the admitted Sweep coordinator", () => {
  const root = new URL("..", import.meta.url).pathname;
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.endsWith(".test.ts"));
  const consumers = files.filter((file) =>
    readFileSync(file, "utf8").includes("executeAdmittedSweepCall"),
  );
  assert.deepEqual(consumers.map((file) => file.replace(root, "")).sort(), [
    "application/sweepExecution.ts",
    "application/sweepRuntime.native.ts",
  ]);
});

test("a total lifecycle deadline cancels late native review and leaves an interrupted review", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const ports = dependencies(value, submitted);
  let nativeCancelled = 0;
  let rpcCancelled = 0;
  let submissionCancelled = 0;
  const result = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    {
      ...ports,
      timeoutMs: 5,
      cancelNativeReview: () => {
        nativeCancelled += 1;
      },
      cancelConfiguredRpc: () => {
        rpcCancelled += 1;
      },
      nativeReview: {
        clearSweepContinuation() {},
        async reviewAndSign() {
          return new Promise(() => undefined);
        },
      },
      submission: {
        ...ports.submission,
        cancelPending() {
          submissionCancelled += 1;
        },
      },
    },
  );
  assert.equal(result.outcome, "unavailable");
  assert.equal(result.sweep?.calls[0]?.state, "interrupted");
  assert.equal(nativeCancelled, 1);
  assert.equal(rpcCancelled, 1);
  assert.equal(submissionCancelled, 1);
  assert.equal(submitted.count, 0);
  sqlite.close();
});

test("a timed-out exact submission becomes reconciliation-only uncertainty", async () => {
  const { sqlite, database } = await fixture();
  const value = evidence();
  const submitted = { count: 0 };
  const ports = dependencies(value, submitted);
  let submissionCancelled = 0;
  const result = await executeAdmittedSweepCall(
    database,
    {
      sweepId: SWEEP_ID,
      evidence: value,
      configFingerprint: CONFIG,
      callIndex: 0,
    },
    {
      ...ports,
      timeoutMs: 5,
      submission: {
        ...ports.submission,
        async submitExact() {
          return new Promise(() => undefined);
        },
        cancelPending() {
          submissionCancelled += 1;
        },
      },
    },
  );
  assert.equal(result.outcome, "uncertain");
  assert.equal(result.sweep?.calls[0]?.state, "submission-uncertain");
  assert.equal(submissionCancelled, 1);
  assert.equal(submitted.count, 0);
  sqlite.close();
});
