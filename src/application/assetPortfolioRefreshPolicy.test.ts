import assert from "node:assert/strict";
import { test } from "node:test";

import type { AssetPortfolioSnapshot } from "./assetPortfolio";
import type { EnabledAssetPortfoliosSnapshot } from "./enabledAssetPortfolios";
import {
  ASSET_PORTFOLIO_REVISIT_FRESHNESS_MS,
  enabledPortfolioNeedsRefresh,
  selectedPortfolioNeedsRefresh,
} from "./assetPortfolioRefreshPolicy";

const NOW = 1_000_000;
const TOKEN = "eip155:1/erc20:a";
const selected = Object.freeze({
  refreshedAtMs: NOW,
  balanceCoverage: Object.freeze({
    native: true,
    scheduledAssetIds: [TOKEN],
    assetIds: [TOKEN],
  }),
}) as unknown as AssetPortfolioSnapshot;
const enabled = Object.freeze({
  refreshedAtMs: NOW,
  chains: Object.freeze([
    Object.freeze({
      balanceCoverage: Object.freeze({
        native: true,
        scheduledAssetIds: [TOKEN],
        assetIds: [TOKEN],
      }),
    }),
  ]),
}) as unknown as EnabledAssetPortfoliosSnapshot;

test("normal same-authority revisits reuse a fresh scheduled page", () => {
  assert.equal(
    selectedPortfolioNeedsRefresh(
      selected,
      ["eip155:1/native", TOKEN],
      false,
      NOW + 1,
    ),
    false,
  );
  assert.equal(
    enabledPortfolioNeedsRefresh(enabled, [TOKEN], false, NOW + 1),
    false,
  );
  assert.equal(
    selectedPortfolioNeedsRefresh(
      {
        ...selected,
        balanceCoverage: {
          native: true,
          scheduledAssetIds: [TOKEN],
          assetIds: [],
        },
      },
      [TOKEN],
      false,
      NOW + 1,
    ),
    false,
  );
});

test("explicit refresh, a new visible page, and TTL expiry force reads", () => {
  assert.equal(
    selectedPortfolioNeedsRefresh(selected, [TOKEN], true, NOW + 1),
    true,
  );
  assert.equal(
    selectedPortfolioNeedsRefresh(
      selected,
      ["eip155:1/erc20:b"],
      false,
      NOW + 1,
    ),
    true,
  );
  assert.equal(
    enabledPortfolioNeedsRefresh(
      enabled,
      [TOKEN],
      false,
      NOW + ASSET_PORTFOLIO_REVISIT_FRESHNESS_MS,
    ),
    true,
  );
});
