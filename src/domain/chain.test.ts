import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  canonicalizeEip155ChainId,
  canonicalizeHttpsUrl,
  createEvmChain,
  createEvmNativeCurrency,
  DEFAULT_EVM_CHAINS,
} from "./chain";
import { nativeAssetId } from "./nativeAssetId";

const validInput = () => ({
  id: "eip155:1",
  name: "  Example chain  ",
  nativeCurrency: { name: "  Example coin  ", symbol: " EX ", decimals: 18 },
  explorer: "https://explorer.example",
  rpcEndpoints: [{ id: "rpc-1", url: "https://rpc.example", enabled: true }],
  source: "custom" as const,
  enabled: true,
  testnet: false,
});

describe("EVM chain configuration", () => {
  test("accepts only canonical, non-zero uint256 CAIP-2 EIP-155 identifiers", () => {
    assert.equal(canonicalizeEip155ChainId("eip155:1"), "eip155:1");
    assert.equal(nativeAssetId("eip155:42161"), "eip155:42161/native");
    assert.throws(() => nativeAssetId(`eip155:${"1".repeat(58)}`), {
      name: "NativeAssetPriceValidationError",
    });
    assert.equal(
      canonicalizeEip155ChainId(`eip155:${(1n << 256n) - 1n}`),
      `eip155:${(1n << 256n) - 1n}`,
    );
    for (const invalid of [
      "1",
      "eip155:0",
      "eip155:01",
      "eip155:+1",
      "eip155:1.0",
      `eip155:${1n << 256n}`,
    ]) {
      assert.throws(() => canonicalizeEip155ChainId(invalid));
    }
  });

  test("trims accepted presentation text and rejects dangerous controls and bounds", () => {
    const chain = createEvmChain(validInput());
    assert.equal(chain.name, "Example chain");
    assert.deepEqual(chain.nativeCurrency, {
      name: "Example coin",
      symbol: "EX",
      decimals: 18,
    });

    assert.throws(() =>
      createEvmChain({ ...validInput(), name: "safe\u202Ename" }),
    );
    assert.throws(() =>
      createEvmChain({ ...validInput(), name: "bad\u2028name" }),
    );
    assert.throws(() =>
      createEvmChain({
        ...validInput(),
        nativeCurrency: {
          name: "coin",
          symbol: "E\uFDD0TH",
          decimals: 18,
        },
      }),
    );
    assert.throws(() =>
      createEvmChain({
        ...validInput(),
        nativeCurrency: { name: "coin\u0000", symbol: "EX", decimals: 18 },
      }),
    );
    assert.throws(() =>
      createEvmChain({ ...validInput(), name: "x".repeat(129) }),
    );
    assert.throws(() =>
      createEvmNativeCurrency({
        name: "coin",
        symbol: "X".repeat(33),
        decimals: 18,
      }),
    );
    assert.throws(() =>
      createEvmNativeCurrency({ name: "coin", symbol: "COIN", decimals: 256 }),
    );
    assert.throws(() =>
      createEvmNativeCurrency({ name: "coin", symbol: "COIN", decimals: 1.5 }),
    );
  });

  test("canonicalizes HTTPS URLs and rejects unsafe endpoint and explorer URLs", () => {
    assert.equal(
      canonicalizeHttpsUrl("HTTPS://RPC.Example:443/path"),
      "https://rpc.example/path",
    );
    assert.equal(
      createEvmChain(validInput()).rpcEndpoints[0]?.url,
      "https://rpc.example/",
    );
    for (const url of [
      "http://rpc.example",
      "wss://rpc.example",
      "https://user:password@rpc.example",
      "https://rpc.example/#fragment",
      " https://rpc.example",
    ]) {
      assert.throws(() => canonicalizeHttpsUrl(url));
    }
    assert.throws(() =>
      createEvmChain({
        ...validInput(),
        explorer: "https://user@explorer.example",
      }),
    );
  });

  test("requires one to five ordered, uniquely identified and enabled RPC endpoints", () => {
    const input = validInput();
    assert.throws(() => createEvmChain({ ...input, rpcEndpoints: [] }));
    assert.throws(() =>
      createEvmChain({
        ...input,
        rpcEndpoints: Array.from({ length: 6 }, (_, index) => ({
          id: `rpc-${index}`,
          url: `https://rpc-${index}.example`,
          enabled: true,
        })),
      }),
    );
    assert.throws(() =>
      createEvmChain({
        ...input,
        rpcEndpoints: [
          { id: "same", url: "https://one.example", enabled: true },
          { id: "same", url: "https://two.example", enabled: true },
        ],
      }),
    );
    assert.throws(() =>
      createEvmChain({
        ...input,
        rpcEndpoints: [
          { id: "one", url: "https://rpc.example", enabled: true },
          { id: "two", url: "https://RPC.example:443/", enabled: true },
        ],
      }),
    );
    assert.throws(() =>
      createEvmChain({
        ...input,
        rpcEndpoints: [
          { id: "rpc-1", url: "https://rpc.example", enabled: false },
        ],
      }),
    );

    const chain = createEvmChain({
      ...input,
      rpcEndpoints: [
        { id: "secondary", url: "https://two.example", enabled: false },
        { id: "primary", url: "https://one.example", enabled: true },
      ],
    });
    assert.deepEqual(
      chain.rpcEndpoints.map((endpoint) => endpoint.id),
      ["secondary", "primary"],
    );
  });

  test("deep-freezes created configurations and TVL-ordered defaults", () => {
    const chain = createEvmChain(validInput());
    assert.equal(Object.isFrozen(chain), true);
    assert.equal(Object.isFrozen(chain.nativeCurrency), true);
    assert.equal(Object.isFrozen(chain.rpcEndpoints), true);
    assert.equal(Object.isFrozen(chain.rpcEndpoints[0]), true);

    assert.deepEqual(
      DEFAULT_EVM_CHAINS.map((entry) => entry.id),
      [
        "eip155:1",
        "eip155:8453",
        "eip155:56",
        "eip155:42161",
        "eip155:4663",
        "eip155:137",
        "eip155:43114",
        "eip155:10",
        "eip155:84532",
        "eip155:11155111",
        "eip155:11155420",
      ],
    );
    assert.equal(Object.isFrozen(DEFAULT_EVM_CHAINS), true);
    for (const entry of DEFAULT_EVM_CHAINS) {
      assert.equal(entry.source, "builtin");
      assert.equal(entry.enabled, entry.id === "eip155:1");
      assert.equal(Object.isFrozen(entry), true);
      assert.equal(Object.isFrozen(entry.rpcEndpoints), true);
      assert.match(entry.rpcEndpoints[0]?.url ?? "", /^https:\/\//);
    }
    assert.equal(
      DEFAULT_EVM_CHAINS.find((entry) => entry.id === "eip155:56")
        ?.rpcEndpoints[0]?.url,
      "https://bsc-dataseed.bnbchain.org/",
    );
    assert.equal(
      DEFAULT_EVM_CHAINS.find((entry) => entry.id === "eip155:4663")
        ?.rpcEndpoints[0]?.url,
      "https://rpc.mainnet.chain.robinhood.com/",
    );
  });
});
