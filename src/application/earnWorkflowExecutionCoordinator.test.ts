import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction, Wallet } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  beginTransactionSubmission,
  markTransactionSubmissionUncertain,
  markTransactionSubmitted,
  readTransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { createSecretAccount } from "../domain/account";
import { ACTIVE_EARN_CATALOG } from "../domain/earn";
import type { EarnWorkflowSigningRequest } from "../domain/earnWorkflowSigning";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import type {
  RpcEndpoint,
  RpcEndpointHealth,
  RpcPort,
  RpcReadSession,
} from "../ports/rpc";
import { buildAdmittedEarnWorkflowSigningRequest } from "./earnWorkflowExecution";
import { executeAdmittedEarnWorkflowStep } from "./earnWorkflowExecutionCoordinator";

const NOW = 2_000_000_000_000;
const ANCHOR_HASH = `0x${"a".repeat(64)}` as const;
const SIMULATION_HASH = `0x${"b".repeat(64)}` as const;
const SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const ENDPOINT = Object.freeze({
  id: "rpc-1",
  url: "https://ethereum-rpc.publicnode.com",
  enabled: true,
});
const REQUEST = Object.freeze({
  vaultId: "ethereum-yvusds-1",
  variantId: "direct" as const,
  action: "deposit" as const,
  stage: "single" as const,
  amountBaseUnits: "7",
});
const WORKFLOW_ID = `earnwf:${"1".repeat(32)}` as const;

function metadata(): EarnCatalogMetadataEvidence {
  return {
    phase: "untrusted-earn-catalog-metadata",
    trust: "third-party-unverified",
    source: "yearn-kong",
    catalogVersion: 2,
    fetchedAtMs: NOW,
    products: ACTIVE_EARN_CATALOG.map((vault) => ({
      vaultId: vault.id,
      chainId: vault.chainId,
      address: vault.address,
      eligibility: "eligible" as const,
      reason: "eligible" as const,
      observation: null,
      variants: [],
    })),
  };
}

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
  #index = 0;
  closed = false;

  constructor(private readonly replies: readonly unknown[]) {}

  async request(): Promise<unknown> {
    const reply = this.replies[this.#index++];
    if (reply instanceof Error) throw reply;
    return reply;
  }

  close(): void {
    this.closed = true;
  }
}

