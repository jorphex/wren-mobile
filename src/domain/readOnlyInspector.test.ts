import assert from "node:assert/strict";
import test from "node:test";

import {
  READ_ONLY_INSPECTOR_MAX_INPUT_BYTES,
  ReadOnlyInspectorError,
  inspectReadOnlyInput,
} from "./readOnlyInspector";

const sender = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const target = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";

function invalid(error: unknown): boolean {
  assert.ok(error instanceof ReadOnlyInspectorError);
  assert.equal(error.code, "invalid-input");
  return true;
}

test("locally projects a bounded unsigned transaction without creating authority", () => {
  const result = inspectReadOnlyInput({
    kind: "transaction",
    input: JSON.stringify({
      chainId: "0x1",
      from: sender,
      to: target,
      data: `0xa9059cbb${"0".repeat(24)}${recipient.slice(2)}${"0".repeat(63)}7`,
      value: "0x0",
      gasLimit: "0x5208",
      maxPriorityFeePerGas: "0x1",
      maxFeePerGas: "0x2",
    }),
  });
  assert.equal(result.kind, "transaction");
  assert.equal(result.source, "direct");
  assert.deepEqual(result.missingContext, []);
  assert.equal(result.transaction.chainId, "eip155:1");
  assert.equal(result.transaction.to, target);
  assert.equal(result.transaction.type, "0x2");
  assert.deepEqual(result.decode, {
    status: "decoded",
    source: "bundled-standard-abi",
    selector: "0xa9059cbb",
    method: "transfer",
    signature: "transfer(address,uint256)",
    arguments: [
      { name: "to", type: "address", value: recipient },
      { name: "amount", type: "uint256", value: "7" },
    ],
  });
  assert.deepEqual(result.rpcEvidenceRequest, {
    purpose: "read-only-inspection",
    chainId: "eip155:1",
    from: sender.toLowerCase(),
    to: target,
    value: "0x0",
    data: result.transaction.data,
    type: "0x2",
    gas: "0x5208",
  });
  assert.equal("rawTransaction" in result, false);
  assert.equal("operationId" in result, false);
});

test("keeps incomplete calldata local and makes RPC evidence ineligible", () => {
  const result = inspectReadOnlyInput({ kind: "calldata", data: "0x12345678" });
  assert.equal(result.kind, "calldata");
  assert.deepEqual(result.missingContext, ["chainId", "from", "to"]);
  assert.equal(result.rpcEvidenceRequest, null);
  assert.deepEqual(result.decode, {
    status: "unknown",
    source: "bundled-standard-abi",
    selector: "0x12345678",
    reason: "Selector or arguments are not in Wren's bundled standard ABI set",
  });
});

test("strictly maps only non-forwarded JSON-RPC intent shapes", () => {
  const result = inspectReadOnlyInput({
    kind: "json-rpc",
    chainId: "8453",
    input: JSON.stringify({
      jsonrpc: "2.0",
      id: "inspect-1",
      method: "eth_estimateGas",
      params: [{ from: sender, to: target, data: "0x" }, "latest"],
    }),
  });
  assert.equal(result.kind, "transaction");
  assert.equal(result.source, "json-rpc");
  assert.equal(result.sourceMethod, "eth_estimateGas");
  assert.equal(result.transaction.chainId, "eip155:8453");
  assert.equal("id" in result, false);

  const nonLatest = inspectReadOnlyInput({
    kind: "json-rpc",
    input: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "eth_call",
      params: [{ from: sender, to: target }, "safe"],
    }),
  });
  assert.equal(nonLatest.kind, "transaction");
  assert.equal(nonLatest.requestedBlock, "safe");
  assert.equal(nonLatest.rpcEvidenceRequest, null);

  assert.throws(
    () =>
      inspectReadOnlyInput({
        kind: "json-rpc",
        input: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_sendRawTransaction",
          params: [`0x${"aa".repeat(32)}`],
        }),
      }),
    invalid,
  );
});

test("reports EIP-712 domain context without producing signing bytes", () => {
  const result = inspectReadOnlyInput({
    kind: "typed-data",
    chainId: "0x1",
    input: JSON.stringify({
      types: {
        EIP712Domain: [{ name: "chainId", type: "uint256" }],
        Mail: [{ name: "contents", type: "string" }],
      },
      primaryType: "Mail",
      domain: { chainId: "10" },
      message: { contents: "read only" },
    }),
  });
  assert.equal(result.kind, "typed-data");
  assert.deepEqual(result.missingContext, ["signer"]);
  assert.deepEqual(result.typedData.risks, ["domain-chain-mismatch"]);
  assert.equal(result.typedData.requestedChainId, "eip155:1");
  assert.equal(result.typedData.domain.chainId, "eip155:10");
  assert.equal(result.rpcEvidenceRequest, null);
  assert.equal("typedDataHex" in result.typedData, false);
  assert.equal("signature" in result.typedData, false);
});

test("rejects unbounded, unsafe, signed, or incompatible transaction input", () => {
  const invalidInputs: unknown[] = [
    {
      kind: "transaction",
      input: "x".repeat(READ_ONLY_INSPECTOR_MAX_INPUT_BYTES + 1),
    },
    {
      kind: "transaction",
      input: JSON.stringify({ to: target, gas: "0x1", gasLimit: "0x1" }),
    },
    {
      kind: "transaction",
      input: JSON.stringify({
        to: target,
        gasPrice: "0x1",
        maxFeePerGas: "0x2",
      }),
    },
    {
      kind: "transaction",
      input: JSON.stringify({ to: target, type: "0x3" }),
    },
    {
      kind: "transaction",
      input: JSON.stringify({ to: target, data: "0x123" }),
    },
    {
      kind: "typed-data",
      input:
        '{"types":{"EIP712Domain":[],"Mail":[{"name":"amount","type":"uint256"}]},"primaryType":"Mail","domain":{},"message":{"amount":9007199254740993}}',
    },
    {
      kind: "json-rpc",
      input: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "wallet_sendCalls",
        params: [],
      }),
    },
  ];
  for (const input of invalidInputs) {
    assert.throws(() => inspectReadOnlyInput(input), invalid);
  }
});
