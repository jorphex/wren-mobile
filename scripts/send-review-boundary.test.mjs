import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const sendRoute = await readFile(
  new URL("../app/send/index.tsx", import.meta.url),
  "utf8",
);
const homeRoute = await readFile(
  new URL("../app/(tabs)/index.tsx", import.meta.url),
  "utf8",
);
const executionRuntime = await readFile(
  new URL(
    "../src/application/transactionExecutionRuntime.native.ts",
    import.meta.url,
  ),
  "utf8",
);

test("keeps transfer execution production-wired and native-gated", () => {
  assert.match(sendRoute, /buildNativeSendReview/);
  assert.match(sendRoute, /buildNativeTransferPreflight/);
  assert.match(sendRoute, /executeAndSubmitNativeTransfer/);
  assert.match(sendRoute, /vault\.status\.canSignNativeTransfer/);
  assert.match(
    sendRoute,
    /Native signing is gated for this build or[\s\S]*device/,
  );
  assert.match(sendRoute, /label="Continue to native review"/);
  assert.match(sendRoute, /disabled=\{!canExecute\}/);
  assert.match(
    sendRoute,
    /evidenceStale[\s\S]*!vault\.status\.canSignNativeTransfer/,
  );
  assert.match(executionRuntime, /executeNativeTransfer\(/);
  assert.match(executionRuntime, /submitSignedTransaction\(/);
  assert.match(executionRuntime, /reconcileUncertainTransaction\(/);
  assert.match(executionRuntime, /retryUncertainTransaction\(/);
  assert.match(
    homeRoute,
    /activeAccount\?\.type !== "watch"[\s\S]*Boolean\(activeAccount\)/,
  );
  assert.match(sendRoute, /readAccountRegistryInTransaction/);
  assert.match(sendRoute, /const selected = accountRegistry\.selected/);
  assert.doesNotMatch(sendRoute, /signers\[0\]|secretAccounts\[0\]/);
  assert.match(homeRoute, /disabled=\{!canSend\}/);
  assert.match(homeRoute, /navigateOnce\("\/send"\)/);

  for (const forbiddenIdentifier of [
    "presentSigningFlowAsync",
    "eth_sendRawTransaction",
    "submitSignedTransaction",
    "createRawTransactionSubmissionAdapter",
    "sendTransaction",
    "broadcastTransaction",
    "WrenVaultModule",
  ]) {
    assert.doesNotMatch(sendRoute, new RegExp(forbiddenIdentifier));
  }
});
