import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Transaction, Wallet } from "ethers";

import type { SQLiteDatabase } from "expo-sqlite";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { insertAcceptedCustomErc20Definition } from "../adapters/sqlite/customErc20Definitions";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import {
  beginTransactionReview,
  readTransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { createSecretAccount } from "../domain/account";
import { createUnverifiedErc20AssetDefinition } from "../domain/asset";
import { createCustomErc20MetadataObservation } from "../domain/customErc20Metadata";
import { createErc20TransferSigningRequest } from "../domain/erc20TransferExecution";
import { prepareEip1559FeeEdit } from "../domain/eip1559FeeEdit";
import {
  findReviewedTokenCatalogEntry,
  reviewedTokenCatalogForChain,
} from "../domain/reviewedTokenCatalog";
import {
  type RpcEndpointHealth,
  type RpcPort,
  type RpcReadSession,
} from "../ports/rpc";
import { readAssetPortfolioAuthority } from "./assetPortfolio";

import {
  ERC20_TRANSFER_EXECUTION_ENABLED,
  Erc20TransferExecutionError,
  buildAdmittedErc20TransferPreflight,
  executeAdmittedErc20Transfer,
  executeAdmittedErc20TransferFeeEdit,
  executeProductionErc20Transfer,
} from "./erc20TransferExecution";

const SENDER = "0x000000000000000000000000000000000000dEaD";
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ANCHOR_HASH = `0x${"a".repeat(64)}`;
const SIMULATION_HASH = `0x${"b".repeat(64)}`;
const BASE_SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);

function sqliteAdapter(sqlite: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      sqlite.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? sqlite.prepare(sql).run()
        : sqlite
            .prepare(sql)
            .run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? sqlite.prepare(sql).get()
        : sqlite
            .prepare(sql)
            .get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      return parameters === undefined
        ? sqlite.prepare(sql).all()
        : sqlite
            .prepare(sql)
            .all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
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
  return adapter as unknown as SQLiteDatabase;
}

class Session implements RpcReadSession {
  private position = 0;

  constructor(private readonly replies: readonly unknown[]) {}

  async request(): Promise<unknown> {
    const value = this.replies[this.position++];
    if (value instanceof Error) throw value;
    return value;
  }

  close(): void {}
}

class Rpc implements RpcPort {
  private position = 0;

  constructor(
    private readonly config: Readonly<{
      id: string;
      endpoints: readonly { id: string; url: string; enabled: boolean }[];
    }>,
    private readonly sessions: readonly RpcReadSession[],
  ) {}

  getChainId(): string {
    return this.config.id;
  }

