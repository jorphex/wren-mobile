import assert from "node:assert/strict";
import test from "node:test";

import {
  grantedWalletConnectValues,
  ungrantedWalletConnectValues,
} from "./proposalPresentation";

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
