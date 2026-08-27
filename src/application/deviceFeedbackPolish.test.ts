import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const receive = readFileSync("app/receive/index.tsx", "utf8");
const networkEditor = readFileSync("app/networks/[chainId].tsx", "utf8");

test("Receive distinguishes chain-neutral addresses from exact chain-bound requests", () => {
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
    /if \(allNetworks\) return createReceiveAddressUri\(account\.address\)/u,
  );
  assert.match(receive, /candidate\.id === receiveNetwork/u);
  assert.match(receive, /Wren did not use a different network/u);
  assert.match(
    receive,
    /copiedAddress === account\.address[\s\S]*\? "Address copied"[\s\S]*: "Copy address"/u,
  );
  assert.match(receive, /const sharePaymentRequest = \(\) =>/u);
  assert.match(receive, /if \(!paymentUri \|\| amountState\.error\) return;/u);
  assert.match(receive, /message: paymentUri/u);
  assert.match(
    receive,
    /title: allNetworks \? "Wren address" : "Wren payment request"/u,
  );
  assert.match(
    receive,
    /const canSharePaymentRequest = Boolean\(paymentUri && !amountState\.error\)/u,
  );
  assert.match(receive, /disabled=\{!canSharePaymentRequest\}/u);
  assert.match(receive, />\s*Address only\s*</u);
  assert.match(
    receive,
    /label=\{allNetworks \? "Share address" : "Share request"\}/u,
  );
  assert.match(
    receive,
    /allNetworks \? "Share address" : "Share payment request"/u,
  );
  assert.match(receive, /Clipboard\.setStringAsync\(address\)/u);
  assert.match(receive, /setCopyError\(/u);
  assert.match(receive, /Select the address below and copy it manually/u);
  assert.match(
    receive,
    /malformedRequestedChain \|\| \(!allNetworks && !chain\)/u,
  );
  assert.match(receive, /requesting \$\{amount\.trim\(\)\}/u);
  assert.match(receive, /title="Receive network"/u);
  assert.match(receive, /title="Receive account"/u);
  assert.match(receive, /const \[receiveAccountId, setReceiveAccountId\]/u);
  assert.match(receive, /candidate\.id === receiveAccountId/u);
  assert.match(receive, /setReceiveAccountId\(accountId\)/u);
  assert.match(
    receive,
    /const chooseAccount[\s\S]*setCopiedAddress\(undefined\)[\s\S]*setReceiveAccountId/u,
  );
  assert.match(
    receive,
    /Shows this account on Receive without changing Wallet/u,
  );
  assert.doesNotMatch(receive, /selectCurrentAccount|setSelectedAccount/u);
  assert.doesNotMatch(receive, /Only receive assets supported on/u);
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
