import assert from "node:assert/strict";
import test from "node:test";

import { ACTIVE_EARN_CATALOG } from "../domain/earn";
import { deriveEarnWorkflowStep } from "../domain/earnWorkflow";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import {
  isEarnWorkflowMetadataEligible,
  MAX_EARN_WORKFLOW_METADATA_AGE_MS,
} from "./earnWorkflowMetadata";

const OWNER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

function metadata(
  overrides: Partial<EarnCatalogMetadataEvidence> = {},
): EarnCatalogMetadataEvidence {
  return {
    phase: "untrusted-earn-catalog-metadata",
    trust: "third-party-unverified",
    source: "yearn-kong",
    catalogVersion: 2,
    fetchedAtMs: 1_000,
    products: ACTIVE_EARN_CATALOG.map((vault) => ({
      vaultId: vault.id,
      chainId: vault.chainId,
      address: vault.address,
      eligibility: "eligible" as const,
      reason: "eligible" as const,
      observation: null,
      variants: [],
    })),
    ...overrides,
  };
}

test("fresh fixed Kong eligibility gates only new Earn capital", () => {
  const baseDeposit = deriveEarnWorkflowStep(
    {
      vaultId: "base-yvusdc-h",
      variantId: "direct",
      action: "deposit",
      stage: "single",
      amountBaseUnits: "7",
    },
    OWNER,
    "action",
  );
  assert.equal(
    isEarnWorkflowMetadataEligible(baseDeposit, metadata(), 1_001),
    true,
  );
  assert.equal(
    isEarnWorkflowMetadataEligible(
      baseDeposit,
      metadata({ fetchedAtMs: 1_000 - MAX_EARN_WORKFLOW_METADATA_AGE_MS - 1 }),
      1_000,
    ),
    false,
  );
  const ineligible = metadata();
  const product = ineligible.products.find(
    (candidate) => candidate.vaultId === baseDeposit.vaultId,
  );
  assert.ok(product);
  Object.assign(product, {
    eligibility: "ineligible",
    reason: "remote-ineligible",
  });
  assert.equal(
    isEarnWorkflowMetadataEligible(baseDeposit, ineligible, 1_001),
    false,
  );
});

test("verified-position exit remains eligible when Kong is missing or drifted", () => {
  const katanaExit = deriveEarnWorkflowStep(
    {
      vaultId: "katana-yvvbusdc",
      variantId: "direct",
      action: "withdraw",
      stage: "redeem",
      amountBaseUnits: "7",
    },
    OWNER,
    "action",
  );
  assert.equal(
    isEarnWorkflowMetadataEligible(katanaExit, undefined, 1_001),
    true,
  );
  assert.equal(
    isEarnWorkflowMetadataEligible(
      katanaExit,
      metadata({ products: [] }),
      1_001,
    ),
    true,
  );
});

test("active metadata cannot admit new capital to a retired Katana vault", () => {
  const step = deriveEarnWorkflowStep(
    {
      vaultId: "katana-yvvbusdc",
      variantId: "direct",
      action: "deposit",
      stage: "single",
      amountBaseUnits: "7",
    },
    OWNER,
    "action",
  );
  assert.equal(isEarnWorkflowMetadataEligible(step, metadata(), 1_001), false);
});