  getConfigFingerprint(): string {
    return computeRpcConfigFingerprint({
      chainId: this.config.id,
      endpoints: this.config.endpoints,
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

  cancelPending(): void {}

  async openReadSession(): Promise<RpcReadSession> {
    const session = this.sessions[this.position++];
    if (!session) throw new Error("unexpected session");
    return session;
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

function contractReplies(): readonly unknown[] {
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
          { status: "0x1", gasUsed: "0xc350", returnData: "0x", logs: [] },
        ],
      },
    ],
    block(),
    "0x1",
  ];
}

function baseContractReplies(): readonly unknown[] {
  const replies = [...contractReplies()];
  replies.splice(11, 0, `0x${123n.toString(16).padStart(64, "0")}`, block());
  replies[replies.length - 1] = "0x2105";
  return replies;
}

function tokenReplies(): readonly unknown[] {
  return [
    `0x${"0".repeat(63)}2`,
    `0x${"0".repeat(63)}2`,
    { hash: ANCHOR_HASH },
  ];
}

async function feeEditFixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const signer = createSecretAccount({
    type: "seed",
    address: SENDER,
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/0'/0/0",
  });
  await admitSecretAccount(database, signer);
  const chain = (await readEvmChainRegistry(database)).selected;
  const token = findReviewedTokenCatalogEntry(
    "eip155:1",
    "0x0bc529c00C6401aEF6D220BE8C6Ea1667F6Ad93e",
  );
  assert.ok(token);
  const input = {
    signerId: signer.id,
    contractAddress: token.definition.contractAddress,
    recipient: RECIPIENT,
    amountBaseUnits: 1n,
  };
  const rpcConfig = { id: chain.id, endpoints: chain.rpcEndpoints };
  const initial = await buildAdmittedErc20TransferPreflight(
    database,
    new Rpc(rpcConfig, [
      new Session(contractReplies()),
      new Session(tokenReplies()),
    ]),
    input,
  );
  const sourceId = `txop:${"cd".repeat(16)}`;
  const sourceRequest = createErc20TransferSigningRequest(
    initial,
    sourceId,
    initial.rail.evidence.evaluatedAtMs,
  );
  const source = await beginTransactionReview(database, {
    operationId: sourceId,
    profile: "erc20-transfer-type2-v1",
    chainId: sourceRequest.chain.id,
    configFingerprint: sourceRequest.configFingerprint,
    preflightFingerprint: sourceRequest.preflightReviewFingerprint,
    signerId: sourceRequest.signer.id,
    signerAddress: sourceRequest.signer.address,
    unsignedTransaction: sourceRequest.transaction.unsignedSerialized,
    createdAt: sourceRequest.createdAtMs,
    updatedAt: sourceRequest.createdAtMs,
  });
  const preparation = prepareEip1559FeeEdit({
    source: {
      operationId: source.operationId,
      profile: "erc20-transfer-type2-v1",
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
      maxFeePerGas: initial.rail.fee.maxFeePerGas + 1n,
      maxPriorityFeePerGas: initial.rail.fee.maxPriorityFeePerGas,
    },
    observedAtMs: source.updatedAt,
    expiresAtMs: source.updatedAt + 60_000,
  });
  return { sqlite, database, input, rpcConfig, source, preparation };
}

test("ERC-20 public execution gate rejects before authority, RPC, outbox, or native work", async () => {
  assert.equal(ERC20_TRANSFER_EXECUTION_ENABLED, false);
  let databaseReads = 0;
  let rpcReads = 0;
  const database = new Proxy(
    {},
    {
      get() {
        databaseReads += 1;
        throw new Error("database accessed");
      },
    },
  );
  const rpc = new Proxy(
    {},
    {
      get() {
        rpcReads += 1;
        throw new Error("rpc accessed");
      },
    },
  );
  await assert.rejects(
    () =>
      executeProductionErc20Transfer(
        database as never,
        rpc as never,
        new Proxy(
          {},
          {
            get: () => {
              throw new Error("native accessed");
            },
          },
        ) as never,
        {
          signerId: `local:${"1".repeat(32)}:0x000000000000000000000000000000000000dead`,
          contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          recipient: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
          amountBaseUnits: 1n,
        },
        {
          randomBytes: async () => new Uint8Array(16),
          qualificationBuild: false,
        },
      ),
    (error: unknown) =>
      error instanceof Erc20TransferExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(databaseReads, 0);
  assert.equal(rpcReads, 0);
});

test("ERC-20 production runtime gates before constructing selected-chain RPC", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL("./transactionExecutionRuntime.native.ts", import.meta.url),
    ),
    "utf8",
  );
  const entry = source.slice(
    source.indexOf("export async function executeAndSubmitErc20Transfer"),
    source.indexOf(
      "export async function reconcileProductionUncertainTransaction",
    ),
  );
  assert.ok(entry.indexOf("ERC20_TRANSFER_EXECUTION_ENABLED !== true") >= 0);
  assert.ok(entry.indexOf("nativeVault.getStatus()") >= 0);
  assert.ok(
    entry.indexOf("ERC20_TRANSFER_EXECUTION_ENABLED !== true") <
      entry.indexOf("currentRpc(database)"),
  );
  assert.ok(entry.indexOf("signal: options.signal") >= 0);
  assert.ok(
    entry.indexOf("beforeNativeSigning: options.beforeNativeSigning") >= 0,
  );
});

