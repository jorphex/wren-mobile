import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("legacy V3 bridge is public-only and exposes one exact capability", () => {
  const types = read("modules/wren-vault/src/WrenVault.types.ts");
  const requestStart = types.indexOf(
    "export interface WrenVaultEip712V3SignRequest",
  );
  const requestEnd = types.indexOf(
    "export type WrenVaultSigningRequest",
    requestStart,
  );
  assert.ok(requestStart >= 0 && requestEnd > requestStart);
  const request = types.slice(requestStart, requestEnd);
  assert.match(request, /readonly kind: "eip712V3"/);
  assert.match(request, /readonly typedDataHex: string/);
  assert.match(request, /readonly sourceCommitment: `0x\$\{string\}`/);
  assert.match(request, /readonly derivationPath: string \| null/);
  assert.doesNotMatch(
    request,
    /readonly (?:digest|signature|review|risk|domainSeparator|messageHash)\b/,
  );
  assert.match(types, /readonly canSignEip712V3: boolean/);
  assert.match(types, /readonly schemaVersion: 8/);

  const adapter = read("src/adapters/nativeVault/signingFlow.ts");
  assert.match(adapter, /keccak256\(review\.typedDataHex\)/);
  assert.match(
    adapter,
    /keccak256\(request\.typedDataHex\) !== request\.sourceCommitment/,
  );
  assert.match(adapter, /recoverAddress\(result\.digest, result\.signature\)/);
  assert.doesNotMatch(adapter, /broadcast|eth_sendRawTransaction|submitExact/);
});

