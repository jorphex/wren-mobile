import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { test } from "node:test";

import { Transaction, Wallet } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
} from "../adapters/rpc/router";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { readLatestSweepOperation } from "../adapters/sqlite/sweepOperations";
import { readTransactionOperation } from "../adapters/sqlite/transactionOperations";
import { createSecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import type {
  ExactRawTransactionSubmissionInput,
  ExactRawTransactionSubmissionPort,
} from "../ports/rawTransactionSubmission";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import { initializePublicDatabase } from "./initializePublicDatabase";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { sweepRemainingSelection } from "./sweepRemainingSelection";
import {
  createAdmittedSweepRuntime,
  SweepRuntimeError,
  type SweepRuntimeNativeReviewPort,
} from "./sweepRuntime.native";

const SIGNER = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TOKEN = "0x00000000000000000000000000000000000000A1";
const ANCHOR_HASH = `0x${"2".repeat(64)}` as const;
const SIMULATION_HASH = `0x${"3".repeat(64)}` as const;
const SWEEP_ID = `sweep:${"4".repeat(32)}` as const;
const SESSION_ID = "00000000-0000-4000-8000-000000000000";

function sqliteAdapter(sqlite: DatabaseSync): SQLiteDatabase {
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

async function fixture(sqlite = new DatabaseSync(":memory:")) {
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const account = createSecretAccount({
    type: "private-key",
    address: SIGNER.address,
    vaultId: "ab".repeat(16),
    derivationPath: null,
  });
  await admitSecretAccount(database, account);
  const row = sqlite
    .prepare(
      "SELECT selected_chain_id FROM wallet_settings WHERE singleton = 1",
    )
    .get() as { selected_chain_id: string };
  assert.equal(row.selected_chain_id, "eip155:1");
  const endpoints = sqlite
    .prepare(
      `SELECT endpoint_id, url, enabled FROM rpc_endpoints
        WHERE chain_id = 'eip155:1' ORDER BY position ASC`,
    )
    .all() as unknown as readonly {
    endpoint_id: string;
    url: string;
    enabled: number;
  }[];
  const chain: EvmChainConfig = Object.freeze({
    id: "eip155:1",
    name: "Ethereum",
    nativeCurrency: Object.freeze({
      name: "Ether",
      symbol: "ETH",
      decimals: 18,
    }),
    rpcEndpoints: Object.freeze(
      endpoints.map((endpoint) =>
        Object.freeze({
          id: endpoint.endpoint_id,
          url: endpoint.url,
          enabled: endpoint.enabled === 1,
        }),
      ),
    ),
    source: "builtin",
    enabled: true,
    testnet: false,
  });
  return { sqlite, database, account, chain };
}

function feeHistory() {
  return {
    oldestBlock: "0xd",
    baseFeePerGas: Array.from({ length: 21 }, () => "0x3b9aca00"),
    gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
    reward: Array.from({ length: 20 }, () => ["0x5f5e100", "0xbebc200"]),
  };
}

function word(value: bigint): `0x${string}` {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

interface RpcBehavior {
  readonly nativeBalance?: bigint;
  readonly simulationStatus?: "0x0" | "0x1";
  readonly hangFirstRequest?: boolean;
  readonly driftAnchorOnOpen?: number;
  readonly driftConfig?: boolean;
  readonly simulateError?: "method-unsupported" | "remote-error";
  readonly malformedSimulation?: boolean;
  readonly senderCode?: `0x${string}`;
  readonly senderCodeOnOpen?: number;
  readonly senderCodeOnRead?: number;
  readonly fallbackTokenEmpty?: boolean;
  readonly receiptHash?: string;
}

class FakeRpc implements RpcPort {
  opens = 0;
  requests = 0;
  cancellations = 0;
  senderCodeReads = 0;
  lateResolve: (() => void) | undefined;

  constructor(
    private readonly chain: EvmChainConfig,
    private readonly behavior: RpcBehavior = {},
  ) {}

  getChainId(): string {
    return this.chain.id;
  }

  getConfigFingerprint(): string {
    const fingerprint = computeRpcConfigFingerprint({
      chainId: this.chain.id,
      endpoints: this.chain.rpcEndpoints,
    });
    return this.behavior.driftConfig ? `0x${"f".repeat(64)}` : fingerprint;
  }

  async probe() {
    return [];
  }

  getHealth() {
    return [];
  }

  getActiveEndpointId(): string | null {
    return "fake";
  }

  cancelPending(): void {
    this.cancellations += 1;
  }

  async openReadSession(): Promise<RpcReadSession> {
    this.opens += 1;
    const open = this.opens;
    return Object.freeze({
      request: async (method: string, params: unknown = []) => {
        this.requests += 1;
        if (this.behavior.hangFirstRequest && this.requests === 1) {
          await new Promise<void>((resolve) => {
            this.lateResolve = resolve;
          });
        }
        return this.respond(method, params as readonly unknown[], open);
      },
      close() {},
    });
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    return this.respond(method, (params ?? []) as readonly unknown[], 0);
  }

  private respond(
    method: string,
    params: readonly unknown[],
    open: number,
  ): unknown {
    const anchorHash =
      this.behavior.driftAnchorOnOpen === open
        ? (`0x${"9".repeat(64)}` as const)
        : ANCHOR_HASH;
    switch (method) {
      case "eth_chainId":
        return "0x1";
      case "eth_getBlockByNumber":
        return {
          number: "0x20",
          hash: anchorHash,
          gasLimit: "0x1c9c380",
          baseFeePerGas: "0x3b9aca00",
        };
      case "eth_getTransactionReceipt":
        return params[0] === this.behavior.receiptHash
          ? {
              transactionHash: params[0],
              status: "0x1",
              blockNumber: "0x20",
              blockHash: ANCHOR_HASH,
            }
          : null;
      case "eth_getBalance":
        return `0x${(this.behavior.nativeBalance ?? 10n ** 18n).toString(16)}`;
      case "eth_getTransactionCount":
        return "0x2";
      case "eth_getCode":
        if (params[0] === TOKEN) return "0x01";
        if (params[0] === SIGNER.address) {
          this.senderCodeReads += 1;
          return this.behavior.senderCodeOnOpen === open ||
            this.behavior.senderCodeOnRead === this.senderCodeReads
            ? "0xef0100"
            : (this.behavior.senderCode ?? "0x");
        }
        return "0x";
      case "eth_call": {
        const call = params[0] as { readonly data?: string };
        if (call.data === "0x313ce567") return word(18n);
        if (call.data?.startsWith("0x70a08231")) return word(1_000n);
        if (call.data?.startsWith("0xa9059cbb"))
          return this.behavior.fallbackTokenEmpty ? "0x" : word(1n);
        if (call.data === "0x") return "0x";
        throw new Error("unexpected eth_call data");
      }
      case "eth_feeHistory":
        return feeHistory();
      case "eth_estimateGas": {
        const transaction = params[0] as { readonly input?: string };
        return transaction.input === "0x" ? "0x5208" : "0xc350";
      }
      case "eth_simulateV1": {
        if (this.behavior.simulateError)
          throw new RpcAdapterError(this.behavior.simulateError);
        if (this.behavior.malformedSimulation) return [];
        const request = params[0] as {
          readonly blockStateCalls: readonly [
            { readonly calls: readonly unknown[] },
          ];
        };
        return [
          {
            number: "0x21",
            hash: SIMULATION_HASH,
            parentHash: anchorHash,
            calls: request.blockStateCalls[0].calls.map((call) => ({
              status: this.behavior.simulationStatus ?? "0x1",
              gasUsed: "0x5208",
              returnData:
                (call as { readonly input?: string }).input === "0x"
                  ? "0x"
                  : word(1n),
            })),
          },
        ];
      }
      default:
        throw new Error(`unexpected method ${method}`);
    }
  }
}

function native(counters: {
  reviews: number;
  cancellations: number;
  sources?: string[];
  continuationClears?: string[];
}): SweepRuntimeNativeReviewPort {
  return Object.freeze({
    async getSweepCapability() {
      return Object.freeze({
        qualificationBuild: true as const,
        canReviewSweep: true as const,
      });
    },
    cancelSweepReview() {
      counters.cancellations += 1;
    },
    clearSweepContinuation(continuationSessionId: string) {
      counters.continuationClears?.push(continuationSessionId);
    },
    async reviewAndSign(
      request: Parameters<SweepRuntimeNativeReviewPort["reviewAndSign"]>[0],
    ) {
      counters.reviews += 1;
      counters.sources?.push(request.preflight.simulation.source);
      const transaction = Transaction.from(request.review.unsignedTransaction);
      transaction.signature = SIGNER.signingKey.sign(transaction.unsignedHash);
      return Object.freeze({
        outcome: "signed" as const,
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
        broadcastable: false as const,
      });
    },
  });
}

function authority(): NativeAuthorityCoordinator {
  return Object.freeze({
    async reconcileCurrent() {
      return Object.freeze({
        recoverableVaultIds: [],
        pendingBackupVaultIds: [],
      });
    },
  }) as unknown as NativeAuthorityCoordinator;
}

function submission(
  chain: EvmChainConfig,
  submitted: { count: number },
): ExactRawTransactionSubmissionPort {
  const fingerprint = computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
  return Object.freeze({
    getChainId: () => chain.id,
    getConfigFingerprint: () => fingerprint,
    cancelPending() {},
    async submitExact(input: ExactRawTransactionSubmissionInput) {
      submitted.count += 1;
      assert.equal(
        Transaction.from(input.rawTransaction).hash,
        input.expectedHash,
      );
      return Object.freeze({
        transactionHash: input.expectedHash as `0x${string}`,
      });
    },
  });
}

function selection(account: string, tokens: readonly string[] = [TOKEN]) {
  return {
    account,
    chainId: "eip155:1",
    recipient: RECIPIENT,
    tokens,
    includeNative: true,
  } as const;
}

test("quotes a bounded same-anchor token-first/native-last Sweep and submits only one call", async () => {
  const { sqlite, database, account, chain } = await fixture();
  const rpc = new FakeRpc(chain);
  const counters = {
    reviews: 0,
    cancellations: 0,
    continuationClears: [] as string[],
  };
  const submitted = { count: 0 };
  const runtime = createAdmittedSweepRuntime({
    database,
    nativeAuthority: authority(),
    nativeReview: native(counters),
    nowMs: () => 1_000,
    randomBytes: async () => new Uint8Array(16).fill(5),
    createRpc: () => rpc,
    createSubmission: () => submission(chain, submitted),
  });
  const quote = await runtime.quote(selection(account.address));
  assert.deepEqual(quote.tokenDecimals, [18]);
  assert.deepEqual(
    quote.evidence.calls.map((call) => call.kind),
    ["erc20-transfer", "native-transfer"],
  );
  const result = await runtime.executeCall(quote, SWEEP_ID, 0);
  assert.equal(result.outcome, "submitted");
  assert.equal(result.automaticallyContinue, false);
  assert.equal(result.sweep?.calls.length, 1);
  assert.equal(counters.reviews, 1);
  assert.equal(submitted.count, 1);
  runtime.cancel();
  assert.deepEqual(counters.continuationClears, [SESSION_ID]);
  sqlite.close();
});

test("rejects more than four selected calls and insufficient maximum funding", async () => {
  const { sqlite, database, account, chain } = await fixture();
  const counters = { reviews: 0, cancellations: 0 };
  const runtime = (rpc: FakeRpc) =>
    createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: native(counters),
      nowMs: () => 1_000,
      createRpc: () => rpc,
    });
  await assert.rejects(
    runtime(new FakeRpc(chain)).quote(
      selection(account.address, [
        TOKEN,
        "0x00000000000000000000000000000000000000A2",
        "0x00000000000000000000000000000000000000A3",
        "0x00000000000000000000000000000000000000A4",
      ]),
    ),
    (error: unknown) =>
      error instanceof Error && /invalid-selection/u.test(error.message),
  );
  await assert.rejects(
    runtime(new FakeRpc(chain, { nativeBalance: 1n })).quote(
      selection(account.address),
    ),
    (error: unknown) =>
      error instanceof SweepRuntimeError && error.code === "unaffordable",
  );
  assert.equal(counters.reviews, 0);
  sqlite.close();
});

test("fails closed on simulation, config, and final same-anchor drift before native review", async () => {
  for (const mode of ["simulation", "config", "anchor", "sender"] as const) {
    const { sqlite, database, account, chain } = await fixture();
    const counters = { reviews: 0, cancellations: 0 };
    const good = new FakeRpc(chain);
    let creates = 0;
    const runtime = createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: native(counters),
      nowMs: () => 1_000,
      randomBytes: async () => new Uint8Array(16).fill(6),
      createRpc: () => {
        creates += 1;
        if (creates === 1) return good;
        return mode === "simulation"
          ? new FakeRpc(chain, { simulationStatus: "0x0" })
          : mode === "config"
            ? new FakeRpc(chain, { driftConfig: true })
            : mode === "anchor"
              ? new FakeRpc(chain, { driftAnchorOnOpen: 3 })
              : new FakeRpc(chain, { senderCodeOnRead: 3 });
      },
      createSubmission: () => submission(chain, { count: 0 }),
    });
    const quote = await runtime.quote(selection(account.address));
    const result = await runtime.executeCall(quote, SWEEP_ID, 0);
    assert.ok(result.outcome === "changed" || result.outcome === "unavailable");
    assert.equal(counters.reviews, 0);
    runtime.cancel();
    sqlite.close();
  }
});

