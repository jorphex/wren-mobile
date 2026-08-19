import type { EarnAddress, EarnChainId, EarnVariantId } from "../domain/earn";

export type EarnCatalogMetadataEligibility =
  "eligible" | "ineligible" | "unavailable";

export type EarnCatalogMetadataReason =
  | "eligible"
  | "missing-metadata"
  | "invalid-metadata"
  | "duplicate-metadata"
  | "remote-ineligible"
  | "policy-mismatch"
  | "incomplete-product";

export interface UntrustedEarnApyObservation {
  readonly value: number | null;
  readonly label: "Est. APY" | "Historical APY" | "Unavailable";
  readonly source: string;
  readonly baseValue?: number;
  readonly appRewardsValue?: number;
}

/** Display-only third-party observations. None are transaction authority. */
export interface UntrustedEarnVaultObservation {
  readonly name: string;
  readonly symbol: string;
  readonly assetName: string;
  readonly tvlUsd: number;
  readonly apy: UntrustedEarnApyObservation;
  readonly riskLevel: number | null;
  readonly performanceFeeBps: number;
  readonly managementFeeBps: number;
  readonly inceptionTime: number | null;
}

export interface EarnVariantMetadataEvidence {
  /** Local policy identity, never supplied by the metadata service. */
  readonly id: EarnVariantId;
  /** Local policy identity, never supplied by the metadata service. */
  readonly address: EarnAddress;
  readonly observation: UntrustedEarnVaultObservation | null;
}

export interface EarnProductMetadataEvidence {
  /** Local policy identity, never supplied by the metadata service. */
  readonly vaultId: string;
  /** Local policy identity, never supplied by the metadata service. */
  readonly chainId: EarnChainId;
  /** Local policy identity, never supplied by the metadata service. */
  readonly address: EarnAddress;
  readonly eligibility: EarnCatalogMetadataEligibility;
  readonly reason: EarnCatalogMetadataReason;
  readonly observation: UntrustedEarnVaultObservation | null;
  readonly variants: readonly EarnVariantMetadataEvidence[];
}

export interface EarnCatalogMetadataEvidence {
  readonly phase: "untrusted-earn-catalog-metadata";
  readonly trust: "third-party-unverified";
  readonly source: "yearn-kong";
  readonly catalogVersion: 2;
  readonly fetchedAtMs: number;
  /** Stable local catalog order; the remote service cannot add products. */
  readonly products: readonly EarnProductMetadataEvidence[];
}

export interface EarnCatalogMetadataPort {
  /** Fixed-purpose request. It deliberately accepts no account or query input. */
  fetch(): Promise<EarnCatalogMetadataEvidence>;
  /** Abort all in-flight requests and reject their late results. */
  cancelPending(): void;
}

export interface EarnCatalogMetadataTransport {
  fetch(url: string, init: RequestInit): Promise<Response>;
}