class Rpc implements RpcPort {
  #sessions: Session[];
  constructor(
    sessions: Session[],
    private readonly chainId = "eip155:1",
    private readonly endpoints: readonly RpcEndpoint[] = [ENDPOINT],
  ) {
    this.#sessions = sessions;
  }
  getChainId() {
    return this.chainId;
  }
  getConfigFingerprint() {
    return computeRpcConfigFingerprint({
      chainId: this.chainId,
      endpoints: this.endpoints,
    });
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
  cancelPending() {}
  async openReadSession(): Promise<RpcReadSession> {
    const next = this.#sessions.shift();
    if (!next) throw new Error("unexpected RPC session");
    return next;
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

function contractReplies(chainId = "0x1"): readonly unknown[] {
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
    ...(chainId === "0x2105" ? [word(123n), word(16n), block()] : []),
    [
      {
        number: "0x21",
        hash: SIMULATION_HASH,
        parentHash: ANCHOR_HASH,
        calls: [
          { status: "0x1", gasUsed: "0xc350", returnData: "0x", logs: [] },
        ],
      },
    ],
    block(),
    chainId,
  ];
}

function word(value: bigint) {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function earnReplies(chainId = "0x1", assetDecimals = 18n): readonly unknown[] {
  return [
    block(),
    word(7n),
    "0x6000",
    word(assetDecimals),
    word(7n),
    word(0n),
    word(7n),
    word(7n),
    word(7n),
    "0x",
    block(),
    chainId,
  ];
}

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  const signer = createSecretAccount({
    type: "seed",
    address: SIGNER.address,
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/0'/0/0",
  });
  await admitSecretAccount(database, signer);
  const rpc = new Rpc([
    new Session(contractReplies()),
    new Session(earnReplies()),
  ]);
  const operationId = `txop:${"ab".repeat(16)}` as const;
  const built = await buildAdmittedEarnWorkflowSigningRequest(
    database,
    rpc,
    {
      workflowId: WORKFLOW_ID,
      stepIndex: 0,
      operationId,
      request: REQUEST,
      profile: "action",
      metadata: metadata(),
    },
    () => NOW,
  );
  return { sqlite, database, built, operationId };
}

function randomBytes() {
  return async (length: number) => {
    assert.equal(length, 16);
    return new Uint8Array(length).fill(0xab);
  };
}

function terminal(
  request: EarnWorkflowSigningRequest,
  outcome: "rejected" | "expired" | "interrupted",
) {
  return {
    workflowId: request.workflow.workflowId,
    stepIndex: request.workflow.stepIndex,
    contractCall: { outcome, identity: request.contractCall.operationId },
  };
}

function signed(request: EarnWorkflowSigningRequest) {
  const transaction = Transaction.from(
    request.contractCall.transaction.unsignedSerialized,
  );
  transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
  return {
    outcome: "signed",
    identity: request.contractCall.operationId,
    rawTransaction: transaction.serialized as `0x02${string}`,
  };
}

function buildReturning<
  T extends Awaited<ReturnType<typeof buildAdmittedEarnWorkflowSigningRequest>>,
>(result: T) {
  return async () => result;
}

test("Earn native terminal outcomes durably interrupt the exact admitted review after native returns", async () => {
  for (const outcome of ["rejected", "expired", "interrupted"] as const) {
    const { sqlite, database, built, operationId } = await fixture();
    let clock = NOW;
    const result = await executeAdmittedEarnWorkflowStep(
      database,
      {} as RpcPort,
      {
        workflowId: WORKFLOW_ID,
        stepIndex: 0,
        request: REQUEST,
        profile: "action",
      },
      {
        randomBytes: randomBytes(),
        signingFlow: {
          async earnWorkflow(request) {
            clock = NOW + 100;
            return terminal(request, outcome);
          },
          async cancelEarnWorkflow() {},
        },
        submit: async () => {
          throw new Error("terminal native result must not submit");
        },
        nowMs: () => clock,
        build: buildReturning(built),
      },
    );
    assert.equal(result.outcome, outcome);
    assert.equal(result.operation.operationId, operationId);
    assert.equal(result.operation.state, "interrupted");
    assert.equal(result.operation.updatedAt, NOW + 100);
    assert.equal(
      sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
      "interrupted",
    );
    assert.equal(
      sqlite.prepare("SELECT state FROM earn_workflows").get()?.state,
      "cancelled",
    );
    sqlite.close();
  }
});

test("Earn signs once, persists bytes before exactly one submit, and refuses a mismatched durable submission", async () => {
  const { sqlite, database, built, operationId } = await fixture();
  let submits = 0;
  const result = await executeAdmittedEarnWorkflowStep(
    database,
    {} as RpcPort,
    {
      workflowId: WORKFLOW_ID,
      stepIndex: 0,
      request: REQUEST,
      profile: "action",
    },
    {
      randomBytes: randomBytes(),
      signingFlow: {
        async earnWorkflow(request) {
          return {
            workflowId: request.workflow.workflowId,
            stepIndex: request.workflow.stepIndex,
            contractCall: signed(request),
          };
        },
        async cancelEarnWorkflow() {},
      },
      async submit(id) {
        submits += 1;
        const signedOperation = await readTransactionOperation(database, id);
        assert.equal(signedOperation?.state, "signed");
        assert.equal(signedOperation?.rawTransaction !== null, true);
        const submitting = await beginTransactionSubmission(database, {
          operationId: id,
          expectedState: "signed",
          expectedUpdatedAt: signedOperation!.updatedAt,
          updatedAt: signedOperation!.updatedAt + 1,
        });
        await markTransactionSubmitted(database, {
          operationId: id,
          expectedUpdatedAt: submitting.updatedAt,
          updatedAt: submitting.updatedAt + 1,
        });
        return "submitted";
      },
      nowMs: () => NOW,
      build: buildReturning(built),
    },
  );
  assert.equal(submits, 1);
  assert.equal(result.outcome, "submitted");
  assert.equal(result.operation.operationId, operationId);
  assert.equal(result.operation.state, "submitted");
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "submitted",
  );
  sqlite.close();
});

test("Earn refuses an untruthful submit result and leaves only the durable outbox state", async () => {
  const { sqlite, database, built } = await fixture();
  await assert.rejects(() =>
    executeAdmittedEarnWorkflowStep(
      database,
      {} as RpcPort,
      {
        workflowId: WORKFLOW_ID,
        stepIndex: 0,
        request: REQUEST,
        profile: "action",
      },
      {
        randomBytes: randomBytes(),
        signingFlow: {
          async earnWorkflow(request) {
            return {
              workflowId: request.workflow.workflowId,
              stepIndex: request.workflow.stepIndex,
              contractCall: signed(request),
            };
          },
          async cancelEarnWorkflow() {},
        },
        async submit(id) {
          const operation = await readTransactionOperation(database, id);
          const submitting = await beginTransactionSubmission(database, {
            operationId: id,
            expectedState: "signed",
            expectedUpdatedAt: operation!.updatedAt,
            updatedAt: operation!.updatedAt + 1,
          });
          await markTransactionSubmissionUncertain(database, {
            operationId: id,
            expectedUpdatedAt: submitting.updatedAt,
            updatedAt: submitting.updatedAt + 1,
          });
          return "submitted";
        },
        nowMs: () => NOW,
        build: buildReturning(built),
      },
    ),
  );
  assert.equal(
    (await readTransactionOperation(database, `txop:${"ab".repeat(16)}`))
      ?.state,
    "submission-uncertain",
  );
  sqlite.close();
});

test("Earn cancellation and the total deadline interrupt admission once and discard late native completion", async () => {
  for (const mode of ["abort", "timeout"] as const) {
    const { sqlite, database, built } = await fixture();
    const controller = new AbortController();
    let resolveNative: ((value: unknown) => void) | undefined;
    let nativeStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      nativeStarted = resolve;
    });
    let cancelled = 0;
    let submits = 0;
    const execution = executeAdmittedEarnWorkflowStep(
      database,
      {} as RpcPort,
      {
        workflowId: WORKFLOW_ID,
        stepIndex: 0,
        request: REQUEST,
        profile: "action",
      },
      {
        randomBytes: randomBytes(),
        signingFlow: {
          earnWorkflow(request) {
            nativeStarted?.();
            return new Promise((resolve) => {
              resolveNative = () => resolve(terminal(request, "rejected"));
            });
          },
          async cancelEarnWorkflow() {},
        },
        submit: async () => {
          submits += 1;
          return "submitted";
        },
        nowMs: () => NOW,
        build: buildReturning(built),
        ...(mode === "abort"
          ? { signal: controller.signal }
          : { timeoutMs: 1 }),
        cancelNativeReview: () => {
          cancelled += 1;
        },
      },
    );
    await started;
    if (mode === "abort") controller.abort();
    await assert.rejects(execution);
    assert.equal(cancelled, 1);
    assert.equal(submits, 0);
    assert.equal(
      (await readTransactionOperation(database, `txop:${"ab".repeat(16)}`))
        ?.state,
      "interrupted",
    );
    resolveNative?.(undefined);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(
      sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
      "interrupted",
    );
    sqlite.close();
  }
});

