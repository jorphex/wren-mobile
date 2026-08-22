import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(
  "src/components/activity/ActivityDetailScreen.tsx",
  "utf8",
);
const route = readFileSync("app/activity/[operationId].tsx", "utf8");

test("Activity detail is a read-only inspector with distinct local and configured-network evidence", () => {
  assert.match(screen, /title="Transaction details"/u);
  assert.match(screen, /Transfer and call facts/u);
  assert.match(screen, /Configured-network evidence/u);
  assert.match(screen, /Technical details/u);
  assert.match(screen, /Receipt and confirmations do not prove finality\./u);
  assert.match(screen, /label="Receipt block hash"/u);
  assert.match(
    screen,
    /Configured-network evidence is stale\. Showing the last observed result\./u,
  );
  assert.match(screen, /<WrenNotice/u);
  assert.match(screen, /tone=\{outcomeTone\(detail\.status\)\}/u);
  assert.match(
    screen,
    /status === "failed" \|\| status === "reorged"\) return "danger"/u,
  );
  assert.match(screen, /actionLabel="Try again"/u);
  assert.match(screen, /onAction=\{onRefresh\}/u);
  assert.match(
    screen,
    /const recipient = local\.erc20\?\.recipient \?\? local\.to/u,
  );
  assert.match(screen, /return "Review cancelled";/u);
  assert.match(screen, /No transaction was signed or sent\./u);
  assert.match(screen, /return "Monitoring stopped";/u);
  assert.match(screen, /kind === "earn-workflow-step"/u);
  assert.match(screen, /return "Earn step"/u);
  assert.match(
    screen,
    /stopped monitoring after 30 days\. No current network evidence is shown\./u,
  );
  assert.match(
    screen,
    /Local facts and configured-network evidence are separate\./u,
  );
  assert.match(screen, /return "Successful receipt";/u);
  assert.match(
    screen,
    /value=\{receiptBlockNumber\(detail\.receipt\.blockNumber\)\}/u,
  );
  assert.match(screen, /\^0x\(\?:0\|\[1-9a-f\]\[0-9a-f\]\*\)\$\/u/u);
  assert.match(screen, /BigInt\(value\)\.toString\(10\)/u);
  assert.match(
    screen,
    /earlier receipt changed or disappeared on the configured network\. Status is uncertain\./u,
  );
  assert.match(screen, /action: "Copy sender address"/u);
  assert.match(screen, /copied: "Recipient address copied"/u);
  assert.match(screen, /hint: "Copies the exact transaction hash"/u);
  assert.match(screen, /Recovery options are on the Activity list\./u);
  assert.match(screen, /Submission options are on the Activity list\./u);
  assert.match(screen, /Number\.isSafeInteger\(value\)/u);
  assert.match(screen, /return "Unavailable";/u);
  assert.match(screen, /detail\.chain\.availability === "enabled"/u);
  assert.match(screen, /availability === "disabled"/u);
  assert.match(screen, /availability === "not-configured"/u);
  assert.match(screen, /"Not configured"/u);
  assert.match(screen, /"Configuration unavailable"/u);
  assert.match(
    screen,
    /This network is not configured in Wren\. No current network evidence is available\./u,
  );
  assert.match(
    screen,
    /This network is disabled in Wren\. No current network evidence is available\./u,
  );
  assert.match(
    screen,
    /could not read this network configuration\. No current network evidence is shown\./u,
  );
  assert.match(
    screen,
    /detail\.chain\.availability === "enabled" && detail\.receipt/u,
  );
  assert.match(screen, /valuesHidden = true/u);
  assert.match(screen, /MASKED_BALANCE_VALUE/u);
  assert.match(route, /valuesHidden=\{privacy\.accountValuesHidden\}/u);
  assert.doesNotMatch(screen, /detail\.chain\.configuration/u);
  assert.doesNotMatch(
    screen,
    /rawTransaction|unsignedTransaction|signedTransaction|explorer|share|broadcast|simulate|retry/iu,
  );
});

test("Activity detail copies only exact public values with bounded, fenced feedback", () => {
  assert.match(route, /import \* as Clipboard from "expo-clipboard"/u);
  assert.match(route, /Clipboard\.setStringAsync\(value\)/u);
  assert.match(route, /copyAction\.run\(\(\) => copy\(value, label\)\)/u);
  assert.match(route, /\}, 1_800\);/u);
  assert.match(
    route,
    /copyGeneration\.current === generation &&\s+focused\.current/u,
  );
  assert.match(route, /clearTimeout\(copyFeedbackTimer\.current\)/u);
  assert.match(route, /Sender address could not be copied\./u);
  assert.match(route, /Recipient address copied/u);
  assert.match(route, /AccessibilityInfo\.setAccessibilityFocus/u);
  assert.match(route, /AppState\.addEventListener\("change"/u);
  assert.match(route, /if \(!appActive\.current\) clearCopyFeedback\(\);/u);
  assert.match(route, /focused\.current &&\s+appActive\.current/u);
});
