import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import { EARN_CATALOG } from "../domain/earn";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import {
  createEarnReadOnlyCatalogView,
  formatEarnBaseUnits,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
} from "./earnReadOnlyCatalog";

function metadataEvidence(): EarnCatalogMetadataEvidence {
  return Object.freeze({
    phase: "untrusted-earn-catalog-metadata",
    trust: "third-party-unverified",
    source: "yearn-kong",
    catalogVersion: 2,
    fetchedAtMs: 123,
    products: Object.freeze(
      EARN_CATALOG.map((vault) =>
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
    EARN_CATALOG.map(({ id }) => id),
  );
  assert.equal(view.items[0]?.networkAvailability, "enabled");
  assert.equal(view.items[4]?.networkAvailability, "disabled");
  assert.equal(view.items[5]?.networkAvailability, "disabled");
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
    EARN_CATALOG.map(({ id }) => id),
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
