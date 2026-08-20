import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("portfolio quote polling stays activation-aware, account-free and foreground-owned", async () => {
  const source = await readFile(
    new URL("./useAssetPortfolioPrices.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /5 \* 60 \* 1_000/u);
  assert.match(source, /active = true/u);
  assert.match(source, /if \(!active\) \{/u);
  assert.match(source, /state\.identity === identity/u);
  assert.match(source, /phase: "loading" as const/u);
  assert.match(source, /onInactive: \(\) => cancel\(false\)/u);
  assert.match(source, /return \(\) => \{[\s\S]*cancel\(false\)/u);
  assert.match(source, /current\.identity === requestIdentity/u);
  assert.match(source, /batchedAssetPortfolioPriceIdentity/u);
  assert.match(source, /batchedAssetPortfolioRequestedAssetIds/u);
  assert.match(source, /onProgress: publishProgress/u);
  assert.match(source, /readCachedAssetPortfolioPrices/u);
  assert.match(source, /saveAssetPriceObservations/u);
  assert.doesNotMatch(source, /AsyncStorage|accountAddress/u);
});

test("selected portfolio reads can withdraw when an aggregate scope owns the route", async () => {
  const source = await readFile(
    new URL("./useAssetPortfolio.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /active = true/u);
  assert.match(source, /if \(!active\) \{/u);
  assert.match(source, /const visible = active \? state/u);
  assert.match(source, /onInactive: \(\) => cancel\(false\)/u);
  assert.match(source, /readCachedAssetPortfolio/u);
  assert.match(source, /saveAssetBalanceObservations/u);
});
