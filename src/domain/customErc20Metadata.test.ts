import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createUnverifiedErc20AssetDefinition } from "./asset";
import {
  createCustomErc20MetadataObservation,
  revalidateCustomErc20MetadataObservation,
  type CustomErc20MetadataObservationInput,
} from "./customErc20Metadata";

const definition = createUnverifiedErc20AssetDefinition({
  chainId: "eip155:1",
  contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  name: "USD Coin",
  symbol: "USDC",
  decimals: 6,
});

function input(): CustomErc20MetadataObservationInput {
  return {
    definition,
    totalSupplyBaseUnits: 1_000_000n,
    configFingerprint: `0x${"ab".repeat(32)}`,
    anchor: { number: 20_000_000n, hash: `0x${"cd".repeat(32)}` },
    observedAtMs: 1_700_000_000_000,
  };
}

describe("custom ERC-20 metadata evidence domain", () => {
  test("creates fixed non-authorizing evidence and pins its semantic fingerprint", () => {
    const observation = createCustomErc20MetadataObservation(input());

    assert.deepEqual(observation, {
      kind: "custom-erc20-metadata-observation",
      version: 1,
      confirmable: false,
      definition,
      metadataTrust: "local-unverified",
      source: "configured-rpc-observation",
      totalSupplyBaseUnits: 1_000_000n,
      configFingerprint: `0x${"ab".repeat(32)}`,
      anchor: { number: 20_000_000n, hash: `0x${"cd".repeat(32)}` },
      observedAtMs: 1_700_000_000_000,
      evidenceFingerprint:
        "0x9974c96c2887def8ad0cc824c02d15fba47926a610d1418363e123ef29e7291d",
    });
    assert.equal(Object.isFrozen(observation), true);
    assert.equal(Object.isFrozen(observation.definition), true);
    assert.equal(Object.isFrozen(observation.anchor), true);
    assert.notEqual(observation.definition, definition);
    assert.notEqual(observation.anchor, input().anchor);
  });

  test("revalidates into a newly owned deeply frozen snapshot", () => {
    const observation = createCustomErc20MetadataObservation(input());
    const rebuilt = revalidateCustomErc20MetadataObservation(observation);

    assert.deepEqual(rebuilt, observation);
    assert.notEqual(rebuilt, observation);
    assert.notEqual(rebuilt.definition, observation.definition);
    assert.notEqual(rebuilt.anchor, observation.anchor);
    assert.equal(Object.isFrozen(rebuilt), true);
  });

  test("rejects forged authority, provenance, identity, and fingerprint fields", () => {
    const observation = createCustomErc20MetadataObservation(input());
    for (const candidate of [
      { ...observation, confirmable: true },
      { ...observation, version: 2 },
      { ...observation, metadataTrust: "reviewed" },
      { ...observation, source: "caller" },
      { ...observation, evidenceFingerprint: `0x${"00".repeat(32)}` },
      {
        ...observation,
        definition: { ...observation.definition, assetId: "forged" },
      },
      { ...observation, extra: true },
    ]) {
      assert.throws(() => revalidateCustomErc20MetadataObservation(candidate));
    }
  });

  test("binds every semantic field into the fingerprint", () => {
    const baseline = createCustomErc20MetadataObservation(input());
    const variants: CustomErc20MetadataObservationInput[] = [
      { ...input(), totalSupplyBaseUnits: 1_000_001n },
      { ...input(), configFingerprint: `0x${"ac".repeat(32)}` },
      { ...input(), anchor: { ...input().anchor, number: 20_000_001n } },
      { ...input(), observedAtMs: input().observedAtMs + 1 },
      {
        ...input(),
        definition: createUnverifiedErc20AssetDefinition({
          chainId: definition.chainId,
          contractAddress: definition.contractAddress,
          name: "USD Coin v2",
          symbol: definition.symbol,
          decimals: definition.decimals,
        }),
      },
    ];
    for (const variant of variants) {
      assert.notEqual(
        createCustomErc20MetadataObservation(variant).evidenceFingerprint,
        baseline.evidenceFingerprint,
      );
    }
  });

  test("rejects malformed bounds and exact shapes", () => {
    for (const candidate of [
      { ...input(), totalSupplyBaseUnits: -1n },
      { ...input(), totalSupplyBaseUnits: 1n << 256n },
      { ...input(), configFingerprint: "0x12" },
      { ...input(), anchor: { ...input().anchor, number: -1n } },
      { ...input(), anchor: { ...input().anchor, extra: true } },
      { ...input(), observedAtMs: -1 },
      { ...input(), observedAtMs: Number.MAX_SAFE_INTEGER },
      { ...input(), extra: true },
    ]) {
      assert.throws(() =>
        createCustomErc20MetadataObservation(
          candidate as CustomErc20MetadataObservationInput,
        ),
      );
    }
  });

  test("captures data descriptors without ordinary reads", () => {
    const proxy = new Proxy(input(), {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.equal(
      createCustomErc20MetadataObservation(proxy).definition.symbol,
      "USDC",
    );

    const accessor = { ...input() } as Record<string, unknown>;
    Object.defineProperty(accessor, "observedAtMs", {
      enumerable: true,
      get: () => 1_700_000_000_000,
    });
    assert.throws(() =>
      createCustomErc20MetadataObservation(
        accessor as unknown as CustomErc20MetadataObservationInput,
      ),
    );
    assert.throws(() =>
      createCustomErc20MetadataObservation(
        Object.assign(Object.create(null), input(), {
          [Symbol("hidden")]: true,
        }),
      ),
    );
  });
});
