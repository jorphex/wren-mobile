import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { createWatchOnlyAccount } from "../domain/account";
import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  AssetPortfolioError,
  formatAssetAmount,
  prioritizeAssetIds,
  readAnchoredNativeBalance,
} from "./assetPortfolio";

const chain = DEFAULT_EVM_CHAINS[0]!;
const account = createWatchOnlyAccount(
  "0x1111111111111111111111111111111111111111",
);
const hash = `0x${"22".repeat(32)}`;

class FakeRpc implements RpcPort {
  readonly calls: { method: string; params: unknown }[] = [];
  closeCalls = 0;
  cancelCalls = 0;
  configFingerprint = computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  chainId = chain.id;

  constructor(
    private readonly reply: (
      method: string,
      params: unknown,
      call: number,
    ) => unknown | Promise<unknown>,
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
  }
  openReadSession(methods: readonly string[]): Promise<RpcReadSession> {
    assert.deepEqual(methods, [
      "eth_getBlockByNumber",
      "eth_getBalance",
      "eth_chainId",
    ]);
    let closed = false;
    return Promise.resolve({
      request: async (method, params) => {
        const call = this.calls.length;
        this.calls.push({ method, params });
        return this.reply(method, params, call);
      },
      close: () => {
        if (closed) return;
        closed = true;
        this.closeCalls += 1;
      },
    });
  }
  request(): Promise<unknown> {
    throw new Error("unpinned request");
  }
}

function normalReply(method: string, _params: unknown, call: number): unknown {
  if (method === "eth_getBlockByNumber") {
    return { number: "0x10", hash };
  }
  if (method === "eth_getBalance") return "0x2a";
  if (method === "eth_chainId") return "0x1";
  throw new Error(`unexpected call ${call}`);
}

describe("anchored native asset balance", () => {
  test("binds the balance to a canonical block hash and verifies it by number", async () => {
    const rpc = new FakeRpc(normalReply);
    const result = await readAnchoredNativeBalance(rpc, account, chain, {
      nowMs: () => 123,
    });

    assert.equal(result.balance.baseUnits, 42n);
    assert.equal(result.balance.block.kind, "number");
    assert.equal(result.anchor.number, 16n);
    assert.equal(result.anchor.hash, hash);
    assert.deepEqual(rpc.calls, [
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      {
        method: "eth_getBalance",
        params: [account.address, { blockHash: hash, requireCanonical: true }],
      },
      { method: "eth_getBlockByNumber", params: ["0x10", false] },
      { method: "eth_chainId", params: [] },
    ]);
    assert.equal(rpc.closeCalls, 1);
  });

  test("rejects a changed numbered anchor and still closes the session", async () => {
    const rpc = new FakeRpc((method, params, call) => {
      if (method === "eth_getBlockByNumber" && call === 2) {
        return { number: "0x10", hash: `0x${"33".repeat(32)}` };
      }
      return normalReply(method, params, call);
    });

    await assert.rejects(
      () => readAnchoredNativeBalance(rpc, account, chain),
      (error: unknown) =>
        error instanceof AssetPortfolioError &&
        error.code === "authority-changed",
    );
    assert.equal(rpc.closeCalls, 1);
  });

  test("cancellation wins a late RPC result and clears the pinned session", async () => {
    const controller = new AbortController();
    const rpc = new FakeRpc((method, params, call) => {
      if (call === 0) controller.abort();
      return normalReply(method, params, call);
    });

    await assert.rejects(
      () =>
        readAnchoredNativeBalance(rpc, account, chain, {
          signal: controller.signal,
        }),
      (error: unknown) =>
        error instanceof AssetPortfolioError && error.code === "cancelled",
    );
    assert.equal(rpc.closeCalls, 1);
  });
});

describe("asset amount display", () => {
  test("never implies fiat and groups bounded rounded precision", () => {
    assert.equal(formatAssetAmount(123456789n, 6, "TOK"), "123.456789 TOK");
    assert.equal(
      formatAssetAmount(12640265992n, 6, "ETH", 4),
      "12,640.266 ETH",
    );
    assert.equal(formatAssetAmount(1999999n, 6, "TOK", 4), "2 TOK");
    assert.equal(formatAssetAmount(1n, 18, "ETH"), "<0.000001 ETH");
    assert.equal(formatAssetAmount(1n, 18, "ETH", 0), "<1 ETH");
    assert.equal(formatAssetAmount(0n, 18, "ETH"), "0 ETH");
    assert.throws(() => formatAssetAmount(1n, 18, "ETH", 1_000_000));
  });
});

test("portfolio discovery stays reviewed, RPC-local, nonzero-only, and non-authorizing", () => {
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const implementation = readFileSync(
    fileURLToPath(new URL("./assetPortfolio.ts", import.meta.url)),
    "utf8",
  );
  assert.match(implementation, /listCustomErc20Definitions/);
  assert.match(implementation, /reviewedTokenCatalogForChain/);
  assert.match(
    implementation,
    /ASSET_PORTFOLIO_MAX_TOKEN_READS_PER_CHAIN = 32/,
  );
  assert.match(implementation, /prioritizeAssetIds\(/);
  assert.match(implementation, /balance\.snapshot\.baseUnits > 0n/u);
  assert.match(implementation, /requireCanonical: true/);
  assert.doesNotMatch(
    implementation,
    /eth_getLogs|indexer|logoURI|eth_send|signTransaction/u,
  );
  assert.doesNotMatch(source, /https?:\/\//u);
});

test("visible known asset IDs are promoted within a fixed portfolio page", () => {
  assert.deepEqual(
    prioritizeAssetIds(
      ["eip155:1/erc20/late", "unknown", "eip155:1/erc20/late"],
      ["eip155:1/erc20/first", "eip155:1/erc20/late", "eip155:1/erc20/third"],
      2,
    ),
    ["eip155:1/erc20/late", "eip155:1/erc20/first"],
  );
  assert.deepEqual(prioritizeAssetIds(["unknown"], ["first"], 0), []);
});
