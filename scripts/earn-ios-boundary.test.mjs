import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("iOS dormant Earn signing boundary", () => {
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
  const earn = read("modules/wren-vault/ios/IOSEarnWorkflow.swift");
  const vectors = read(
    "modules/wren-vault/ios/Tests/IOSEarnWorkflowPolicyTests.swift",
  );
  const contract = read(
    "modules/wren-vault/ios/IOSContractCallFlowController.swift",
  );

  it("keeps the independent literal-false gate before outer parsing", () => {
    assert.match(
      module,
      /private static let distributionEarnWorkflowSigningFlowsEnabled = false/,
    );
    assert.match(
      module,
      /private static let qualificationEarnWorkflowSigningFlowsEnabled = false/,
    );
    assert.match(
      module,
      /private static let earnWorkflowSigningFlowsEnabled =\s*distributionEarnWorkflowSigningFlowsEnabled \|\| qualificationEarnWorkflowSigningFlowsEnabled/,
    );
    const entry = module.indexOf('AsyncFunction("earnWorkflow")');
    const gate = module.indexOf(
      "guard Self.earnWorkflowSigningFlowsEnabled else",
      entry,
    );
    const parse = module.indexOf(
      "IOSEarnWorkflowRequestParser.parse(request)",
      entry,
    );
    assert.ok(entry >= 0 && gate > entry && parse > gate);
    assert.match(module, /E_EARN_WORKFLOW_UNAVAILABLE/);
  });

  it("accepts only the bounded outer workflow and delegates transaction parsing to the core contract boundary", () => {
    assert.match(
      earn,
      /rootKeys: Set<String> = \["kind", "phase", "workflow", "contractCall"\]/,
    );
    assert.match(
      earn,
      /workflowKeys: Set<String> = \["workflowId", "stepIndex", "stepProfile", "policyVersion", "request", "authority", "anchor"\]/,
    );
    assert.match(earn, /\(0\.\.\.2\)\.contains\(stepIndex\)/);
    assert.match(
      earn,
      /IOSContractCallRequestParser\.parseFixedEarn\(nested, nowMs: nowMs\)/,
    );
    assert.match(
      earn,
      /authority\["rpcConfigFingerprint"\].*contractCall\.configFingerprint/,
    );
    assert.match(
      earn,
      /decimalUInt64\(anchor\["number"\]\) == contractCall\.anchorNumber/,
    );
    assert.match(module, /IOSContractCallAnalyzer\.analyze\(contractCall\)/);
    assert.match(module, /IOSContractCallFlowController\(/);
  });

  it("pins the native catalog and ABI arguments instead of trusting caller display or transaction fields", () => {
    for (const vault of [
      "ethereum-yvusd",
      "ethereum-yvusds-1",
      "ethereum-yvweth-1",
      "ethereum-ybold",
      "base-yvusdc-h",
      "katana-yvvbusdc",
      "katana-yvvbeth",
      "katana-yvvbusdt",
    ]) {
      assert.match(earn, new RegExp(`"${vault}"`));
    }
    for (const signature of [
      "approve(address,uint256)",
      "deposit(uint256,address)",
      "withdraw(uint256,address,address)",
      "redeem(uint256,address,address)",
      "zapIn(uint256,address)",
      "zapOut(uint256,address,uint256)",
      "startCooldown(uint256)",
      "cancelCooldown()",
    ]) {
      assert.match(earn, new RegExp(signature.replace(/[()]/g, "\\$&")));
    }
    assert.match(
      earn,
      /contractCall\.target == target,[\s\S]*contractCall\.calldata == expected\.data/,
    );
    assert.match(earn, /word\(\.zero\)/);
    assert.match(earn, /profile == "approval-reset" \? \.zero : amount/);
    assert.match(vectors, /testEveryAdmittedDirectAndUnlockedRouteProfile/);
    assert.match(vectors, /testEveryAdmittedLockedYvUsdRouteProfile/);
    assert.match(
      vectors,
      /testEveryAdmittedYBoldRouteProfileAndPinnedZeroLoss/,
    );
    assert.match(
      vectors,
      /Data\(\$0\.data\.suffix\(32\)\).*Data\(repeating: 0, count: 32\)/,
    );
  });

  it("uses a separate additional-fee parser rail and exact scoped cancellation", () => {
    assert.match(
      contract,
      /private enum Rail: Equatable \{ case generic; case fixedEarn \}/,
    );
    assert.match(
      contract,
      /if rail == \.fixedEarn \|\| chain\.id == "eip155:8453" \{ keys\.insert\("additionalFee"\) \}/,
    );
    assert.match(
      contract,
      /if rail == \.generic, hasFeeEdit \{ keys\.insert\("feeEdit"\) \}/,
    );
    assert.match(contract, /0x420000000000000000000000000000000000000F/);
    assert.match(contract, /additionalFee\.fingerprintFields/);
    assert.match(contract, /Maximum network cost \(execution \+ L1 data fee\)/);
    assert.match(
      module,
      /AsyncFunction\("cancelEarnWorkflowSigningFlowAsync"\)/,
    );
    assert.match(module, /earnWorkflowOperationId == operationId/);
    assert.match(module, /cancelForApplication\(operationId: operationId\)/);
    assert.match(
      contract,
      /finish\(\.interrupted\(identity: request\.operationId\), lockCoordinator: false\)/,
    );
  });

  it("uses a full-screen review with step warnings and current authority checks throughout signing", () => {
    assert.match(earn, /Each Earn step is independent/);
    assert.match(earn, /resets an existing token approval to zero/);
    assert.match(earn, /This approval is limited to the exact amount shown/);
    assert.match(
      earn,
      /This is a smart-contract interaction\. Wren cannot guarantee execution or the contract outcome\./,
    );
    assert.match(earn, /Signing returns only this step's raw transaction/);
    assert.match(earn, /No token amount moves in this call/);
    assert.match(contract, /modalPresentationStyle = \.fullScreen/);
    assert.match(
      module,
      /contractCallAdmissionIsCurrent\(admission, for: candidate\)/,
    );
    assert.match(contract, /UIApplication\.willResignActiveNotification/);
    assert.match(contract, /UIScreen\.capturedDidChangeNotification/);
    assert.match(
      module,
      /reconcileAsync[\s\S]*contractCallSigningFlow\?\.interruptForSecurityFromModule\(\)/,
    );
    assert.match(
      contract,
      /sender\.configuration\?\.title = "\\\(checked \? "☑︎" : "☐"\) \\\(detailAcknowledgement\)"/,
    );
    assert.match(contract, /argument: "\\\(approvalLabel\) is available"/);
    assert.doesNotMatch(
      contract,
      /IOSContractCallReviewPresentation\.standard/,
    );
  });
});
