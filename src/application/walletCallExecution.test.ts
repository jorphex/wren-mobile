import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { WalletCallStatusStore } from "../adapters/walletConnect/walletCallStatusStore";
import { createSecretAccount } from "../domain/account";
import { createSessionGrant } from "../domain/walletConnect";
import {
  executeQualifiedWalletCalls,
  executeWalletCalls,
  type WalletCallExecutionDependencies,
  type WalletCallExecutionRequest,
} from "./walletCallExecution";

const now = 1_800_000_000;
const topic = "a".repeat(64);
const account = createSecretAccount({
  type: "seed",
  address: "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: "m/44'/60'/0'/0/0",
});
const target = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";
const targetTwo = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";

class MemoryStore {
  private readonly values = new Map<string, string>();

  async getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  async setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  async removeItem(key: string) {
    this.values.delete(key);
  }
}

function request(calls = [{ to: target }]): WalletCallExecutionRequest {
  return Object.freeze({
    topic,
    id: 7,
    chainId: "eip155:1",
    method: "wallet_sendCalls",
    params: Object.freeze([
      Object.freeze({
        version: "2.0.0",
        chainId: "0x1",
        from: account.address,
        atomicRequired: false,
        id: "bundle-1",
        calls: Object.freeze(calls),
      }),
    ]),
    expiresAt: now + 60,
  });
}

function dependencies(
  update: Partial<WalletCallExecutionDependencies> = {},
): WalletCallExecutionDependencies {
  const statusStore = new WalletCallStatusStore({
    storage: new MemoryStore(),
    randomBytes: async () => new Uint8Array(32).fill(1),
    nowSeconds: () => now,
  });
  const grant = createSessionGrant(topic, now + 300, {
    eip155: {
      chains: ["eip155:1"],
      accounts: [`eip155:1:${account.address}`],
      methods: ["wallet_sendCalls"],
    },
  });
  return {
    nowSeconds: () => now,
    readRuntime: (candidate) =>
      candidate === topic
        ? Object.freeze({
            grant,
            account,
            requester: Object.freeze({
              label: "Example app",
              url: "https://example.com",
            }),
          })
        : undefined,
    statusStore,
    review: async () => Object.freeze({ outcome: "approved" as const }),
    prepareCall: async ({ callIndex }) =>
      Object.freeze({
        outcome: "ready" as const,
        callIndex,
        operationId: `txop:${String(callIndex + 1).padStart(32, "0")}` as const,
      }),
    submitPreparedCall: async () =>
      Object.freeze({ outcome: "submitted" as const }),
    ...update,
  };
}

describe("wallet-call execution coordinator", () => {
  test("keeps the public entry gate literal-false without reading authority", async () => {
    let reads = 0;
    const result = await executeWalletCalls(
      request(),
      dependencies({
        readRuntime: () => {
          reads += 1;
          return undefined;
        },
      }),
    );
    assert.deepEqual(result, { outcome: "unavailable" });
    assert.equal(reads, 0);
  });

  test("reviews once then prepares and submits each exact call in order", async () => {
    const steps: string[] = [];
    const result = await executeQualifiedWalletCalls(
      request([{ to: target }, { to: targetTwo }]),
      dependencies({
        review: async (review) => {
          steps.push(
            `review:${review.calls.length}:${review.nonAtomicWarning}`,
          );
          return Object.freeze({ outcome: "approved" as const });
        },
        prepareCall: async ({ call, callIndex }) => {
          steps.push(`prepare:${callIndex}:${call.to}`);
          return Object.freeze({
            outcome: "ready" as const,
            callIndex,
            operationId:
              `txop:${String(callIndex + 1).padStart(32, "0")}` as const,
          });
        },
        submitPreparedCall: async ({ callIndex }) => {
          steps.push(`submit:${callIndex}`);
          return Object.freeze({ outcome: "submitted" as const });
        },
      }),
    );

    assert.equal(result.outcome, "accepted");
    assert.deepEqual(steps, [
      "review:2:true",
      `prepare:0:${target}`,
      "submit:0",
      `prepare:1:${targetTwo}`,
      "submit:1",
    ]);
    if (result.outcome === "accepted") {
      assert.equal(result.execution, "submitted");
      assert.equal(result.status.status, 100);
    }
  });

  test("does not prepare or submit any call after one rejected bundle review", async () => {
    let prepared = 0;
    let submitted = 0;
    const result = await executeQualifiedWalletCalls(
      request(),
      dependencies({
        review: async () => Object.freeze({ outcome: "rejected" as const }),
        prepareCall: async () => {
          prepared += 1;
          return Object.freeze({ outcome: "not-sent" as const });
        },
        submitPreparedCall: async () => {
          submitted += 1;
          return Object.freeze({ outcome: "submitted" as const });
        },
      }),
    );
    assert.deepEqual(result, { outcome: "review-rejected" });
    assert.equal(prepared, 0);
    assert.equal(submitted, 0);
  });

  test("stops without later calls when a submitted call becomes uncertain", async () => {
    const prepared: number[] = [];
    const submitted: number[] = [];
    const result = await executeQualifiedWalletCalls(
      request([{ to: target }, { to: targetTwo }]),
      dependencies({
        prepareCall: async ({ callIndex }) => {
          prepared.push(callIndex);
          return Object.freeze({
            outcome: "ready" as const,
            callIndex,
            operationId:
              `txop:${String(callIndex + 1).padStart(32, "0")}` as const,
          });
        },
        submitPreparedCall: async ({ callIndex }) => {
          submitted.push(callIndex);
          return Object.freeze({ outcome: "uncertain" as const });
        },
      }),
    );
    assert.equal(result.outcome, "accepted");
    if (result.outcome === "accepted") {
      assert.equal(result.execution, "uncertain");
      assert.equal(result.status.status, 100);
    }
    assert.deepEqual(prepared, [0]);
    assert.deepEqual(submitted, [0]);
  });

  test("keeps a partial batch pending after an earlier call was submitted", async () => {
    const result = await executeQualifiedWalletCalls(
      request([{ to: target }, { to: targetTwo }]),
      dependencies({
        prepareCall: async ({ callIndex }) => {
          if (callIndex === 1) return Object.freeze({ outcome: "not-sent" });
          return Object.freeze({
            outcome: "ready" as const,
            callIndex,
            operationId: "txop:00000000000000000000000000000001" as const,
          });
        },
      }),
    );
    assert.equal(result.outcome, "accepted");
    if (result.outcome === "accepted") {
      assert.equal(result.execution, "partial");
      assert.equal(result.status.status, 100);
    }
  });

  test("settles a signed-only bundle when authority changes before broadcast", async () => {
    const base = dependencies();
    let reads = 0;
    let settled: number | undefined;
    const result = await executeQualifiedWalletCalls(
      request(),
      dependencies({
        readRuntime: (candidate) => {
          reads += 1;
          return reads <= 3 ? base.readRuntime(candidate) : undefined;
        },
        statusStore: {
          admit: async () => ({
            state: "admitted" as const,
            status: {
              version: "2.0.0" as const,
              id: "bundle-1",
              chainId: "0x1" as const,
              status: 100 as const,
              atomic: false as const,
            },
          }),
          settle: async (_scope, _id, status) => {
            settled = status;
            return {
              state: "updated" as const,
              status: {
                version: "2.0.0" as const,
                id: "bundle-1",
                chainId: "0x1" as const,
                status,
                atomic: false as const,
              },
            };
          },
        },
      }),
    );
    assert.deepEqual(result, { outcome: "unauthorized" });
    assert.equal(settled, 400);
  });
});
