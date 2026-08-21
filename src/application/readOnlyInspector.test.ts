import assert from "node:assert/strict";
import test from "node:test";

import {
  inspectReadOnlyInputWithConfiguredRpc,
  type ReadOnlyInspectorConfiguredRpcPort,
} from "./readOnlyInspector";

const sender = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const target = "0x1111111111111111111111111111111111111111";

const input = Object.freeze({
  kind: "transaction",
  input: JSON.stringify({
    chainId: "0x1",
    from: sender,
    to: target,
    data: "0x",
  }),
});

test("requests only normalized bounded configured-RPC evidence after local inspection", async () => {
  let observed: unknown;
  const port: ReadOnlyInspectorConfiguredRpcPort = {
    async readInspectionEvidence(request) {
      observed = request;
      return { status: "succeeded", gasUsed: "0x5208" };
    },
  };
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, port);
  assert.deepEqual(observed, {
    purpose: "read-only-inspection",
    chainId: "eip155:1",
    from: sender.toLowerCase(),
    to: target,
    value: "0x0",
    data: "0x",
    type: "0x0",
  });
  assert.deepEqual(result.configuredRpc, {
    status: "succeeded",
    gasUsed: "0x5208",
  });
});

test("does not call the optional RPC seam without complete local context", async () => {
  let calls = 0;
  const port: ReadOnlyInspectorConfiguredRpcPort = {
    async readInspectionEvidence() {
      calls += 1;
      return { status: "succeeded" };
    },
  };
  const result = await inspectReadOnlyInputWithConfiguredRpc(
    { kind: "calldata", data: "0x" },
    port,
  );
  assert.equal(calls, 0);
  assert.deepEqual(result.configuredRpc, {
    status: "not-requested",
    reason: "Configured-RPC evidence requires complete transaction context",
  });
});

test("does not relabel a pasted historical RPC block as current evidence", async () => {
  let calls = 0;
  const port: ReadOnlyInspectorConfiguredRpcPort = {
    async readInspectionEvidence() {
      calls += 1;
      return { status: "succeeded" };
    },
  };
  const result = await inspectReadOnlyInputWithConfiguredRpc(
    {
      kind: "json-rpc",
      input: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_call",
        params: [{ chainId: "0x1", from: sender, to: target }, "safe"],
      }),
    },
    port,
  );
  assert.equal(calls, 0);
  assert.deepEqual(result.configuredRpc, {
    status: "not-requested",
    reason:
      "Configured-RPC evidence does not represent a pasted non-latest block",
  });
});

test("fails closed when configured-RPC evidence is malformed or unavailable", async () => {
  const malformed: ReadOnlyInspectorConfiguredRpcPort = {
    async readInspectionEvidence() {
      return { status: "succeeded", rawTransaction: "0xdeadbeef" };
    },
  };
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, malformed);
  assert.deepEqual(result.configuredRpc, {
    status: "unavailable",
    reason: "Configured-RPC evidence is unavailable",
  });
});

test("rejects configured-RPC gas evidence outside uint256", async () => {
  const oversized: ReadOnlyInspectorConfiguredRpcPort = {
    async readInspectionEvidence() {
      return { status: "succeeded", gasUsed: `0x1${"0".repeat(64)}` };
    },
  };
  const result = await inspectReadOnlyInputWithConfiguredRpc(input, oversized);
  assert.deepEqual(result.configuredRpc, {
    status: "unavailable",
    reason: "Configured-RPC evidence is unavailable",
  });
});
