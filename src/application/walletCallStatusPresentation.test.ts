import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const hook = readFileSync("src/application/useWalletConnect.ts", "utf8");
const home = readFileSync("app/(tabs)/index.tsx", "utf8");
const sheet = readFileSync("src/components/WrenSheet.tsx", "utf8");

test("wallet_showCallsStatus resolves only after the private status sheet is rendered", () => {
  assert.match(hook, /new Promise<void>/u);
  assert.match(hook, /Wallet-call status was not shown/u);
  assert.match(home, /activeSheet === "wallet-call-status"/u);
  assert.match(home, /onShown=\{\(\) => \{/u);
  assert.match(home, /<WrenSheet/u);
  assert.match(sheet, /previousVisible/u);
  assert.match(sheet, /!wasVisible/u);
  assert.match(home, /confirmWalletCallStatusShown/u);
  assert.match(sheet, /announceForAccessibility\(announcement/u);
  assert.match(home, /navigateOnce\("\/\(tabs\)"\)/u);
  assert.match(home, /pendingSheetFocusRestore/u);
  assert.doesNotMatch(
    home,
    /activeSheet !== "wallet-call-status"[\s\S]{0,500}confirmWalletCallStatusShown/u,
  );
  assert.doesNotMatch(home, /walletCallStatus\.id|walletCallStatus\.topic/u);
});

test("background and dismissal reject an unshown status request", () => {
  assert.match(hook, /AppState\.addEventListener/u);
  assert.match(hook, /interruptPresentation\(\)/u);
  assert.match(hook, /pending\.reject\(\)/u);
  assert.match(home, /dismissWalletCallStatus/u);
});
