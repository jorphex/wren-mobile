import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const home = readFileSync("app/(tabs)/index.tsx", "utf8");
const provider = readFileSync(
  "src/components/walletConnect/WalletConnectProvider.tsx",
  "utf8",
);
const hook = readFileSync("src/application/useWalletConnect.ts", "utf8");
const domain = readFileSync("src/domain/walletConnect.ts", "utf8");
const client = readFileSync("src/adapters/walletConnect/client.ts", "utf8");
const runtime = readFileSync(
  "src/application/walletCallRuntime.native.ts",
  "utf8",
);

test("keeps WalletConnect handler authority stable across ordinary rerenders", () => {
  assert.match(provider, /const qualification = useMemo\(/u);
  assert.doesNotMatch(provider, /\[database, vault\]/u);
  assert.doesNotMatch(home, /useWalletConnect\(/u);
  assert.match(hook, /const signingHandler = useMemo\(/u);
  assert.match(hook, /createNativeSigningHandler\(\{\n\s*qualificationBuild,/u);
  assert.doesNotMatch(hook, /createNativeSigningHandler\(qualification\)/u);
  assert.match(hook, /const transactionsQualified =/u);
  assert.match(
    hook,
    /const chainsQualified = qualified && canManageWalletChains/u,
  );
});

test("does not advertise or intake EIP-3085 without a true add flow", () => {
  assert.doesNotMatch(domain, /wallet_addEthereumChain/u);
  assert.doesNotMatch(client, /wallet_addEthereumChain/u);
  assert.doesNotMatch(runtime, /addChain/u);
  assert.match(domain, /wallet_switchEthereumChain/u);
  assert.match(client, /\.switchChain\(chainRequest\)/u);
  assert.match(runtime, /already-enabled local chain/u);
});
