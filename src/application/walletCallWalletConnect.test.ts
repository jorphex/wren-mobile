import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createSecretAccount } from "../domain/account";
import { createSessionGrant } from "../domain/walletConnect";
import type { WalletCallExecutionRuntime } from "./walletCallExecution";
import {
  resolveWalletCallTransportRequest,
  snapshotWalletCallTransportRequestResult,
} from "./walletCallWalletConnect";

function snapshotWalletCallTransportRequest(
  ...args: Parameters<typeof snapshotWalletCallTransportRequestResult>
) {
  const result = snapshotWalletCallTransportRequestResult(...args);
  return result.outcome === "snapshot" ? result.snapshot : undefined;
}

const now = 1_800_000_000;
const topic = "a".repeat(64);
const account = createSecretAccount({
  type: "seed",
  address: "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: "m/44'/60'/0'/0/0",
});
const methods = [
  "wallet_sendCalls",
  "wallet_getCallsStatus",
  "wallet_showCallsStatus",
  "wallet_getCapabilities",
];
const runtime: WalletCallExecutionRuntime = Object.freeze({
  account,
  grant: createSessionGrant(topic, now + 600, {
    eip155: {
      chains: ["eip155:1"],
      accounts: [`eip155:1:${account.address}`],
      methods,
    },
  }),
  requester: Object.freeze({
    label: "Example app",
    url: "https://example.com",
  }),
});

function envelope(method: string, params: unknown) {
  return Object.freeze({
    topic,
    id: 7,
    chainId: "eip155:1",
    method,
    params,
    expiresAt: now + 60,
  });
}

describe("WalletConnect wallet-call protocol", () => {
  test("snapshots a bounded send request and fingerprints all call bytes", () => {
    const params = [
      {
        version: "2.0.0",
        chainId: "0x1",
        from: account.address,
        atomicRequired: false,
        calls: [
          {
            to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
            value: "0x1",
          },
        ],
      },
    ];
    const first = snapshotWalletCallTransportRequest(
      envelope("wallet_sendCalls", params),
      runtime,
      now,
    );
    const changed = snapshotWalletCallTransportRequest(
      envelope("wallet_sendCalls", [
        { ...params[0], calls: [{ ...params[0]!.calls[0], value: "0x2" }] },
      ]),
      runtime,
      now,
    );
    assert.equal(first?.request.kind, "send");
    assert.notEqual(first?.identity.fingerprint, changed?.identity.fingerprint);
  });

  test("preserves exact EIP-5792 protocol errors before review", () => {
    const call = {
      to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
      value: "0x1",
    };
    const request = (overrides: Record<string, unknown> = {}) => [
      {
        version: "2.0.0",
        chainId: "0x1",
        from: account.address,
        atomicRequired: false,
        calls: [call],
        ...overrides,
      },
    ];
    const { expiresAt: _expiresAt, ...withoutExpiry } = envelope(
      "wallet_sendCalls",
      request(),
    );
    const failures = [
      [
        { ...envelope("wallet_sendCalls", request({ atomicRequired: true })) },
        5760,
      ],
      [
        {
          ...envelope(
            "wallet_sendCalls",
            request({ capabilities: { paymaster: { optional: false } } }),
          ),
        },
        5700,
      ],
      [
        {
          ...envelope(
            "wallet_sendCalls",
            request({ calls: [call, call, call, call, call] }),
          ),
        },
        5740,
      ],
      [
        {
          ...envelope("wallet_sendCalls", request({ chainId: "0x2105" })),
          chainId: "eip155:8453",
        },
        5710,
      ],
      [withoutExpiry, -32602],
    ] as const;
    for (const [candidate, code] of failures) {
      const result = snapshotWalletCallTransportRequestResult(
        candidate,
        runtime,
        now,
      );
      assert.equal(result.outcome, "error");
      if (result.outcome === "error") assert.equal(result.code, code);
    }
  });

  test("keeps status scope opaque and shows only known status", async () => {
    const snapshot = snapshotWalletCallTransportRequest(
      envelope("wallet_showCallsStatus", ["bundle-1"]),
      runtime,
      now,
    );
    assert.equal(snapshot?.request.kind, "show-status");
    if (!snapshot) assert.fail("missing snapshot");
    let shown = 0;
    const missing = await resolveWalletCallTransportRequest(snapshot.request, {
      executeSendCalls: async () => ({ outcome: "unavailable" }),
      readStatus: async () => undefined,
      showStatus: async () => {
        shown += 1;
      },
    });
    assert.deepEqual(missing, {
      outcome: "error",
      code: 5730,
      message: "No matching call request was found.",
    });
    assert.equal(shown, 0);
  });

  test("accepts a bounded status request inside a longer-lived session", () => {
    const longSessionRuntime: WalletCallExecutionRuntime = Object.freeze({
      ...runtime,
      grant: createSessionGrant(topic, now + 24 * 60 * 60, {
        eip155: {
          chains: ["eip155:1"],
          accounts: [`eip155:1:${account.address}`],
          methods,
        },
      }),
    });
    const snapshot = snapshotWalletCallTransportRequest(
      envelope("wallet_getCallsStatus", ["bundle-1"]),
      longSessionRuntime,
      now,
    );
    assert.equal(snapshot?.request.kind, "status");
    if (snapshot?.request.kind !== "status") assert.fail("missing status");
    assert.equal(snapshot.request.scope.authorityExpiresAt, now + 60);
  });

  test("returns only authorized non-atomic capabilities", async () => {
    const snapshot = snapshotWalletCallTransportRequest(
      envelope("wallet_getCapabilities", [account.address, ["0x1", "0x2"]]),
      runtime,
      now,
    );
    assert.equal(snapshot?.request.kind, "capabilities");
    if (!snapshot) assert.fail("missing snapshot");
    const result = await resolveWalletCallTransportRequest(snapshot.request, {
      executeSendCalls: async () => ({ outcome: "unavailable" }),
      readStatus: async () => undefined,
      showStatus: async () => undefined,
    });
    assert.deepEqual(result, {
      outcome: "result",
      value: { "0x1": { atomic: { status: "unsupported" } } },
    });
  });

  test("maps accepted, duplicate, and rejection outcomes to EIP-5792", async () => {
    const params = [
      {
        version: "2.0.0",
        id: "bundle-1",
        chainId: "0x1",
        from: account.address,
        atomicRequired: false,
        calls: [
          {
            to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
            value: "0x1",
          },
        ],
      },
    ];
    const snapshot = snapshotWalletCallTransportRequest(
      envelope("wallet_sendCalls", params),
      runtime,
      now,
    );
    if (!snapshot || snapshot.request.kind !== "send")
      assert.fail("missing send snapshot");
    const base = {
      readStatus: async () => undefined,
      showStatus: async () => undefined,
    };
    assert.deepEqual(
      await resolveWalletCallTransportRequest(snapshot.request, {
        ...base,
        executeSendCalls: async () => ({
          outcome: "accepted",
          execution: "submitted",
          status: {
            version: "2.0.0",
            id: "bundle-1",
            chainId: "0x1",
            status: 100,
            atomic: false,
          },
        }),
      }),
      { outcome: "result", value: { id: "bundle-1" } },
    );
    for (const [outcome, code] of [
      ["duplicate", 5720],
      ["review-rejected", 4001],
    ] as const) {
      const result = await resolveWalletCallTransportRequest(snapshot.request, {
        ...base,
        executeSendCalls: async () => ({ outcome }),
      });
      assert.equal(result.outcome, "error");
      if (result.outcome === "error") assert.equal(result.code, code);
    }
  });
});
