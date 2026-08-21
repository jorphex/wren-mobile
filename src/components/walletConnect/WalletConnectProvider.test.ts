import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const provider = readFileSync(
  "src/components/walletConnect/WalletConnectProvider.tsx",
  "utf8",
);
const layout = readFileSync("app/_layout.tsx", "utf8");
const home = readFileSync("app/(tabs)/index.tsx", "utf8");

test("the returning product stack owns one route-independent WalletConnect coordinator", () => {
  assert.equal((provider.match(/useWalletConnect\(/gu) ?? []).length, 1);
  assert.doesNotMatch(home, /useWalletConnect\(/u);
  assert.doesNotMatch(home, /useVaultLifecycle\(/u);
  assert.match(home, /useWalletConnectContext\(\)/u);
  assert.match(
    layout,
    /returning \? \(\s*<WalletConnectProvider>\{productStack\}<\/WalletConnectProvider>/u,
  );
  assert.match(layout, /<Stack\.Protected guard=\{returning\}>/u);
});

test("the coordinator reads and invalidates complete public authority", () => {
  assert.match(provider, /withExclusiveTransactionAsync/u);
  assert.match(provider, /readAccountRegistryInTransaction\(transaction\)/u);
  assert.match(provider, /readEvmChainRegistryInTransaction\(transaction\)/u);
  assert.match(provider, /subscribeToAccountRegistry\(\(\) => load\(true\)\)/u);
  assert.match(provider, /subscribeToChainRegistry\(\(\) => load\(true\)\)/u);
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
    /authority\.phase === "ready" && \(!qualificationBuild \|\| qualifiedVault\)/u,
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
  assert.match(home, /supportedMethods: walletConnectSupportedMethods/u);
  assert.match(home, /supportedChains: walletConnectSupportedChains/u);
});