test("a timed-out quote cancels RPC and fences its late completion", async () => {
  const { sqlite, database, account, chain } = await fixture();
  const rpc = new FakeRpc(chain, { hangFirstRequest: true });
  const runtime = createAdmittedSweepRuntime({
    database,
    nativeAuthority: authority(),
    nativeReview: native({ reviews: 0, cancellations: 0 }),
    nowMs: () => 1_000,
    createRpc: () => rpc,
  });
  await assert.rejects(
    runtime.quote(selection(account.address), { timeoutMs: 5 }),
    (error: unknown) =>
      error instanceof SweepRuntimeError && error.code === "cancelled",
  );
  assert.ok(rpc.cancellations > 0);
  rpc.lateResolve?.();
  await new Promise((resolve) => setImmediate(resolve));
  runtime.cancel();
  sqlite.close();
});

test("the quote deadline fences a late native capability result before RPC access", async () => {
  const { sqlite, database, account } = await fixture();
  const counters = { reviews: 0, cancellations: 0 };
  const admittedNative = native(counters);
  let releaseCapability: (() => void) | undefined;
  let rpcCreations = 0;
  const runtime = createAdmittedSweepRuntime({
    database,
    nativeAuthority: authority(),
    nativeReview: Object.freeze({
      ...admittedNative,
      async getSweepCapability() {
        await new Promise<void>((resolve) => {
          releaseCapability = resolve;
        });
        return Object.freeze({
          qualificationBuild: true as const,
          canReviewSweep: true as const,
        });
      },
    }),
    nowMs: () => 1_000,
    createRpc: () => {
      rpcCreations += 1;
      throw new Error("RPC must remain behind the capability deadline");
    },
  });
  await assert.rejects(
    runtime.quote(selection(account.address), { timeoutMs: 5 }),
    (error: unknown) =>
      error instanceof SweepRuntimeError && error.code === "cancelled",
  );
  assert.equal(rpcCreations, 0);
  releaseCapability?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rpcCreations, 0);
  runtime.cancel();
  sqlite.close();
});

