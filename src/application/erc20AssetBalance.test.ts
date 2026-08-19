import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  createSecretAccount,
  createWatchOnlyAccount,
  type Account,
} from "../domain/account";
import { createUnverifiedErc20AssetDefinition } from "../domain/asset";
import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  Erc20AssetBalanceError,
  readErc20AssetBalance,
} from "./erc20AssetBalance";

const chain = DEFAULT_EVM_CHAINS[0]!;
const watchAccount = createWatchOnlyAccount(
  "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
);
const secretAccount = createSecretAccount({
  type: "private-key",
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  vaultId: "ab".repeat(16),
  derivationPath: null,
});
const definition = createUnverifiedErc20AssetDefinition({
  chainId: chain.id,
  contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  name: "USD Coin",
  symbol: "USDC",
  decimals: 6,
});
const blockHash = `0x${"11".repeat(32)}`;
const otherBlockHash = `0x${"22".repeat(32)}`;

type Reply = (
  method: string,
  params: unknown,
  call: number,
) => Promise<unknown> | unknown;

class FakeRpc implements RpcPort {
  readonly calls: { readonly method: string; readonly params: unknown }[] = [];
  allowedMethods: readonly string[] | null = null;
  openCalls = 0;
  closeCalls = 0;
  cancelCalls = 0;

  constructor(
    private readonly reply: Reply,
    private readonly chainId = chain.id,
    private readonly configFingerprint = computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    private readonly cleanupThrows = false,
  ) {}

  getChainId(): string {
    return this.chainId;
  }
  getConfigFingerprint(): string {
    return this.configFingerprint;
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
    if (this.cleanupThrows) throw new Error("cancel secret");
  }
  openReadSession(allowedMethods: readonly string[]): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = Object.freeze([...allowedMethods]);
    return Promise.resolve({
      request: async (method, params) => {
        const call = this.calls.length;
        this.calls.push({ method, params });
        return this.reply(method, params, call);
      },
      close: () => {
        this.closeCalls += 1;
        if (this.cleanupThrows) throw new Error("close secret");
      },
    });
  }
  request(): Promise<unknown> {
    throw new Error("unpinned request must not be used");
  }
}

class PendingOpenRpc extends FakeRpc {
  private resolveOpen: ((session: RpcReadSession) => void) | undefined;

