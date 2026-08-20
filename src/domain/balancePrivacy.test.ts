import assert from "node:assert/strict";
import test from "node:test";

import {
  BalancePrivacyValidationError,
  revalidateBalancePrivacyPreference,
  revalidateBalancePrivacyScope,
} from "./balancePrivacy";

const scope = Object.freeze({
  accountId:
    `local:${"ab".repeat(16)}:0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045`.toLowerCase(),
  chainId: "eip155:1",
  assetId: "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
});

test("balance privacy accepts only strict ERC-20 account-chain scopes", () => {
  assert.deepEqual(revalidateBalancePrivacyScope(scope), scope);
  assert.equal(revalidateBalancePrivacyPreference("hidden"), "hidden");
  assert.equal(revalidateBalancePrivacyPreference("visible"), "visible");
  for (const invalid of [
    { ...scope, assetId: "eip155:1/native" },
    {
      ...scope,
      assetId: "eip155:1/erc20:0x0000000000000000000000000000000000000000",
    },
    { ...scope, chainId: "eip155:10" },
    { ...scope, extra: true },
  ]) {
    assert.throws(
      () => revalidateBalancePrivacyScope(invalid),
      BalancePrivacyValidationError,
    );
  }
});
