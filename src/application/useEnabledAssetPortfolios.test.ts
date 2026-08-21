import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("all-network balances remain activation, focus, foreground and registry owned", () => {
  const source = readFileSync(
    new URL("./useEnabledAssetPortfolios.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /active = true/u);
  assert.match(source, /useFocusEffect/u);
  assert.match(source, /subscribeToChainRegistry/u);
  assert.match(source, /ENABLED_ASSET_PORTFOLIOS_HOOK_DEADLINE_MS = 35_000/u);
  assert.match(source, /authorityEpoch/u);
  assert.match(
    source,
    /Asset refresh timed out\. Showing last known assets\./u,
  );
  assert.match(
    source,
    /current\.authorityEpoch === requestAuthorityEpoch && current\.portfolio/u,
  );
  assert.match(source, /useEffect\(\(\) => \{/u);
  assert.match(source, /subscription deliberately outlives route focus/u);
  assert.match(source, /subscribeToChainRegistry\(invalidateAuthority\)/u);
  assert.match(source, /authorityEpoch\.current \+= 1;[\s\S]*cancel\(true\);/u);
  assert.match(
    source,
    /focused\.current && active && AppState\.currentState === "active"[\s\S]*void load\(\);/u,
  );
  assert.match(source, /onInactive: \(\) => cancel\(false\)/u);
  assert.match(source, /return \(\) => \{[\s\S]*cancel\(false\)/u);
  assert.match(source, /requestedAssetIds,/u);
  assert.match(
    source,
    /mergeEnabledPortfolioPages\(current\.portfolio, portfolio\)/u,
  );
  assert.match(source, /requestVisibleAssetIds/u);
  assert.match(source, /ASSET_PORTFOLIO_MAX_REQUESTED_ASSET_IDS/u);
  assert.doesNotMatch(source, /selectHomeChain|setSelectedEvmChain|eth_send/u);
});
