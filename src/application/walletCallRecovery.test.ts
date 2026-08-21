import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { WalletCallReconciliationCandidate } from "../adapters/sqlite/walletCallOperations";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort } from "../ports/rpc";
import {
  recoverWalletCallOperations,
  setWalletCallBundleProcessActive,
  setWalletCallScopeProcessActive,
} from "./walletCallRecovery";

const database = {} as SQLiteDatabase;
const chain = {
  id: "eip155:1",
  enabled: true,
  rpcEndpoints: [{ id: "rpc", url: "https://rpc.example", enabled: true }],
} as unknown as EvmChainConfig;
const hash = (value: string) => `0x${value.repeat(64)}` as `0x${string}`;

function candidate(
  outcomes: readonly ("0x0" | "0x1")[],
  callCount = outcomes.length,
): WalletCallReconciliationCandidate {
  return {
    scope: {
      topic: "a".repeat(64),
      account: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
      chainId: "eip155:1",
      authorityExpiresAt: 100,
    },
    id: "bundle",
    callCount,
    operations: outcomes.map((_, callIndex) => ({
      callIndex,
      operationId: `txop:${String(callIndex + 1).repeat(32)}`,
      hash: hash(String(callIndex + 1)),
      state: "submitted" as const,
    })),
  };
}

const validLogs = [{ address: `0x${"a".repeat(40)}`, data: "0x", topics: [] }];

function router(
  outcomes: ReadonlyMap<string, "0x0" | "0x1" | null>,
  receiptHash = hash("b"),
  anchorHash = receiptHash,
  never = false,
  logs: unknown = validLogs,
) {
  let closed = false;
  const fingerprint = computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  const rpc = {
    getChainId: () => chain.id,
    getConfigFingerprint: () => fingerprint,
    cancelPending: () => undefined,
    openReadSession: async () => ({
      close: () => {
        closed = true;
      },
      request: async (method: string, [value]: unknown[]) => {
        if (never) return new Promise(() => undefined);
        if (method === "eth_getBlockByNumber")
          return { number: value, hash: anchorHash };
        const status = outcomes.get(value as string);
        return status === null || status === undefined
          ? null
          : {
              transactionHash: value,
              blockHash: receiptHash,
              blockNumber: "0x1",
              status,
              gasUsed: "0x5208",
              logs,
            };
      },
    }),
    getHealth: () => [],
    getActiveEndpointId: () => null,
    probe: async () => [],
    request: async () => null,
  } as RpcPort;
  return { rpc, closed: () => closed };
}

async function run(
  item: WalletCallReconciliationCandidate,
  outcomes: ReadonlyMap<string, "0x0" | "0x1" | null>,
  options: {
    readonly anchorHash?: string;
    readonly registry?: () => Promise<
      Readonly<{ chains: readonly EvmChainConfig[] }>
    >;
    readonly timeoutMs?: number;
    readonly never?: boolean;
    readonly logs?: unknown;
    readonly signal?: AbortSignal;
  } = {},
) {
  const fake = router(
    outcomes,
    hash("b"),
    (options.anchorHash ?? hash("b")) as `0x${string}`,
    options.never,
    options.logs,
  );
  const settled: unknown[] = [];
  const result = await recoverWalletCallOperations({
    database,
    nowSeconds: () => 2,
    ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
    ...(options.signal !== undefined && { signal: options.signal }),
    readCandidates: async () => [item],
    readRegistry: options.registry ?? (async () => ({ chains: [chain] })),
    createRouter: () => fake.rpc,
    reconcile: async (_database, input) => {
      settled.push(input);
      return {} as never;
    },
    settleOffchain: async (_database, input) => {
      settled.push(input);
      return { status: 400 } as never;
    },
  });
  return { result, settled, closed: fake.closed() };
}

