import type { EvmChainConfig } from "../domain/chain";
import {
  ACTIVE_EARN_CATALOG,
  EARN_CATALOG_VERSION,
  type EarnCatalogDefinition,
  type EarnVariantId,
} from "../domain/earn";
import type {
  EarnCatalogMetadataEvidence,
  EarnProductMetadataEvidence,
} from "../ports/earnCatalogMetadata";

export type EarnNetworkAvailability = "enabled" | "disabled" | "missing";

export interface EarnReadOnlyCatalogItem {
  readonly vault: EarnCatalogDefinition;
  readonly chain: EvmChainConfig | null;
  readonly networkAvailability: EarnNetworkAvailability;
  /** Display-only Yearn Kong observation. Never catalog or action authority. */
  readonly metadata: EarnProductMetadataEvidence | null;
}

export interface EarnReadOnlyCatalogView {
  readonly kind: "earn-read-only-catalog";
  readonly catalogVersion: typeof EARN_CATALOG_VERSION;
  readonly items: readonly EarnReadOnlyCatalogItem[];
  readonly metadataTrust: "third-party-unverified" | "unavailable";
  readonly metadataFetchedAtMs: number | null;
}

export function defaultEarnDisplayVariant(
  vault: EarnCatalogDefinition,
): EarnVariantId {
  return vault.kind === "yvUSD"
    ? "unlocked"
    : vault.kind === "yBOLD"
      ? "staked"
      : "direct";
}

export function earnVariantObservation(
  item: EarnReadOnlyCatalogItem | undefined,
  variantId?: EarnVariantId,
) {
  if (item?.metadata?.eligibility !== "eligible") return null;
  const selected = variantId ?? defaultEarnDisplayVariant(item.vault);
  return (
    item.metadata.variants.find(({ id }) => id === selected)?.observation ??
    null
  );
}

export function earnVaultExternalUrls(
  vault: EarnCatalogDefinition,
  chain: EvmChainConfig | null,
) {
  const numericChainId = vault.chainId.slice("eip155:".length);
  const yearn = `https://yearn.fi/vaults/${numericChainId}/${vault.address}`;
  const explorer =
    chain?.id === vault.chainId && chain.explorer
      ? `${chain.explorer.replace(/\/$/u, "")}/address/${vault.address}`
      : null;
  return Object.freeze({ yearn, explorer });
}

/** Reuse display-only observations for one minute; never cache account or chain authority. */
export function freshEarnCatalogMetadata(
  evidence: EarnCatalogMetadataEvidence | undefined,
  nowMs: number,
): EarnCatalogMetadataEvidence | undefined {
  if (!metadataMatchesLocalCatalog(evidence) || !Number.isSafeInteger(nowMs))
    return undefined;
  const age = nowMs - evidence.fetchedAtMs;
  return age >= 0 && age < 60_000 ? evidence : undefined;
}

function metadataMatchesLocalCatalog(
  evidence: EarnCatalogMetadataEvidence | undefined,
): evidence is EarnCatalogMetadataEvidence {
  if (
    !evidence ||
    evidence.phase !== "untrusted-earn-catalog-metadata" ||
    evidence.trust !== "third-party-unverified" ||
    evidence.source !== "yearn-kong" ||
    evidence.catalogVersion !== EARN_CATALOG_VERSION ||
    !Number.isSafeInteger(evidence.fetchedAtMs) ||
    evidence.fetchedAtMs < 0 ||
    evidence.products.length !== ACTIVE_EARN_CATALOG.length
  ) {
    return false;
  }

  return ACTIVE_EARN_CATALOG.every((vault, index) => {
    const product = evidence.products[index];
    return (
      product?.vaultId === vault.id &&
      product.chainId === vault.chainId &&
      product.address === vault.address
    );
  });
}

/**
 * Joins optional public observations onto the fixed local catalog. Remote data
 * cannot add, remove, reorder, rename, or make a vault/network authoritative.
 */
export function createEarnReadOnlyCatalogView(
  chains: readonly EvmChainConfig[],
  metadata?: EarnCatalogMetadataEvidence,
): EarnReadOnlyCatalogView {
  const acceptedMetadata = metadataMatchesLocalCatalog(metadata)
    ? metadata
    : undefined;
  const byChain = new Map(chains.map((chain) => [chain.id, chain]));
  const items = ACTIVE_EARN_CATALOG.map((vault, index) => {
    const chain = byChain.get(vault.chainId) ?? null;
    return Object.freeze({
      vault,
      chain,
      networkAvailability: chain
        ? chain.enabled
          ? ("enabled" as const)
          : ("disabled" as const)
        : ("missing" as const),
      metadata: acceptedMetadata?.products[index] ?? null,
    });
  });

  return Object.freeze({
    kind: "earn-read-only-catalog" as const,
    catalogVersion: EARN_CATALOG_VERSION,
    items: Object.freeze(items),
    metadataTrust: acceptedMetadata
      ? ("third-party-unverified" as const)
      : ("unavailable" as const),
    metadataFetchedAtMs: acceptedMetadata?.fetchedAtMs ?? null,
  });
}

export function formatUntrustedEarnPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) {
    return "Unavailable";
  }
  return `${new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
  }).format(value * 100)}%`;
}

export function formatUntrustedEarnUsd(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "Unavailable";

  const compactScale =
    value >= 1_000_000_000
      ? ({ divisor: 1_000_000_000, suffix: "B" } as const)
      : value >= 1_000_000
        ? ({ divisor: 1_000_000, suffix: "M" } as const)
        : value >= 1_000
          ? ({ divisor: 1_000, suffix: "K" } as const)
          : undefined;
  if (compactScale) {
    const compact = new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 1,
      minimumFractionDigits: 0,
      useGrouping: false,
    }).format(value / compactScale.divisor);
    return `$${compact}${compactScale.suffix}`;
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatUntrustedEarnRisk(value: number | null): string {
  if (value === 1) return "Conservative";
  if (value === 2) return "Moderate";
  if (value !== null && Number.isInteger(value) && value >= 3 && value <= 5) {
    return "Aggressive";
  }
  return "Unrated";
}