  override openReadSession(
    allowedMethods: readonly string[],
  ): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = Object.freeze([...allowedMethods]);
    return new Promise<RpcReadSession>((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  releaseOpen(): void {
    this.resolveOpen?.({
      request: () => Promise.reject(new Error("cancelled acquisition")),
      close: () => {
        this.closeCalls += 1;
      },
    });
  }
}

function block(number = "0x10", hash = blockHash) {
  return { number, hash, transactions: [] };
}

function successfulReply(result: string): Reply {
  return (method, _params, call) => {
    if (method === "eth_getBlockByNumber") return block();
    if (method === "eth_call" && call === 1) return result;
    if (method === "eth_chainId") return "0x1";
    throw new Error("unexpected request");
  };
}

function assertReaderError(code: Erc20AssetBalanceError["code"]) {
  return (error: unknown) => {
    assert.ok(error instanceof Erc20AssetBalanceError);
    assert.equal(error.code, code);
    return true;
  };
}

describe("dormant ERC-20 asset balance reader", () => {
  test("uses one exact pinned anchor sequence and balanceOf calldata for a watch account", async () => {
    const rpc = new FakeRpc(successfulReply(`0x${"00".repeat(32)}`));
    const snapshot = await readErc20AssetBalance(
      rpc,
      watchAccount,
      chain,
      definition,
      { nowMs: () => 1_234 },
    );

    assert.deepEqual(rpc.allowedMethods, [
      "eth_getBlockByNumber",
      "eth_call",
      "eth_chainId",
    ]);
    assert.deepEqual(rpc.calls, [
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      {
        method: "eth_call",
        params: [
          {
            to: definition.contractAddress,
            data: `0x70a08231000000000000000000000000${watchAccount.address
              .slice(2)
              .toLowerCase()}`,
          },
          { blockHash, requireCanonical: true },
        ],
      },
      { method: "eth_getBlockByNumber", params: ["0x10", false] },
      { method: "eth_chainId", params: [] },
    ]);
    assert.equal(snapshot.accountAddress, watchAccount.address);
    assert.equal(snapshot.baseUnits, 0n);
    assert.deepEqual(snapshot.anchor, { number: 16n, hash: blockHash });
    assert.equal(snapshot.retrievedAtMs, 1_234);
    assert.equal(snapshot.definition.assetId, definition.assetId);
    assert.notEqual(snapshot.definition, definition);
    assert.ok(Object.isFrozen(snapshot));
    assert.ok(Object.isFrozen(snapshot.anchor));
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("reads the maximum uint256 balance for a secret account", async () => {
    const rpc = new FakeRpc(successfulReply(`0x${"ff".repeat(32)}`));
    const snapshot = await readErc20AssetBalance(
      rpc,
      secretAccount,
      chain,
      definition,
      { nowMs: () => 2_000 },
    );
    assert.equal(snapshot.accountAddress, secretAccount.address);
    assert.equal(snapshot.baseUnits, (1n << 256n) - 1n);
    assert.equal(
      (
        (rpc.calls[1]?.params as readonly [Record<string, unknown>, string])[0]
          .data as string
      ).endsWith(secretAccount.address.slice(2).toLowerCase()),
      true,
    );
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("rejects invalid public inputs and stale port provenance before I/O", async () => {
    const invalidInputRpc = new FakeRpc(
      successfulReply(`0x${"00".repeat(32)}`),
    );
    await assert.rejects(
      () =>
        readErc20AssetBalance(
          invalidInputRpc,
          { ...watchAccount, extra: true } as unknown as Account,
          chain,
          definition,
        ),
      assertReaderError("invalid-request"),
    );
    assert.equal(invalidInputRpc.openCalls, 0);
    assert.equal(invalidInputRpc.cancelCalls, 0);

    await assert.rejects(
      () =>
        readErc20AssetBalance(
          invalidInputRpc,
          createWatchOnlyAccount("0x0000000000000000000000000000000000000000"),
          chain,
          definition,
        ),
      assertReaderError("invalid-request"),
    );
    assert.equal(invalidInputRpc.openCalls, 0);

    await assert.rejects(
      () =>
        readErc20AssetBalance(
          invalidInputRpc,
          watchAccount,
          { ...chain, enabled: false },
          definition,
        ),
      assertReaderError("invalid-request"),
    );
    assert.equal(invalidInputRpc.openCalls, 0);

    const wrongDefinition = createUnverifiedErc20AssetDefinition({
      chainId: "eip155:10",
      contractAddress: definition.contractAddress,
      name: definition.name,
      symbol: definition.symbol,
      decimals: definition.decimals,
    });
    await assert.rejects(
      () =>
        readErc20AssetBalance(
          invalidInputRpc,
          watchAccount,
          chain,
          wrongDefinition,
        ),
      assertReaderError("invalid-request"),
    );
    assert.equal(invalidInputRpc.openCalls, 0);

    const wrongChain = new FakeRpc(
      successfulReply(`0x${"00".repeat(32)}`),
      "eip155:10",
    );
    await assert.rejects(
      () => readErc20AssetBalance(wrongChain, watchAccount, chain, definition),
      assertReaderError("network-changed"),
    );
    assert.equal(wrongChain.openCalls, 0);
    assert.equal(wrongChain.cancelCalls, 0);

    const wrongFingerprint = new FakeRpc(
      successfulReply(`0x${"00".repeat(32)}`),
      chain.id,
      `0x${"99".repeat(32)}`,
    );
    await assert.rejects(
      () =>
        readErc20AssetBalance(
          wrongFingerprint,
          watchAccount,
          chain,
          definition,
        ),
      assertReaderError("network-changed"),
    );
    assert.equal(wrongFingerprint.openCalls, 0);
  });

  test("never converts malformed, reverted, or cancelled RPC work into a balance", async () => {
    for (const reply of [
      successfulReply("0x0"),
      (() =>
        Promise.reject(
          new Error("revert https://secret.example/rpc"),
        )) as Reply,
      ((method: string) =>
        method === "eth_getBlockByNumber"
          ? { number: "0x00", hash: blockHash }
          : `0x${"00".repeat(32)}`) as Reply,
    ]) {
      const rpc = new FakeRpc(reply);
      let failure: unknown;
      try {
        await readErc20AssetBalance(rpc, watchAccount, chain, definition);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof Erc20AssetBalanceError);
      assert.equal(failure.code, "rpc-failed");
      assert.equal(String(failure).includes("secret.example"), false);
      assert.equal(String(failure).includes("0x00"), false);
      assert.equal(rpc.closeCalls <= 1, true);
      assert.equal(rpc.cancelCalls, 0);
    }
  });

  test("fails closed when the numbered anchor changes", async () => {
    const rpc = new FakeRpc((method, _params, call) => {
      if (method === "eth_call") return `0x${"00".repeat(32)}`;
      if (call === 0) return block();
      return block("0x10", otherBlockHash);
    });
    await assert.rejects(
      () => readErc20AssetBalance(rpc, watchAccount, chain, definition),
      assertReaderError("anchor-changed"),
    );
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("rejects a final same-session chain mismatch and cleans up", async () => {
    const rpc = new FakeRpc((method, _params, call) => {
      if (method === "eth_getBlockByNumber") return block();
      if (method === "eth_call" && call === 1) {
        return `0x${"00".repeat(32)}`;
      }
      if (method === "eth_chainId") return "0x2";
      throw new Error("unexpected request");
    });
    await assert.rejects(
      () => readErc20AssetBalance(rpc, watchAccount, chain, definition),
      assertReaderError("network-changed"),
    );
    assert.deepEqual(rpc.calls.at(-1), {
      method: "eth_chainId",
      params: [],
    });
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("rejects an ignored-abort late result and cleans up the pinned work", async () => {
    let resolvePending!: (value: unknown) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const rpc = new FakeRpc(() => {
      markStarted();
      return new Promise<unknown>((resolve) => {
        resolvePending = resolve;
      });
    });
    const controller = new AbortController();
    const pending = readErc20AssetBalance(
      rpc,
      watchAccount,
      chain,
      definition,
      { signal: controller.signal },
    );
    await started;
    controller.abort();
    resolvePending(block());
    await assert.rejects(() => pending, assertReaderError("cancelled"));
    assert.equal(rpc.closeCalls >= 1, true);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("uses router-wide cancellation only while session acquisition is pending", async () => {
    const rpc = new PendingOpenRpc(successfulReply(`0x${"00".repeat(32)}`));
    const controller = new AbortController();
    const pending = readErc20AssetBalance(
      rpc,
      watchAccount,
      chain,
      definition,
      { signal: controller.signal },
    );
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    assert.equal(rpc.openCalls, 1);
    controller.abort();
    assert.equal(rpc.cancelCalls, 1);
    rpc.releaseOpen();
    await assert.rejects(() => pending, assertReaderError("cancelled"));
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 1);
  });

  test("validates account, chain arrays, and definitions without ordinary Proxy reads", async () => {
    let ordinaryReads = 0;
    const forbidRead = () => {
      ordinaryReads += 1;
      throw new Error("ordinary reads are forbidden");
    };
    const accountProxy = new Proxy(watchAccount, { get: forbidRead });
    const endpointArrayProxy = new Proxy(chain.rpcEndpoints, {
      get: forbidRead,
    });
    const chainProxy = new Proxy(
      { ...chain, rpcEndpoints: endpointArrayProxy },
      { get: forbidRead },
    );
    const definitionProxy = new Proxy(definition, { get: forbidRead });
    const rpc = new FakeRpc(successfulReply(`0x${"00".repeat(32)}`));

    const snapshot = await readErc20AssetBalance(
      rpc,
      accountProxy,
      chainProxy,
      definitionProxy,
      { nowMs: () => 5_000 },
    );
    assert.equal(ordinaryReads, 0);
    assert.equal(snapshot.baseUnits, 0n);
  });

  test("contains clock and cleanup failures without leaking partial evidence", async () => {
    const rpc = new FakeRpc(
      successfulReply(`0x${"00".repeat(32)}`),
      chain.id,
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
      true,
    );
    await assert.rejects(
      () =>
        readErc20AssetBalance(rpc, watchAccount, chain, definition, {
          nowMs: () => {
            throw new Error("clock secret");
          },
        }),
      assertReaderError("invalid-clock"),
    );
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);

    const outOfRangeClock = new FakeRpc(
      successfulReply(`0x${"00".repeat(32)}`),
    );
    await assert.rejects(
      () =>
        readErc20AssetBalance(
          outOfRangeClock,
          watchAccount,
          chain,
          definition,
          { nowMs: () => 8_640_000_000_000_001 },
        ),
      assertReaderError("invalid-clock"),
    );
    assert.equal(outOfRangeClock.closeCalls, 1);
    assert.equal(outOfRangeClock.cancelCalls, 0);
  });
});
