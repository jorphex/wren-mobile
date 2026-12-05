import { sha256, toUtf8Bytes } from "ethers";

import {
  REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES,
  REVIEWED_TOKEN_CATALOG_GENERATED_NORMALIZED_SHA256,
  REVIEWED_TOKEN_CATALOG_GENERATED_SOURCES,
} from "./reviewedTokenCatalog.generated";
import {
  createUnverifiedErc20AssetDefinition,
  type Erc20AssetDefinition,
} from "./asset";
import type { Eip155ChainId } from "./chain";

export const REVIEWED_TOKEN_CATALOG_REVISION = 4;
export const REVIEWED_TOKEN_CATALOG_SOURCE =
  "uniswap-default-token-list-e63761b2-reviewed-multichain-subset";
export const REVIEWED_TOKEN_CATALOG_MAX_ENTRIES = 120;
export const REVIEWED_TOKEN_CATALOG_MAX_CHAINS = 6;
export const REVIEWED_TOKEN_CATALOG_MAX_ENTRIES_PER_CHAIN = 25;

/**
 * These enabled/common presentation chains intentionally do not receive
 * automatic reviewed-token discovery. Katana's Multicall3 runtime currently
 * matches the pinned bytecode, but no equally pinned, license-reviewed token
 * source artifact is admitted. Testnets stay manual-only: a production token
 * catalog must never silently become a faucet/test deployment catalog.
 */
export const REVIEWED_TOKEN_CATALOG_EXCLUSIONS = Object.freeze({
  katana: "no-pinned-reviewed-token-source",
  testnets: "manual-token-only",
} as const);

export const REVIEWED_TOKEN_CATALOG_PROVENANCE = Object.freeze({
  source: REVIEWED_TOKEN_CATALOG_SOURCE,
  sources: REVIEWED_TOKEN_CATALOG_GENERATED_SOURCES,
  normalizedSha256: REVIEWED_TOKEN_CATALOG_GENERATED_NORMALIZED_SHA256,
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
    sourceId: entry.sourceId,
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
  const sources = REVIEWED_TOKEN_CATALOG_GENERATED_SOURCES;
  if (
    sources.length !== 5 ||
    !/^[0-9a-f]{64}$/u.test(
      REVIEWED_TOKEN_CATALOG_GENERATED_NORMALIZED_SHA256,
    ) ||
    new Set(sources.map(({ id }) => id)).size !== sources.length ||
    sources.some(
      ({ id, commit, license, locator, sourceArtifactSha256 }) =>
        !/^(?:mainnet|optimism|arbitrum|base|polygon)$/u.test(id) ||
        license !== "GPL-3.0-or-later" ||
        !/^[0-9a-f]{40}$/u.test(commit) ||
        !new RegExp(
          `^https://github\\.com/Uniswap/default-token-list/blob/${commit}/src/tokens/${id}\\.json$`,
          "u",
        ).test(locator) ||
        !/^[0-9a-f]{64}$/u.test(sourceArtifactSha256),
    ) ||
    new Set(rows.map(({ sourceId }) => sourceId)).size !== sources.length ||
    rows.some(
      ({ chainId, sourceId }) =>
        !sources.some(
          (source) =>
            source.id === sourceId &&
            ((sourceId === "mainnet" && chainId === "eip155:1") ||
              (sourceId === "optimism" && chainId === "eip155:10") ||
              (sourceId === "arbitrum" && chainId === "eip155:42161") ||
              (sourceId === "base" && chainId === "eip155:8453") ||
              (sourceId === "polygon" && chainId === "eip155:137")),
        ),
    )
  ) {
    invalid("provenance");
  }
  const digest = sha256(toUtf8Bytes(JSON.stringify(rows))).slice(2);
  if (digest !== REVIEWED_TOKEN_CATALOG_GENERATED_NORMALIZED_SHA256) {
    invalid("golden digest mismatch");
  }
  const identities = new Set<string>();
  const entries = rows.map(({ sourceId: _sourceId, ...row }) => {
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
const EMPTY_ENTRIES: readonly ReviewedTokenCatalogEntry[] = Object.freeze([]);
const entriesByChain = new Map<
  Eip155ChainId,
  readonly ReviewedTokenCatalogEntry[]
>();
const entriesByIdentity = new Map<string, ReviewedTokenCatalogEntry>();
{
  const grouped = new Map<Eip155ChainId, ReviewedTokenCatalogEntry[]>();
  for (const entry of entries) {
    const { chainId, contractAddress } = entry.definition;
    entriesByIdentity.set(`${chainId}/${contractAddress.toLowerCase()}`, entry);
    const bucket = grouped.get(chainId);
    if (bucket) bucket.push(entry);
    else grouped.set(chainId, [entry]);
  }
  for (const [chainId, bucket] of grouped) {
    entriesByChain.set(chainId, Object.freeze(bucket));
  }
}

/**
 * A small local candidate set. It has no runtime fetch, artwork, indexer, or
 * arbitrary-token input. Network code must still prove a nonzero balance.
 */
export function reviewedTokenCatalogForChain(
  chainId: Eip155ChainId,
): readonly ReviewedTokenCatalogEntry[] {
  return entriesByChain.get(chainId) ?? EMPTY_ENTRIES;
}

export function findReviewedTokenCatalogEntry(
  chainId: Eip155ChainId,
  contractAddress: string,
): ReviewedTokenCatalogEntry | undefined {
  return entriesByIdentity.get(`${chainId}/${contractAddress.toLowerCase()}`);
}
