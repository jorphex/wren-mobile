import assert from "node:assert/strict";
import test from "node:test";

import { Interface, id, toBeHex } from "ethers";

import { RpcRouter } from "../adapters/rpc/router";
import type { EvmChainConfig } from "../domain/chain";
import type { ChainRegistrySnapshot } from "./chainRegistry";
import { inspectReadOnlyInputWithConfiguredRpc } from "./readOnlyInspector";
import {
  createReadOnlyInspectorConfiguredRpcPort,
  type ReadOnlyInspectorConfiguredRpcDependencies,
} from "./readOnlyInspectorConfiguredRpc";

const chain: EvmChainConfig = Object.freeze({
  id: "eip155:1" as const,
  name: "Ethereum",
  nativeCurrency: Object.freeze({ name: "Ether", symbol: "ETH", decimals: 18 }),
  rpcEndpoints: Object.freeze([
    Object.freeze({
      id: "primary",
      url: "https://rpc.example/",
      enabled: true,
    }),
  ]),
  source: "builtin" as const,
  enabled: true,
  testnet: false,
});

function snapshot(current: EvmChainConfig = chain): ChainRegistrySnapshot {
  return Object.freeze({ chains: Object.freeze([current]), selected: current });
}

const from = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const to = "0x1111111111111111111111111111111111111111";
const transferAbi = new Interface([
  "function transfer(address to,uint256 amount)",
]);
const call = {
  from,
  to,
  type: "0x0",
  value: "0x0",
  data: transferAbi.encodeFunctionData("transfer", [to, 7n]),
};
const input = {
  kind: "json-rpc",
  input: JSON.stringify({
    jsonrpc: "2.0",
    id: 42,
    method: "eth_sendTransaction",
    params: [{ ...call, chainId: "0x1" }],
  }),
};

function log(
  address: string,
  sender: string,
  receiver: string,
  amount: bigint,
) {
  const accountTopic = (value: string) =>
    `0x${value.slice(2).padStart(64, "0")}`;
  return {
    address,
    topics: [
      id("Transfer(address,address,uint256)"),
      accountTopic(sender),
      accountTopic(receiver),
    ],
    data: toBeHex(amount, 32),
  };
}

const tokens = Array.from({ length: 9 }, (_, index) => toBeHex(index + 1, 20));
const simulation = [
  {
    number: "0x65",
    hash: toBeHex(1, 32),
    parentHash: toBeHex(2, 32),
    calls: [
      {
        status: "0x1",
        returnData: "0x",
        gasUsed: "0x5920",
        logs: [
          log("0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", from, to, 17n),
          ...tokens.map((token) => log(token, from, to, 7n)),
          log(to, to, toBeHex(25, 20), 100n),
        ],
      },
    ],
  },
];

type SimulationReply =
  { result: unknown } | { error: { code: number; message: string } };

function configuredPort(
  reply: () => SimulationReply | Promise<SimulationReply>,
  readRegistry: ReadOnlyInspectorConfiguredRpcDependencies["readRegistry"] = async () =>
    snapshot(),
) {
  const calls: { url: string; method: string; params: unknown }[] = [];
  const port = createReadOnlyInspectorConfiguredRpcPort({} as never, {
    readRegistry,
    createRouter: (configured) =>
      new RpcRouter({
        chainId: configured.id,
        endpoints: configured.rpcEndpoints,
        async transport(url, init) {
          const { id, method, params } = JSON.parse(String(init.body));
          calls.push({ url, method, params });
          const response =
            method === "eth_chainId"
              ? { result: "0x1" }
              : method === "eth_estimateGas"
                ? { result: "0x6000" }
                : await reply();
          return new Response(
            JSON.stringify({ jsonrpc: "2.0", id, ...response }),
          );
        },
      }),
  });
  return { port, calls };
}

function assertLocalDecode(
  result: Awaited<ReturnType<typeof inspectReadOnlyInputWithConfiguredRpc>>,
) {
  assert.equal(result.inspection.kind, "transaction");
  assert.equal(result.inspection.sourceMethod, "eth_sendTransaction");
  assert.equal(result.inspection.decode.method, "transfer");
}

const unavailable = {
  status: "unavailable",
  reason: "Configured RPC evidence is unavailable",
};