test("falls back to same-anchor eth_call only for exact method unsupported", async () => {
  const { sqlite, database, account, chain } = await fixture();
  const counters = { reviews: 0, cancellations: 0, sources: [] as string[] };
  const submitted = { count: 0 };
  const rpc = new FakeRpc(chain, { simulateError: "method-unsupported" });
  const runtime = createAdmittedSweepRuntime({
    database,
    nativeAuthority: authority(),
    nativeReview: native(counters),
    nowMs: () => 1_000,
    randomBytes: async () => new Uint8Array(16).fill(7),
    createRpc: () => rpc,
    createSubmission: () => submission(chain, submitted),
  });
  const quote = await runtime.quote(selection(account.address));
  const result = await runtime.executeCall(quote, SWEEP_ID, 0);
  assert.equal(result.outcome, "submitted");
  assert.deepEqual(counters.sources, ["eth-call-fallback"]);
  assert.equal(submitted.count, 1);
  runtime.cancel();
  sqlite.close();
});

test("never downgrades generic RPC errors or malformed simulation evidence to eth_call", async () => {
  for (const behavior of [
    { simulateError: "remote-error" as const },
    { malformedSimulation: true },
    {
      simulateError: "method-unsupported" as const,
      fallbackTokenEmpty: true,
    },
  ]) {
    const { sqlite, database, account, chain } = await fixture();
    const rpc = new FakeRpc(chain, behavior);
    const runtime = createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: native({ reviews: 0, cancellations: 0 }),
      nowMs: () => 1_000,
      createRpc: () => rpc,
    });
    await assert.rejects(
      runtime.quote(selection(account.address)),
      (error: unknown) =>
        error instanceof SweepRuntimeError &&
        error.code === "configured-rpc-invalid",
    );
    runtime.cancel();
    sqlite.close();
  }
});