test("an admitted Base ERC-20 transfer carries exact L1 fee evidence into native review", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const signer = createSecretAccount({
    type: "seed",
    address: SENDER,
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/0'/0/0",
  });
  await admitSecretAccount(database, signer);
  sqlite.exec(
    "UPDATE chains SET enabled = 1 WHERE id = 'eip155:8453'; UPDATE wallet_settings SET selected_chain_id = 'eip155:8453' WHERE singleton = 1;",
  );
  const chain = (await readEvmChainRegistry(database)).selected;
  const token = reviewedTokenCatalogForChain("eip155:8453")[0];
  assert.ok(token);
  const preflight = await buildAdmittedErc20TransferPreflight(
    database,
    new Rpc({ id: chain.id, endpoints: chain.rpcEndpoints }, [
      new Session(baseContractReplies()),
      new Session(tokenReplies()),
    ]),
    {
      signerId: signer.id,
      contractAddress: token.definition.contractAddress,
      recipient: RECIPIENT,
      amountBaseUnits: 1n,
    },
  );
  const request = createErc20TransferSigningRequest(
    preflight,
    `txop:${"ab".repeat(16)}`,
    preflight.rail.evidence.evaluatedAtMs,
  );

  assert.equal(request.chain.id, "eip155:8453");
  assert.equal(request.reviewEvidence.additionalFee?.l1Fee, 123n);
  assert.equal(
    request.reviewEvidence.maximumNativeFee,
    (preflight.rail.maximumFee + 123n).toString(),
  );
  assert.equal(
    request.reviewEvidence.additionalFee?.unsignedTransaction,
    request.transaction.unsignedSerialized,
  );
  sqlite.close();
});

test("a reviewed Base token supersedes a stale legacy custom record in Portfolio and Send", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const signer = createSecretAccount({
    type: "private-key",
    address: SENDER,
    vaultId: "1".repeat(32),
    derivationPath: null,
  });
  await admitSecretAccount(database, signer);
  sqlite.exec(
    "UPDATE chains SET enabled = 1 WHERE id = 'eip155:8453'; UPDATE wallet_settings SET selected_chain_id = 'eip155:8453' WHERE singleton = 1;",
  );
  const originalChain = (await readEvmChainRegistry(database)).selected;
  const token = reviewedTokenCatalogForChain("eip155:8453").find(
    ({ definition }) => definition.symbol === "USDC",
  );
  assert.ok(token);
  const observedAtMs = 1_700_000_000_000;
  await insertAcceptedCustomErc20Definition(
    database,
    createCustomErc20MetadataObservation({
      definition: createUnverifiedErc20AssetDefinition({
        chainId: originalChain.id,
        contractAddress: token.definition.contractAddress,
        name: "Legacy USD Coin",
        symbol: "OLDUSDC",
        decimals: token.definition.decimals,
      }),
      totalSupplyBaseUnits: 1_000_000n,
      configFingerprint: computeRpcConfigFingerprint({
        chainId: originalChain.id,
        endpoints: originalChain.rpcEndpoints,
      }),
      anchor: { number: 1n, hash: ANCHOR_HASH as `0x${string}` },
      observedAtMs,
    }),
    observedAtMs,
  );
  // Model an upgraded long-lived profile whose current Base endpoint changed
  // after this token was admitted as custom.
  sqlite.exec(
    "UPDATE rpc_endpoints SET url = 'https://base.example.invalid' WHERE chain_id = 'eip155:8453'",
  );
  const currentChain = (await readEvmChainRegistry(database)).selected;
  const portfolio = await readAssetPortfolioAuthority(database);
  assert.equal(
    portfolio.records.some(
      ({ observation }) =>
        observation.definition.assetId === token.definition.assetId,
    ),
    false,
  );
  assert.equal(
    portfolio.catalog.some(
      ({ definition }) => definition.assetId === token.definition.assetId,
    ),
    true,
  );

  const preflight = await buildAdmittedErc20TransferPreflight(
    database,
    new Rpc({ id: currentChain.id, endpoints: currentChain.rpcEndpoints }, [
      new Session(baseContractReplies()),
      new Session(tokenReplies()),
    ]),
    {
      signerId: signer.id,
      contractAddress: token.definition.contractAddress,
      recipient: RECIPIENT,
      amountBaseUnits: 1n,
    },
  );
  assert.equal(preflight.token.source, "reviewed-catalog");
  assert.equal(
    preflight.token.contractAddress,
    token.definition.contractAddress.toLowerCase(),
  );
  sqlite.close();
});

