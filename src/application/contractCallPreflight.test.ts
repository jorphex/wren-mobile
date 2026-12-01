import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { Interface, keccak256, Transaction } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
} from "../adapters/rpc/router";
import { encodeContractCallRequestForNative } from "../adapters/nativeVault/transactionBridge";
import {
  readEvmChainRegistry,
  saveEvmChainConfig,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { clearPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { createSecretAccount } from "../domain/account";
import { createEvmChain } from "../domain/chain";
import {
  decodeNativeSigningProfile,
  publishNativeSigningProfiles,
} from "../domain/chainSigningProfiles";
import { createContractCallSigningRequest } from "../domain/contractCallExecution";
import { BASE_GAS_PRICE_ORACLE } from "../domain/contractCallPreflight";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  buildContractCallPreflight,
  buildErc20TransferContractCallPreflight,
  buildFixedEarnContractCallPreflight,
  ContractCallPreflightAuthorityError,
} from "./contractCallPreflight";

const SIGNER_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const TARGET_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ANCHOR_HASH = `0x${"a".repeat(64)}`;
const SIMULATION_HASH = `0x${"b".repeat(64)}`;
const RPC_ENDPOINT = Object.freeze({
  id: "rpc-1",
  url: "https://ethereum-rpc.publicnode.com",
  enabled: true,
});

function sqliteAdapter(database: DatabaseSync) {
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
  return adapter;
}

type RpcCall = Readonly<{ method: string; params: unknown }>;
type RequestHook = (call: RpcCall, index: number) => Promise<void> | void;

class FakeReadSession implements RpcReadSession {
  readonly endpointId = "fake";
  readonly calls: RpcCall[] = [];
  closed = false;

  constructor(
    private readonly replies: readonly unknown[],
    private readonly onRequest?: RequestHook,
  ) {}

  async request(method: string, params?: unknown): Promise<unknown> {
    const call = Object.freeze({ method, params });
    const index = this.calls.push(call) - 1;
    await this.onRequest?.(call, index);
    const reply = this.replies[index];
    if (reply instanceof Error) throw reply;
    return reply;
  }

  close(): void {
    this.closed = true;
  }
}

class FakeRpc implements RpcPort {
  openCalls = 0;
  cancelCalls = 0;
  ordinaryCalls = 0;
  allowedMethods: readonly string[] | undefined;
  openOverride?: () => Promise<RpcReadSession>;
  requestSimulationPreview?: NonNullable<RpcPort["requestSimulationPreview"]>;

  constructor(
    readonly session: FakeReadSession,
    private chainId = "eip155:1",
    private fingerprint = computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [RPC_ENDPOINT],
    }),
  ) {}

  getChainId(): string {
    return this.chainId;
  }
  getConfigFingerprint(): string {
    return this.fingerprint;
  }
  setConfigFingerprint(fingerprint: string): void {
    this.fingerprint = fingerprint;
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
  cancelPending(): void {
    this.cancelCalls += 1;
  }
  async openReadSession(
    allowedMethods: readonly string[],
  ): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = [...allowedMethods];
    return this.openOverride ? this.openOverride() : this.session;
  }
  async request(): Promise<unknown> {
    this.ordinaryCalls += 1;
    throw new Error("ordinary RPC is forbidden");
  }
}

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database as never);
  const signer = createSecretAccount({
    type: "seed",
    address: SIGNER_ADDRESS,
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/0'/0/0",
  });
  await admitSecretAccount(database as never, signer);
  await clearPendingAccountActivation(database as never, signer.id);
  return { sqlite, database, signer };
}

function authority(address = SIGNER_ADDRESS) {
  return {
    requestIdentity: "topic:42",
    approvedChainId: "eip155:1",
    approvedAccount: address,
    expiresAt: 61,
  };
}

function params(overrides: Record<string, unknown> = {}) {
  return [
    {
      version: "2.0.0",
      chainId: "0x1",
      atomicRequired: false,
      calls: [{ to: TARGET_ADDRESS, value: "0x1", data: "0x1234" }],
      ...overrides,
    },
  ];
}

function feeHistory() {
  return {
    oldestBlock: "0xd",
    baseFeePerGas: Array.from({ length: 21 }, () => "0x3b9aca00"),
    gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
    reward: Array.from({ length: 20 }, () => ["0x3b9aca0", "0x77359400"]),
  };
}

function block(hash = ANCHOR_HASH) {
  return {
    number: "0x20",
    hash,
    gasLimit: "0x1c9c380",
    baseFeePerGas: "0x3b9aca00",
  };
}

function successfulReplies(
  returnData = "0x1234",
  logs: readonly unknown[] = [],
): readonly unknown[] {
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
            returnData,
            logs,
          },
        ],
      },
    ],
    block(),
    "0x1",
  ];
}

