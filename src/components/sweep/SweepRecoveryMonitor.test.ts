import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const layout = readFileSync("app/_layout.tsx", "utf8");
const monitor = readFileSync(
  "src/components/sweep/SweepRecoveryMonitor.tsx",
  "utf8",
);
const recovery = readFileSync("src/application/sweepRecovery.ts", "utf8");

test("ordinary builds never mount Sweep recovery or gain database and RPC work", () => {
  assert.match(
    layout,
    /const qualificationBuild = WrenVaultModule\.qualificationBuild === true/u,
  );
  assert.match(
    layout,
    /returning && qualificationBuild \? <SweepRecoveryMonitor \/> : null/u,
  );
  assert.match(monitor, /status\.qualificationBuild !== true/u);
  assert.match(monitor, /status\.canSignSweepCall !== true/u);
  assert.ok(
    monitor.indexOf("status.qualificationBuild !== true") <
      monitor.indexOf("recoverAdmittedSweepOperations({"),
  );
});

test("Sweep recovery is foreground-only, coalesced, bounded, and abortable", () => {
  assert.match(monitor, /AppState\.currentState !== "active"/u);
  assert.match(monitor, /AppState\.addEventListener\("change"/u);
  assert.match(monitor, /if \(active\.current\) \{[\s\S]*queued = true/u);
  assert.match(monitor, /const MAX_FOCUSED_POLLS = 8/u);
  assert.match(monitor, /const POLL_INTERVAL_MS = 15_000/u);
  assert.match(monitor, /listSweepReconciliationCandidates\(database\)/u);
  assert.match(monitor, /active\.current\?\.abort\(\)/u);
  assert.match(monitor, /subscription\.remove\(\)/u);
});

test("the mounted pass remains receipt-only and never continues a Sweep suffix", () => {
  assert.match(
    recovery,
    /const METHODS = \["eth_getTransactionReceipt", "eth_getBlockByNumber"\]/u,
  );
  assert.match(recovery, /settleSweepCallReceipt/u);
  assert.doesNotMatch(
    recovery,
    /recoverRestoredTransactionOperations|presentSweepCallSigningFlowAsync|recordSignedTransaction|submitRawTransaction/u,
  );
});