for (const amountBaseUnits of [1n, 0n] as const)
  test(`an automatic Base ERC-20 ${amountBaseUnits === 0n ? "zero-value " : ""}transfer reaches exact signing and the durable signed outbox`, async () => {
    const sqlite = new DatabaseSync(":memory:");
    const database = sqliteAdapter(sqlite);
    await migratePublicDatabase(database);
    const signer = createSecretAccount({
      type: "private-key",
      address: BASE_SIGNER.address,
      vaultId: "2".repeat(32),
      derivationPath: null,
    });
    await admitSecretAccount(database, signer);
    sqlite.exec(
      "UPDATE chains SET enabled = 1 WHERE id = 'eip155:8453'; UPDATE wallet_settings SET selected_chain_id = 'eip155:8453' WHERE singleton = 1;",
    );
    const chain = (await readEvmChainRegistry(database)).selected;
    const token = reviewedTokenCatalogForChain("eip155:8453")[0];
    assert.ok(token);
    let reviewedAdditionalFee: bigint | undefined;
    const operationId = `txop:${"ac".repeat(16)}` as const;
    const result = await executeAdmittedErc20Transfer(
      database,
      new Rpc({ id: chain.id, endpoints: chain.rpcEndpoints }, [
        new Session(baseContractReplies()),
        new Session(tokenReplies()),
      ]),
      {
        erc20Transfer: async (request) => {
          reviewedAdditionalFee = request.reviewEvidence.additionalFee?.l1Fee;
          const transaction = request.transaction;
          const rawTransaction = await BASE_SIGNER.signTransaction({
            type: 2,
            chainId: BigInt(transaction.chainId),
            nonce: Number(transaction.nonce),
            to: transaction.to,
            value: 0n,
            gasLimit: BigInt(transaction.gasLimit),
            maxFeePerGas: BigInt(transaction.maxFeePerGas),
            maxPriorityFeePerGas: BigInt(transaction.maxPriorityFeePerGas),
            data: transaction.data,
            accessList: [],
          });
          const signed = Transaction.from(rawTransaction);
          return Object.freeze({
            outcome: "signed" as const,
            phase: "signed-erc20-transfer-evidence" as const,
            profile: request.profile,
            broadcastable: false as const,
            operationId: request.operationId,
            identity: request.operationId,
            rawTransaction,
            transactionHash: signed.hash,
            preflightReviewFingerprint: request.preflightReviewFingerprint,
            recoveredSigner: BASE_SIGNER.address,
            evidenceExpiresAtMs: request.evidenceExpiresAtMs,
          });
        },
      },
      {
        signerId: signer.id,
        contractAddress: token.definition.contractAddress,
        recipient: RECIPIENT,
        amountBaseUnits,
      },
      {
        randomBytes: async () => new Uint8Array(16).fill(0xac),
        nowMs: () => 1_700_000_000_000,
      },
    );

    assert.equal(result.outcome, "signed");
    assert.equal(result.operationId, operationId);
    assert.equal(reviewedAdditionalFee, 123n);
    const persisted = await readTransactionOperation(database, operationId);
    assert.equal(persisted?.state, "signed");
    assert.equal(persisted?.profile, "erc20-transfer-type2-v1");
    assert.equal(persisted?.chainId, "eip155:8453");
    assert.equal(persisted?.hash, result.transactionHash);
    sqlite.close();
  });