test("Inspector simulates a normalized call and reports bounded sender balance changes", async () => {
  const { port, calls } = configuredPort(() => ({ result: simulation }));
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, port);

  assertLocalDecode(result);
  assert.deepEqual(result.configuredRpc, {
    status: "succeeded",
    gasUsed: "0x5920",
    simulation: {
      tokens: tokens.slice(0, 8).map((token) => ({ token, delta: "-7" })),
      nativeDelta: "-17",
      omittedTokenChanges: 1,
    },
  });
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["eth_chainId", "eth_chainId", "eth_simulateV1"],
  );
  assert.ok(calls.every(({ url }) => url === chain.rpcEndpoints[0]?.url));
  assert.deepEqual(calls.at(-1)?.params, [
    {
      blockStateCalls: [{ calls: [call] }],
      traceTransfers: true,
      validation: false,
    },
    "latest",
  ]);
});

test("Inspector keeps the local decode and configured gas estimate when simulation is unsupported", async () => {
  const { port, calls } = configuredPort(() => ({
    error: { code: -32601, message: "RPC-private error detail" },
  }));
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, port);

  assertLocalDecode(result);
  assert.deepEqual(result.configuredRpc, {
    status: "succeeded",
    gasUsed: "0x6000",
  });
  assert.deepEqual(
    calls.map(({ method }) => method),
    [
      "eth_chainId",
      "eth_chainId",
      "eth_simulateV1",
      "eth_chainId",
      "eth_estimateGas",
    ],
  );
  assert.deepEqual(calls.at(-1)?.params, [call]);
});

test("Inspector preserves the pasted gas limit and withholds evidence that exceeds it", async () => {
  const limited = { ...call, gas: "0x5207" };
  const candidate = {
    kind: "transaction",
    input: JSON.stringify({ ...limited, chainId: "0x1" }),
  };
  const simulated = configuredPort(() => ({ result: simulation }));
  const result = await inspectReadOnlyInputWithConfiguredRpc(
    candidate,
    simulated.port,
  );
  assert.deepEqual(simulated.calls.at(-1)?.params, [
    {
      blockStateCalls: [{ calls: [limited] }],
      traceTransfers: true,
      validation: false,
    },
    "latest",
  ]);
  assert.equal(result.configuredRpc.status, "unavailable");

  const fallback = configuredPort(() => ({
    error: { code: -32601, message: "Method unavailable" },
  }));
  const estimated = await inspectReadOnlyInputWithConfiguredRpc(
    candidate,
    fallback.port,
  );
  assert.deepEqual(fallback.calls.at(-1)?.params, [limited]);
  assert.equal(estimated.configuredRpc.status, "unavailable");
});

test("Inspector preserves a simulated failure without replacing it with an estimate", async () => {
  const block = simulation[0]!;
  const { port, calls } = configuredPort(() => ({
    result: [
      {
        ...block,
        calls: [
          {
            status: "0x0",
            gasUsed: "0x5208",
            returnData: "0x",
            error: { code: 3, message: "execution reverted" },
          },
        ],
      },
    ],
  }));
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, port);

  assert.deepEqual(result.configuredRpc, {
    status: "reverted",
    reason: "The configured RPC reports that the simulated call failed.",
  });
  assert.equal(calls.at(-1)?.method, "eth_simulateV1");
});

test("Inspector keeps the estimate when a successful RPC envelope contains unusable simulation data", async () => {
  const { port } = configuredPort(() => ({ result: [] }));
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, port);

  assertLocalDecode(result);
  assert.deepEqual(result.configuredRpc, {
    status: "succeeded",
    gasUsed: "0x6000",
  });
});

test("Inspector discards a simulation response that arrives after an endpoint change", async () => {
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<SimulationReply>();
  const changedChain = Object.freeze({
    ...chain,
    rpcEndpoints: Object.freeze([
      Object.freeze({
        id: "primary",
        url: "https://replacement.example",
        enabled: true,
      }),
    ]),
  });
  let current = chain;
  const { port } = configuredPort(
    () => {
      started.resolve();
      return reply.promise;
    },
    async () => snapshot(current),
  );
  const pending = inspectReadOnlyInputWithConfiguredRpc(input, port);
  await started.promise;
  current = changedChain;
  reply.resolve({ result: simulation });

  const result = await pending;
  assertLocalDecode(result);
  assert.deepEqual(result.configuredRpc, unavailable);
});

test("Inspector discards a simulation response that arrives after cancellation", async () => {
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<SimulationReply>();
  const controller = new AbortController();
  const { port, calls } = configuredPort(() => {
    started.resolve();
    return reply.promise;
  });
  const pending = inspectReadOnlyInputWithConfiguredRpc(input, port, {
    signal: controller.signal,
  });
  await started.promise;
  controller.abort();
  reply.resolve({ result: simulation });

  const result = await pending;
  assertLocalDecode(result);
  assert.deepEqual(result.configuredRpc, {
    status: "unavailable",
    reason: "Configured-RPC evidence is unavailable",
  });
  assert.equal(calls.at(-1)?.method, "eth_simulateV1");
});