test("rejects delegated sender code and L1-fee chains before review or RPC", async () => {
  {
    const { sqlite, database, account, chain } = await fixture();
    const runtime = createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: native({ reviews: 0, cancellations: 0 }),
      nowMs: () => 1_000,
      createRpc: () => new FakeRpc(chain, { senderCode: "0xef0100" }),
    });
    await assert.rejects(
      runtime.quote(selection(account.address)),
      (error: unknown) =>
        error instanceof SweepRuntimeError && error.code === "changed",
    );
    runtime.cancel();
    sqlite.close();
  }
  {
    const { sqlite, database, account } = await fixture();
    sqlite.exec(
      `UPDATE chains SET enabled = 1 WHERE id = 'eip155:8453';
       UPDATE wallet_settings SET selected_chain_id = 'eip155:8453'
        WHERE singleton = 1;`,
    );
    let rpcCreations = 0;
    const runtime = createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: native({ reviews: 0, cancellations: 0 }),
      nowMs: () => 1_000,
      createRpc: () => {
        rpcCreations += 1;
        throw new Error("Base RPC must not open without L1 fee authority");
      },
    });
    await assert.rejects(
      runtime.quote({
        ...selection(account.address),
        chainId: "eip155:8453",
      }),
      (error: unknown) =>
        error instanceof SweepRuntimeError && error.code === "unavailable",
    );
    assert.equal(rpcCreations, 0);
    runtime.cancel();
    sqlite.close();
  }
});

