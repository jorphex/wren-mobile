import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const receive = readFileSync("app/receive/index.tsx", "utf8");
const networkEditor = readFileSync("app/networks/[chainId].tsx", "utf8");

test("Receive keeps one exact, chain-bound payment request for its QR and share action", () => {
  assert.match(receive, /value=\{paymentUri\}/u);
  assert.match(
    receive,
    /const qrFrameSize = Math\.max\([\s\S]*Math\.min\(144, width - wrenSpace\[12\]\)/u,
  );
  assert.match(receive, /height: qrFrameSize, width: qrFrameSize/u);
  assert.match(receive, /maxSize=\{qrFrameSize\}/u);
  assert.match(receive, /\{amountState\.error \? \(/u);
  assert.doesNotMatch(receive, /reservedCue/u);
  assert.match(receive, /\{networkName\}/u);
  assert.match(
    receive,
    /createReceivePaymentUri\(\s*account\.address,\s*chain\.id/u,
  );
  assert.match(
    receive,
    /requestedChain\s*\?[\s\S]*candidate\.id === requestedChain/u,
  );
  assert.match(receive, /Wren did not use a different network/u);
  assert.match(
    receive,
    /label=\{copied \? "Address copied" : "Copy address"\}/u,
  );
  assert.match(receive, /const sharePaymentRequest = \(\) =>/u);
  assert.match(receive, /if \(!paymentUri \|\| amountState\.error\) return;/u);
  assert.match(receive, /message: paymentUri/u);
  assert.match(receive, /title: "Wren payment request"/u);
  assert.match(
    receive,
    /const canSharePaymentRequest = Boolean\(paymentUri && !amountState\.error\)/u,
  );
  assert.match(receive, /disabled=\{!canSharePaymentRequest\}/u);
  assert.match(receive, />\s*Address only\s*</u);
  assert.match(receive, /label="Share request"/u);
  assert.match(receive, /accessibilityLabel="Share payment request"/u);
  assert.match(receive, /Clipboard\.setStringAsync\(account\.address\)/u);
  assert.match(receive, /setCopyError\(/u);
  assert.match(receive, /Select the address below and copy it manually/u);
  assert.match(receive, /hasRequestedChain && !chain/u);
  assert.match(receive, /requesting \$\{amount\.trim\(\)\}/u);
  assert.doesNotMatch(receive, /message: account\.address/u);
  assert.doesNotMatch(receive, /paymentUri:/u);
});

test("RPC endpoint controls share one compact row without shrinking touch targets", () => {
  assert.match(networkEditor, /icon="chevron-up"/u);
  assert.match(networkEditor, /icon="chevron-down"/u);
  assert.match(networkEditor, /icon="failed"/u);
  assert.match(networkEditor, /accessibilityLabel=\{`Remove endpoint/u);
  assert.match(networkEditor, /minHeight: 48/u);
  assert.match(networkEditor, /minWidth: 48/u);
  assert.equal(
    (networkEditor.match(/<View style=\{styles\.endpointActions\}>/gu) ?? [])
      .length,
    1,
  );
});