test("ordinary Android rejects V3 before parsing and uses only the V3 core path", () => {
  const capabilities = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  );
  const module = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  );
  const parser = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip712V3.kt",
  );
  const flow = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip712V3SigningFlow.kt",
  );
  const coordinator = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
  );

  assert.match(capabilities, /DISTRIBUTION_EIP712_V3_SIGNING_ENABLED = false/);
  assert.match(
    capabilities,
    /DISTRIBUTION_EIP712_V3_SIGNING_ENABLED \|\| qualificationBuild/,
  );
  const gate = module.indexOf(
    "if (!AndroidBuildCapabilities.eip712V3SigningEnabled)",
  );
  const parse = module.indexOf("AndroidEip712V3RequestParser.parse", gate);
  assert.ok(gate >= 0 && parse > gate);
  assert.match(module, /presentEip712V3SigningFlowAsync/);
  assert.match(module, /cancelEip712V3SigningFlowAsync/);
  assert.match(
    module,
    /"canSignEip712V3" to AndroidBuildCapabilities\.eip712V3SigningEnabled/,
  );
  assert.match(parser, /value\.keys != REQUEST_KEYS/);
  assert.match(parser, /WrenCoreNative\.analyzeEip712V3\(/);
  assert.doesNotMatch(parser, /analyzeEip712V4/);
  assert.match(parser, /ANALYSIS_LENGTH = 132/);
  assert.match(parser, /block\[128\].*REVIEW_SCHEMA/);
  assert.match(parser, /block\[129\].*ENCODING_MARKER/);
  assert.match(
    parser,
    /inputCommitment\.contentEquals\(request\.sourceCommitmentBytes\)/,
  );
  assert.match(flow, /AndroidEip712V3Analyzer\.analyze\(request\)/);
  assert.match(flow, /finishEip712V3Sign\(/);
  assert.doesNotMatch(flow, /finishEip712V4Sign/);
  assert.match(flow, /FLAG_SECURE/);
  assert.match(flow, /isSignerAdmitted\(\)/);
  assert.match(flow, /"inputCommitment" to inputCommitment/);
  assert.match(flow, /"signer" to signer/);
  assert.match(
    flow,
    /V3 is opaque legacy typed data\. Missing fields may be omitted from the V3 signing digest\./,
  );
  assert.match(flow, /Unverified requester/);
  assert.match(coordinator, /fun finishEip712V3Sign\(/);
  assert.match(coordinator, /private fun executeEip712V3Sign\(/);
});

test("iOS keeps a complete dormant V3 path behind two literal false gates", () => {
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
  const flow = read("modules/wren-vault/ios/IOSEIP712V3FlowController.swift");
  const coordinator = read("modules/wren-vault/ios/IOSVaultCoordinator.swift");

  assert.match(flow, /static let distributionEnabled = false/);
  assert.match(flow, /static let qualificationEnabled = false/);
  const gate = module.indexOf("guard Self.eip712V3SigningEnabled else");
  const parse = module.indexOf("IOSEIP712V3Request(record: request)", gate);
  assert.ok(gate >= 0 && parse > gate);
  assert.match(module, /"canSignEip712V3": false/);
  assert.match(module, /presentEip712V3SigningFlowAsync/);
  assert.match(module, /cancelEip712V3SigningFlowAsync/);
  assert.match(flow, /wren_eip712_v3_analyze\(/);
  assert.doesNotMatch(flow, /wren_eip712_v4_analyze/);
  assert.match(flow, /analysisLength = 132/);
  assert.match(flow, /analysis\[128\] == 1, analysis\[129\] == 3/);
  assert.match(
    flow,
    /analysis\.subdata\(in: 96\.\.<128\) == expectedCommitment/,
  );
  assert.match(flow, /IOSEIP712V3Analyzer\.analyze\(/);
  assert.match(flow, /fresh == analysis/);
  assert.match(flow, /coordinator\.eip712V3Sign\(/);
  assert.match(flow, /UIApplication\.didEnterBackgroundNotification/);
  assert.match(flow, /UIScreen\.capturedDidChangeNotification/);
  assert.match(flow, /admissionValidation\(\)/);
  assert.match(flow, /inputCommitment: sourceCommitment/);
  assert.match(flow, /signer: address/);
  assert.match(
    flow,
    /V3 is opaque legacy typed data\. Missing fields may be omitted from the V3 signing digest\./,
  );
  assert.match(flow, /Unverified requester/);
  assert.match(coordinator, /func eip712V3Sign\(/);
  assert.match(coordinator, /private func eip712V3Sign\(/);
  assert.match(coordinator, /recoverEvmAddress\(digest: digestBytes/);
  assert.doesNotMatch(
    flow,
    /eth_sendRawTransaction|submitExact|\.broadcast\(/i,
  );
});

test("V3 transport is qualification-gated and preserves the exact native port", () => {
  const walletConnectDomain = read("src/domain/walletConnect.ts");
  const walletConnectClient = read("src/adapters/walletConnect/client.ts");
  const walletConnectRequests = read(
    "src/application/walletConnectRequests.ts",
  );
  const walletConnectHook = read("src/application/useWalletConnect.ts");
  const walletConnectProvider = read(
    "src/components/walletConnect/WalletConnectProvider.tsx",
  );
  const vaultAdapter = read("src/adapters/nativeVault/vault.ts");

  assert.match(walletConnectDomain, /eth_signTypedData_v3/);
  assert.match(walletConnectClient, /private readonly qualificationBuild/);
  assert.match(walletConnectClient, /this\.canEip712V3\(\)/);
  assert.match(walletConnectClient, /const cancel = handler\?\.cancelEip712V3/);
  assert.match(walletConnectClient, /this\.safetyRuntime !== undefined/);
  assert.match(walletConnectClient, /"immediate-pre-native"/);
  assert.match(walletConnectClient, /"token-amounts"/);
  assert.match(walletConnectRequests, /createEip712V3CompatibilityReview\(/);
  assert.match(walletConnectRequests, /keccak256\(review\.typedDataHex\)/);
  const v3Branch = walletConnectRequests.indexOf(
    "initial.admitted.method === EIP712_V3_METHOD",
  );
  const v4Review = walletConnectRequests.indexOf(
    "const review = createEip712Review",
    v3Branch,
  );
  assert.ok(v3Branch >= 0 && v4Review > v3Branch);
  assert.doesNotMatch(
    walletConnectRequests.slice(v3Branch, v4Review),
    /createEip712Review\(/,
  );
  assert.match(walletConnectHook, /nativeVault\.eip712V3\(account, review\)/);
  assert.match(walletConnectHook, /nativeVault\.cancelEip712V3\(identity\)/);
  assert.match(walletConnectHook, /cancelActiveSigningReview\(\)/);
  assert.doesNotMatch(
    walletConnectHook,
    /createWalletConnectSafeGuardrailRuntime/,
  );
  assert.match(vaultAdapter, /cancelEip712V3SigningFlowAsync\(identity\)/);
  assert.match(
    walletConnectProvider,
    /qualifiedVault && vaultStatus\.canSignEip712V3 === true/,
  );
  assert.match(walletConnectProvider, /supportedSessionMethods\(/);
});
