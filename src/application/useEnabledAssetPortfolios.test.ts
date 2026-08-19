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
  assert.match(source, /onInactive: \(\) => cancel\(true\)/u);
  assert.match(source, /return \(\) => \{[\s\S]*cancel\(true\)/u);
  assert.doesNotMatch(source, /selectHomeChain|setSelectedEvmChain|eth_send/u);
});
