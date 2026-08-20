import assert from "node:assert/strict";
import test from "node:test";
import { id, namehash } from "ethers";

import type { RpcReadSession } from "../ports/rpc";
import {
  createEnsResolutionController,
  reResolveEnsObservation,
  resolveEnsName,
  resolveEnsNameThroughRpc,
  type EnsResolutionObservation,
} from "./ensResolution";

const word = (address: string) => `0x${"0".repeat(24)}${address.slice(2)}`;
const anchorHash = `0x${"22".repeat(32)}`;
const block = () => ({ number: "0x10", hash: anchorHash });

test("resolves normalized ENS through one pinned onchain read session", async () => {
  const calls: unknown[] = [];
  const results = [
    block(),
    word("0x0000000000000000000000000000000000000001"),
    word("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"),
    block(),
  ];
  let closed = false;
  const session: RpcReadSession = {
    async request(method, params) {
      calls.push([method, params]);
      return results.shift();
    },
    close() {
      closed = true;
    },
  };
  const observation = await resolveEnsNameThroughRpc(
    "vitalik.eth",
    { openReadSession: async () => session },
    `0x${"11".repeat(32)}`,
    1,
  );
  assert.equal(observation.name, "vitalik.eth");
  assert.equal(
    observation.address,
    "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  );
  const node = namehash("vitalik.eth").slice(2);
  assert.deepEqual(calls, [
    ["eth_getBlockByNumber", ["latest", false]],
    [
      "eth_call",
      [
        {
          to: "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e",
          data: `${id("resolver(bytes32)").slice(0, 10)}${node}`,
        },
        { blockHash: anchorHash, requireCanonical: true },
      ],
    ],
    [
      "eth_call",
      [
        {
          to: "0x0000000000000000000000000000000000000001",
          data: `${id("addr(bytes32)").slice(0, 10)}${node}`,
        },
        { blockHash: anchorHash, requireCanonical: true },
      ],
    ],
    ["eth_getBlockByNumber", ["0x10", false]],
  ]);
  assert.equal(closed, true);
});

test("rejects zero and malformed ENS answers and always closes the session", async () => {
  let closed = false;
  const session: RpcReadSession = {
    async request(method) {
      return method === "eth_getBlockByNumber"
        ? block()
        : `0x${"0".repeat(64)}`;
    },
    close() {
      closed = true;
    },
  };
  await assert.rejects(() =>
    resolveEnsNameThroughRpc(
      "missing.eth",
      { openReadSession: async () => session },
      "fingerprint",
      1,
    ),
  );
  assert.equal(closed, true);
});

test("rejects a reorg between ENS calls", async () => {
  const results = [
    block(),
    word("0x0000000000000000000000000000000000000001"),
    word("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"),
    { number: "0x10", hash: `0x${"33".repeat(32)}` },
  ];
  const session: RpcReadSession = {
    async request() {
      return results.shift();
    },
    close() {},
  };
  await assert.rejects(() =>
    resolveEnsNameThroughRpc(
      "vitalik.eth",
      { openReadSession: async () => session },
      `0x${"11".repeat(32)}`,
      1,
    ),
  );
});

test("fresh ENS review resolution detects address and RPC configuration drift", async () => {
  const snapshot: EnsResolutionObservation = {
    name: "vitalik.eth",
    address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    chainId: "eip155:1",
    configFingerprint: "before",
    observedAt: 1,
    trust: "onchain-forward-resolution",
  };
  const comparison = await reResolveEnsObservation(snapshot, async () => ({
    ...snapshot,
    address: "0x00000000000000000000000000000000000000AA",
    configFingerprint: "after",
    observedAt: 2,
  }));
  assert.deepEqual(comparison, {
    kind: "changed",
    snapshot,
    fresh: {
      ...snapshot,
      address: "0x00000000000000000000000000000000000000AA",
      configFingerprint: "after",
      observedAt: 2,
    },
    changed: ["address", "rpc-configuration"],
  });
});

test("ENS controller aborts and fences backgrounded or replaced work", async () => {
  const controller = createEnsResolutionController(0);
  let aborted = false;
  let resolveFirst: ((value: string) => void) | undefined;
  const first = new Promise<string>((resolve) => {
    resolveFirst = resolve;
  });
  const received: string[] = [];
  controller.schedule({
    candidate: "first.eth",
    resolve: async (_candidate, signal) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return first;
    },
    onResolved: (value) => received.push(value),
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.withdraw();
  resolveFirst?.("late");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(aborted, true);
  assert.deepEqual(received, []);
});

test("already-aborted ENS work never begins its registry read", async () => {
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(() =>
    resolveEnsName(null as never, "vitalik.eth", abort.signal),
  );
});

test("ENS fails unavailable before RPC when Ethereum Mainnet is disabled", async () => {
  const rows = {
    chains: [
      {
        id: "eip155:1",
        name: "Mainnet",
        native_currency_name: "Ether",
        native_currency_symbol: "ETH",
        native_currency_decimals: 18,
        explorer_url: null,
        source: "builtin",
        enabled: 0,
        testnet: 0,
      },
      {
        id: "eip155:10",
        name: "Optimism",
        native_currency_name: "Ether",
        native_currency_symbol: "ETH",
        native_currency_decimals: 18,
        explorer_url: null,
        source: "builtin",
        enabled: 1,
        testnet: 0,
      },
    ],
    endpoints: [
      {
        chain_id: "eip155:1",
        endpoint_id: "mainnet",
        position: 0,
        url: "https://mainnet.invalid",
        enabled: 1,
      },
      {
        chain_id: "eip155:10",
        endpoint_id: "optimism",
        position: 0,
        url: "https://optimism.invalid",
        enabled: 1,
      },
    ],
  };
  const database = {
    withExclusiveTransactionAsync: async (
      callback: (transaction: unknown) => Promise<void>,
    ) =>
      callback({
        getAllAsync: async (query: string) => {
          if (query.includes("FROM chains")) return rows.chains;
          if (query.includes("FROM rpc_endpoints")) return rows.endpoints;
          if (query.includes("FROM wallet_settings")) {
            return [{ singleton: 1, selected_chain_id: "eip155:10" }];
          }
          throw new Error(`Unexpected query: ${query}`);
        },
      }),
  };
  await assert.rejects(
    () => resolveEnsName(database as never, "vitalik.eth"),
    /Ethereum mainnet is unavailable/u,
  );
});
