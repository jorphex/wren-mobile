import catalog from "./tokenDiscoveryCatalog.generated.json";
import type { Eip155ChainId } from "./chain";

export interface TokenDiscoveryCandidate {
  readonly chainId: Eip155ChainId;
  readonly contractAddress: string;
  readonly name: string;
  readonly symbol: string;
}

// These labels are hints for discovery. Admission reads contract metadata.
const candidates: readonly TokenDiscoveryCandidate[] = Object.freeze(
  catalog.tokens.map(([chain, address, name, symbol]) =>
    Object.freeze({
      chainId: `eip155:${chain}` as Eip155ChainId,
      contractAddress: String(address),
      name: String(name),
      symbol: String(symbol),
    }),
  ),
);

export function tokenDiscoveryCandidatesForChain(chainId: Eip155ChainId) {
  return candidates.filter((candidate) => candidate.chainId === chainId);
}

export function searchTokenDiscovery(
  chainId: Eip155ChainId | undefined,
  query: string,
) {
  const search = query.slice(0, 128).normalize("NFKC").trim().toLowerCase();
  if (!chainId || search.length < 2 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(search))
    return {
      entries: [] as readonly TokenDiscoveryCandidate[],
      hasMore: false,
    };
  const words = search.split(/\s+/u);
  const matches = candidates.filter(
    (candidate) =>
      candidate.chainId === chainId &&
      words.every((word) =>
        `${candidate.symbol} ${candidate.name} ${candidate.contractAddress}`
          .toLowerCase()
          .includes(word),
      ),
  );
  const score = (entry: TokenDiscoveryCandidate) =>
    entry.contractAddress === search
      ? 0
      : entry.symbol.toLowerCase() === search
        ? 1
        : entry.symbol.toLowerCase().startsWith(search)
          ? 2
          : 3;
  matches.sort(
    (a, b) =>
      score(a) - score(b) ||
      a.name.localeCompare(b.name) ||
      a.contractAddress.localeCompare(b.contractAddress),
  );
  return { entries: matches.slice(0, 8), hasMore: matches.length > 8 };
}
