import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import { ACTIVE_EARN_CATALOG, EARN_CATALOG } from "../domain/earn";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import {
  createEarnReadOnlyCatalogView,
  freshEarnCatalogMetadata,
  defaultEarnDisplayVariant,
  earnVariantObservation,
  earnVaultExternalUrls,
  formatEarnDuration,
  formatEarnBaseUnits,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
  visibleEarnPositionVariants,
} from "./earnReadOnlyCatalog";

function metadataEvidence(): EarnCatalogMetadataEvidence {
  return Object.freeze({
    phase: "untrusted-earn-catalog-metadata",
    trust: "third-party-unverified",
    source: "yearn-kong",
    catalogVersion: 2,
    fetchedAtMs: 123,
    products: Object.freeze(
      ACTIVE_EARN_CATALOG.map((vault) =>
        Object.freeze({
          vaultId: vault.id,
          chainId: vault.chainId,
          address: vault.address,
          eligibility: "eligible" as const,
          reason: "eligible" as const,
          observation: null,
          variants: Object.freeze([]),
        }),
      ),
    ),
  });
}

test("local catalog order and chain enablement remain authoritative", () => {
  const view = createEarnReadOnlyCatalogView(DEFAULT_EVM_CHAINS);
  assert.deepEqual(
    view.items.map(({ vault }) => vault.id),
    [
      "ethereum-yvusd",
      "ethereum-yvusds-1",
      "ethereum-yvweth-1",
      "ethereum-ybold",
      "base-yvusdc-h",
    ],
  );
  assert.equal(view.items[0]?.networkAvailability, "enabled");
  assert.equal(view.items[4]?.networkAvailability, "disabled");
  assert.equal(view.metadataTrust, "unavailable");
  assert.ok(Object.isFrozen(view));
  assert.ok(Object.isFrozen(view.items));
});

test("matching Kong evidence is retained only as unverified metadata", () => {
  const evidence = metadataEvidence();
  const view = createEarnReadOnlyCatalogView(DEFAULT_EVM_CHAINS, evidence);
  assert.equal(view.metadataTrust, "third-party-unverified");
  assert.equal(view.metadataFetchedAtMs, 123);
  assert.equal(view.items[0]?.metadata, evidence.products[0]);
  assert.equal(view.items[0]?.vault, EARN_CATALOG[0]);
});

test("remote identity or ordering drift discards all optional metadata", () => {
  const evidence = metadataEvidence();
  const forged = {
    ...evidence,
    products: Object.freeze([...evidence.products].reverse()),
  } as EarnCatalogMetadataEvidence;
  const view = createEarnReadOnlyCatalogView(DEFAULT_EVM_CHAINS, forged);
  assert.equal(view.metadataTrust, "unavailable");
  assert.ok(view.items.every(({ metadata }) => metadata === null));
  assert.deepEqual(
    view.items.map(({ vault }) => vault.id),
    ACTIVE_EARN_CATALOG.map(({ id }) => id),
  );
});

test("missing chain stays visible without silently enabling it", () => {
  const view = createEarnReadOnlyCatalogView(
    DEFAULT_EVM_CHAINS.filter(({ id }) => id !== "eip155:8453"),
  );
  const base = view.items.find(({ vault }) => vault.chainId === "eip155:8453");
  assert.equal(base?.networkAvailability, "missing");
  assert.equal(base?.chain, null);
});

test("amount and untrusted-rate formatting avoids false zeroes", () => {
  assert.equal(formatEarnBaseUnits(1n, 18), "<0.000001");
  assert.equal(formatEarnBaseUnits(1_234_567n, 6), "1.234567");
  assert.equal(formatEarnBaseUnits(1_234_567_890n, 6, 4), "~1234.5678");
  assert.equal(formatUntrustedEarnPercent(null), "Unavailable");
  assert.equal(formatUntrustedEarnPercent(0), "0%");
  assert.equal(formatUntrustedEarnPercent(0.12345), "12.35%");
  assert.equal(formatUntrustedEarnUsd(8_464_845.3), "$8.5M");
  assert.equal(formatUntrustedEarnUsd(995_118.6), "$995.1K");
  assert.equal(formatUntrustedEarnUsd(1_250), "$1.3K");
  assert.equal(formatUntrustedEarnUsd(999), "$999");
  assert.equal(formatUntrustedEarnRisk(1), "Conservative");
  assert.equal(formatUntrustedEarnRisk(2), "Moderate");
  assert.equal(formatUntrustedEarnRisk(4), "Aggressive");
  assert.equal(formatUntrustedEarnRisk(null), "Unrated");
});

