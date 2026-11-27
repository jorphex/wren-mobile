import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { Interface } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import {
  insertContact,
  updateContactMetadata,
} from "../adapters/sqlite/contacts";
import { computeRpcConfigFingerprint, RpcRouter } from "../adapters/rpc/router";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import {
  readEvmChainRegistry,
  saveEvmChainConfig,
} from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { clearPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import { createSecretAccount } from "../domain/account";
import { chainSigningProfile } from "../domain/chainSigningProfiles";
import { createContact } from "../domain/contact";
import {
  NATIVE_TRANSFER_PREFLIGHT_VALIDATION,
  NativeTransferPreflightError,
} from "../domain/nativeTransferPreflight";
import { OP_STACK_GAS_PRICE_ORACLE } from "../domain/opStackFee";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import { resolveSendRecipient } from "./sendRecipient";
import { buildNativeMax } from "./nativeMax";
import {
  buildNativeTransferPreflight,
  NativeTransferPreflightAuthorityError,
} from "./nativeTransferPreflight";

const SIGNER_ADDRESS = "0x000000000000000000000000000000000000dEaD";
const RECIPIENT_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ANCHOR_HASH = `0x${"a".repeat(64)}`;
const SIMULATION_HASH = `0x${"b".repeat(64)}`;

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
type RequestHook = (call: RpcCall) => Promise<void> | void;

class FakeReadSession implements RpcReadSession {
  readonly calls: RpcCall[] = [];
  closed = false;

  constructor(
    private readonly replies: readonly unknown[],
    private readonly onRequest?: RequestHook,
  ) {}

  async request(method: string, params?: unknown): Promise<unknown> {
    const call = Object.freeze({ method, params });
    this.calls.push(call);
    await this.onRequest?.(call);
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
  ordinaryCalls = 0;
  allowedMethods: readonly string[] | undefined;

  constructor(
    readonly session: FakeReadSession,
    private readonly chainId = "eip155:1",
    private readonly configFingerprint?: string,
  ) {}

  getChainId(): string {
    return this.chainId;
  }

  getConfigFingerprint(): string {
    return (
      this.configFingerprint ??
      computeRpcConfigFingerprint({
        chainId: this.chainId,
        endpoints: [
          {
            id: "rpc-1",
            url: "https://ethereum-rpc.publicnode.com",
            enabled: true,
          },
        ],
      })
    );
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

  async openReadSession(
    allowedMethods: readonly string[],
  ): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = [...allowedMethods];
    return this.session;
  }

  async request(): Promise<unknown> {
    this.ordinaryCalls += 1;
    throw new Error("ordinary request is forbidden in preflight");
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
  const contact = createContact({
    id: `contact:${"2".repeat(32)}`,
    label: "Recipient",
    address: RECIPIENT_ADDRESS,
    createdAt: 1,
    updatedAt: 1,
  });
  await admitSecretAccount(database as never, signer);
  await clearPendingAccountActivation(database as never, signer.id);
  await insertContact(database as never, contact);
  return { sqlite, database, signer, contact };
}

function feeHistory() {
  return {
    oldestBlock: "0xd",
    baseFeePerGas: Array.from({ length: 21 }, () => "0x3b9aca00"),
    baseFeePerBlobGas: Array.from({ length: 21 }, () => "0x1"),
    gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
    blobGasUsedRatio: Array.from({ length: 20 }, () => 0.25),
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

function successfulSelfTransferReplies(): readonly unknown[] {
  const replies = [...successfulReplies()];
  replies.splice(9, 1);
  return replies;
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

describe("native transfer preflight orchestration", () => {
  test("rejects a composer network mismatch before opening an RPC session", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    try {
      const session = new FakeReadSession([]);
      const rpc = new FakeRpc(session);
      await assert.rejects(
        buildNativeTransferPreflight(database as never, rpc, {
          signerId: signer.id,
          recipient: resolveSendRecipient(
            { kind: "contact", contactId: contact.id },
            [contact],
          ),
          amountDecimal: "1",
          expectedChainId: "eip155:11155111",
        }),
        (error: unknown) =>
          error instanceof NativeTransferPreflightAuthorityError &&
          error.code === "network-changed",
      );
      assert.equal(rpc.openCalls, 0);
      assert.equal(rpc.ordinaryCalls, 0);
      assert.equal(
        (await readEvmChainRegistry(database as never)).selected.id,
        "eip155:1",
      );
    } finally {
      sqlite.close();
    }
  });

  test("rejects malformed optional network constraints without making RPC requests", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    try {
      for (const expectedChainId of [undefined, null, "", "eip155:01", 1]) {
        const rpc = new FakeRpc(new FakeReadSession([]));
        await assert.rejects(
          buildNativeTransferPreflight(database as never, rpc, {
            signerId: signer.id,
            recipient: resolveSendRecipient(
              { kind: "contact", contactId: contact.id },
              [contact],
            ),
            amountDecimal: "1",
            expectedChainId,
          } as never),
          (error: unknown) =>
            error instanceof NativeTransferPreflightAuthorityError &&
            error.code === "invalid-request",
        );
        assert.equal(rpc.openCalls, 0);
      }
    } finally {
      sqlite.close();
    }
  });

  test("binds Base L1 data fee to the exact unsigned transfer and anchored RPC session", async () => {
    const { sqlite, database, signer, contact } = await fixture();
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
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    const preflight = await buildNativeTransferPreflight(
      database as never,
      rpc,
      { signerId: signer.id, recipient, amountDecimal: "1" },
      () => 1_000,
    );

    assert.equal(preflight.chain.id, "eip155:8453");
    assert.deepEqual(preflight.evidence.additionalFee, {
      kind: "op-stack-l1-fee",
      l1Fee: 0x123n,
      operatorFee: 0x10n,
      oracle: OP_STACK_GAS_PRICE_ORACLE,
      unsignedTransaction: preflight.unsignedTransaction.serialized,
    });
    assert.equal(
      preflight.maximumCost,
      preflight.amount.baseUnits + preflight.maximumFee + 0x133n,
    );
    assert.ok(rpc.allowedMethods?.includes("eth_call"));
    const l1Call = session.calls[11];
    assert.equal(l1Call?.method, "eth_call");
    const l1Params = l1Call?.params as readonly [
      Readonly<{ to: string; data: string }>,
      Readonly<{ blockHash: string; requireCanonical: boolean }>,
    ];
    assert.equal(l1Params[0].to, OP_STACK_GAS_PRICE_ORACLE);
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
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("Max retries with an affordable amount when its Base fee estimate rises", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    try {
      const base = await selectBase(sqlite, database as never);
      const recipient = resolveSendRecipient(
        { kind: "contact", contactId: contact.id },
        [contact],
      );
      const sessions: FakeReadSession[] = [];
      const rpc = new FakeRpc(
        new FakeReadSession([]),
        base.id,
        computeRpcConfigFingerprint({
          chainId: base.id,
          endpoints: base.rpcEndpoints,
        }),
      );
      rpc.openReadSession = async () => {
        const session = new FakeReadSession(
          baseReplies(word(sessions.length === 0 ? 0x123n : 0x124n)),
        );
        sessions.push(session);
        return session;
      };
      const quote = await buildNativeMax(
        database as never,
        rpc,
        { signerId: signer.id, recipient },
        () => 1_000,
      );
      assert.equal(sessions.length, 3);
      assert.equal(quote.evidence.additionalFeeEstimate, 0x134n);
      assert.equal(
        quote.amountBaseUnits +
          quote.evidence.executionFeeCap +
          quote.evidence.additionalFeeEstimate!,
        2_000_000_000_000_000_000n,
      );
      assert.ok(sessions.every(({ closed }) => closed));
    } finally {
      sqlite.close();
    }
  });

  test("fails closed on malformed or reorged Base fee evidence", async () => {
    for (const [oracleResult, oracleAnchor] of [
      ["0x1", block()],
      [word(1n), block(`0x${"c".repeat(64)}`)],
    ] as const) {
      const { sqlite, database, signer, contact } = await fixture();
      const base = await selectBase(sqlite, database as never);
      const rpc = new FakeRpc(
        new FakeReadSession(baseReplies(oracleResult, oracleAnchor)),
        base.id,
        computeRpcConfigFingerprint({
          chainId: base.id,
          endpoints: base.rpcEndpoints,
        }),
      );
      const recipient = resolveSendRecipient(
        { kind: "contact", contactId: contact.id },
        [contact],
      );

      await assert.rejects(() =>
        buildNativeTransferPreflight(database as never, rpc, {
          signerId: signer.id,
          recipient,
          amountDecimal: "1",
        }),
      );
      assert.equal(rpc.session.closed, true);
      sqlite.close();
    }
  });

  test("uses one pinned session and the exact bounded read sequence", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    const rpc = new FakeRpc(session);
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    const preflight = await buildNativeTransferPreflight(
      database as never,
      rpc,
      {
        signerId: signer.id,
        recipient,
        amountDecimal: "1",
        expectedChainId: "eip155:1",
      },
      () => 1_000,
    );

    assert.equal(preflight.phase, "priced-preflight-evidence");
    assert.equal(preflight.confirmable, false);
    assert.equal(rpc.openCalls, 1);
    assert.equal(rpc.ordinaryCalls, 0);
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
    assert.equal(session.closed, true);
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
    for (const index of [1, 2, 3, 4]) {
      assert.deepEqual(
        (session.calls[index]?.params as readonly unknown[])[1],
        { blockHash: ANCHOR_HASH, requireCanonical: true },
      );
    }
    assert.deepEqual(session.calls[7]?.params, ["0x20", false]);
    assert.deepEqual(session.calls[8]?.params, ["0x14", "0x20", [10, 60]]);
    const estimateParams = session.calls[9]?.params as readonly unknown[];
    assert.deepEqual(estimateParams[1], "0x20");
    assert.deepEqual(
      (estimateParams[0] as { accessList: readonly unknown[] }).accessList,
      [],
    );
    assert.deepEqual(session.calls[10]?.params, ["0x20", false]);
    assert.deepEqual(session.calls[12]?.params, ["0x20", false]);
    assert.deepEqual(session.calls[13]?.params, []);
    const simulationParams = session.calls[11]?.params as readonly unknown[];
    assert.equal(
      (simulationParams[0] as { validation: boolean }).validation,
      true,
    );
    assert.equal(simulationParams[1], ANCHOR_HASH);
    assert.equal(preflight.evidence.simulation.gasUsed, 21_000n);
    assert.equal(preflight.evidence.evaluatedAtMs, 1_000);
    sqlite.close();
  });

  test("accepts current blob-aware fee history for a self-transfer", async () => {
    const { sqlite, database, signer } = await fixture();
    const session = new FakeReadSession(successfulSelfTransferReplies());
    const recipient = resolveSendRecipient(
      { kind: "address", address: signer.address },
      [],
    );

    const preflight = await buildNativeTransferPreflight(
      database as never,
      new FakeRpc(session),
      { signerId: signer.id, recipient, amountDecimal: "1" },
      () => 1_000,
    );

    assert.deepEqual(preflight.risks, ["self-transfer"]);
    assert.equal(preflight.evidence.simulation.succeeded, true);
    assert.equal(
      session.calls.some((call) => call.method === "eth_estimateGas"),
      false,
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("classifies an unfunded zero-value self-transfer before remote gas estimation", async () => {
    const { sqlite, database, signer } = await fixture();
    const replies = [...successfulSelfTransferReplies()];
    replies[1] = "0x0";
    replies[5] = "0x0";
    const session = new FakeReadSession(replies);
    const recipient = resolveSendRecipient(
      { kind: "address", address: signer.address },
      [],
    );

    await assert.rejects(
      () =>
        buildNativeTransferPreflight(database as never, new FakeRpc(session), {
          signerId: signer.id,
          recipient,
          amountDecimal: "0",
        }),
      (error: unknown) =>
        error instanceof NativeTransferPreflightError &&
        error.code === NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance,
    );
    assert.equal(
      session.calls.some((call) => call.method === "eth_estimateGas"),
      false,
    );
    assert.equal(
      session.calls.some((call) => call.method === "eth_simulateV1"),
      false,
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("builds fee-only evidence for an explicit zero-value transfer", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    const preflight = await buildNativeTransferPreflight(
      database as never,
      new FakeRpc(session),
      { signerId: signer.id, recipient, amountDecimal: "0" },
      () => 1_000,
    );

    assert.equal(preflight.amount.baseUnits, 0n);
    assert.equal(preflight.maximumCost, preflight.maximumFee);
    assert.deepEqual(preflight.risks, [
      "zero-value",
      "local-contact-unverified",
    ]);
    assert.equal(preflight.evidence.simulation.succeeded, true);
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("fails closed and closes the pinned session when final anchor reread reorgs", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const replies = [...successfulReplies()];
    replies[12] = block(`0x${"c".repeat(64)}`);
    const session = new FakeReadSession(replies);
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(() =>
      buildNativeTransferPreflight(database as never, new FakeRpc(session), {
        signerId: signer.id,
        recipient,
        amountDecimal: "1",
      }),
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("rejects a simulated block whose parent is not the anchored block", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const replies = [...successfulReplies()];
    const simulation = replies[11] as {
      readonly [index: number]: {
        readonly number: string;
        readonly hash: string;
        readonly parentHash: string;
        readonly calls: readonly unknown[];
      };
    };
    replies[11] = [
      {
        ...simulation[0],
        parentHash: `0x${"d".repeat(64)}`,
      },
    ];
    const session = new FakeReadSession(replies);
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(() =>
      buildNativeTransferPreflight(database as never, new FakeRpc(session), {
        signerId: signer.id,
        recipient,
        amountDecimal: "1",
      }),
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("does not fallback when fee history returns a remote error", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const replies = [...successfulReplies()];
    replies[8] = new Error("remote-error");
    const session = new FakeReadSession(replies);
    const rpc = new FakeRpc(session);
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(() =>
      buildNativeTransferPreflight(database as never, rpc, {
        signerId: signer.id,
        recipient,
        amountDecimal: "1",
      }),
    );
    assert.equal(session.closed, true);
    assert.equal(rpc.ordinaryCalls, 0);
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
      ],
    );
    sqlite.close();
  });

  test("restarts the whole preflight on a verified standby when the primary lacks simulation", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    try {
      const chain = (await readEvmChainRegistry(database as never)).selected;
      const profile = chainSigningProfile(chain.id);
      assert.ok(profile?.referenceHash);
      const primary = {
        id: "primary",
        url: "https://primary.example/rpc",
        enabled: true,
      };
      const standby = {
        id: "standby",
        url: "https://standby.example/rpc",
        enabled: true,
      };
      const endpoints = [primary, standby];
      await saveEvmChainConfig(database as never, {
        ...chain,
        rpcEndpoints: endpoints,
      });
      const primaryReplies = [...successfulReplies()];
      const standbyReplies = [...successfulReplies()];
      const calls: { url: string; method: string; params: unknown }[] = [];
      const rpc = new RpcRouter({
        chainId: chain.id,
        endpoints,
        transport: {
          async fetch(url, init) {
            const { id, method, params } = JSON.parse(String(init.body));
            calls.push({ url, method, params });
            if (url === primary.url && method === "eth_simulateV1") {
              return new Response(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32601, message: "Method not found" },
                }),
              );
            }
            const localIndex = calls.filter((call) => call.url === url).length;
            const result =
              localIndex === 1
                ? "0x1"
                : localIndex === 2
                  ? {
                      number: profile.referenceBlock,
                      hash: profile.referenceHash,
                    }
                  : (url === primary.url
                      ? primaryReplies
                      : standbyReplies
                    ).shift();
            return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
          },
        },
      });
      const preflight = await buildNativeTransferPreflight(
        database as never,
        rpc,
        {
          signerId: signer.id,
          recipient: resolveSendRecipient(
            { kind: "contact", contactId: contact.id },
            [contact],
          ),
          amountDecimal: "1",
        },
      );
      assert.equal(preflight.evidence.simulation.gasUsed, 21_000n);
      const primarySimulation = calls.findIndex(
        ({ url, method }) => url === primary.url && method === "eth_simulateV1",
      );
      assert.ok(primarySimulation > 0);
      assert.ok(
        calls
          .slice(0, primarySimulation + 1)
          .every(({ url }) => url === primary.url),
      );
      const standbyCalls = calls.slice(primarySimulation + 1);
      assert.ok(standbyCalls.every(({ url }) => url === standby.url));
      assert.deepEqual(
        standbyCalls.slice(0, 3).map(({ method, params }) => [method, params]),
        [
          ["eth_chainId", []],
          ["eth_getBlockByNumber", [profile.referenceBlock, false]],
          ["eth_getBlockByNumber", ["latest", false]],
        ],
      );
      assert.equal(standbyReplies.length, 0);
    } finally {
      sqlite.close();
    }
  });

  test("rejects a pinned endpoint whose chain changes before return", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const replies = [...successfulReplies()];
    replies[13] = "0xaa36a7";
    const session = new FakeReadSession(replies);
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(
      () =>
        buildNativeTransferPreflight(database as never, new FakeRpc(session), {
          signerId: signer.id,
          recipient,
          amountDecimal: "1",
        }),
      (error: unknown) =>
        error instanceof NativeTransferPreflightAuthorityError &&
        error.code === "network-changed",
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("rejects an RPC port built from a different endpoint configuration", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    const wrongFingerprint = computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [
        { id: "other", url: "https://example.com/rpc", enabled: true },
      ],
    });
    const rpc = new FakeRpc(session, "eip155:1", wrongFingerprint);
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(
      () =>
        buildNativeTransferPreflight(database as never, rpc, {
          signerId: signer.id,
          recipient,
          amountDecimal: "1",
        }),
      (error: unknown) =>
        error instanceof NativeTransferPreflightAuthorityError &&
        error.code === "network-changed",
    );
    assert.equal(rpc.openCalls, 0);
    sqlite.close();
  });

  test("rejects evidence that expires before final assembly", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const session = new FakeReadSession(successfulReplies());
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );
    const times = [1_000, 61_000];

    await assert.rejects(() =>
      buildNativeTransferPreflight(
        database as never,
        new FakeRpc(session),
        { signerId: signer.id, recipient, amountDecimal: "1" },
        () => times.shift() ?? 61_000,
      ),
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("rejects a contact revision changed during preflight", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    let changed = false;
    const session = new FakeReadSession(successfulReplies(), async (call) => {
      if (!changed && call.method === "eth_estimateGas") {
        changed = true;
        await updateContactMetadata(database as never, contact.id, {
          label: "Changed",
          expectedUpdatedAt: 1,
          updatedAt: 2,
          checkedOutsideWrenAt: undefined,
        });
      }
    });
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(() =>
      buildNativeTransferPreflight(database as never, new FakeRpc(session), {
        signerId: signer.id,
        recipient,
        amountDecimal: "1",
      }),
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("rejects a selected chain configuration changed during preflight", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    let changed = false;
    const session = new FakeReadSession(successfulReplies(), (call) => {
      if (!changed && call.method === "eth_estimateGas") {
        changed = true;
        sqlite.exec(
          "UPDATE chains SET name = 'Changed network' WHERE id = 'eip155:1'",
        );
      }
    });
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(
      () =>
        buildNativeTransferPreflight(database as never, new FakeRpc(session), {
          signerId: signer.id,
          recipient,
          amountDecimal: "1",
        }),
      (error: unknown) =>
        error instanceof NativeTransferPreflightAuthorityError &&
        error.code === "network-changed",
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });

  test("rejects an admitted signer changed during preflight", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const replacement = createSecretAccount({
      type: "private-key",
      address: "0x000000000000000000000000000000000000bEEF",
      vaultId: "3".repeat(32),
      derivationPath: null,
    });
    await admitSecretAccount(database as never, replacement);
    let changed = false;
    const session = new FakeReadSession(successfulReplies(), async (call) => {
      if (!changed && call.method === "eth_estimateGas") {
        changed = true;
        await database.runAsync(
          `UPDATE account_settings
           SET selected_account_id = $id
           WHERE singleton = 1`,
          { $id: replacement.id },
        );
      }
    });
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(
      () =>
        buildNativeTransferPreflight(database as never, new FakeRpc(session), {
          signerId: signer.id,
          recipient,
          amountDecimal: "1",
        }),
      (error: unknown) =>
        error instanceof NativeTransferPreflightAuthorityError &&
        error.code === "signer-unavailable",
    );
    assert.equal(session.closed, true);
    sqlite.close();
  });
});
