import assert from "node:assert/strict";
import test from "node:test";

import { createEvmChain } from "../domain/chain";
import { buildSanitizedDiagnosticsBundle } from "./diagnosticsBundle";

test("builds a stable support bundle without endpoint URLs or wallet data", () => {
  const chain = createEvmChain({
    id: "eip155:1",
    name: "A name that must not be copied",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcEndpoints: [
      {
        id: "private-user-label",
        url: "https://rpc.example.test/path?token=do-not-copy",
        enabled: true,
      },
    ],
    source: "custom",
    enabled: true,
    testnet: false,
  });
  const bundle = buildSanitizedDiagnosticsBundle({
    appVersion: "0.1.0",
    runtime: "android 16",
    databaseSchemaVersion: 23,
    databaseHealth: "available",
    notificationPreference: "on",
    capabilities: {
      canStoreSecrets: true,
      canDeriveSeedAccounts: true,
      canSignPersonalMessage: true,
      canSignEip712V4: true,
      canSignNativeTransfer: true,
      canEditEip1559Fees: true,
      canSignContractCall: true,
      canTransferErc20: false,
      canRevokeEip7702: false,
      canExecuteWalletCalls: false,
      canExecuteEarnWorkflow: false,
      nativeCoreSelfTestPassed: true,
      walletConnectConfigured: false,
    },
    chains: [chain],
  });
  assert.match(bundle, /chain=eip155:1/u);
  assert.match(bundle, /endpointHealth=not-probed/u);
  assert.match(bundle, /source=custom/u);
  assert.doesNotMatch(bundle, /endpointFingerprint/u);
  for (const forbidden of [
    "https://",
    "do-not-copy",
    "private-user-label",
    "A name that must not be copied",
    "0x000000000000000000000000000000000000",
  ]) {
    assert.doesNotMatch(
      bundle,
      new RegExp(forbidden.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
    );
  }
});

test("drops unsafe app and runtime fields instead of copying them", () => {
  const bundle = buildSanitizedDiagnosticsBundle({
    appVersion: "https://not-a-version.example",
    runtime: "android\nsecret",
    databaseSchemaVersion: 23,
    databaseHealth: "available",
    notificationPreference: "off",
    capabilities: {
      canStoreSecrets: null,
      canDeriveSeedAccounts: null,
      canSignPersonalMessage: null,
      canSignEip712V4: null,
      canSignNativeTransfer: null,
      canEditEip1559Fees: null,
      canSignContractCall: null,
      canTransferErc20: null,
      canRevokeEip7702: null,
      canExecuteWalletCalls: null,
      canExecuteEarnWorkflow: null,
      nativeCoreSelfTestPassed: null,
      walletConnectConfigured: false,
    },
    chains: [],
  });
  assert.match(bundle, /appVersion=unavailable/u);
  assert.match(bundle, /runtime=unavailable/u);
  assert.equal(bundle.includes("https://not-a-version.example"), false);
  assert.equal(bundle.includes("android\nsecret"), false);
});