test("product presentation selects the intended local variant", () => {
  const yvUsd = EARN_CATALOG.find(({ id }) => id === "ethereum-yvusd")!;
  const yBold = EARN_CATALOG.find(({ id }) => id === "ethereum-ybold")!;
  assert.equal(defaultEarnDisplayVariant(yvUsd), "unlocked");
  assert.equal(defaultEarnDisplayVariant(yBold), "staked");

  const direct = Object.freeze({
    name: "direct",
    symbol: "direct",
    assetName: "BOLD",
    tvlUsd: 1,
    apy: Object.freeze({
      value: 0.01,
      label: "Est. APY" as const,
      source: "test",
    }),
    riskLevel: 1,
    performanceFeeBps: 0,
    managementFeeBps: 0,
    inceptionTime: null,
  });
  const staked = Object.freeze({ ...direct, name: "staked", tvlUsd: 2 });
  const item = {
    vault: yBold,
    chain: DEFAULT_EVM_CHAINS[0]!,
    networkAvailability: "enabled" as const,
    metadata: {
      vaultId: yBold.id,
      chainId: yBold.chainId,
      address: yBold.address,
      eligibility: "eligible" as const,
      reason: "eligible" as const,
      observation: direct,
      variants: [
        { id: "direct" as const, address: yBold.address, observation: direct },
        {
          id: "staked" as const,
          address: yBold.companions![0]!.address,
          observation: staked,
        },
      ],
    },
  };
  assert.equal(earnVariantObservation(item)?.name, "staked");
  assert.equal(earnVariantObservation(item, "direct")?.name, "direct");
});

test("position and external-link helpers stay local and exact", () => {
  const vault = EARN_CATALOG[0]!;
  const variants = visibleEarnPositionVariants({
    kind: "yearn-vault-position",
    catalogVersion: 2,
    vaultId: vault.id,
    chainId: vault.chainId,
    vaultAddress: vault.address,
    accountAddress: "0x1111111111111111111111111111111111111111",
    assetAddress: vault.asset.address,
    assetBalanceBaseUnits: 0n,
    variants: [
      {
        id: "unlocked",
        address: vault.address,
        assetAddress: vault.asset.address,
        sharesBaseUnits: 0n,
        assetsBaseUnits: 0n,
        cooldown: null,
      },
      {
        id: "locked",
        address: vault.companions![0]!.address,
        assetAddress: vault.address,
        sharesBaseUnits: 0n,
        assetsBaseUnits: 0n,
        cooldown: {
          status: "cooling-down",
          sharesBaseUnits: 1n,
          cooldownEnd: 1n,
          windowEnd: 2n,
          cooldownDuration: 14n * 86_400n,
          withdrawalWindow: 5n * 86_400n,
        },
      },
    ],
    hasPosition: true,
    anchor: { number: 1n, hash: `0x${"11".repeat(32)}` },
    retrievedAtMs: 1,
  });
  assert.deepEqual(
    variants.map(({ id }) => id),
    ["locked"],
  );
  assert.equal(formatEarnDuration(14n * 86_400n), "14 days");
  assert.deepEqual(earnVaultExternalUrls(vault, DEFAULT_EVM_CHAINS[0]!), {
    yearn: `https://yearn.fi/vaults/1/${vault.address}`,
    explorer: `https://etherscan.io/address/${vault.address}`,
  });
});

test("catalog display cache expires and rejects future or changed catalog evidence", () => {
  const evidence = metadataEvidence();
  assert.equal(freshEarnCatalogMetadata(evidence, 123), evidence);
  assert.equal(freshEarnCatalogMetadata(evidence, 60_122), evidence);
  assert.equal(freshEarnCatalogMetadata(evidence, 60_123), undefined);
  assert.equal(freshEarnCatalogMetadata(evidence, 122), undefined);
  assert.equal(freshEarnCatalogMetadata(evidence, NaN), undefined);
  assert.equal(freshEarnCatalogMetadata(undefined, 123), undefined);
  assert.equal(
    freshEarnCatalogMetadata({ ...evidence, products: [] }, 123),
    undefined,
  );
});
