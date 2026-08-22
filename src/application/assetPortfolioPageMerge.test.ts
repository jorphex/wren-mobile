import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AssetPortfolioSnapshot,
  AssetPortfolioToken,
} from "./assetPortfolio";
import type {
  EnabledAssetPortfoliosSnapshot,
  EnabledChainAssetPortfolio,
} from "./enabledAssetPortfolios";
import {
  mergeAssetPortfolioPages,
  mergeEnabledPortfolioPages,
} from "./assetPortfolioPageMerge";

const CHAIN_ID = "eip155:1";
const TOKEN_A = `${CHAIN_ID}/erc20:a`;
const TOKEN_B = `${CHAIN_ID}/erc20:b`;

const unavailable = Object.freeze({ phase: "unavailable" as const });
const nativeReady = Object.freeze({
  phase: "ready" as const,
  snapshot: { balance: { baseUnits: 1n } },
}) as never;

function token(assetId: string, baseUnits?: bigint): AssetPortfolioToken {
  return Object.freeze({
    catalog: Object.freeze({ definition: Object.freeze({ assetId }) }),
    balance:
      baseUnits === undefined
        ? unavailable
        : Object.freeze({
            phase: "ready" as const,
            snapshot: Object.freeze({ baseUnits }),
          }),
  }) as unknown as AssetPortfolioToken;
}

function selected(
  tokens: readonly AssetPortfolioToken[],
  coveredAssetIds: readonly string[],
  nativeBalance: AssetPortfolioSnapshot["nativeBalance"] = nativeReady,
): AssetPortfolioSnapshot {
  return Object.freeze({
    account: null,
    chain: { id: CHAIN_ID },
    nativeBalance,
    balanceCoverage: Object.freeze({
      native: nativeBalance.phase === "ready",
      scheduledAssetIds: Object.freeze(coveredAssetIds),
      assetIds: Object.freeze(coveredAssetIds),
    }),
    tokens: Object.freeze(tokens),
    refreshedAtMs: 100,
  }) as AssetPortfolioSnapshot;
}

test("covered zero observations replace or retire prior nonzero rows", () => {
  const previous = selected(
    [token(TOKEN_A, 9n), token(TOKEN_B, 7n)],
    [TOKEN_A, TOKEN_B],
  );
  const next = selected([token(TOKEN_A, 0n)], [TOKEN_A, TOKEN_B]);

  const merged = mergeAssetPortfolioPages(previous, next);

  assert.equal(merged.stale, false);
  assert.equal(merged.portfolio.tokens.length, 1);
  assert.equal(
    merged.portfolio.tokens[0]?.balance.phase === "ready"
      ? merged.portfolio.tokens[0].balance.snapshot.baseUnits
      : undefined,
    0n,
  );
});

test("failed or unrequested observations retain prior values only as stale", () => {
  const previous = selected(
    [token(TOKEN_A, 9n), token(TOKEN_B, 7n)],
    [TOKEN_A, TOKEN_B],
  );
  const next = selected([token(TOKEN_A)], [] as const, unavailable);

  const merged = mergeAssetPortfolioPages(previous, next);

  assert.equal(merged.stale, true);
  assert.equal(merged.portfolio.nativeBalance.phase, "ready");
  assert.deepEqual(
    merged.portfolio.tokens.map((entry) =>
      entry.balance.phase === "ready" ? entry.balance.snapshot.baseUnits : null,
    ),
    [9n, 7n],
  );
});

test("enabled-chain merging applies the same coverage and stale provenance", () => {
  const chain = (portfolio: AssetPortfolioSnapshot) =>
    Object.freeze({
      chain: portfolio.chain,
      nativeBalance: portfolio.nativeBalance,
      balanceCoverage: portfolio.balanceCoverage,
      tokens: portfolio.tokens,
    }) as EnabledChainAssetPortfolio;
  const enabled = (
    portfolio: AssetPortfolioSnapshot,
  ): EnabledAssetPortfoliosSnapshot =>
    Object.freeze({
      account: null,
      selectedChainId: CHAIN_ID,
      chains: Object.freeze([chain(portfolio)]),
      refreshedAtMs: portfolio.refreshedAtMs,
    });

  const cleared = mergeEnabledPortfolioPages(
    enabled(selected([token(TOKEN_A, 9n)], [TOKEN_A])),
    enabled(selected([], [TOKEN_A])),
  );
  assert.equal(cleared.stale, false);
  assert.equal(cleared.portfolio.chains[0]?.tokens.length, 0);

  const retained = mergeEnabledPortfolioPages(
    enabled(selected([token(TOKEN_A, 9n)], [TOKEN_A])),
    enabled(selected([], [])),
  );
  assert.equal(retained.stale, true);
  assert.equal(retained.portfolio.chains[0]?.tokens.length, 1);
});