test("an automatic ERC-20 preflight honors caller cancellation before RPC", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const controller = new AbortController();
  controller.abort();
  let rpcReads = 0;
  const rpc = new Proxy(
    {},
    {
      get() {
        rpcReads += 1;
        throw new Error("RPC accessed");
      },
    },
  );

  await assert.rejects(
    buildAdmittedErc20TransferPreflight(
      database,
      rpc as never,
      {
        signerId: `local:${"1".repeat(32)}:${SENDER.toLowerCase()}`,
        contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        recipient: RECIPIENT,
        amountBaseUnits: 1n,
      },
      { signal: controller.signal },
    ),
    (error: unknown) =>
      error instanceof Erc20TransferExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(rpcReads, 0);
  sqlite.close();
});

test("native-transfer runtime requires its exact capability before constructing selected-chain RPC", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL("./transactionExecutionRuntime.native.ts", import.meta.url),
    ),
    "utf8",
  );
  const entry = source.slice(
    source.indexOf("export async function executeAndSubmitNativeTransfer"),
    source.indexOf("export async function executeAndSubmitContractCall"),
  );
  assert.ok(entry.indexOf("NATIVE_TRANSFER_EXECUTION_ENABLED !== true") >= 0);
  assert.ok(entry.indexOf("status.canSignNativeTransfer !== true") >= 0);
  assert.ok(
    entry.indexOf("NATIVE_TRANSFER_EXECUTION_ENABLED !== true") <
      entry.indexOf("currentRpc(database)"),
  );
});

test("an admitted ERC-20 fee edit retires its source and interrupts its own failed review", async () => {
  const { sqlite, database, input, rpcConfig, source, preparation } =
    await feeEditFixture();
  const failure = new Error("native fee review cancelled");
  await assert.rejects(
    executeAdmittedErc20TransferFeeEdit(
      database,
      new Rpc(rpcConfig, [
        new Session(contractReplies()),
        new Session(tokenReplies()),
      ]),
      { erc20Transfer: async () => Promise.reject(failure) },
      input,
      preparation,
      {
        randomBytes: async () => new Uint8Array(16).fill(0xbc),
        nowMs: () => Date.now(),
      },
    ),
    (error: unknown) => error === failure,
  );
  assert.equal(
    (await readTransactionOperation(database, source.operationId))?.state,
    "interrupted",
  );
  assert.equal(
    (await readTransactionOperation(database, `txop:${"bc".repeat(16)}`))
      ?.state,
    "interrupted",
  );
  sqlite.close();
});

