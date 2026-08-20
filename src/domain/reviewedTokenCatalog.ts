import { sha256, toUtf8Bytes } from "ethers";

import {
  REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES,
  REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE,
} from "./reviewedTokenCatalog.generated";
import {
  createUnverifiedErc20AssetDefinition,
  type Erc20AssetDefinition,
} from "./asset";
import type { Eip155ChainId } from "./chain";

export const REVIEWED_TOKEN_CATALOG_REVISION = 3;
export const REVIEWED_TOKEN_CATALOG_SOURCE =
  "uniswap-default-token-list-e63761b2-reviewed-subset";
export const REVIEWED_TOKEN_CATALOG_MAX_ENTRIES = 120;
export const REVIEWED_TOKEN_CATALOG_MAX_CHAINS = 6;
export const REVIEWED_TOKEN_CATALOG_MAX_ENTRIES_PER_CHAIN = 25;

export const REVIEWED_TOKEN_CATALOG_PROVENANCE = Object.freeze({
  ...REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE,
  source: REVIEWED_TOKEN_CATALOG_SOURCE,
  revision: REVIEWED_TOKEN_CATALOG_REVISION,
});

export interface ReviewedTokenCatalogEntry {
  readonly definition: Erc20AssetDefinition;
  readonly catalogRevision: typeof REVIEWED_TOKEN_CATALOG_REVISION;
  readonly catalogSource: typeof REVIEWED_TOKEN_CATALOG_SOURCE;
}

function invalid(message: string): never {
  throw new Error(`Reviewed token catalog is invalid: ${message}`);
}

export function assertReviewedTokenCatalogCapacity(
  rows: readonly Readonly<{ chainId: string }>[],
): void {
  if (rows.length === 0 || rows.length > REVIEWED_TOKEN_CATALOG_MAX_ENTRIES) {
    invalid("entry capacity");
  }
  const counts = new Map<string, number>();
  for (const { chainId } of rows) {
    const count = (counts.get(chainId) ?? 0) + 1;
    if (count > REVIEWED_TOKEN_CATALOG_MAX_ENTRIES_PER_CHAIN) {
      invalid("per-chain entry capacity");
    }
    counts.set(chainId, count);
  }
  if (counts.size > REVIEWED_TOKEN_CATALOG_MAX_CHAINS) {
    invalid("chain capacity");
  }
}

function canonicalGeneratedRows() {
  const rows = REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES.map((entry) => ({
    chainId: entry.chainId,
    contractAddress: entry.contractAddress,
    name: entry.name,
    symbol: entry.symbol,
    decimals: entry.decimals,
  }));
  return rows.sort(
    (left, right) =>
      left.chainId.localeCompare(right.chainId) ||
      left.contractAddress
        .toLowerCase()
        .localeCompare(right.contractAddress.toLowerCase()),
  );
}

function validateGeneratedCatalog(): readonly ReviewedTokenCatalogEntry[] {
  const rows = canonicalGeneratedRows();
  assertReviewedTokenCatalogCapacity(rows);
  if (
    REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE.license !== "GPL-3.0-or-later" ||
    !/^https:\/\/github\.com\/Uniswap\/default-token-list\/blob\/[0-9a-f]{40}\//u.test(
      REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE.locator,
    ) ||
    !/^[0-9a-f]{40}$/u.test(REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE.commit) ||
    !/^[0-9a-f]{64}$/u.test(
      REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE.normalizedSha256,
    ) ||
    !/^[0-9a-f]{64}$/u.test(
      REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE.sourceArtifactSha256,
    )
  ) {
    invalid("provenance");
  }
  const digest = sha256(toUtf8Bytes(JSON.stringify(rows))).slice(2);
  if (digest !== REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE.normalizedSha256) {
    invalid("golden digest mismatch");
  }
  const identities = new Set<string>();
  const entries = rows.map((row) => {
    let definition: Erc20AssetDefinition;
    try {
      definition = createUnverifiedErc20AssetDefinition(row);
    } catch {
      invalid("entry");
    }
    const identity = `${definition.chainId}/${definition.contractAddress.toLowerCase()}`;
    if (identities.has(identity)) invalid("duplicate entry");
    identities.add(identity);
    return Object.freeze({
      definition,
      catalogRevision: REVIEWED_TOKEN_CATALOG_REVISION,
      catalogSource: REVIEWED_TOKEN_CATALOG_SOURCE,
    });
  });
  return Object.freeze(entries);
}

const entries = validateGeneratedCatalog();

/**
 * A small local candidate set. It has no runtime fetch, artwork, indexer, or
 * arbitrary-token input. Network code must still prove a nonzero balance.
 */
export function reviewedTokenCatalogForChain(
  chainId: Eip155ChainId,
): readonly ReviewedTokenCatalogEntry[] {
  return Object.freeze(
    entries.filter(({ definition }) => definition.chainId === chainId),
  );
}

export function findReviewedTokenCatalogEntry(
  chainId: Eip155ChainId,
  contractAddress: string,
): ReviewedTokenCatalogEntry | undefined {
  const key = contractAddress.toLowerCase();
  return entries.find(
    ({ definition }) =>
      definition.chainId === chainId &&
      definition.contractAddress.toLowerCase() === key,
  );
}
