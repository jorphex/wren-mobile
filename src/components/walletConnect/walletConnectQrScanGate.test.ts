import assert from "node:assert/strict";
import test from "node:test";

import {
  createWalletConnectQrScanGate,
  MAX_WALLETCONNECT_PAIRING_URI_LENGTH,
  normalizeWalletConnectPairingUri,
} from "./walletConnectQrScanGate";

const validUri = `wc:${"a".repeat(64)}@2?relay-protocol=irn&symKey=${"b".repeat(64)}`;

test("normalizes only bounded WalletConnect v2 pairing URIs", () => {
  assert.equal(normalizeWalletConnectPairingUri(`  ${validUri}  `), validUri);
  assert.equal(
    normalizeWalletConnectPairingUri("https://example.com"),
    undefined,
  );
  assert.equal(
    normalizeWalletConnectPairingUri(
      `wc:${"a".repeat(64)}@1?relay-protocol=irn&symKey=${"b".repeat(64)}`,
    ),
    undefined,
  );
  assert.equal(
    normalizeWalletConnectPairingUri(
      `wc:${"z".repeat(64)}@2?relay-protocol=irn&symKey=${"b".repeat(64)}`,
    ),
    undefined,
  );
  assert.equal(
    normalizeWalletConnectPairingUri(
      `wc:${"a".repeat(64)}@2?symKey=${"b".repeat(64)}`,
    ),
    undefined,
  );
  assert.equal(
    normalizeWalletConnectPairingUri(
      `${validUri}${"x".repeat(MAX_WALLETCONNECT_PAIRING_URI_LENGTH)}`,
    ),
    undefined,
  );
  assert.equal(
    normalizeWalletConnectPairingUri({ toString: () => validUri } as never),
    undefined,
  );
});

test("scan gate admits one valid URI and ignores noisy callbacks", () => {
  const gate = createWalletConnectQrScanGate();
  const first = gate.begin(validUri);
  assert.equal(first.kind, "accepted");
  assert.deepEqual(gate.begin(validUri), { kind: "busy" });

  if (first.kind !== "accepted") assert.fail("expected accepted scan");
  assert.equal(gate.isCurrent(first.token), true);
  gate.reset();
  assert.equal(gate.isCurrent(first.token), false);

  const second = gate.begin(validUri);
  assert.equal(second.kind, "accepted");
});

test("invalid scans never acquire the single-flight latch", () => {
  const gate = createWalletConnectQrScanGate();
  assert.deepEqual(gate.begin("not-walletconnect"), { kind: "invalid" });
  assert.equal(gate.begin(validUri).kind, "accepted");
});