test("an admitted ERC-20 fee edit runs its authority fence immediately before native review", async () => {
  const { sqlite, database, input, rpcConfig, source, preparation } =
    await feeEditFixture();
  const controller = new AbortController();
  let fenceRuns = 0;
  let nativeRuns = 0;
  await assert.rejects(
    executeAdmittedErc20TransferFeeEdit(
      database,
      new Rpc(rpcConfig, [
        new Session(contractReplies()),
        new Session(tokenReplies()),
      ]),
      {
        erc20Transfer: async () => {
          nativeRuns += 1;
          return { outcome: "rejected", identity: `txop:${"ef".repeat(16)}` };
        },
      },
      input,
      preparation,
      {
        randomBytes: async () => new Uint8Array(16).fill(0xef),
        nowMs: () => Date.now(),
        signal: controller.signal,
        beforeNativeSigning: async () => {
          fenceRuns += 1;
          controller.abort();
        },
      },
    ),
    (error: unknown) =>
      error instanceof Erc20TransferExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(fenceRuns, 1);
  assert.equal(nativeRuns, 0);
  assert.equal(
    (await readTransactionOperation(database, source.operationId))?.state,
    "interrupted",
  );
  assert.equal(
    (await readTransactionOperation(database, `txop:${"ef".repeat(16)}`))
      ?.state,
    "interrupted",
  );
  sqlite.close();
});

test("an admitted ERC-20 fee edit discards a late native result after cancellation", async () => {
  const { sqlite, database, input, rpcConfig, source, preparation } =
    await feeEditFixture();
  const controller = new AbortController();
  let startNative: (() => void) | undefined;
  const nativeStarted = new Promise<void>((resolve) => {
    startNative = resolve;
  });
  let resolveLate: ((value: unknown) => void) | undefined;
  const lateNativeResult = new Promise<unknown>((resolve) => {
    resolveLate = resolve;
  });
  const cancelled: string[] = [];
  const execution = executeAdmittedErc20TransferFeeEdit(
    database,
    new Rpc(rpcConfig, [
      new Session(contractReplies()),
      new Session(tokenReplies()),
    ]),
    {
      erc20Transfer: async () => {
        startNative?.();
        return lateNativeResult;
      },
      cancelErc20Transfer: async (operationId) => {
        cancelled.push(operationId);
      },
    },
    input,
    preparation,
    {
      randomBytes: async () => new Uint8Array(16).fill(0xfa),
      nowMs: () => Date.now(),
      signal: controller.signal,
    },
  );
  const nativeOrFailure = await Promise.race([
    nativeStarted.then(() => "native" as const),
    execution.then(
      () => "execution" as const,
      (error: unknown) => error,
    ),
  ]);
  if (nativeOrFailure !== "native") {
    assert.fail(
      `execution did not enter native review: ${String(nativeOrFailure)}`,
    );
  }
  controller.abort();
  await assert.rejects(
    execution,
    (error: unknown) =>
      error instanceof Erc20TransferExecutionError &&
      error.code === "unavailable",
  );
  assert.deepEqual(cancelled, [`txop:${"fa".repeat(16)}`]);
  assert.equal(
    (await readTransactionOperation(database, source.operationId))?.state,
    "interrupted",
  );
  assert.equal(
    (await readTransactionOperation(database, `txop:${"fa".repeat(16)}`))
      ?.state,
    "interrupted",
  );
  resolveLate?.({ outcome: "rejected", identity: `txop:${"fa".repeat(16)}` });
  await Promise.resolve();
  assert.equal(
    (await readTransactionOperation(database, `txop:${"fa".repeat(16)}`))
      ?.state,
    "interrupted",
  );
  sqlite.close();
});

test("the bounded ERC-20 fee-edit deadline interrupts native review and discards its late result", async () => {
  const { sqlite, database, input, rpcConfig, source, preparation } =
    await feeEditFixture();
  let startNative: (() => void) | undefined;
  const nativeStarted = new Promise<void>((resolve) => {
    startNative = resolve;
  });
  let resolveLate: ((value: unknown) => void) | undefined;
  const lateNativeResult = new Promise<unknown>((resolve) => {
    resolveLate = resolve;
  });
  const execution = executeAdmittedErc20TransferFeeEdit(
    database,
    new Rpc(rpcConfig, [
      new Session(contractReplies()),
      new Session(tokenReplies()),
    ]),
    {
      erc20Transfer: async () => {
        startNative?.();
        return lateNativeResult;
      },
    },
    input,
    preparation,
    {
      randomBytes: async () => new Uint8Array(16).fill(0xfb),
      nowMs: () => Date.now(),
      timeoutMs: 500,
    },
  );
  await nativeStarted;
  await assert.rejects(
    execution,
    (error: unknown) =>
      error instanceof Erc20TransferExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(
    (await readTransactionOperation(database, source.operationId))?.state,
    "interrupted",
  );
  assert.equal(
    (await readTransactionOperation(database, `txop:${"fb".repeat(16)}`))
      ?.state,
    "interrupted",
  );
  resolveLate?.({ outcome: "rejected", identity: `txop:${"fb".repeat(16)}` });
  await Promise.resolve();
  assert.equal(
    (await readTransactionOperation(database, `txop:${"fb".repeat(16)}`))
      ?.state,
    "interrupted",
  );
  sqlite.close();
});
