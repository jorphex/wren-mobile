import assert from "node:assert/strict";
import { test } from "node:test";

import {
  readRpcHealthEvidence,
  recordRpcHealthEvidence,
  RPC_HEALTH_EVIDENCE_MAX_ENTRIES,
  subscribeToRpcHealthEvidence,
} from "./rpcHealthEvidence";

test("health evidence is configuration-bound, coarse, and expires", () => {
  recordRpcHealthEvidence({
    chainId: "eip155:1",
    configFingerprint: "0x01",
    endpointIds: ["one", "two"],
    health: [
      { id: "one", status: "active" },
      { id: "two", status: "failed" },
    ],
    nowMs: 10,
  });
  assert.deepEqual(
    readRpcHealthEvidence("eip155:1", "0x01", ["one", "two"], 11),
    {
      chainId: "eip155:1",
      configFingerprint: "0x01",
      state: "degraded",
      activeEndpointId: "one",
      evaluatedAtMs: 10,
      expiresAtMs: 300_010,
    },
  );
  assert.equal(
    readRpcHealthEvidence("eip155:1", "0x02", ["one"], 11),
    undefined,
  );
  assert.equal(
    readRpcHealthEvidence("eip155:1", "0x01", ["two"], 11),
    undefined,
  );
  assert.equal(
    readRpcHealthEvidence("eip155:1", "0x01", ["one", "two"], 300_010),
    undefined,
  );
});

test("health evidence is process-bounded and listener failures are isolated", () => {
  const unsubscribe = subscribeToRpcHealthEvidence(() => {
    throw new Error("render failed");
  });
  for (let index = 0; index <= RPC_HEALTH_EVIDENCE_MAX_ENTRIES; index += 1) {
    recordRpcHealthEvidence({
      chainId: `eip155:${index + 10}`,
      configFingerprint: `0x${index.toString(16)}`,
      endpointIds: ["one"],
      health: [{ id: "one", status: "active" }],
      nowMs: 20,
    });
  }
  assert.equal(
    readRpcHealthEvidence("eip155:10", "0x0", ["one"], 21),
    undefined,
  );
  assert.equal(
    readRpcHealthEvidence(
      `eip155:${RPC_HEALTH_EVIDENCE_MAX_ENTRIES + 10}`,
      `0x${RPC_HEALTH_EVIDENCE_MAX_ENTRIES.toString(16)}`,
      ["one"],
      21,
    )?.state,
    "active",
  );
  unsubscribe();
});
