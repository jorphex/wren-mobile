import assert from "node:assert/strict";
import test from "node:test";

import {
  createReadOnlyInspectorConfiguredRpcPort,
  type ReadOnlyInspectorConfiguredRpcDependencies,
} from "./readOnlyInspectorConfiguredRpc";
import type { ChainRegistrySnapshot } from "./chainRegistry";
import type { EvmChainConfig } from "../domain/chain";

const chain: EvmChainConfig = Object.freeze({
  id: "eip155:1" as const,
  name: "Ethereum",
  nativeCurrency: Object.freeze({ name: "Ether", symbol: "ETH", decimals: 18 }),
  rpcEndpoints: Object.freeze([
    Object.freeze({ id: "primary", url: "https://rpc.example", enabled: true }),
  ]),
  source: "builtin" as const,
  enabled: true,
  testnet: false,
});

function snapshot(current: EvmChainConfig = chain): ChainRegistrySnapshot {
  return Object.freeze({ chains: Object.freeze([current]), selected: current });
}

const request = Object.freeze({
  purpose: "read-only-inspection" as const,
  chainId: "eip155:1" as const,
  from: "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
  to: "0x1111111111111111111111111111111111111111",
  value: "0x0" as const,
  data: "0x" as const,
  type: "0x2" as const,
});

test("configured Inspector evidence uses one estimate on a still-current configured chain", async () => {
  const calls: unknown[] = [];
  let closed = 0;
  let cancelled = 0;
  const dependencies: ReadOnlyInspectorConfiguredRpcDependencies = {
    readRegistry: async () => snapshot(),
    createRouter: () => ({
      cancelPending: () => {
        cancelled += 1;
      },
      openReadSession: async (methods) => {
        assert.deepEqual(methods, ["eth_estimateGas"]);
        return {
          close: () => {
            closed += 1;
          },
          request: async (method, params) => {
            calls.push({ method, params });
            return "0x5208";
          },
        };
      },
    }),
  };
  const port = createReadOnlyInspectorConfiguredRpcPort(
    {} as never,
    dependencies,
  );
  assert.deepEqual(await port.readInspectionEvidence(request, {}), {
    status: "succeeded",
    gasUsed: "0x5208",
  });
  assert.deepEqual(calls, [
    {
      method: "eth_estimateGas",
      params: [
        {
          data: "0x",
          from: request.from,
          to: request.to,
          type: "0x2",
          value: "0x0",
        },
      ],
    },
  ]);
  assert.equal(closed, 1);
  assert.equal(cancelled, 1);
});

test("configured Inspector evidence is discarded after endpoint configuration drift", async () => {
  let reads = 0;
  const changedChain = Object.freeze({
    ...chain,
    rpcEndpoints: Object.freeze([
      Object.freeze({
        id: "replacement",
        url: "https://rpc.two",
        enabled: true,
      }),
    ]),
  });
  const dependencies: ReadOnlyInspectorConfiguredRpcDependencies = {
    readRegistry: async () =>
      reads++ === 0 ? snapshot() : snapshot(changedChain),
    createRouter: () => ({
      cancelPending: () => undefined,
      openReadSession: async () => ({
        close: () => undefined,
        request: async () => "0x5208",
      }),
    }),
  };
  const port = createReadOnlyInspectorConfiguredRpcPort(
    {} as never,
    dependencies,
  );
  assert.deepEqual(await port.readInspectionEvidence(request, {}), {
    status: "unavailable",
    reason: "Configured RPC evidence is unavailable",
  });
});
