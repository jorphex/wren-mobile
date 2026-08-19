import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AssetPortfolioPriceValidationError,
  createAssetPortfolioPriceObservation,
  revalidateAssetPortfolioPriceObservation,
} from "./assetPortfolioPrice";

const CHAIN_ID = "eip155:1";
const NATIVE_ID = `${CHAIN_ID}/native`;
const TOKEN_ID = `${CHAIN_ID}/erc20:0x${"1".repeat(40)}`;

function readyInput() {
  return {
    chainId: CHAIN_ID,
    observedAtMs: 1_787_112_710_000,
    entries: [
      {
        assetId: NATIVE_ID,
        kind: "native" as const,
        phase: "priced" as const,
        currentUsdMicrodollars: 2_000_000_000n,
        previousUsdMicrodollars: 1_900_000_000n,
      },
      {
        assetId: TOKEN_ID,
        kind: "erc20" as const,
        phase: "missing" as const,
      },
    ],
  };
}

function expectInvalid(candidate: unknown): void {
  assert.throws(
    () => revalidateAssetPortfolioPriceObservation(candidate),
    AssetPortfolioPriceValidationError,
  );
}

describe("asset portfolio price evidence", () => {
  test("constructs deeply frozen fixed-source priced and missing evidence", () => {
    const result = createAssetPortfolioPriceObservation(readyInput());

    assert.deepEqual(result, {
      kind: "asset-portfolio-price-observation",
      version: 1,
      chainId: CHAIN_ID,
      source: "defillama",
      trust: "third-party-unverified",
      observedAtMs: 1_787_112_710_000,
      entries: readyInput().entries,
    });
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.entries), true);
    assert.equal(result.entries.every(Object.isFrozen), true);
  });

  test("constructs explicit all-asset unavailable evidence without a clock", () => {
    const result = createAssetPortfolioPriceObservation({
      chainId: CHAIN_ID,
      observedAtMs: null,
      entries: [
        {
          assetId: NATIVE_ID,
          kind: "native",
          phase: "unavailable",
          reason: "unsupported-chain",
        },
        {
          assetId: TOKEN_ID,
          kind: "erc20",
          phase: "unavailable",
          reason: "unsupported-chain",
        },
      ],
    });

    assert.equal(result.observedAtMs, null);
    assert.equal(result.entries[1]?.phase, "unavailable");
  });

  test("rejects mixed availability, duplicate identities, and non-native first entries", () => {
    const mixed = readyInput();
    mixed.observedAtMs = null as unknown as number;
    assert.throws(
      () => createAssetPortfolioPriceObservation(mixed),
      AssetPortfolioPriceValidationError,
    );

    const duplicate = readyInput();
    duplicate.entries[1] = {
      ...duplicate.entries[0]!,
      kind: "erc20",
    } as (typeof duplicate.entries)[number];
    assert.throws(
      () => createAssetPortfolioPriceObservation(duplicate),
      AssetPortfolioPriceValidationError,
    );

    const wrongOrder = readyInput();
    wrongOrder.entries.reverse();
    assert.throws(
      () => createAssetPortfolioPriceObservation(wrongOrder),
      AssetPortfolioPriceValidationError,
    );
  });

  test("rejects invalid prices, identities, embellishment, and forged provenance", () => {
    for (const price of [0n, -1n, 1_000_000_000_000_001n]) {
      const input = readyInput();
      input.entries[0] = {
        ...input.entries[0]!,
        currentUsdMicrodollars: price,
      } as (typeof input.entries)[number];
      assert.throws(
        () => createAssetPortfolioPriceObservation(input),
        AssetPortfolioPriceValidationError,
      );
    }

    expectInvalid({
      ...createAssetPortfolioPriceObservation(readyInput()),
      source: "caller",
    });
    expectInvalid({
      ...createAssetPortfolioPriceObservation(readyInput()),
      extra: true,
    });
    const zeroToken = readyInput();
    zeroToken.entries[1] = {
      assetId: `${CHAIN_ID}/erc20:0x${"0".repeat(40)}`,
      kind: "erc20",
      phase: "missing",
    };
    assert.throws(
      () => createAssetPortfolioPriceObservation(zeroToken),
      AssetPortfolioPriceValidationError,
    );
  });

  test("revalidation returns newly owned entries without consulting getters", () => {
    const source = createAssetPortfolioPriceObservation(readyInput());
    const entry = { ...source.entries[0] };
    const candidate = {
      ...source,
      entries: [entry, { ...source.entries[1] }],
    };
    const rebuilt = revalidateAssetPortfolioPriceObservation(candidate);

    assert.deepEqual(rebuilt, source);
    assert.notEqual(rebuilt, candidate);
    assert.notEqual(rebuilt.entries, candidate.entries);
    assert.notEqual(rebuilt.entries[0], entry);

    Object.defineProperty(candidate, "source", {
      enumerable: true,
      get() {
        throw new Error("must not run");
      },
    });
    expectInvalid(candidate);
  });

  test("maps revoked and oversized hostile arrays to the stable error", () => {
    const revoked = Proxy.revocable(readyInput(), {});
    revoked.revoke();
    expectInvalid(revoked.proxy);

    let ownKeys = 0;
    const entries = new Proxy([], {
      getOwnPropertyDescriptor(target, property) {
        if (property === "length") {
          return { configurable: false, enumerable: false, value: 1_000_000 };
        }
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
      ownKeys() {
        ownKeys += 1;
        throw new Error("must fast-fail");
      },
    });
    assert.throws(
      () =>
        createAssetPortfolioPriceObservation({
          chainId: CHAIN_ID,
          observedAtMs: 1,
          entries,
        }),
      AssetPortfolioPriceValidationError,
    );
    assert.equal(ownKeys, 0);
  });
});
