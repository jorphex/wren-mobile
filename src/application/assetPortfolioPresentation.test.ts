import assert from "node:assert/strict";
import { test } from "node:test";

import { createAssetPortfolioPresentationStore } from "./assetPortfolioPresentation";
import { readFileSync } from "node:fs";

test("ProductStack presentation cache shares last good balances then withdraws them atomically", () => {
  const store = createAssetPortfolioPresentationStore();
  const portfolio = { account: { id: "account-a" } } as never;
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });

  store.publishSelected({
    phase: "ready",
    portfolio,
    cached: false,
    refreshing: false,
  });
  store.publishEnabled({
    phase: "ready",
    portfolio: { chains: [] } as never,
    stale: false,
  });
  assert.equal(store.getSnapshot().selected?.phase, "ready");
  assert.equal(store.getSnapshot().enabled?.phase, "ready");

  store.withdrawBalanceEvidence();
  assert.equal(store.getSnapshot().selected, undefined);
  assert.equal(store.getSnapshot().enabled, undefined);
  assert.equal(notifications, 3);
  unsubscribe();
});

test("the ProductStack owner withdraws shared balances once for every registry authority", () => {
  const source = readFileSync(
    "src/application/assetPortfolioPresentation.tsx",
    "utf8",
  );
  assert.match(source, /subscribeToAccountRegistry\(withdraw\)/u);
  assert.match(source, /subscribeToChainRegistry\(withdraw\)/u);
  assert.match(source, /subscribeToAssetPortfolioRegistry\(withdraw\)/u);
});

test("price presentation is reusable only by its exact account-free identity", () => {
  const store = createAssetPortfolioPresentationStore();
  store.publishSelectedPrices("base:ETH", {
    phase: "ready",
    snapshot: { chains: [] } as never,
    cached: false,
  });
  store.publishSelectedPrices("base:USDC", {
    phase: "error",
    requestedAssetIds: ["eip155:8453/erc20:usdc"],
  });

  assert.equal(
    store.getSnapshot().selectedPrices.get("base:ETH")?.phase,
    "ready",
  );
  assert.equal(
    store.getSnapshot().selectedPrices.get("base:USDC")?.phase,
    "error",
  );
  assert.equal(store.getSnapshot().selectedPrices.get("base:DAI"), undefined);
});

test("price presentation retention is bounded per scope", () => {
  const store = createAssetPortfolioPresentationStore();
  for (let index = 0; index < 40; index += 1) {
    store.publishSelectedPrices(`identity:${index}`, {
      phase: "error",
      requestedAssetIds: [],
    });
    store.publishEnabledPrices(`enabled:${index}`, {
      phase: "error",
      requestedAssetIds: [],
    });
  }

  assert.equal(store.getSnapshot().selectedPrices.size, 32);
  assert.equal(store.getSnapshot().enabledPrices.size, 32);
  assert.equal(store.getSnapshot().selectedPrices.has("identity:0"), false);
  assert.equal(store.getSnapshot().selectedPrices.has("identity:39"), true);
});