test("Earn submit cancellation leaves the exact signed hash durable as submission-uncertain without replay", async () => {
  const { sqlite, database, built } = await fixture();
  const controller = new AbortController();
  let started: (() => void) | undefined;
  const submitting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const execution = executeAdmittedEarnWorkflowStep(
    database,
    {} as RpcPort,
    {
      workflowId: WORKFLOW_ID,
      stepIndex: 0,
      request: REQUEST,
      profile: "action",
    },
    {
      randomBytes: randomBytes(),
      signingFlow: {
        async earnWorkflow(request) {
          return {
            workflowId: request.workflow.workflowId,
            stepIndex: request.workflow.stepIndex,
            contractCall: signed(request),
          };
        },
        async cancelEarnWorkflow() {},
      },
      async submit(operationId, signal) {
        const operation = await readTransactionOperation(database, operationId);
        await beginTransactionSubmission(database, {
          operationId,
          expectedState: "signed",
          expectedUpdatedAt: operation!.updatedAt,
          updatedAt: operation!.updatedAt + 1,
        });
        started?.();
        return new Promise<"uncertain">((resolve) => {
          signal.addEventListener("abort", () => resolve("uncertain"), {
            once: true,
          });
        });
      },
      nowMs: () => NOW,
      signal: controller.signal,
      build: buildReturning(built),
    },
  );
  await submitting;
  controller.abort();
  await assert.rejects(execution);
  const operation = await readTransactionOperation(
    database,
    `txop:${"ab".repeat(16)}`,
  );
  assert.equal(operation?.state, "submission-uncertain");
  assert.equal(operation?.hash !== null, true);
  assert.equal(
    sqlite.prepare("SELECT state FROM earn_workflow_steps").get()?.state,
    "uncertain",
  );
  sqlite.close();
});

test("Base preflight preserves selected configured-RPC authority and exact fixed calldata", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = adapter(sqlite);
  await migratePublicDatabase(database);
  await admitSecretAccount(
    database,
    createSecretAccount({
      type: "seed",
      address: SIGNER.address,
      vaultId: "3".repeat(32),
      derivationPath: "m/44'/60'/0'/0/0",
    }),
  );
  sqlite.exec(
    "UPDATE chains SET enabled = 1 WHERE id = 'eip155:8453'; UPDATE wallet_settings SET selected_chain_id = 'eip155:8453' WHERE singleton = 1;",
  );
  const base = sqlite
    .prepare(
      "SELECT id, name, native_currency_name, native_currency_symbol, native_currency_decimals, explorer_url, source, enabled, testnet FROM chains WHERE id = 'eip155:8453'",
    )
    .get() as { readonly id: string };
  assert.equal(base.id, "eip155:8453");
  const { readEvmChainRegistry } = await import("../adapters/sqlite/chains");
  const chain = (await readEvmChainRegistry(database)).selected;
  const rpc = new Rpc(
    [
      new Session(contractReplies("0x2105")),
      new Session(earnReplies("0x2105", 6n)),
    ],
    chain.id,
    chain.rpcEndpoints,
  );
  const built = await buildAdmittedEarnWorkflowSigningRequest(
    database,
    rpc,
    {
      workflowId: `earnwf:${"4".repeat(32)}`,
      stepIndex: 0,
      operationId: `txop:${"cd".repeat(16)}`,
      request: {
        vaultId: "base-yvusdc-h",
        variantId: "direct",
        action: "deposit",
        stage: "single",
        amountBaseUnits: "7",
      },
      profile: "action",
      metadata: metadata(),
    },
    () => NOW,
  );
  assert.equal(built.earnPreflight.chainId, "eip155:8453");
  assert.equal(built.signingRequest.workflow.authority.chainId, "eip155:8453");
  assert.equal(
    built.earnPreflight.step.approval?.token,
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  );
  sqlite.close();
});
