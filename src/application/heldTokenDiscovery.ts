import type { SQLiteDatabase } from "expo-sqlite";

import { RpcRouter, computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { listOnchainObservations } from "../adapters/sqlite/onchainActivity";
import { parseErc20BalanceOfResult } from "../domain/asset";
import type { Eip155ChainId } from "../domain/chain";
import { tokenDiscoveryCandidatesForChain } from "../domain/tokenDiscovery";
import type { RpcPort } from "../ports/rpc";
import {
  readAssetPortfolioAuthority,
  type AssetPortfolioAuthority,
} from "./assetPortfolio";
import {
  listIncomingErc20Activity,
  type IncomingErc20ActivityEntry,
} from "./incomingErc20Activity";

export const HELD_TOKEN_PAGE_SIZE = 24;
const READ_CONCURRENCY = 4;
const PAGE_BUDGET_MS = 15_000;

export interface HeldTokenCandidate {
  readonly contractAddress: string;
  readonly catalogLabel?: { readonly name: string; readonly symbol: string };
  readonly observedIncoming: boolean;
}

export function heldTokenCandidates(
  { account, chain, catalog, records }: AssetPortfolioAuthority,
  incoming: readonly IncomingErc20ActivityEntry[],
  onchainIncoming: readonly string[] = [],
): readonly HeldTokenCandidate[] {
  if (!account) return [];
  const bundled = tokenDiscoveryCandidatesForChain(chain.id);
  const labels = new Map(
    bundled.map((entry) => [entry.contractAddress, entry]),
  );
  const excluded = new Set([
    ...catalog.map(({ definition }) =>
      definition.contractAddress.toLowerCase(),
    ),
    ...records.map(({ observation }) =>
      observation.definition.contractAddress.toLowerCase(),
    ),
  ]);
  const candidates = new Map<string, HeldTokenCandidate>();
  const add = (contractAddress: string, observedIncoming: boolean) => {
    const address = contractAddress.toLowerCase();
    if (excluded.has(address) || candidates.has(address)) return;
    const label = labels.get(address);
    candidates.set(address, {
      contractAddress: address,
      ...(label ? { catalogLabel: label } : {}),
      observedIncoming,
    });
  };
  for (const contract of onchainIncoming) add(contract, true);
  for (const entry of incoming) {
    if (
      entry.chainId === chain.id &&
      entry.accountId === account.id &&
      entry.accountAddress.toLowerCase() === account.address.toLowerCase() &&
      entry.amountBaseUnits > 0n
    ) {
      add(entry.contractAddress, true);
    }
  }
  for (const { contractAddress } of bundled) add(contractAddress, false);
  return [...candidates.values()];
}

export async function readHeldTokenDiscoveryScope(
  database: SQLiteDatabase,
  chainId: Eip155ChainId,
) {
  const authority = await readAssetPortfolioAuthority(database, chainId);
  if (!authority.account)
    return { authority, candidates: [], incomingUnavailable: false };
  const [incoming, history] = await Promise.all([
    listIncomingErc20Activity(database).catch(() => undefined),
    listOnchainObservations(database, authority.account.id, [
      authority.chain,
    ]).catch(() => undefined),
  ]);
  return {
    authority,
    candidates: heldTokenCandidates(
      authority,
      incoming ?? [],
      (history ?? []).flatMap(({ success, incomingErc20Contracts }) =>
        success ? (incomingErc20Contracts ?? []) : [],
      ),
    ),
    incomingUnavailable: incoming === undefined || history === undefined,
  };
}

export async function checkHeldTokenPage(
  authority: AssetPortfolioAuthority,
  candidates: readonly HeldTokenCandidate[],
  signal: AbortSignal,
  rpc: RpcPort = new RpcRouter({
    chainId: authority.chain.id,
    endpoints: authority.chain.rpcEndpoints,
  }),
) {
  const { account, chain } = authority;
  if (
    !account ||
    candidates.length > HELD_TOKEN_PAGE_SIZE ||
    rpc.getChainId() !== chain.id ||
    rpc.getConfigFingerprint() !==
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      })
  ) {
    throw new Error("Invalid held token check");
  }

  if (signal.aborted) throw new Error("Held token check cancelled");
  const data = `0x70a08231${account.address.slice(2).toLowerCase().padStart(64, "0")}`;
  const results = new Map<string, bigint>();
  const remaining = candidates.values();
  let stopped = false;
  const stop = () => {
    stopped = true;
    rpc.cancelPending();
  };
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, PAGE_BUDGET_MS);
  const worker = async () => {
    for (const candidate of remaining) {
      if (stopped) return;
      const to = candidate.contractAddress;
      if (!/^0x[0-9a-f]{40}$/u.test(to) || to === `0x${"0".repeat(40)}`)
        continue;
      try {
        const balance = parseErc20BalanceOfResult(
          await rpc.request("eth_call", [{ to, data }, "latest"]),
        );
        if (!stopped) results.set(to, balance);
      } catch {
        // Independent candidate calls let a reverting contract leave the other reads usable.
      }
    }
  };
  try {
    await Promise.all(
      Array.from(
        { length: Math.min(READ_CONCURRENCY, candidates.length) },
        worker,
      ),
    );
    if (signal.aborted) throw new Error("Held token check cancelled");
    return {
      held: candidates.filter(
        ({ contractAddress }) => (results.get(contractAddress) ?? 0n) > 0n,
      ),
      checked: results.size,
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
