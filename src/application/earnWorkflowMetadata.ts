import { ACTIVE_EARN_CATALOG, EARN_CATALOG_VERSION } from "../domain/earn";
import type { EarnWorkflowStep } from "../domain/earnWorkflow";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";

/** Matches the Desktop fixed-purpose Kong cache lifetime. */
export const MAX_EARN_WORKFLOW_METADATA_AGE_MS = 15 * 60_000;

/**
 * Kong cannot grant a route. New capital is admitted only when its optional
 * public observation still recognizes the exact local product as eligible.
 * Existing exits intentionally do not depend on Kong availability: their
 * current, configured-RPC position proof remains the authority.
 */
export function requiresEarnWorkflowEligibleMetadata(
  step: Pick<EarnWorkflowStep, "action">,
): boolean {
  return step.action === "deposit" || step.action === "stake";
}

function matchesFixedCatalog(metadata: EarnCatalogMetadataEvidence): boolean {
  return (
    metadata.phase === "untrusted-earn-catalog-metadata" &&
    metadata.trust === "third-party-unverified" &&
    metadata.source === "yearn-kong" &&
    metadata.catalogVersion === EARN_CATALOG_VERSION &&
    Array.isArray(metadata.products) &&
    metadata.products.length === ACTIVE_EARN_CATALOG.length &&
    ACTIVE_EARN_CATALOG.every((vault, index) => {
      const product = metadata.products[index];
      return (
        product?.vaultId === vault.id &&
        product.chainId === vault.chainId &&
        product.address === vault.address
      );
    })
  );
}

export function isEarnWorkflowMetadataEligible(
  step: Pick<EarnWorkflowStep, "vaultId" | "chainId" | "action">,
  metadata: EarnCatalogMetadataEvidence | undefined,
  nowMs: number,
): boolean {
  if (!requiresEarnWorkflowEligibleMetadata(step)) return true;
  if (
    !metadata ||
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    !Number.isSafeInteger(metadata.fetchedAtMs) ||
    metadata.fetchedAtMs < 0 ||
    metadata.fetchedAtMs > nowMs ||
    nowMs - metadata.fetchedAtMs > MAX_EARN_WORKFLOW_METADATA_AGE_MS ||
    !matchesFixedCatalog(metadata)
  ) {
    return false;
  }
  const product = metadata.products.find(
    (candidate) =>
      candidate.vaultId === step.vaultId && candidate.chainId === step.chainId,
  );
  return product?.eligibility === "eligible" && product.reason === "eligible";
}
