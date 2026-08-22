import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  activityNativeSymbol,
  activityNetworkLabel,
} from "./activityNetworkPresentation";

test("Activity uses canonical network labels without changing native-unit facts", () => {
  assert.equal(activityNetworkLabel("eip155:1"), "Ethereum");
  assert.equal(activityNetworkLabel("eip155:11155111"), "Ethereum Sepolia");
  assert.equal(activityNetworkLabel("eip155:8453"), "EIP-155 8453");
  assert.equal(activityNativeSymbol("eip155:1"), "ETH");
  assert.equal(activityNativeSymbol("eip155:11155111"), "sepETH");
});

test("Activity timeline rows retain compact hairline separation", () => {
  const source = readFileSync(
    "src/components/activity/ActivityTimelineList.tsx",
    "utf8",
  );
  assert.match(
    source,
    /row: \{[\s\S]*?borderBottomWidth: StyleSheet\.hairlineWidth/u,
  );
  assert.match(source, /activityNetworkLabel\(entry\.chainId\)/u);
});