test("only the Sweep screen composes the qualification runtime", () => {
  const root = new URL("../..", import.meta.url).pathname;
  const scopes = ["app", "src"];
  const runtime = new URL("./sweepRuntime.native.ts", import.meta.url).pathname;
  const consumers = scopes
    .flatMap((scope) =>
      readdirSync(join(root, scope), { recursive: true, withFileTypes: true }),
    )
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !/\.test\.tsx?$/u.test(file))
    .filter((file) => file !== runtime)
    .filter((file) =>
      readFileSync(file, "utf8").includes("createAdmittedSweepRuntime"),
    );
  assert.deepEqual(
    consumers.map((file) => file.replace(root, "")),
    ["src/components/send/SweepFlow.tsx"],
  );
});

test("the qualification flow recovers a partial Sweep after restart and waits for a fresh explicit review", async () => {
  const directory = mkdtempSync(join(tmpdir(), "wren-sweep-restart-"));
  const file = join(directory, "public.sqlite");
  let sqlite = new DatabaseSync(file);
  try {
    const { database, account, chain } = await fixture(sqlite);
    const counters = { reviews: 0, cancellations: 0 };
    const submitted = { count: 0 };
    let receiptHash: string | undefined;
    let nowMs = 1_000;
    let nextId = 5;
    const dependencies = {
      database,
      nativeAuthority: authority(),
      nativeReview: native(counters),
      nowMs: () => nowMs,
      randomBytes: async () => new Uint8Array(16).fill(nextId++),
      createRpc: () => new FakeRpc(chain, receiptHash ? { receiptHash } : {}),
      createSubmission: () => submission(chain, submitted),
    };
    const runtime = createAdmittedSweepRuntime(dependencies);
    const quote = await runtime.quote(selection(account.address));
    const first = await runtime.executeCall(quote, SWEEP_ID, 0);
    assert.equal(first.outcome, "submitted");
    assert.equal(first.sweep?.calls.length, 1);
    receiptHash = first.sweep?.calls[0]?.transactionHash ?? undefined;
    assert.ok(receiptHash);
    assert.equal(
      await readLatestSweepOperation(
        database,
        account.address,
        "eip155:11155111",
      ),
      null,
    );
    assert.equal(
      await readLatestSweepOperation(database, RECIPIENT, chain.id),
      null,
    );

    runtime.cancel();
    nowMs = quote.evidence.expiresAtMs + 1;
    sqlite.close();
    sqlite = new DatabaseSync(file);
    const restoredDatabase = sqliteAdapter(sqlite);
    await initializePublicDatabase(restoredDatabase, () => nowMs);
    const restarted = createAdmittedSweepRuntime({
      ...dependencies,
      database: restoredDatabase,
    });
    const { operation: recovered } = await restarted.checkReceipt(
      SWEEP_ID,
      new AbortController().signal,
    );
    assert.ok(recovered);
    assert.equal(recovered.recovery.confirmedCount, 1);
    assert.equal(recovered.recovery.automaticallyContinue, false);
    assert.equal(recovered.recovery.nextIndex, 1);
    assert.equal(recovered.calls.length, 1);
    assert.equal(restarted.canContinue(recovered), false);
    assert.equal(counters.reviews, 1);
    assert.equal(submitted.count, 1);

    const remaining = sweepRemainingSelection(recovered);
    assert.deepEqual(remaining, {
      account: account.address,
      chainId: chain.id,
      recipient: RECIPIENT,
      tokens: [],
      includeNative: true,
    });
    assert.ok(remaining);
    const fresh = await restarted.quote(remaining);
    assert.equal(fresh.evidence.calls.length, 1);
    assert.equal(fresh.evidence.calls[0]?.to, RECIPIENT);
    assert.ok(fresh.evidence.observedAtMs > quote.evidence.expiresAtMs);
    assert.equal(counters.reviews, 1);
    assert.equal(submitted.count, 1);

    // Simulate a crash after the exact signed bytes persist, before the
    // outbox can commit its submission attempt.
    sqlite.exec(`CREATE TEMP TRIGGER stop_before_submission
      BEFORE UPDATE OF state ON transaction_operations
      WHEN NEW.state = 'submitting'
      BEGIN SELECT RAISE(ABORT, 'submission interrupted'); END;`);
    const resumedSweepId = `sweep:${"8".repeat(32)}` as const;
    await restarted.executeCall(fresh, resumedSweepId, 0);
    sqlite.exec("DROP TRIGGER stop_before_submission");
    assert.equal(counters.reviews, 2);
    assert.equal(submitted.count, 1);

    const afterSigningRestart = createAdmittedSweepRuntime({
      ...dependencies,
      database: restoredDatabase,
    });
    const signal = new AbortController().signal;
    const { operation: waiting } = await afterSigningRestart.checkReceipt(
      resumedSweepId,
      signal,
    );
    assert.ok(waiting);
    assert.equal(waiting.recovery.status, "await-explicit-exact-submission");
    assert.equal(submitted.count, 1);
    const next = await afterSigningRestart.submitSignedCall(waiting, signal);
    assert.equal(next.outcome, "submitted");
    await assert.rejects(
      afterSigningRestart.discardSignedCall(waiting, signal),
      { code: "changed" },
    );
    assert.equal(counters.reviews, 2);
    assert.equal(submitted.count, 2);
    assert.equal(
      (
        await readLatestSweepOperation(
          restoredDatabase,
          account.address,
          chain.id,
        )
      )?.sweepId,
      next.sweep?.sweepId,
    );
  } finally {
    if (sqlite.isOpen) sqlite.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a never-submitted Sweep call can be discarded after an RPC edit and freshly quoted", async () => {
  const { sqlite, database, account, chain } = await fixture();
  try {
    const counters = { reviews: 0, cancellations: 0 };
    const submitted = { count: 0 };
    const runtime = createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: native(counters),
      nowMs: () => 1_000,
      randomBytes: async () => new Uint8Array(16).fill(5),
      createRpc: (selected) => new FakeRpc(selected),
      createSubmission: (selected) => submission(selected, submitted),
    });
    const quote = await runtime.quote(selection(account.address));
    sqlite.exec(`CREATE TEMP TRIGGER stop_before_submission
      BEFORE UPDATE OF state ON transaction_operations
      WHEN NEW.state = 'submitting'
      BEGIN SELECT RAISE(ABORT, 'submission interrupted'); END;`);
    await runtime.executeCall(quote, SWEEP_ID, 0);
    sqlite.exec("DROP TRIGGER stop_before_submission");
    const waiting = await readLatestSweepOperation(
      database,
      account.address,
      chain.id,
    );
    assert.equal(waiting?.recovery.status, "await-explicit-exact-submission");
    if (waiting?.recovery.status !== "await-explicit-exact-submission")
      assert.fail();
    const { operationId } = waiting.recovery;
    const signal = new AbortController().signal;
    const updateRpc =
      "UPDATE rpc_endpoints SET url = $url WHERE chain_id = $chain AND position = 0";
    await database.runAsync(updateRpc, {
      $url: "https://rpc.example.com",
      $chain: chain.id,
    });
    await assert.rejects(runtime.submitSignedCall(waiting, signal), {
      code: "authority-changed",
    });

    await runtime.discardSignedCall(waiting, signal);
    const stopped = await readLatestSweepOperation(
      database,
      account.address,
      chain.id,
    );
    assert.equal(stopped?.recovery.status, "stopped-requires-fresh-review");
    assert.ok(stopped);
    assert.equal(runtime.canContinue(stopped), false);
    const remaining = sweepRemainingSelection(stopped);
    assert.ok(remaining);
    const fresh = await runtime.quote(remaining);
    assert.notEqual(fresh.configFingerprint, quote.configFingerprint);
    assert.equal(fresh.evidence.recipient, quote.evidence.recipient);

    await database.runAsync(updateRpc, {
      $url: chain.rpcEndpoints[0]!.url,
      $chain: chain.id,
    });
    await assert.rejects(runtime.submitSignedCall(waiting, signal), {
      code: "changed",
    });
    const outbox = await readTransactionOperation(database, operationId);
    assert.equal(outbox?.state, "interrupted");
    assert.equal(outbox.rawTransaction, null);
    assert.equal(outbox.hash, null);
    assert.equal(counters.reviews, 1);
    assert.equal(submitted.count, 0);
  } finally {
    sqlite.close();
  }
});

