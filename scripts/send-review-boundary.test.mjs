import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const sendRoute = await readFile(
  new URL("../app/send/index.tsx", import.meta.url),
  "utf8",
);

test("Send cannot bypass application signing and submission boundaries", () => {
  const productSend = sendRoute;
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
