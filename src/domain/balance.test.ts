import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createNativeBalanceSnapshot,
  formatBaseUnits,
  parseEthereumQuantity,
  type EthereumBlockReferenceInput,
  type NativeBalanceSnapshotInput,
} from "./balance";

const validInput = (): NativeBalanceSnapshotInput => ({
  address: " 0x000000000000000000000000000000000000dEaD ",
  chainId: "eip155:1",
  quantity: "0xde0b6b3a7640000",
  currencySymbol: " ETH ",
  currencyDecimals: 18,
  block: "latest",
  retrievedAtMs: 1_700_000_000_000,
});

describe("Ethereum native balances", () => {
  test("parses only canonical uint256 JSON-RPC quantities", () => {
    assert.equal(parseEthereumQuantity("0x0"), 0n);
    assert.equal(parseEthereumQuantity("0xa"), 10n);
    assert.equal(
      parseEthereumQuantity(`0x${"f".repeat(64)}`),
      (1n << 256n) - 1n,
    );

    for (const invalid of [
      null,
      0,
      "0x",
      "0x00",
      "0X1",
      "0xA",
      "0x-1",
      "0x1 ",
      "1",
      `0x1${"0".repeat(64)}`,
    ]) {
      assert.throws(() => parseEthereumQuantity(invalid));
    }
  });

  test("creates an immutable snapshot bound to canonical public context", () => {
    const snapshot = createNativeBalanceSnapshot(validInput());

    assert.deepEqual(snapshot, {
      address: "0x000000000000000000000000000000000000dEaD",
      chainId: "eip155:1",
      baseUnits: 1_000_000_000_000_000_000n,
      currencySymbol: "ETH",
      currencyDecimals: 18,
      block: { kind: "tag", tag: "latest" },
      retrievedAtMs: 1_700_000_000_000,
    });
    assert.equal(Object.isFrozen(snapshot), true);
    assert.equal(Object.isFrozen(snapshot.block), true);

    const numbered = createNativeBalanceSnapshot({
      ...validInput(),
      block: "0x10",
    });
    assert.deepEqual(numbered.block, { kind: "number", number: 16n });
  });

  test("rejects malformed identity, currency, block, and time metadata", () => {
    const invalidInputs: NativeBalanceSnapshotInput[] = [
      { ...validInput(), address: "0x1234" },
      { ...validInput(), chainId: "eip155:01" },
      { ...validInput(), quantity: "0x00" },
      { ...validInput(), currencySymbol: "ET\u202eH" },
      { ...validInput(), currencySymbol: " ".repeat(33) },
      { ...validInput(), currencyDecimals: 256 },
      { ...validInput(), currencyDecimals: 1.5 },
      { ...validInput(), block: "0x00" },
      {
        ...validInput(),
        block: "unsafe" as EthereumBlockReferenceInput,
      },
      { ...validInput(), retrievedAtMs: -1 },
      { ...validInput(), retrievedAtMs: Number.NaN },
      { ...validInput(), retrievedAtMs: Number.MAX_SAFE_INTEGER },
    ];
    for (const invalid of invalidInputs) {
      assert.throws(() => createNativeBalanceSnapshot(invalid));
    }
  });

  test("rejects extra fields, accessors, and non-plain untrusted input", () => {
    assert.throws(() =>
      createNativeBalanceSnapshot({
        ...validInput(),
        stale: true,
      } as unknown as NativeBalanceSnapshotInput),
    );

    const accessor = validInput() as NativeBalanceSnapshotInput & {
      quantity: string;
    };
    Object.defineProperty(accessor, "quantity", {
      get: () => "0x0",
      enumerable: true,
    });
    assert.throws(() => createNativeBalanceSnapshot(accessor));

    assert.throws(() =>
      createNativeBalanceSnapshot(
        new (class {
          address = validInput().address;
          chainId = validInput().chainId;
          quantity = validInput().quantity;
          currencySymbol = validInput().currencySymbol;
          currencyDecimals = validInput().currencyDecimals;
          block = validInput().block;
          retrievedAtMs = validInput().retrievedAtMs;
        })() as NativeBalanceSnapshotInput,
      ),
    );
  });

  test("formats base units exactly without floating point or locale rules", () => {
    assert.equal(formatBaseUnits(0n, 18), "0");
    assert.equal(formatBaseUnits(1n, 18), "0.000000000000000001");
    assert.equal(formatBaseUnits(1_000_000_000_000_000_000n, 18), "1");
    assert.equal(formatBaseUnits(1_230_000n, 6), "1.23");
    assert.equal(formatBaseUnits(12_345n, 0), "12345");
    assert.equal(
      formatBaseUnits((1n << 256n) - 1n, 18),
      "115792089237316195423570985008687907853269984665640564039457.584007913129639935",
    );

    assert.throws(() => formatBaseUnits(-1n, 18));
    assert.throws(() => formatBaseUnits(1n << 256n, 18));
    assert.throws(() => formatBaseUnits(1n, 256));
  });
});
