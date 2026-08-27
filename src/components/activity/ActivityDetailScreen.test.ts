import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync(
  "src/components/activity/ActivityDetailScreen.tsx",
  "utf8",
);
const route = readFileSync("app/activity/[operationId].tsx", "utf8");

test("Activity detail presents lifecycle, exact evidence, and in-place recovery", () => {
  assert.match(screen, /title="Transaction details"/u);
  assert.match(screen, /<TransactionLifecycle/u);
  assert.match(screen, /<TransactionRecoveryShelf/u);
  assert.match(screen, /kind === "earn-workflow-step"/u);
  assert.match(screen, /label="Submit transaction"/u);
  assert.match(
    screen,
    /label=\{retryReady \? "Check again" : "Check status"\}/u,
  );
  assert.match(screen, /label="Retry same transaction"/u);
  assert.match(screen, /<DetailSection title="Transaction">/u);
  assert.match(screen, /title="Network evidence"/u);
  assert.match(screen, /Technical details/u);
  assert.match(screen, /Confirmations are not finality\./u);
  assert.match(screen, /Show technical details/u);
  assert.match(screen, /technicalVisible \? \(/u);
  assert.match(screen, /label="Receipt block hash"/u);
  assert.match(screen, /Live status may be out of date\./u);
  assert.match(screen, /<WrenNotice/u);
  assert.match(screen, /actionLabel="Try again"/u);
  assert.match(screen, /onAction=\{onRefresh\}/u);
  assert.match(
    screen,
    /const recipient = local\.erc20\?\.recipient \?\? local\.to/u,
  );
  assert.match(screen, /kind === "earn-workflow-step"/u);
  assert.match(screen, /return "Earn step"/u);
  assert.match(screen, /"Successful receipt"/u);
  assert.match(
    screen,
    /value=\{receiptBlockNumber\(detail\.receipt\.blockNumber\)\}/u,
  );
  assert.match(screen, /\^0x\(\?:0\|\[1-9a-f\]\[0-9a-f\]\*\)\$\/u/u);
  assert.match(screen, /BigInt\(value\)\.toString\(10\)/u);
  assert.match(screen, /action: "Copy from"/u);
  assert.match(screen, /copied: "Recipient address copied"/u);
  assert.match(screen, /hint: "Copies the exact transaction hash"/u);
  assert.match(screen, /compactAddress\(value\)/u);
  assert.match(screen, /compactTransactionHash\(value\)/u);
  assert.match(screen, /accessibilityRole="button"/u);
  assert.match(screen, /Number\.isSafeInteger\(value\)/u);
  assert.match(screen, /return "Unavailable";/u);
  assert.match(screen, /detail\.chain\.availability === "enabled"/u);
  assert.match(screen, /availability === "disabled"/u);
  assert.match(screen, /availability === "not-configured"/u);
  assert.match(screen, /"Not configured"/u);
  assert.match(screen, /"Configuration unavailable"/u);
  assert.match(screen, /Add this network to check live status\./u);
  assert.match(screen, /Turn on this network to check live status\./u);
  assert.match(screen, /Live status could not be checked\./u);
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
    /rawTransaction|unsignedTransaction|signedTransaction|share|simulate/iu,
  );
  assert.match(
    screen,
    /onOpenCounterpartyContact \? "View contact" : "Save recipient"/u,
  );
  assert.match(screen, /label="View on explorer"/u);
  assert.match(route, /activityCounterpartyContactAction/u);
  assert.match(route, /activityExplorerTransactionUrl/u);
  assert.match(route, /Linking\.openURL\(explorerUrl\)/u);
  assert.match(route, /navigateOnce\(\{[\s\S]*pathname: "\/contacts\/add"/u);
  assert.match(route, /navigateOnce\(\{[\s\S]*pathname: "\/contacts\/\[id\]"/u);
  assert.match(route, /submitProductionSignedTransaction/u);
  assert.match(route, /reconcileProductionUncertainTransaction/u);
  assert.match(route, /retryProductionUncertainTransaction/u);
  assert.match(route, /The exact transaction was found on the network\./u);
  assert.match(route, /Resends the exact signed bytes without signing again/u);
  assert.match(
    route,
    /Use this only after the status check found no network evidence/u,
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

test("Activity detail owns one honest replacement lineage and explicit recovery", () => {
  assert.match(screen, /<TransactionReplacementShelf/u);
  assert.match(screen, /label="Speed up"/u);
  assert.match(screen, /label="Try to cancel"/u);
  assert.match(screen, /label="Check replacement"/u);
  assert.match(screen, /label="Discard unsubmitted replacement"/u);
  assert.match(screen, /<DetailSection title="Replacement">/u);
  assert.match(screen, /Original confirmed first/u);
  assert.match(route, /executeTransactionReplacement/u);
  assert.match(route, /reconcileTransactionReplacementProduct/u);
  assert.match(route, /retryUncertainTransactionReplacementProduct/u);
  assert.match(route, /The original may still confirm first/u);
  assert.match(route, /Nothing was resent/u);
  assert.doesNotMatch(
    route,
    /cancelled successfully|guaranteed cancellation/iu,
  );
});
