import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createNativeAssetPriceObservation,
  createUnavailableNativeAssetPrice,
  MAX_NATIVE_ASSET_USD_MICRODOLLARS,
  NativeAssetPriceValidationError,
  nativeAssetId,
  revalidateNativeAssetPriceResult,
} from "./nativeAssetPrice";

const CURRENT = 1_909_604_727n;
const PREVIOUS = 1_892_769_810n;

function observation() {
  return createNativeAssetPriceObservation({
    chainId: "eip155:1",
    currentUsdMicrodollars: CURRENT,
    previousUsdMicrodollars: PREVIOUS,
    observedAtMs: 1_787_112_710_000,
  });
}

function expectInvalid(operation: () => unknown): void {
  assert.throws(operation, (error: unknown) => {
    assert.equal(error instanceof NativeAssetPriceValidationError, true);
    assert.equal(
      (error as NativeAssetPriceValidationError).message,
      "Invalid native asset price result",
    );
    return true;
  });
}

describe("native asset price evidence", () => {
  test("constructs exact frozen fixed-source microdollar evidence", () => {
    const result = observation();
    assert.deepEqual(result, {
      phase: "ready",
      chainId: "eip155:1",
      assetId: "eip155:1/native",
      source: "defillama",
      trust: "third-party-unverified",
      currentUsdMicrodollars: CURRENT,
      previousUsdMicrodollars: PREVIOUS,
      observedAtMs: 1_787_112_710_000,
    });
    assert.equal(Object.isFrozen(result), true);
    assert.equal(nativeAssetId("eip155:42161"), "eip155:42161/native");
  });

  test("omits unavailable historical evidence instead of inventing zero", () => {
    const result = createNativeAssetPriceObservation({
      chainId: "eip155:10",
      currentUsdMicrodollars: CURRENT,
      observedAtMs: 1,
    });
    assert.equal(Object.hasOwn(result, "previousUsdMicrodollars"), false);
    assert.equal(revalidateNativeAssetPriceResult(result).phase, "ready");
  });

  test("constructs explicit frozen testnet and unsupported results", () => {
    assert.deepEqual(
      createUnavailableNativeAssetPrice("eip155:11155111", "testnet"),
      {
        phase: "unavailable",
        chainId: "eip155:11155111",
        assetId: "eip155:11155111/native",
        reason: "testnet",
      },
    );
    const unsupported = createUnavailableNativeAssetPrice(
      "eip155:56",
      "unsupported-chain",
    );
    assert.equal(Object.isFrozen(unsupported), true);
    assert.deepEqual(
      revalidateNativeAssetPriceResult(unsupported),
      unsupported,
    );
  });

  test("rejects noncanonical identities, embellishment, and spoofed provenance", () => {
    for (const candidate of [
      { ...observation(), chainId: "eip155:01" },
      { ...observation(), assetId: "eip155:10/native" },
      { ...observation(), source: "caller" },
      { ...observation(), trust: "verified" },
      { ...observation(), extra: true },
      { ...observation(), phase: "other" },
      {
        ...createUnavailableNativeAssetPrice("eip155:1", "unsupported-chain"),
        reason: "offline",
      },
    ]) {
      expectInvalid(() => revalidateNativeAssetPriceResult(candidate));
    }
  });

  test("enforces positive bounded integers and safe observation times", () => {
    for (const currentUsdMicrodollars of [
      0n,
      -1n,
      MAX_NATIVE_ASSET_USD_MICRODOLLARS + 1n,
      1,
    ]) {
      expectInvalid(() =>
        createNativeAssetPriceObservation({
          chainId: "eip155:1",
          currentUsdMicrodollars: currentUsdMicrodollars as bigint,
          observedAtMs: 1,
        }),
      );
    }
    for (const observedAtMs of [-1, 1.5, Number.MAX_SAFE_INTEGER, Number.NaN]) {
      expectInvalid(() =>
        createNativeAssetPriceObservation({
          chainId: "eip155:1",
          currentUsdMicrodollars: 1n,
          observedAtMs,
        }),
      );
    }
  });

  test("captures proxies once and returns newly owned evidence", () => {
    const source = observation();
    const reads = new Map<PropertyKey, number>();
    const proxy = new Proxy(source, {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
      getOwnPropertyDescriptor(target, key) {
        reads.set(key, (reads.get(key) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const rebuilt = revalidateNativeAssetPriceResult(proxy);
    assert.deepEqual(rebuilt, source);
    assert.notEqual(rebuilt, source);
    for (const count of reads.values()) assert.equal(count, 1);
  });

  test("maps accessor and revoked proxies to one stable validation error", () => {
    const accessor = { ...observation() };
    Object.defineProperty(accessor, "assetId", {
      enumerable: true,
      get: () => "eip155:1/native",
    });
    expectInvalid(() => revalidateNativeAssetPriceResult(accessor));

    const { proxy, revoke } = Proxy.revocable(observation(), {});
    revoke();
    expectInvalid(() => revalidateNativeAssetPriceResult(proxy));
  });

  test("unconditionally remaps a trap-thrown exported validation error", () => {
    const spoofed = new NativeAssetPriceValidationError();
    Object.assign(spoofed, {
      code: "caller-controlled",
      secret: "remote text",
    });
    const proxy = new Proxy(observation(), {
      ownKeys() {
        throw spoofed;
      },
    });
    let thrown: unknown;
    try {
      revalidateNativeAssetPriceResult(proxy);
    } catch (error) {
      thrown = error;
    }
    assert.equal(thrown instanceof NativeAssetPriceValidationError, true);
    assert.notEqual(thrown, spoofed);
    assert.equal(Object.hasOwn(thrown as object, "code"), false);
    assert.equal(Object.hasOwn(thrown as object, "secret"), false);
  });
});