describe("wallet-call restart recovery", () => {
  test("an exact status lookup never scans another bundle", async () => {
    const expected = candidate(["0x1"]);
    const other = { ...candidate(["0x1"]), id: "other" };
    const result = await recoverWalletCallOperations({
      database,
      nowSeconds: () => 2,
      target: { scope: expected.scope, id: expected.id },
      readCandidates: async () => [other, expected],
      readRegistry: async () => ({ chains: [] }),
      createRouter: () => {
        throw new Error("filtered recovery must not open RPC");
      },
      reconcile: async () => {
        throw new Error("no receipt evidence");
      },
    });
    assert.deepEqual(result, { inspected: 1, reconciled: 0 });
  });

  test("settles confirmed, failed, and partial evidence with only the receipt subset", async () => {
    for (const [outcomes, callCount, status] of [
      [["0x1"] as const, 1, 200],
      [["0x0"] as const, 1, 500],
      [["0x1", "0x0"] as const, 2, 600],
      [["0x1"] as const, 2, 600],
    ] as const) {
      const item = candidate(outcomes, callCount);
      const observed = new Map(
        item.operations.map((operation, index) => [
          operation.hash,
          outcomes[index]!,
        ]),
      );
      const { settled } = await run(item, observed);
      assert.equal((settled[0] as { status: number }).status, status);
      assert.deepEqual(
        Object.keys((settled[0] as { receipts: object[] }).receipts[0]!),
        [
          "logs",
          "status",
          "blockHash",
          "blockNumber",
          "gasUsed",
          "transactionHash",
        ],
      );
    }
  });

  test("settles abandoned review and signed-only crash windows without broadcasting", async () => {
    const abandoned = candidate([], 1);
    const unsignedResult = await run(abandoned, new Map());
    assert.equal((unsignedResult.settled[0] as { status: number }).status, 400);

    const signed = {
      ...candidate(["0x1"]),
      operations: candidate(["0x1"]).operations.map((operation) => ({
        ...operation,
        state: "signed" as const,
      })),
    };
    const signedResult = await run(signed, new Map());
    assert.equal((signedResult.settled[0] as { status: number }).status, 400);
  });

  test("settles a receipt prefix with a never-broadcast signed tail", async () => {
    const base = candidate(["0x1", "0x1"]);
    const item = {
      ...base,
      operations: base.operations.map((operation, index) => ({
        ...operation,
        state: index === 0 ? ("submitted" as const) : ("signed" as const),
      })),
    };
    const first = item.operations[0]!;
    const result = await run(item, new Map([[first.hash, "0x1"]]));
    assert.equal((result.settled[0] as { status: number }).status, 600);
    assert.equal(
      (result.settled[0] as { receipts: readonly unknown[] }).receipts.length,
      1,
    );
  });

  test("never treats an active in-process bundle as abandoned", async () => {
    const item = candidate([], 1);
    setWalletCallBundleProcessActive(item.scope, item.id, true);
    try {
      const result = await run(item, new Map());
      assert.deepEqual(result.result, { inspected: 1, reconciled: 0 });
      assert.equal(result.settled.length, 0);
    } finally {
      setWalletCallBundleProcessActive(item.scope, item.id, false);
    }
  });

  test("never races the admission commit before its generated id is known", async () => {
    const item = candidate([], 1);
    setWalletCallScopeProcessActive(item.scope, true);
    try {
      const result = await run(item, new Map());
      assert.deepEqual(result.result, { inspected: 1, reconciled: 0 });
      assert.equal(result.settled.length, 0);
    } finally {
      setWalletCallScopeProcessActive(item.scope, false);
    }
  });

  test("retains pending, reorg-mismatched, and config-drifted evidence", async () => {
    const item = candidate(["0x1"]);
    assert.equal(
      (await run(item, new Map([[item.operations[0]!.hash, null]]))).settled
        .length,
      0,
    );
    assert.equal(
      (
        await run(item, new Map([[item.operations[0]!.hash, "0x1"]]), {
          anchorHash: hash("c"),
        })
      ).settled.length,
      0,
    );
    let reads = 0;
    const registry = async () => ({
      chains: [
        reads++ === 0
          ? chain
          : {
              ...chain,
              rpcEndpoints: [
                { id: "other", url: "https://other.example", enabled: true },
              ],
            },
      ],
    });
    assert.equal(
      (
        await run(item, new Map([[item.operations[0]!.hash, "0x1"]]), {
          registry,
        })
      ).settled.length,
      0,
    );
    assert.equal(
      (
        await run(item, new Map([[item.operations[0]!.hash, "0x1"]]), {
          logs: [{ address: "0xBAD", data: "0x", topics: [] }],
        })
      ).settled.length,
      0,
    );
    assert.equal(
      (
        await run(item, new Map([[item.operations[0]!.hash, "0x1"]]), {
          logs: [
            {
              address: `0x${"a".repeat(40)}`,
              data: `0x${"aa".repeat(8_193)}`,
              topics: [],
            },
          ],
        })
      ).settled.length,
      0,
    );
  });

  test("deadline closes stalled reads and prevents late settlement", async () => {
    const item = candidate(["0x1"]);
    const { result, settled, closed } = await run(item, new Map(), {
      timeoutMs: 1,
      never: true,
    });
    assert.deepEqual(result, { inspected: 1, reconciled: 0 });
    assert.equal(settled.length, 0);
    assert.equal(closed, true);
  });

  test("external abort closes stalled reads and prevents settlement", async () => {
    const controller = new AbortController();
    const item = candidate(["0x1"]);
    setTimeout(() => controller.abort(), 1);
    const { settled, closed } = await run(item, new Map(), {
      timeoutMs: 30_000,
      never: true,
      signal: controller.signal,
    });
    assert.equal(settled.length, 0);
    assert.equal(closed, true);
  });
});
