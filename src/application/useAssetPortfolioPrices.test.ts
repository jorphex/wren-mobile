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
  assert.match(source, /shared\.selectedPrices\.get\(identity\)/u);
  assert.match(source, /publishSelectedPrices\(requestIdentity/u);
  assert.match(source, /phase: "loading" as const/u);
  assert.match(source, /onInactive: \(\) => cancel\(false\)/u);
  assert.match(source, /return \(\) => \{[\s\S]*cancel\(false\)/u);
  assert.match(source, /selectedPrices\.get\(requestIdentity\)/u);
  assert.match(source, /batchedAssetPortfolioPriceIdentity/u);
  assert.match(source, /batchedAssetPortfolioRequestedAssetIds/u);
  assert.match(source, /onProgress: publishProgress/u);
  assert.match(source, /readCachedAssetPortfolioPrices/u);
  assert.match(source, /saveAssetPriceObservations/u);
  assert.doesNotMatch(source, /AsyncStorage|accountAddress/u);
});

test("selected portfolio reads retain shared evidence while another scope owns the route", async () => {
  const source = await readFile(
    new URL("./useAssetPortfolio.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /active = true/u);
  assert.match(source, /if \(!active\) \{/u);
  assert.match(source, /if \(!active\) \{[\s\S]*?cancel\(false\)/u);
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
    /cancel\(false\);[\s\S]*AppState\.currentState === "active"/u,
  );
  assert.match(source, /current\?\.phase === "ready"/u);
  assert.match(source, /cached: true,[\s\S]*refreshing: false/u);
  assert.match(source, /selectedPortfolioNeedsRefresh/u);
  assert.match(source, /setRevision\(\(current\) => current \+ 1\)/u);
  assert.match(source, /revision !== handledRevision\.current/u);
  assert.match(source, /if \(focused\.current\) void load\(force\)/u);
});
