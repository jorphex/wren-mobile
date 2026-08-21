import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const wallet = readFileSync("app/(tabs)/index.tsx", "utf8");
const networkEditor = readFileSync("app/networks/[chainId].tsx", "utf8");

test("Receive keeps a chain-bound QR but removes the redundant payment-URI surface", () => {
  assert.match(wallet, /value=\{receivePaymentUri\}/u);
  assert.match(wallet, /size=\{Math\.min\(184,/u);
  assert.match(wallet, /Network · \{selectedNetworkName\}/u);
  assert.match(wallet, /onPress=\{\(\) => void copyDisplayAddress\(\)\}/u);
  assert.doesNotMatch(wallet, /Copy payment URI|Share payment URI/u);
  assert.doesNotMatch(wallet, /receivePaymentUri:/u);
});

test("RPC endpoint controls share one compact row without shrinking touch targets", () => {
  assert.match(networkEditor, /label="↑"/u);
  assert.match(networkEditor, /label="↓"/u);
  assert.match(networkEditor, /label="×"/u);
  assert.match(networkEditor, /accessibilityLabel=\{`Remove endpoint/u);
  assert.match(networkEditor, /minHeight: 48/u);
  assert.match(networkEditor, /minWidth: 48/u);
  assert.equal(
    (networkEditor.match(/<View style=\{styles\.endpointActions\}>/gu) ?? [])
      .length,
    1,
  );
});