function word(value: bigint): `0x${string}` {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function baseReplies(
  oracleResult: unknown = word(0x123n),
  oracleAnchor: unknown = block(),
): readonly unknown[] {
  const replies = [...successfulReplies()];
  replies.splice(11, 0, oracleResult, word(0x10n), oracleAnchor);
  replies[replies.length - 1] = "0x2105";
  return replies;
}

async function selectBase(sqlite: DatabaseSync, database: SQLiteDatabase) {
  sqlite.exec(
    "UPDATE chains SET enabled = 1 WHERE id = 'eip155:8453'; UPDATE wallet_settings SET selected_chain_id = 'eip155:8453' WHERE singleton = 1;",
  );
  return (await readEvmChainRegistry(database)).selected;
}

test("binds custom-chain preflight and native review to the installed profile revision", async () => {
  const { sqlite, database } = await fixture();
  const chain = createEvmChain({
    id: "eip155:90000001",
    name: "Test Network",
    nativeCurrency: { name: "Test Ether", symbol: "TETH", decimals: 18 },
    rpcEndpoints: [RPC_ENDPOINT],
    source: "custom",
    enabled: true,
    testnet: true,
  });
  const installRevision = (revision: number) => {
    publishNativeSigningProfiles([
      decodeNativeSigningProfile({
        id: chain.id,
        name: chain.name,
        symbol: chain.nativeCurrency.symbol,
        testnet: chain.testnet,
        feeModel: "eip1559",
        referenceBlock: "0x0",
        referenceHash: ANCHOR_HASH,
        operations: ["contract-call"],
        signingProfileHash: `0x${String(revision).repeat(64)}`,
        revision,
      }),
    ]);
  };
  try {
    await saveEvmChainConfig(database as never, chain);
    await setSelectedEvmChain(database as never, chain.id);
    const hexId = `0x${(90_000_001).toString(16)}`;
    const replies = [...successfulReplies().slice(0, -1), hexId];
    const call = {
      to: TARGET_ADDRESS,
      value: "0x1",
      data: `0x${"ab".repeat(2_048)}`,
    };
    const run = (session: FakeReadSession) =>
      buildContractCallPreflight(
        database as never,
        new FakeRpc(
          session,
          chain.id,
          computeRpcConfigFingerprint({
            chainId: chain.id,
            endpoints: chain.rpcEndpoints,
          }),
        ),
        {
          ...authority(),
          approvedChainId: chain.id,
          requestIdentity: `wc:${"a".repeat(32)}:41`,
        },
        call,
        { nowMs: () => 1_000 },
      );
    await assert.rejects(run(new FakeReadSession(replies)), {
      code: "unsupported-fee-semantics",
    });
    installRevision(1);
    const preflight = await run(new FakeReadSession(replies));
    const operation = `txop:${"a".repeat(32)}`;
    const created = createContractCallSigningRequest(
      preflight,
      operation,
      1_000,
    );
    assert.equal(created.chain.signingProfileHash, `0x${"1".repeat(64)}`);
    assert.equal(created.transaction.chainId, "90000001");
    assert.equal(created.transaction.data, call.data);
    await assert.rejects(
      run(
        new FakeReadSession(replies, (call) => {
          if (call.method === "eth_estimateGas") installRevision(2);
        }),
      ),
      { code: "network-changed" },
    );
    assert.throws(() =>
      createContractCallSigningRequest(preflight, operation, 1_000),
    );
  } finally {
    publishNativeSigningProfiles([]);
    sqlite.close();
  }
});

function assertCode(error: unknown, code: string): boolean {
  assert.ok(error instanceof ContractCallPreflightAuthorityError);
  assert.equal(error.code, code);
  assert.equal(error.message.includes("https://"), false);
  assert.equal(error.message.includes("remote"), false);
  return true;
}

describe("contract call preflight application composition", () => {
  test("checks the exact standalone WalletConnect call at the same anchor when simulation is unavailable", async (t) => {
    const { sqlite, database } = await fixture();
    t.after(() => sqlite.close());
    const replies = [...successfulReplies()];
    replies.splice(11, 1, new RpcAdapterError("method-unsupported"), "0x1234");
    const session = new FakeReadSession(replies);
    const rpc = new FakeRpc(session);
    const preflight = await buildContractCallPreflight(
      database as never,
      rpc,
      { ...authority(), requestIdentity: `wc:${"a".repeat(32)}:42` },
      { to: TARGET_ADDRESS, value: "0x1", data: "0x1234" },
      {
        nowMs: () => 1_000,
        onBalancePreview: () => assert.fail("No asset preview was observed"),
      },
    );
    const simulation = session.calls[11]?.params as [
      { blockStateCalls: [{ calls: [object] }] },
      string,
    ];
    assert.deepEqual(session.calls[12], {
      method: "eth_call",
      params: [
        simulation[0].blockStateCalls[0].calls[0],
        { blockHash: ANCHOR_HASH, requireCanonical: true },
      ],
    });
    assert.equal(rpc.openCalls, 1);
    assert.deepEqual(
      createContractCallSigningRequest(
        preflight,
        `txop:${"a".repeat(32)}`,
        1_000,
      ).reviewEvidence.simulation,
      { method: "eth_call", returnDataHash: keccak256("0x1234") },
    );
  });

  test("rejects failed, malformed, reorged, and non-standalone fallback requests", async (t) => {
    const { sqlite, database } = await fixture();
    t.after(() => sqlite.close());
    const walletConnect = {
      ...authority(),
      requestIdentity: `wc:${"a".repeat(32)}:42`,
    };
    const direct = { to: TARGET_ADDRESS, value: "0x1", data: "0x1234" };
    for (const [context, input, simulation, returned, finalAnchor, called] of [
      [
        walletConnect,
        direct,
        new RpcAdapterError("remote-error"),
        "0x",
        block(),
        false,
      ],
      [
        walletConnect,
        direct,
        new RpcAdapterError("timeout"),
        "0x",
        block(),
        false,
      ],
      [walletConnect, direct, { malformed: true }, "0x", block(), false],
      [
        walletConnect,
        direct,
        new RpcAdapterError("method-unsupported"),
        "0x1",
        block(),
        true,
      ],
      [
        walletConnect,
        direct,
        new RpcAdapterError("method-unsupported"),
        "0x",
        block(SIMULATION_HASH),
        true,
      ],
      [
        authority(),
        params(),
        new RpcAdapterError("method-unsupported"),
        "0x",
        block(),
        false,
      ],
    ] as const) {
      const replies = [...successfulReplies()];
      replies.splice(11, 2, simulation, returned, finalAnchor);
      const session = new FakeReadSession(replies);
      await assert.rejects(() =>
        buildContractCallPreflight(
          database as never,
          new FakeRpc(session),
          context,
          input,
          { nowMs: () => 1_000 },
        ),
      );
      assert.equal(
        session.calls.some(({ method }) => method === "eth_call"),
        called,
      );
    }
  });
  test("prepares creation without a destination and binds exact initcode to review", async () => {
    const { sqlite, database } = await fixture();
    try {
      const replies = [...successfulReplies(`0x${"00".repeat(24_576)}`)];
      replies.splice(4, 1); // Creation has no deployed target code to fetch.
      const session = new FakeReadSession(replies);
      const scope = {
        ...authority(),
        requestIdentity: `wc:${"a".repeat(32)}:43`,
      };
      const call = { to: null, value: "0x0", data: "0x60006000f3" };
      const preflight = await buildContractCallPreflight(
        database as never,
        new FakeRpc(session),
        scope,
        call,
        { nowMs: () => 1_000 },
      );
      const review = createContractCallSigningRequest(
        preflight,
        `txop:${"a".repeat(32)}`,
        1_000,
      );
      assert.equal(review.transaction.to, null);
      assert.equal(review.reviewEvidence.code.target, "0x");
      const wire = encodeContractCallRequestForNative(review);
      assert.equal(wire.intent.call.to, "");
      assert.equal(wire.transaction.to, "");
      assert.equal(
        wire.transaction.unsignedSerialized,
        review.transaction.unsignedSerialized,
      );
      const transaction = Transaction.from(
        review.transaction.unsignedSerialized,
      );
      assert.equal(transaction.to, null);
      assert.equal(transaction.data, call.data);
      assert.equal(
        session.calls.filter(({ method }) => method === "eth_getCode").length,
        1,
      );
      const estimate = session.calls.find(
        ({ method }) => method === "eth_estimateGas",
      );
      assert.equal(
        Object.hasOwn((estimate?.params as object[])[0]!, "to"),
        false,
      );
      const simulation = session.calls.find(
        ({ method }) => method === "eth_simulateV1",
      );
      const simulatedCall = (
        simulation?.params as { blockStateCalls: { calls: object[] }[] }[]
      )[0]!.blockStateCalls[0]!.calls[0]!;
      assert.equal(Object.hasOwn(simulatedCall, "to"), false);
      assert.equal((simulatedCall as { input: string }).input, call.data);
    } finally {
      sqlite.close();
    }
  });

  test("prepares standalone calldata at the envelope limit without widening batches", async () => {
    const { sqlite, database } = await fixture();
    try {
      const rpc = new FakeRpc(new FakeReadSession(successfulReplies()));
      const standalone = {
        ...authority(),
        requestIdentity: `wc:${"a".repeat(32)}:42`,
      };
      const call = {
        to: TARGET_ADDRESS,
        value: "0x1",
        data: `0x${"11".repeat(49_152)}`,
      };
      const preflight = await buildContractCallPreflight(
        database as never,
        rpc,
        standalone,
        call,
        { nowMs: () => 1_000 },
      );
      assert.equal(preflight.unsignedTransaction.data, call.data);
      assert.equal(
        Transaction.from(preflight.unsignedTransaction.serialized).data,
        call.data,
      );
      await assert.rejects(
        buildContractCallPreflight(
          database as never,
          rpc,
          standalone,
          params({ calls: [call] }),
          { nowMs: () => 1_000 },
        ),
        (error: unknown) =>
          error instanceof ContractCallPreflightAuthorityError &&
          error.code === "invalid-request",
      );
      assert.equal(rpc.openCalls, 1);
    } finally {
      sqlite.close();
    }
  });

  test("projects one native balance change even when the pinned simulation emits both formats", async () => {
    const { sqlite, database } = await fixture();
    const standalone = {
      ...authority(),
      requestIdentity: `wc:${"a".repeat(32)}:42`,
    };
    const call = { to: TARGET_ADDRESS, value: "0x1", data: "0x1234" };
    const signer = word(BigInt(SIGNER_ADDRESS));
    const other = word(7n);
    const token = TARGET_ADDRESS.toLowerCase();
    const native = `0x${"e".repeat(40)}`;
    const protocolNative = `0x${"f".repeat(39)}e`;
    const transfer =
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const event = (
      from: string,
      to: string,
      amount: bigint,
      address = token,
    ) => ({
      address,
      topics: [transfer, from, to],
      data: word(amount),
    });
    const sent = event(signer, other, 5n);
    const logs = [
      sent,
      event(other, signer, 2n),
      event(signer, signer, 99n),
      { ...sent, topics: [...sent.topics, word(1n)] },
      { ...sent, data: "0x1" },
      { ...sent, removed: true },
    ];
    try {
      for (const [
        intent,
        paramsCandidate,
        emitters,
        nativeIn,
        expectedDelta,
      ] of [
        [standalone, call, [native, protocolNative], 4n, "3"],
        [authority(), params(), [protocolNative], 1n, "0"],
        [standalone, call, [native], 2n, "1"],
        [standalone, call, [], 0n, undefined],
      ] as const) {
        let loadPreview: (() => Promise<unknown>) | undefined;
        const simulationLogs = [
          ...logs,
          ...emitters.flatMap((emitter) => [
            event(signer, other, 1n, emitter),
            event(other, signer, nativeIn, emitter),
          ]),
        ];
        const session = new FakeReadSession(
          successfulReplies("0x1234", simulationLogs),
        );
        const reviewed = await buildContractCallPreflight(
          database as never,
          new FakeRpc(session),
          intent,
          paramsCandidate,
          {
            nowMs: () => 1_000,
            onBalancePreview: (load) => {
              loadPreview = load;
            },
          },
        );
        const proofOnlySession = new FakeReadSession(successfulReplies());
        const proofOnly = await buildContractCallPreflight(
          database as never,
          new FakeRpc(proofOnlySession),
          intent,
          paramsCandidate,
          { nowMs: () => 1_000 },
        );
        assert.deepEqual(await loadPreview?.(), {
          tokens: [{ token, delta: "-3" }],
          ...(expectedDelta !== undefined && { nativeDelta: expectedDelta }),
        });
        assert.deepEqual(session.calls, proofOnlySession.calls);
        assert.deepEqual(reviewed, proofOnly);
        assert.equal(session.calls.length, 14);
      }
    } finally {
      sqlite.close();
    }
  });

  test("loads a matching native trace after closing the plain proof session", async () => {
    const { sqlite, database } = await fixture();
    const transfer =
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const topics = [transfer, word(7n), word(BigInt(SIGNER_ADDRESS))];
    const tokens = Array.from(
      { length: 9 },
      (_, index) => `0x${(index + 1).toString(16).padStart(40, "0")}`,
    );
    const logs = tokens.map((address) => ({
      address,
      topics: [transfer, topics[2], topics[1]],
      data: word(2n),
    }));
    try {
      for (const scenario of [
        "matching",
        "wrong-anchor",
        "unavailable",
        "expires-soon",
      ] as const) {
        let now = 1_000;
        let loadPreview: (() => Promise<unknown>) | undefined;
        let traceReads = 0;
        const session = new FakeReadSession(successfulReplies("0x1234", logs));
        const rpc = new FakeRpc(session);
        rpc.requestSimulationPreview = async (endpoint, params, timeout) => {
          assert.equal(session.closed, true);
          assert.equal(endpoint, session.endpointId);
          assert.equal(timeout, 750);
          const proofCall = session.calls.find(
            ({ method }) => method === "eth_simulateV1",
          );
          assert.ok(proofCall && Array.isArray(proofCall.params));
          assert.deepEqual(params, [
            { ...proofCall.params[0], traceTransfers: true },
            proofCall.params[1],
          ]);
          traceReads += 1;
          if (scenario === "unavailable") return undefined;
          return [
            {
              number: "0x21",
              hash: `0x${"c".repeat(64)}`,
              parentHash:
                scenario === "wrong-anchor"
                  ? `0x${"d".repeat(64)}`
                  : ANCHOR_HASH,
              calls: [
                {
                  status: "0x1",
                  gasUsed: "0xc350",
                  returnData: "0x1234",
                  logs: [
                    { address: `0x${"e".repeat(40)}`, topics, data: word(9n) },
                  ],
                },
              ],
            },
          ];
        };
        const proof = await buildContractCallPreflight(
          database as never,
          rpc,
          authority(),
          params(),
          {
            nowMs: () => now,
            onBalancePreview: (load) => {
              loadPreview = load;
            },
          },
        );
        assert.equal(traceReads, 0);
        if (scenario === "expires-soon") now = proof.evidence.expiresAtMs - 100;
        assert.deepEqual(await loadPreview?.(), {
          tokens: tokens.slice(0, 8).map((token) => ({ token, delta: "-2" })),
          omittedTokenChanges: 1,
          ...(scenario === "matching" && { nativeDelta: "9" }),
        });
        assert.equal(traceReads, scenario === "expires-soon" ? 0 : 1);
      }
    } finally {
      sqlite.close();
    }
  });

  test("uses the exact 14-call pinned sequence with real calldata and value", async () => {
    const { sqlite, database } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    const rpc = new FakeRpc(session);
    const preflight = await buildContractCallPreflight(
      database as never,
      rpc,
      authority(),
      params(),
      { nowMs: () => 1_000 },
    );

    assert.equal(preflight.confirmable, false);
    assert.deepEqual(preflight.intent, {
      identity: "topic:42",
      fingerprint: preflight.intent.fingerprint,
      expiresAtMs: 61_000,
      account: SIGNER_ADDRESS,
      chainId: "eip155:1",
      call: { to: TARGET_ADDRESS, value: 1n, data: "0x1234" },
    });
    assert.equal(preflight.evidence.code.target.code, "0x6000");
    assert.equal(rpc.openCalls, 1);
    assert.equal(rpc.ordinaryCalls, 0);
    assert.equal(rpc.cancelCalls, 0);
    assert.equal(session.closed, true);
    assert.deepEqual(rpc.allowedMethods, [
      "eth_getBlockByNumber",
      "eth_getBalance",
      "eth_getTransactionCount",
      "eth_getCode",
      "eth_feeHistory",
      "eth_estimateGas",
      "eth_simulateV1",
      "eth_chainId",
    ]);
    assert.deepEqual(
      session.calls.map((call) => call.method),
      [
        "eth_getBlockByNumber",
        "eth_getBalance",
        "eth_getTransactionCount",
        "eth_getCode",
        "eth_getCode",
        "eth_getBalance",
        "eth_getTransactionCount",
        "eth_getBlockByNumber",
        "eth_feeHistory",
        "eth_estimateGas",
        "eth_getBlockByNumber",
        "eth_simulateV1",
        "eth_getBlockByNumber",
        "eth_chainId",
      ],
    );
    assert.deepEqual(session.calls[0]?.params, ["latest", false]);
    const anchoredSelector = {
      blockHash: ANCHOR_HASH,
      requireCanonical: true,
    };
    assert.deepEqual(session.calls[1]?.params, [
      SIGNER_ADDRESS,
      anchoredSelector,
    ]);
    assert.deepEqual(session.calls[2]?.params, [
      SIGNER_ADDRESS,
      anchoredSelector,
    ]);
    assert.deepEqual(session.calls[3]?.params, [
      SIGNER_ADDRESS,
      anchoredSelector,
    ]);
    assert.deepEqual(session.calls[4]?.params, [
      TARGET_ADDRESS,
      anchoredSelector,
    ]);
    assert.deepEqual(session.calls[5]?.params, [SIGNER_ADDRESS, "pending"]);
    assert.deepEqual(session.calls[6]?.params, [SIGNER_ADDRESS, "pending"]);
    assert.deepEqual(session.calls[7]?.params, ["0x20", false]);
    assert.deepEqual(session.calls[8]?.params, ["0x14", "0x20", [10, 60]]);
    const estimate = session.calls[9]?.params as readonly unknown[];
    assert.equal(estimate[1], "0x20");
    assert.deepEqual(estimate[0], {
      from: SIGNER_ADDRESS,
      to: TARGET_ADDRESS,
      value: "0x1",
      nonce: "0x2",
      input: "0x1234",
      type: "0x2",
      maxFeePerGas: "0x4f299448",
      maxPriorityFeePerGas: "0x3b9aca0",
      accessList: [],
    });
    const simulation = session.calls[11]?.params as readonly unknown[];
    const simulationEnvelope = simulation[0] as {
      validation: boolean;
      blockStateCalls: readonly [{ calls: readonly [Record<string, unknown>] }];
    };
    assert.equal(simulationEnvelope.validation, true);
    assert.deepEqual(simulationEnvelope.blockStateCalls[0].calls[0], {
      type: "0x2",
      nonce: "0x2",
      from: SIGNER_ADDRESS,
      to: TARGET_ADDRESS,
      gas: "0x124f8",
      value: "0x1",
      input: "0x1234",
      maxFeePerGas: "0x4f299448",
      maxPriorityFeePerGas: "0x3b9aca0",
      accessList: [],
    });
    assert.equal(simulation[1], ANCHOR_HASH);
    assert.deepEqual(session.calls[10]?.params, ["0x20", false]);
    assert.deepEqual(session.calls[12]?.params, ["0x20", false]);
    assert.deepEqual(session.calls[13]?.params, []);
    sqlite.close();
  });

  test("binds Base L1 fee funding to one configured-RPC anchor and exact type-2 bytes", async () => {
    const { sqlite, database } = await fixture();
    const base = await selectBase(sqlite, database as never);
    const session = new FakeReadSession(baseReplies());
    const rpc = new FakeRpc(
      session,
      base.id,
      computeRpcConfigFingerprint({
        chainId: base.id,
        endpoints: base.rpcEndpoints,
      }),
    );
    const preflight = await buildFixedEarnContractCallPreflight(
      database as never,
      rpc,
      {
        ...authority(),
        requestIdentity: `earn:earnwf:${"1".repeat(32)}:0`,
        approvedChainId: "eip155:8453",
      },
      params({ chainId: "0x2105" }),
      { nowMs: () => 1_000 },
    );

    assert.equal(preflight.chain.id, "eip155:8453");
    assert.deepEqual(preflight.evidence.additionalFee, {
      kind: "op-stack-l1-fee",
      l1Fee: 0x123n,
      operatorFee: 0x10n,
      oracle: BASE_GAS_PRICE_ORACLE,
      unsignedTransaction: preflight.unsignedTransaction.serialized,
    });
    assert.equal(
      preflight.maximumCost,
      preflight.call.value + preflight.maximumFee + 0x133n,
    );
    assert.deepEqual(rpc.allowedMethods, [
      "eth_getBlockByNumber",
      "eth_getBalance",
      "eth_getTransactionCount",
      "eth_getCode",
      "eth_feeHistory",
      "eth_estimateGas",
      "eth_simulateV1",
      "eth_chainId",
      "eth_call",
    ]);
    const l1Call = session.calls[11];
    assert.equal(l1Call?.method, "eth_call");
    const l1Params = l1Call?.params as readonly [
      Readonly<{ to: string; data: string }>,
      Readonly<{ blockHash: string; requireCanonical: boolean }>,
    ];
    assert.equal(l1Params[0].to, BASE_GAS_PRICE_ORACLE);
    assert.deepEqual(l1Params[1], {
      blockHash: ANCHOR_HASH,
      requireCanonical: true,
    });
    const oracle = new Interface([
      "function getL1Fee(bytes transaction) view returns (uint256)",
    ]);
    assert.equal(
      oracle.decodeFunctionData("getL1Fee", l1Params[0].data)[0],
      preflight.unsignedTransaction.serialized,
    );
    const operatorCall = session.calls[12];
    assert.equal(operatorCall?.method, "eth_call");
    const operatorParams = operatorCall?.params as typeof l1Params;
    assert.equal(operatorParams[0].to, l1Params[0].to);
    assert.deepEqual(operatorParams[1], l1Params[1]);
    assert.equal(
      new Interface([
        "function getOperatorFee(uint256 gas) view returns (uint256)",
      ]).decodeFunctionData("getOperatorFee", operatorParams[0].data)[0],
      preflight.unsignedTransaction.gasLimit,
    );
    assert.equal(session.calls[13]?.method, "eth_getBlockByNumber");
    sqlite.close();
  });

  test("binds the effective WalletConnect gas limit to Base fees, simulation, and review", async () => {
    const { sqlite, database } = await fixture();
    try {
      const base = await selectBase(sqlite, database as never);
      const oracle = new Interface([
        "function getL1Fee(bytes transaction) view returns (uint256)",
      ]);
      for (const [requestedGasLimit, effectiveGasLimit] of [
        [55_000n, 55_000n],
        [75_001n, 75_000n],
        [49_999n, 75_000n],
      ] as const) {
        const session = new FakeReadSession(baseReplies());
        const rpc = new FakeRpc(
          session,
          base.id,
          computeRpcConfigFingerprint({
            chainId: base.id,
            endpoints: base.rpcEndpoints,
          }),
        );
        const preflight = await buildContractCallPreflight(
          database as never,
          rpc,
          {
            ...authority(),
            requestIdentity: `wc:${"a".repeat(32)}:42`,
            approvedChainId: base.id,
          },
          params({ chainId: "0x2105" }),
          { nowMs: () => 1_000, requestedGasLimit },
        );
        const feeCall = session.calls.find(
          (call) => call.method === "eth_call",
        );
        const [query] = feeCall?.params as [{ data: string }];
        const [unsigned] = oracle.decodeFunctionData("getL1Fee", query.data);
        const simulation = session.calls.find(
          (call) => call.method === "eth_simulateV1",
        );
        const [payload] = simulation?.params as [
          { blockStateCalls: [{ calls: [{ gas: string }] }] },
        ];
        const review = createContractCallSigningRequest(
          preflight,
          `txop:${"a".repeat(32)}`,
          1_000,
        );
        assert.equal(preflight.gas.estimated, 50_000n);
        assert.equal(
          payload.blockStateCalls[0].calls[0].gas,
          `0x${effectiveGasLimit.toString(16)}`,
        );
        assert.equal(
          review.reviewEvidence.requestedGasLimit,
          requestedGasLimit.toString(),
        );
        assert.equal(review.transaction.gasLimit, effectiveGasLimit.toString());
        assert.equal(review.transaction.unsignedSerialized, unsigned);
        assert.equal(Transaction.from(unsigned).gasLimit, effectiveGasLimit);
        assert.equal(
          preflight.maximumFee,
          effectiveGasLimit * preflight.fee.maxFeePerGas,
        );
      }
    } finally {
      sqlite.close();
    }
  });

  test("identifies a nonce mismatch before simulation and accepts a fresh consistent read", async () => {
    const { sqlite, database } = await fixture();
    try {
      const replies = [...successfulReplies()];
      replies[6] = "0x3";
      const pending = new FakeReadSession(replies);
      const prepare = (session: FakeReadSession) =>
        buildContractCallPreflight(
          database as never,
          new FakeRpc(session),
          authority(),
          params(),
          { nowMs: () => 1_000 },
        );
      await assert.rejects(prepare(pending), {
        code: "pending-nonce-mismatch",
      });
      assert.equal(
        pending.calls.some(({ method }) => method === "eth_simulateV1"),
        false,
      );

      replies[2] = "0x3";
      const ready = await prepare(new FakeReadSession(replies));
      assert.equal(ready.evidence.nonces.anchored, 3n);
      assert.equal(ready.evidence.nonces.pending, 3n);
    } finally {
      sqlite.close();
    }
  });

  test("admits only canonical ERC-20 transfers through the Base transfer rail", async () => {
    const { sqlite, database } = await fixture();
    const base = await selectBase(sqlite, database as never);
    const fingerprint = computeRpcConfigFingerprint({
      chainId: base.id,
      endpoints: base.rpcEndpoints,
    });
    const calldata = `0xa9059cbb${"0".repeat(24)}${TARGET_ADDRESS.slice(2).toLowerCase()}${"0".repeat(63)}1`;
    const session = new FakeReadSession(baseReplies());
    const preflight = await buildErc20TransferContractCallPreflight(
      database as never,
      new FakeRpc(session, base.id, fingerprint),
      {
        ...authority(),
        requestIdentity: "erc20-transfer",
        approvedChainId: base.id,
      },
      params({
        chainId: "0x2105",
        calls: [{ to: TARGET_ADDRESS, value: "0x0", data: calldata }],
      }),
      { nowMs: () => 1_000 },
    );

    assert.equal(preflight.chain.id, base.id);
    assert.equal(preflight.call.data, calldata);
    assert.equal(preflight.call.value, 0n);
    assert.equal(preflight.evidence.additionalFee?.l1Fee, 0x123n);
    assert.equal(session.closed, true);

    for (const [identity, data, value] of [
      ["topic:42", calldata, "0x0"],
      ["erc20-transfer", "0x1234", "0x0"],
      ["erc20-transfer", calldata, "0x1"],
    ] as const) {
      const rejectedSession = new FakeReadSession(baseReplies());
      await assert.rejects(() =>
        buildErc20TransferContractCallPreflight(
          database as never,
          new FakeRpc(rejectedSession, base.id, fingerprint),
          {
            ...authority(),
            requestIdentity: identity,
            approvedChainId: base.id,
          },
          params({
            chainId: "0x2105",
            calls: [{ to: TARGET_ADDRESS, value, data }],
          }),
          { nowMs: () => 1_000 },
        ),
      );
      assert.equal(rejectedSession.calls.length, 0);
    }
    sqlite.close();
  });

  test("admits generic Base only with exact non-drifting L1 fee evidence", async () => {
    for (const [oracleResult, oracleAnchor, code] of [
      ["0x1", block(), "rpc-failed"],
      [word(1n), block(`0x${"c".repeat(64)}`), "anchor-changed"],
    ] as const) {
      const { sqlite, database } = await fixture();
      const base = await selectBase(sqlite, database as never);
      const rpc = new FakeRpc(
        new FakeReadSession(baseReplies(oracleResult, oracleAnchor)),
        base.id,
        computeRpcConfigFingerprint({
          chainId: base.id,
          endpoints: base.rpcEndpoints,
        }),
      );
      await assert.rejects(
        buildFixedEarnContractCallPreflight(
          database as never,
          rpc,
          {
            ...authority(),
            requestIdentity: `earn:earnwf:${"1".repeat(32)}:0`,
            approvedChainId: "eip155:8453",
          },
          params({ chainId: "0x2105" }),
          { nowMs: () => 1_000 },
        ),
        (error) => assertCode(error, code),
      );
      sqlite.close();
    }

    const { sqlite, database } = await fixture();
    const base = await selectBase(sqlite, database as never);
    const session = new FakeReadSession(baseReplies());
    const preflight = await buildContractCallPreflight(
      database as never,
      new FakeRpc(
        session,
        base.id,
        computeRpcConfigFingerprint({
          chainId: base.id,
          endpoints: base.rpcEndpoints,
        }),
      ),
      {
        ...authority(),
        requestIdentity: "topic:42",
        approvedChainId: "eip155:8453",
      },
      params({ chainId: "0x2105" }),
      { nowMs: () => 1_000 },
    );
    assert.equal(preflight.chain.id, "eip155:8453");
    assert.equal(preflight.evidence.additionalFee?.l1Fee, 0x123n);
    assert.equal(session.calls[11]?.method, "eth_call");
    sqlite.close();

    const drifted = await fixture();
    const driftBase = await selectBase(
      drifted.sqlite,
      drifted.database as never,
    );
    let driftRpc: FakeRpc | undefined;
    const driftSession = new FakeReadSession(baseReplies(), (_call, index) => {
      if (index === 11) driftRpc?.setConfigFingerprint(ANCHOR_HASH);
    });
    driftRpc = new FakeRpc(
      driftSession,
      driftBase.id,
      computeRpcConfigFingerprint({
        chainId: driftBase.id,
        endpoints: driftBase.rpcEndpoints,
      }),
    );
    await assert.rejects(
      buildFixedEarnContractCallPreflight(
        drifted.database as never,
        driftRpc,
        {
          ...authority(),
          requestIdentity: `earn:earnwf:${"1".repeat(32)}:0`,
          approvedChainId: "eip155:8453",
        },
        params({ chainId: "0x2105" }),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "network-changed"),
    );
    drifted.sqlite.close();
  });

  test("rejects capabilities, multiple calls, and non-admitted signers before RPC", async () => {
    const { sqlite, database } = await fixture();
    for (const request of [
      params({ capabilities: { paymaster: { optional: true } } }),
      params({
        calls: [{ to: TARGET_ADDRESS }, { to: TARGET_ADDRESS }],
      }),
    ]) {
      const rpc = new FakeRpc(new FakeReadSession(successfulReplies()));
      await assert.rejects(
        buildContractCallPreflight(
          database as never,
          rpc,
          authority(),
          request,
          { nowMs: () => 1_000 },
        ),
        (error) => assertCode(error, "invalid-request"),
      );
      assert.equal(rpc.openCalls, 0);
    }
    const rpc = new FakeRpc(new FakeReadSession(successfulReplies()));
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        rpc,
        authority("0x000000000000000000000000000000000000bEEF"),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "signer-unavailable"),
    );
    assert.equal(rpc.openCalls, 0);
    sqlite.close();
  });

  test("fails closed on wrong configuration, empty target code, and an anchor race", async () => {
    const { sqlite, database } = await fixture();
    const wrongRpc = new FakeRpc(
      new FakeReadSession(successfulReplies()),
      "eip155:1",
      `0x${"f".repeat(64)}`,
    );
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        wrongRpc,
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "network-changed"),
    );
    assert.equal(wrongRpc.openCalls, 0);

    const noCodeReplies = [...successfulReplies()];
    noCodeReplies[4] = "0x";
    const noCodeSession = new FakeReadSession(noCodeReplies);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(noCodeSession),
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "target-not-contract"),
    );
    assert.equal(noCodeSession.closed, true);

    const raceReplies = [...successfulReplies()];
    raceReplies[12] = block(`0x${"c".repeat(64)}`);
    const raceSession = new FakeReadSession(raceReplies);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(raceSession),
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "anchor-changed"),
    );
    assert.equal(raceSession.closed, true);
    sqlite.close();
  });

  test("rechecks signer authority after estimation and before preparation", async () => {
    const { sqlite, database } = await fixture();
    const replacement = createSecretAccount({
      type: "private-key",
      address: "0x000000000000000000000000000000000000bEEF",
      vaultId: "3".repeat(32),
      derivationPath: null,
    });
    await admitSecretAccount(database as never, replacement);
    const session = new FakeReadSession(
      successfulReplies(),
      async (_call, index) => {
        if (index === 9) {
          await database.runAsync(
            `UPDATE account_settings
             SET selected_account_id = $id
             WHERE singleton = 1`,
            { $id: replacement.id },
          );
        }
      },
    );
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(session),
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "signer-unavailable"),
    );
    assert.equal(session.calls.length, 11);
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("rejects hostile options without invoking getters", async () => {
    const { sqlite, database } = await fixture();
    let reads = 0;
    const options = Object.defineProperty({}, "nowMs", {
      enumerable: true,
      get() {
        reads += 1;
        return () => 1_000;
      },
    });
    const rpc = new FakeRpc(new FakeReadSession(successfulReplies()));
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        rpc,
        authority(),
        params(),
        options,
      ),
      (error) => assertCode(error, "invalid-request"),
    );
    assert.equal(reads, 0);
    assert.equal(rpc.openCalls, 0);
    sqlite.close();
  });

  test("cancellation closes only the owned session and rejects late work", async () => {
    const { sqlite, database } = await fixture();
    const controller = new AbortController();
    const session = new FakeReadSession(successfulReplies(), (_call, index) => {
      if (index === 0) controller.abort();
    });
    const rpc = new FakeRpc(session);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        rpc,
        authority(),
        params(),
        { signal: controller.signal, nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "cancelled"),
    );
    assert.equal(session.closed, true);
    assert.equal(rpc.cancelCalls, 0);
    assert.equal(session.calls.length, 1);
    sqlite.close();
  });

  test("cancellation during session acquisition uses router cancellation", async () => {
    const { sqlite, database } = await fixture();
    const controller = new AbortController();
    const session = new FakeReadSession(successfulReplies());
    const rpc = new FakeRpc(session);
    rpc.openOverride = () =>
      new Promise<RpcReadSession>((resolve) => {
        controller.abort();
        resolve(session);
      });
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        rpc,
        authority(),
        params(),
        { signal: controller.signal, nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "cancelled"),
    );
    assert.equal(rpc.cancelCalls, 1);
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("stops before acquisition when a provenance getter triggers abort", async () => {
    const { sqlite, database } = await fixture();
    const controller = new AbortController();
    const session = new FakeReadSession(successfulReplies());
    const rpc = new FakeRpc(session);
    const expectedFingerprint = rpc.getConfigFingerprint();
    rpc.getConfigFingerprint = () => {
      controller.abort();
      return expectedFingerprint;
    };
    rpc.openOverride = () => new Promise<RpcReadSession>(() => undefined);

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(new Error("session acquisition stuck")),
        100,
      );
    });
    try {
      await assert.rejects(
        Promise.race([
          buildContractCallPreflight(
            database as never,
            rpc,
            authority(),
            params(),
            { signal: controller.signal, nowMs: () => 1_000 },
          ),
          stuck,
        ]),
        (error) => assertCode(error, "cancelled"),
      );
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    assert.equal(rpc.openCalls, 0);
    assert.equal(rpc.cancelCalls, 0);
    assert.equal(session.closed, false);
    sqlite.close();
  });

  test("uses stable expiry and rejects regressing clocks", async () => {
    const { sqlite, database } = await fixture();
    for (const [times, code] of [
      [[1_000, 61_000], "expired"],
      [[1_000, 999], "invalid-clock"],
    ] as const) {
      const remaining = [...times];
      const session = new FakeReadSession(successfulReplies());
      await assert.rejects(
        buildContractCallPreflight(
          database as never,
          new FakeRpc(session),
          authority(),
          params(),
          { nowMs: () => remaining.shift() ?? times.at(-1)! },
        ),
        (error) => assertCode(error, code),
      );
      assert.equal(session.calls.length, 11);
      assert.equal(session.closed, true);
    }
    const rpc = new FakeRpc(new FakeReadSession(successfulReplies()));
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        rpc,
        authority(),
        params(),
        { nowMs: () => 61_000 },
      ),
      (error) => assertCode(error, "expired"),
    );
    assert.equal(rpc.openCalls, 0);
    sqlite.close();
  });

  test("uses captured abort intrinsics across clock and shadowed signal members", async () => {
    const { sqlite, database } = await fixture();
    const clockController = new AbortController();
    const clockRpc = new FakeRpc(new FakeReadSession(successfulReplies()));
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        clockRpc,
        authority(),
        params(),
        {
          signal: clockController.signal,
          nowMs: () => {
            clockController.abort();
            return 1_000;
          },
        },
      ),
      (error) => assertCode(error, "cancelled"),
    );
    assert.equal(clockRpc.openCalls, 0);

    const hostileController = new AbortController();
    let abortedReads = 0;
    Object.defineProperty(hostileController.signal, "aborted", {
      get() {
        abortedReads += 1;
        throw new Error("aborted details");
      },
    });
    Object.defineProperty(hostileController.signal, "addEventListener", {
      value() {
        throw new Error("listener details");
      },
    });
    Object.defineProperty(hostileController.signal, "removeEventListener", {
      value() {
        throw new Error("removal details");
      },
    });
    const hostileSession = new FakeReadSession(successfulReplies());
    const hostileResult = await buildContractCallPreflight(
      database as never,
      new FakeRpc(hostileSession),
      authority(),
      params(),
      { signal: hostileController.signal, nowMs: () => 1_000 },
    );
    assert.equal(hostileResult.confirmable, false);
    assert.equal(hostileSession.closed, true);
    assert.equal(abortedReads, 0);

    const changingController = new AbortController();
    let changingReads = 0;
    Object.defineProperty(changingController.signal, "aborted", {
      get() {
        changingReads += 1;
        return changingReads % 2 === 0;
      },
    });
    const changingSession = new FakeReadSession(successfulReplies());
    const changingResult = await buildContractCallPreflight(
      database as never,
      new FakeRpc(changingSession),
      authority(),
      params(),
      { signal: changingController.signal, nowMs: () => 1_000 },
    );
    assert.equal(changingResult.confirmable, false);
    assert.equal(changingSession.closed, true);
    assert.equal(changingReads, 0);

    const shadowedController = new AbortController();
    Object.defineProperty(shadowedController.signal, "aborted", {
      value: false,
    });
    Object.defineProperty(shadowedController.signal, "addEventListener", {
      value() {
        // A caller-controlled no-op must not mask the real abort listener.
      },
    });
    const shadowedSession = new FakeReadSession(
      successfulReplies(),
      (_call, index) => {
        if (index === 0) shadowedController.abort();
      },
    );
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(shadowedSession),
        authority(),
        params(),
        { signal: shadowedController.signal, nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "cancelled"),
    );
    assert.equal(shadowedSession.calls.length, 1);
    assert.equal(shadowedSession.closed, true);
    sqlite.close();
  });

  test("fails final chain and configuration changes before releasing evidence", async () => {
    const { sqlite, database } = await fixture();
    const wrongChainReplies = [...successfulReplies()];
    wrongChainReplies[13] = "0x2";
    const wrongChainSession = new FakeReadSession(wrongChainReplies);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(wrongChainSession),
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "network-changed"),
    );
    assert.equal(wrongChainSession.calls.length, 14);
    assert.equal(wrongChainSession.closed, true);

    let changedRpc: FakeRpc;
    const changedSession = new FakeReadSession(
      successfulReplies(),
      (_call, index) => {
        if (index === 13) {
          changedRpc.setConfigFingerprint(`0x${"f".repeat(64)}`);
        }
      },
    );
    changedRpc = new FakeRpc(changedSession);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        changedRpc,
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "network-changed"),
    );
    assert.equal(changedSession.calls.length, 14);
    assert.equal(changedSession.closed, true);

    const clockSession = new FakeReadSession(successfulReplies());
    const clockRpc = new FakeRpc(clockSession);
    let clockReads = 0;
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        clockRpc,
        authority(),
        params(),
        {
          nowMs: () => {
            clockReads += 1;
            if (clockReads === 3) {
              clockRpc.setConfigFingerprint(`0x${"e".repeat(64)}`);
            }
            return 1_000;
          },
        },
      ),
      (error) => assertCode(error, "network-changed"),
    );
    assert.equal(clockReads, 3);
    assert.equal(clockSession.calls.length, 14);
    assert.equal(clockSession.closed, true);
    sqlite.close();
  });

  test("bounds and discards hostile simulation return data and logs", async () => {
    const { sqlite, database } = await fixture();
    const variants = [
      {
        returnData: `0x${"00".repeat(8 * 1_024 + 1)}`,
        logs: [],
      },
      {
        returnData: "0x",
        logs: Array.from({ length: 257 }, () => ({})),
      },
    ];
    for (const variant of variants) {
      const replies = [...successfulReplies()];
      const simulation = (replies[11] as readonly [Record<string, unknown>])[0];
      replies[11] = [
        {
          ...simulation,
          calls: [
            {
              status: "0x1",
              gasUsed: "0xc350",
              ...variant,
            },
          ],
        },
      ];
      const session = new FakeReadSession(replies);
      await assert.rejects(
        buildContractCallPreflight(
          database as never,
          new FakeRpc(session),
          authority(),
          params(),
          { nowMs: () => 1_000 },
        ),
        (error) => assertCode(error, "rpc-failed"),
      );
      assert.equal(session.calls.length, 12);
      assert.equal(session.closed, true);
    }
    sqlite.close();
  });

  test("rejects cancellation after the final RPC result without releasing evidence", async () => {
    const { sqlite, database } = await fixture();
    const controller = new AbortController();
    const session = new FakeReadSession(successfulReplies(), (_call, index) => {
      if (index === 13) controller.abort();
    });
    const rpc = new FakeRpc(session);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        rpc,
        authority(),
        params(),
        { signal: controller.signal, nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "cancelled"),
    );
    assert.equal(session.calls.length, 14);
    assert.equal(session.closed, true);
    assert.equal(rpc.cancelCalls, 0);
    sqlite.close();
  });

  test("bounds hostile RPC data and exposes only a coarse failure", async () => {
    const { sqlite, database } = await fixture();
    const replies = [...successfulReplies()];
    replies[4] = `0x${"00".repeat(24_577)}`;
    const session = new FakeReadSession(replies);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(session),
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "rpc-failed"),
    );
    assert.equal(session.closed, true);

    const spoof = new ContractCallPreflightAuthorityError("network-changed");
    spoof.message = "remote https://secret.invalid";
    const spoofReplies = [...successfulReplies()];
    spoofReplies[1] = spoof;
    const spoofSession = new FakeReadSession(spoofReplies);
    await assert.rejects(
      buildContractCallPreflight(
        database as never,
        new FakeRpc(spoofSession),
        authority(),
        params(),
        { nowMs: () => 1_000 },
      ),
      (error) => assertCode(error, "rpc-failed"),
    );
    assert.equal(spoofSession.closed, true);
    sqlite.close();
  });
});
