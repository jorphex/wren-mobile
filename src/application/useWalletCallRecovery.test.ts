import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync("src/application/useWalletCallRecovery.ts", "utf8");

test("wallet-call recovery is foreground-only, cancellable, and receipt-only", () => {
  assert.match(source, /AppState\.currentState !== "active"/u);
  assert.match(source, /new AbortController\(\)/u);
  assert.match(source, /controller\?\.abort\(\)/u);
  assert.match(source, /recoverWalletCallOperations/u);
  assert.doesNotMatch(
    source,
    /submitProduction|executeAndSubmit|retryProduction|nativeVault/u,
  );
});
