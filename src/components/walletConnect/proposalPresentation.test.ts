import assert from "node:assert/strict";
import test from "node:test";

import {
  grantedWalletConnectValues,
  presentWalletConnectMethod,
  ungrantedWalletConnectValues,
} from "./proposalPresentation";

test("presents known wallet methods in concise plain language", () => {
  assert.equal(presentWalletConnectMethod("personal_sign"), "Sign message");
  assert.equal(presentWalletConnectMethod("wallet_watchAsset"), "Add token");
  assert.equal(
    presentWalletConnectMethod("wallet_requestPermissions"),
    "Request session permissions",
  );
  assert.equal(presentWalletConnectMethod("unknown_method"), "unknown_method");
});

test("keeps requested-but-ungranted permissions explicit", () => {
  assert.deepEqual(
    ungrantedWalletConnectValues(["eip155:1", "eip155:10"], ["eip155:1"]),
    ["eip155:10"],
  );
});

test("shows only requested capabilities that Wren can actually grant", () => {
  const requested = [
    "eth_accounts",
    "personal_sign",
    "wallet_addEthereumChain",
  ];
  const grantable = ["eth_accounts", "eth_sendTransaction"];

  assert.deepEqual(grantedWalletConnectValues(requested, grantable), [
    "eth_accounts",
  ]);
  assert.deepEqual(ungrantedWalletConnectValues(requested, grantable), [
    "personal_sign",
    "wallet_addEthereumChain",
  ]);
});
