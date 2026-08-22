import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { assetPortfolioCachedEvidenceKind } from "./assetPortfolioCachedEvidence";

test("cached asset evidence identifies balances and prices independently", () => {
  assert.equal(assetPortfolioCachedEvidenceKind(false, false), "none");
  assert.equal(assetPortfolioCachedEvidenceKind(true, false), "balances");
  assert.equal(assetPortfolioCachedEvidenceKind(false, true), "prices");
  assert.equal(assetPortfolioCachedEvidenceKind(true, true), "both");
});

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
  assert.match(source, /assetPortfolioCachedEvidenceKind/u);
  assert.match(source, /useEffect\(\(\) => \{/u);
  assert.match(
    source,
    /cannot reappear as an apparently current cached Home portfolio/u,
  );
  assert.match(source, /subscribeToAccountRegistry\(invalidateAuthority\)/u);
  assert.match(
    source,
    /cancel\(true\);[\s\S]*AppState\.currentState === "active"/u,
  );
  assert.match(
    source,
    /if \(!cachedPublished\)[\s\S]*?\} else \{[\s\S]*?current\.phase === "ready" && current\.refreshing[\s\S]*?refreshing: false/u,
  );
});