test("the qualification flow fences cancelled and unqualified review requests", async () => {
  const { sqlite, database, account, chain } = await fixture();
  try {
    const counters = { reviews: 0, cancellations: 0 };
    const submitted = { count: 0 };
    const fixtureNative = native(counters);
    let admitted = true;
    let openReview: (() => void) | undefined;
    const opened = new Promise<void>((resolve) => {
      openReview = resolve;
    });
    let finishReview: (() => void) | undefined;
    let executionAdapters = 0;
    const runtime = createAdmittedSweepRuntime({
      database,
      nativeAuthority: authority(),
      nativeReview: {
        ...fixtureNative,
        async getSweepCapability() {
          if (!admitted) throw new Error("disabled");
          return fixtureNative.getSweepCapability();
        },
        async reviewAndSign(request) {
          openReview?.();
          await new Promise<void>((resolve) => {
            finishReview = resolve;
          });
          return fixtureNative.reviewAndSign(request);
        },
      },
      nowMs: () => 1_000,
      randomBytes: async () => new Uint8Array(16).fill(5),
      createRpc: () => new FakeRpc(chain),
      createSubmission: () => {
        executionAdapters += 1;
        return submission(chain, submitted);
      },
    });
    const quote = await runtime.quote(selection(account.address));
    admitted = false;
    await assert.rejects(
      runtime.executeCall(quote, SWEEP_ID, 0),
      (error) =>
        error instanceof SweepRuntimeError && error.code === "unavailable",
    );
    assert.equal(executionAdapters, 0);

    admitted = true;
    const controller = new AbortController();
    const action = runtime.executeCall(quote, SWEEP_ID, 0, {
      signal: controller.signal,
    });
    await opened;
    controller.abort();
    await action;
    finishReview?.();
    assert.equal(submitted.count, 0);
    assert.ok(counters.cancellations > 0);
    const operation = await readLatestSweepOperation(
      database,
      account.address,
      chain.id,
    );
    assert.equal(operation?.calls[0]?.state, "interrupted");
    assert.equal(operation?.calls.length, 1);
    assert.equal(operation?.recovery.confirmedCount, 0);
  } finally {
    sqlite.close();
  }
});
