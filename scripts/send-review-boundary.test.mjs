import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const sendRoute = await readFile(
  new URL("../app/send/index.tsx", import.meta.url),
  "utf8",
);
const nativeReview = await readFile(
  new URL(
    "../modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidNativeTransferSigningFlow.kt",
    import.meta.url,
  ),
  "utf8",
);
const homeRoute = await readFile(
  new URL("../app/(tabs)/index.tsx", import.meta.url),
  "utf8",
);
const homeQuickActions = await readFile(
  new URL("../src/components/home/HomeQuickActions.tsx", import.meta.url),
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
  const productSend = sendRoute;
  assert.match(sendRoute, /NativeTransferPreflightRequest/);
  assert.match(
    sendRoute,
    /prepareNativeTransferFeeEditSource\([\s\S]*expectedChainId: publicState.chain.id/u,
  );
  assert.match(sendRoute, /executeAndSubmitNativeTransfer/);
  assert.match(sendRoute, /vault\.status\.canSignNativeTransfer/);
  assert.match(nativeReview, /Review transfer/);
  assert.match(nativeReview, /Show transaction details/);
  assert.match(nativeReview, /AndroidWrenSigningUi\.riskNotice/);
  assert.doesNotMatch(nativeReview, /CheckBox|acknowledgmentBoxes/);
  assert.match(sendRoute, /label="Review"/);
  assert.match(sendRoute, /afterNativeSigning/);
  assert.match(sendRoute, /BroadcastingTransferScreen/);
  assert.match(
    sendRoute,
    /disabled=\{[\s\S]*vault\.phase !== "ready"[\s\S]*!vault\.status\.canSignNativeTransfer/u,
  );
  assert.match(sendRoute, /<WrenScreen[\s\S]*actionShelf=/u);
  assert.doesNotMatch(
    sendRoute,
    /buildNativeSendReview|buildNativeTransferPreflight/,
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
  assert.match(homeQuickActions, /disabled=\{!canSend\}/);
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
    assert.doesNotMatch(productSend, new RegExp(forbiddenIdentifier));
  }
});
