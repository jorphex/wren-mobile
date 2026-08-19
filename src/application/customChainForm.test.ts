import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  MAX_CHAIN_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
} from "../domain/chain";
import { validateCustomChainForm } from "./customChainForm";

const valid = () => ({
  chainNumber: "31337",
  name: "Local chain",
  currencyName: "Local Ether",
  symbol: "LETH",
  decimals: "18",
  explorer: "https://explorer.example/",
  rpcUrl: "https://rpc.example/",
  testnet: true,
});

describe("custom network form", () => {
  test("constructs an exact domain chain from valid fields", () => {
    const result = validateCustomChainForm(valid());
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.chain.id, "eip155:31337");
      assert.equal(result.chain.nativeCurrency.decimals, 18);
      assert.ok(Object.isFrozen(result.chain));
    }
  });

  test("maps uint256, decimals, and text bounds to their fields", () => {
    const maximum = ((1n << 256n) - 1n).toString();
    assert.equal(
      validateCustomChainForm({ ...valid(), chainNumber: maximum }).ok,
      true,
    );
    const overflow = validateCustomChainForm({
      ...valid(),
      chainNumber: (1n << 256n).toString(),
    });
    assert.deepEqual(overflow.ok ? null : overflow.field, "chainNumber");
    assert.equal(
      validateCustomChainForm({ ...valid(), decimals: "255" }).ok,
      true,
    );
    const decimals = validateCustomChainForm({ ...valid(), decimals: "256" });
    assert.equal(decimals.ok ? null : decimals.field, "decimals");
    assert.equal(
      validateCustomChainForm({
        ...valid(),
        name: "n".repeat(MAX_CHAIN_NAME_LENGTH),
      }).ok,
      true,
    );
    const name = validateCustomChainForm({
      ...valid(),
      name: "n".repeat(MAX_CHAIN_NAME_LENGTH + 1),
    });
    assert.equal(name.ok ? null : name.field, "name");
    const symbol = validateCustomChainForm({
      ...valid(),
      symbol: "S".repeat(MAX_NATIVE_CURRENCY_SYMBOL_LENGTH + 1),
    });
    assert.equal(symbol.ok ? null : symbol.field, "symbol");
  });

  test("requires canonical HTTPS endpoint fields", () => {
    const rpc = validateCustomChainForm({
      ...valid(),
      rpcUrl: "http://rpc.example/",
    });
    assert.equal(rpc.ok ? null : rpc.field, "rpcUrl");
    const explorer = validateCustomChainForm({
      ...valid(),
      explorer: "https://user@example.com/",
    });
    assert.equal(explorer.ok ? null : explorer.field, "explorer");
  });
});
