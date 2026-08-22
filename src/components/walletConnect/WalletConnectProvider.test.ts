import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const provider = readFileSync(
  "src/components/walletConnect/WalletConnectProvider.tsx",
  "utf8",
);
const layout = readFileSync("app/_layout.tsx", "utf8");
const home = readFileSync("app/(tabs)/index.tsx", "utf8");
const entry = readFileSync("index.ts", "utf8");

test("the custom entry installs WalletConnect native shims before Expo Router", () => {
  const compatibility = entry.indexOf(
    'import "@walletconnect/react-native-compat";',
  );
  const router = entry.indexOf('import "expo-router/entry";');
  assert.ok(compatibility >= 0);
  assert.ok(router > compatibility);
});

test("the returning product stack owns one route-independent WalletConnect coordinator", () => {
  assert.equal((provider.match(/useWalletConnect\(/gu) ?? []).length, 1);
  assert.doesNotMatch(home, /useWalletConnect\(/u);
  assert.doesNotMatch(home, /useVaultLifecycle\(/u);
  assert.match(home, /useWalletConnectContext\(\)/u);
  assert.match(
    layout,
    /returning \? \(\s*<WalletConnectProvider>\s*<PendingAccountActivationMonitor \/>\s*\{productStack\}\s*<\/WalletConnectProvider>/u,
  );
  assert.match(layout, /<Stack\.Protected guard=\{returning\}>/u);
});

test("the coordinator reads and invalidates complete public authority", () => {
  assert.match(provider, /withExclusiveTransactionAsync/u);
  assert.match(provider, /readAccountRegistryInTransaction\(transaction\)/u);
  assert.match(provider, /readEvmChainRegistryInTransaction\(transaction\)/u);
  assert.match(provider, /subscribeToAccountRegistry\(\(\) => load\(true\)\)/u);
  assert.match(
    provider,
    /subscribeToChainRegistry\(\(origin\) =>\s*load\(true, origin\)/u,
  );
  assert.match(
    provider,
    /qualificationBuild = WrenVaultModule\.qualificationBuild === true/u,
  );
  assert.match(
    provider,
    /const canManageWalletChains =\s*qualificationBuild && \(canSignNativeTransfer \|\| canSignContractCall\)/u,
  );
  assert.match(provider, /canManageWalletChains,/u);
  assert.match(provider, /supportedSessionMethods\(/u);
  assert.match(
    provider,
    /canManageWalletChains,\s*canSignEip712V3,\s*\)\s*:\s*Object\.freeze/u,
  );
  assert.match(
    provider,
    /canSignContractCall,\s*canSignEip712V3,\s*canSignEip712V4,/u,
  );
  assert.match(
    provider,
    /const walletConnectAuthorityReady =\s*authority\.phase === "ready" &&\s*\(!qualificationBuild \|\| qualifiedVault\) &&\s*admissibleChains\.length > 0/u,
  );
  assert.match(
    provider,
    /vault\.phase === "ready" \? vault\.status : undefined/u,
  );
  assert.match(provider, /if \(!observedVaultStatus && !vaultStatusFailed\)/u);
  assert.doesNotMatch(
    provider,
    /vault\.phase === "starting"[^}]*setVaultStatus/u,
  );
  assert.match(provider, /authorityRevision\.current \+= 1/u);
  assert.match(provider, /authority: proposalAuthority/u);
  assert.match(home, /proposalAuthority=\{walletConnectAuthority\}/u);
  assert.match(home, /walletConnect\.approveProposal\(proposalId, expected\)/u);
});

test("registry refresh pauses admission without presenting transient account deletion", () => {
  assert.match(
    provider,
    /if \(withdrawReadyState\) authoritySuspender\.current\(origin\);/u,
  );
  assert.doesNotMatch(
    provider,
    /if \(withdrawReadyState\) setAuthority\(\{ phase: "loading" \}\)/u,
  );
  assert.match(
    provider,
    /authoritySuspender\.current = walletConnect\.suspendAuthorityAdmission/u,
  );
});
