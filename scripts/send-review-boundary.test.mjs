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

test("keeps the staged transfer UI read-only and signer-gated", () => {
  assert.match(sendRoute, /buildNativeSendReview/);
  assert.match(sendRoute, /buildNativeTransferPreflight/);
  assert.match(sendRoute, /Review only — Wren cannot sign or send this\./);
  assert.match(
    homeRoute,
    /activeAccount\?\.type !== "watch"[\s\S]*Boolean\(activeAccount\)/,
  );
  assert.match(sendRoute, /readAccountRegistryInTransaction/);
  assert.match(sendRoute, /const selected = accountRegistry\.selected/);
  assert.doesNotMatch(sendRoute, /signers\[0\]|secretAccounts\[0\]/);
  assert.match(homeRoute, /disabled=\{!canSend\}/);
  assert.match(homeRoute, /router\.push\("\/send"\)/);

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
  assert.doesNotMatch(sendRoute, />\s*(?:SEND|CONFIRM|APPROVE|SIGN)\s*</);
});
