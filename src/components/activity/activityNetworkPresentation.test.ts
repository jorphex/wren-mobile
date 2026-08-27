import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  activityNativeSymbol,
  activityNetworkLabel,
} from "./activityNetworkPresentation";

test("Activity uses canonical built-in network labels and native-unit facts", () => {
  assert.equal(activityNetworkLabel("eip155:1"), "Ethereum");
  assert.equal(activityNetworkLabel("eip155:11155111"), "Ethereum Sepolia");
  assert.equal(activityNetworkLabel("eip155:8453"), "Base");
  assert.equal(activityNativeSymbol("eip155:1"), "ETH");
  assert.equal(activityNativeSymbol("eip155:8453"), "ETH");
  assert.equal(activityNativeSymbol("eip155:11155111"), "sepETH");
  assert.equal(activityNativeSymbol("eip155:999999"), "native units");
});

test("Activity timeline rows retain compact spacing without separator clutter", () => {
  const source = readFileSync(
    "src/components/activity/ActivityTimelineList.tsx",
    "utf8",
  );
  assert.doesNotMatch(source, /borderBottomWidth/u);
  assert.doesNotMatch(source, /row: \{[^}]*marginBottom/u);
  assert.match(
    source,
    /row: \{[\s\S]*?minHeight: 56,[\s\S]*?paddingVertical: wrenSpace\[1\]/u,
  );
  assert.match(source, /activityNetworkLabel\(entry\.chainId\)/u);
});
