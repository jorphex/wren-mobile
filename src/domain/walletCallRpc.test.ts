import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  parseWalletCallCapabilitiesParams,
  parseWalletCallStatusParams,
  walletCallCapabilitiesResult,
  WalletCallRpcError,
} from "./walletCallRpc";

const address = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";

describe("wallet-call RPC control methods", () => {
  test("accepts one bounded status id and rejects malformed arrays", () => {
    assert.equal(parseWalletCallStatusParams(["bundle-1"]), "bundle-1");
    for (const candidate of [[], ["id", "extra"], [""], [1], null]) {
      assert.throws(
        () => parseWalletCallStatusParams(candidate),
        (error) =>
          error instanceof WalletCallRpcError &&
          error.code === "invalid-params",
      );
    }
  });

  test("binds capability queries to the selected address and canonical chains", () => {
    assert.deepEqual(
      parseWalletCallCapabilitiesParams(
        [address.toLowerCase(), ["0x1", "0xaa36a7"]],
        address,
      ),
      { address, chainIds: ["0x1", "0xaa36a7"] },
    );
    assert.throws(
      () =>
        parseWalletCallCapabilitiesParams(
          ["0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB"],
          address,
        ),
      (error) =>
        error instanceof WalletCallRpcError && error.code === "unauthorized",
    );
    for (const chain of ["0x01", "0x0", "0xA", "1", "0x"] as const) {
      assert.throws(() =>
        parseWalletCallCapabilitiesParams([address, [chain]], address),
      );
    }
  });

  test("reports only requested authorized chains as non-atomic", () => {
    const query = parseWalletCallCapabilitiesParams(
      [address, ["0xaa36a7", "0x2"]],
      address,
    );
    assert.deepEqual(
      walletCallCapabilitiesResult(
        ["eip155:1", "eip155:11155111", "solana:mainnet"],
        query,
      ),
      {
        "0xaa36a7": { atomic: { status: "unsupported" } },
      },
    );
  });
});
