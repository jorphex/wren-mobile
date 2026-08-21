import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createSecretAccount } from "./account";
import { createEvmChain } from "./chain";
import { createWalletCallIntent } from "./walletCallIntent";
import {
  createWalletCallBundleReviewRequest,
  verifyWalletCallBundleReviewResult,
} from "./walletCallNative";

const signer = createSecretAccount({
  type: "seed",
  address: "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: "m/44'/60'/0'/0/0",
});
const chain = createEvmChain({
  id: "eip155:1",
  name: "Mainnet",
  testnet: false,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcEndpoints: [{ id: "rpc-1", url: "https://rpc.example", enabled: true }],
  source: "builtin",
  enabled: true,
});
const intent = createWalletCallIntent(
  {
    requestIdentity: `${"a".repeat(64)}:7`,
    approvedChainId: "eip155:1",
    approvedAccount: signer.address,
    expiresAt: 1_800_000_060,
  },
  [
    {
      version: "2.0.0",
      chainId: "0x1",
      from: signer.address,
      atomicRequired: false,
      calls: [
        { to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB", value: "0x1" },
      ],
    },
  ],
  1_800_000_000,
);

describe("native wallet-call session boundary", () => {
  test("builds a bounded exact bundle and validates its opaque session", () => {
    const request = createWalletCallBundleReviewRequest({
      intent,
      signer,
      chain,
      requesterLabel: "Example app",
      requesterUrl: "https://example.com",
      nowMs: 1_800_000_000_000,
    });
    assert.equal(request.calls.length, 1);
    assert.equal(request.atomic, false);
    assert.deepEqual(
      verifyWalletCallBundleReviewResult(request, {
        outcome: "approved",
        identity: intent.identity,
        sessionId: `wcs:${"1".repeat(32)}`,
      }),
      {
        outcome: "approved",
        identity: intent.identity,
        sessionId: `wcs:${"1".repeat(32)}`,
      },
    );
  });

  test("rejects a mismatched identity or malformed session", () => {
    const request = createWalletCallBundleReviewRequest({
      intent,
      signer,
      chain,
      requesterLabel: "Example app",
      requesterUrl: null,
      nowMs: 1_800_000_000_000,
    });
    assert.throws(() =>
      verifyWalletCallBundleReviewResult(request, {
        outcome: "approved",
        identity: "other",
        sessionId: `wcs:${"1".repeat(32)}`,
      }),
    );
    assert.throws(() =>
      verifyWalletCallBundleReviewResult(request, {
        outcome: "approved",
        identity: intent.identity,
        sessionId: "session-1",
      }),
    );
  });
});
