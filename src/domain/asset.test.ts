import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createErc20BalanceSnapshot,
  createUnverifiedErc20AssetDefinition,
  parseErc20BalanceOfResult,
  revalidateErc20AssetDefinition,
  revalidateErc20BalanceSnapshot,
  type Erc20BalanceSnapshotInput,
  type UnverifiedErc20AssetDefinitionInput,
} from "./asset";

const contractAddress = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const accountAddress = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const blockHash = `0x${"ab".repeat(32)}` as const;

function definitionInput(): UnverifiedErc20AssetDefinitionInput {
  return {
    chainId: "eip155:1",
    contractAddress,
    name: " USD Coin ",
    symbol: " USDC ",
    decimals: 6,
  };
}

function snapshotInput(): Erc20BalanceSnapshotInput {
  return {
    definition: createUnverifiedErc20AssetDefinition(definitionInput()),
    accountAddress,
    baseUnits: 123_456_789n,
    anchor: { number: 20_000_000n, hash: blockHash },
    retrievedAtMs: 1_700_000_000_000,
  };
}

describe("ERC-20 asset domain", () => {
  test("creates a chain-scoped unverified definition with fixed provenance", () => {
    const definition = createUnverifiedErc20AssetDefinition(definitionInput());

    assert.deepEqual(definition, {
      kind: "erc20",
      assetId: "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
      chainId: "eip155:1",
      contractAddress,
      name: "USD Coin",
      symbol: "USDC",
      decimals: 6,
      metadataTrust: "local-unverified",
    });
    assert.equal(Object.isFrozen(definition), true);

    const otherChain = createUnverifiedErc20AssetDefinition({
      ...definitionInput(),
      chainId: "eip155:10",
    });
    assert.notEqual(otherChain.assetId, definition.assetId);
  });

  test("accepts bounded visible Unicode and counts code points", () => {
    const definition = createUnverifiedErc20AssetDefinition({
      ...definitionInput(),
      name: "Æther " + "🪶".repeat(122),
      symbol: "Ξ",
    });
    assert.equal(Array.from(definition.name).length, 128);
    assert.equal(definition.symbol, "Ξ");
  });

  test("rejects unsafe, empty, and oversized presentation metadata", () => {
    for (const name of [
      "",
      "   ",
      "bad\u0000name",
      "bad\u202ename",
      "bad\u2028name",
      "bad\ud800name",
      "bad\uFDD0",
      "x".repeat(129),
      "x".repeat(1_000_000),
    ]) {
      assert.throws(() =>
        createUnverifiedErc20AssetDefinition({
          ...definitionInput(),
          name,
        }),
      );
    }
    assert.throws(() =>
      createUnverifiedErc20AssetDefinition({
        ...definitionInput(),
        symbol: "x".repeat(33),
      }),
    );
    for (const decimals of [-1, 1.5, 256, Number.NaN]) {
      assert.throws(() =>
        createUnverifiedErc20AssetDefinition({
          ...definitionInput(),
          decimals,
        }),
      );
    }
  });

  test("requires canonical identities and a nonzero checksummed contract", () => {
    for (const invalid of [
      { ...definitionInput(), chainId: "eip155:01" },
      { ...definitionInput(), chainId: "eip155:0" },
      { ...definitionInput(), contractAddress: contractAddress.toLowerCase() },
      {
        ...definitionInput(),
        contractAddress: "0x0000000000000000000000000000000000000000",
      },
      {
        ...definitionInput(),
        contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB49",
      },
    ]) {
      assert.throws(() => createUnverifiedErc20AssetDefinition(invalid));
    }
  });

  test("strictly captures input shapes without invoking ordinary getters", () => {
    const proxy = new Proxy(definitionInput(), {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.equal(createUnverifiedErc20AssetDefinition(proxy).symbol, "USDC");

    const accessor = { ...definitionInput() };
    Object.defineProperty(accessor, "symbol", {
      enumerable: true,
      get: () => "USDC",
    });
    assert.throws(() => createUnverifiedErc20AssetDefinition(accessor));
    assert.throws(() =>
      createUnverifiedErc20AssetDefinition({
        ...definitionInput(),
        extra: true,
      } as unknown as UnverifiedErc20AssetDefinitionInput),
    );
    assert.throws(() =>
      createUnverifiedErc20AssetDefinition(
        Object.assign(Object.create(null), definitionInput(), {
          [Symbol("hidden")]: true,
        }) as UnverifiedErc20AssetDefinitionInput,
      ),
    );
    assert.throws(() =>
      createUnverifiedErc20AssetDefinition(
        new (class {
          chainId = definitionInput().chainId;
          contractAddress = definitionInput().contractAddress;
          name = definitionInput().name;
          symbol = definitionInput().symbol;
          decimals = definitionInput().decimals;
        })(),
      ),
    );
  });

  test("revalidates definitions and rejects forged fixed or canonical fields", () => {
    const definition = createUnverifiedErc20AssetDefinition(definitionInput());
    const rebuilt = revalidateErc20AssetDefinition(definition);
    assert.deepEqual(rebuilt, definition);
    assert.notEqual(rebuilt, definition);

    for (const forged of [
      { ...definition, metadataTrust: "reviewed-local" },
      { ...definition, assetId: `${definition.assetId}-forged` },
      { ...definition, kind: "native" },
      { ...definition, name: ` ${definition.name}` },
      {
        ...definition,
        contractAddress: definition.contractAddress.toLowerCase(),
      },
    ]) {
      assert.throws(() => revalidateErc20AssetDefinition(forged));
    }
  });

  test("decodes only one exact lowercase ABI uint256 word", () => {
    assert.equal(parseErc20BalanceOfResult(`0x${"00".repeat(32)}`), 0n);
    assert.equal(
      parseErc20BalanceOfResult(`0x${"ff".repeat(32)}`),
      (1n << 256n) - 1n,
    );
    assert.equal(parseErc20BalanceOfResult(`0x${"00".repeat(31)}01`), 1n);

    for (const invalid of [
      null,
      0n,
      "0x0",
      `0x${"00".repeat(31)}`,
      `0x${"00".repeat(33)}`,
      `0X${"00".repeat(32)}`,
      `0x${"AA".repeat(32)}`,
      `0x${"gg".repeat(32)}`,
      `0x${"0".repeat(1_000_000)}`,
    ]) {
      assert.throws(() => parseErc20BalanceOfResult(invalid));
    }
  });

  test("creates and revalidates a deeply frozen, newly owned snapshot", () => {
    const input = snapshotInput();
    const snapshot = createErc20BalanceSnapshot(input);
    assert.deepEqual(snapshot, input);
    assert.notEqual(snapshot.definition, input.definition);
    assert.notEqual(snapshot.anchor, input.anchor);
    assert.equal(Object.isFrozen(snapshot), true);
    assert.equal(Object.isFrozen(snapshot.definition), true);
    assert.equal(Object.isFrozen(snapshot.anchor), true);

    const rebuilt = revalidateErc20BalanceSnapshot(snapshot);
    assert.deepEqual(rebuilt, snapshot);
    assert.notEqual(rebuilt, snapshot);
    assert.notEqual(rebuilt.definition, snapshot.definition);
    assert.notEqual(rebuilt.anchor, snapshot.anchor);
  });

  test("rejects forged identity, amount, block, time, and snapshot shapes", () => {
    const input = snapshotInput();
    for (const invalid of [
      { ...input, accountAddress: accountAddress.toLowerCase() },
      {
        ...input,
        accountAddress: "0x0000000000000000000000000000000000000000",
      },
      { ...input, baseUnits: -1n },
      { ...input, baseUnits: 1n << 256n },
      { ...input, anchor: { ...input.anchor, number: -1n } },
      { ...input, anchor: { ...input.anchor, number: 1n << 256n } },
      { ...input, anchor: { ...input.anchor, hash: blockHash.toUpperCase() } },
      { ...input, anchor: { ...input.anchor, extra: true } },
      { ...input, retrievedAtMs: -1 },
      { ...input, retrievedAtMs: Number.MAX_SAFE_INTEGER },
      { ...input, extra: true },
    ]) {
      assert.throws(() => revalidateErc20BalanceSnapshot(invalid));
    }

    const accessor = { ...input } as Record<string, unknown>;
    Object.defineProperty(accessor, "baseUnits", {
      enumerable: true,
      get: () => 0n,
    });
    assert.throws(() => revalidateErc20BalanceSnapshot(accessor));

    const hostile = new Proxy(input, {
      ownKeys() {
        throw new Error("hostile proxy");
      },
    });
    assert.throws(() => revalidateErc20BalanceSnapshot(hostile));
  });

  test("captures a snapshot proxy without ordinary property reads", () => {
    const input = snapshotInput();
    const proxy = new Proxy(input, {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.deepEqual(revalidateErc20BalanceSnapshot(proxy), input);
  });
});
