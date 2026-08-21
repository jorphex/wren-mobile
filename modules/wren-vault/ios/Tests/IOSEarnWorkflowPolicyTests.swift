import Foundation
import XCTest
@testable import WrenVault

final class IOSEarnWorkflowPolicyTests: XCTestCase {
  private let owner = Data(repeating: 0x11, count: 20)
  private let amount = IOSUInt256(decimal: "123456", maximumDigits: 78)!

  private func assertCall(
    vaultId: String, variantId: String, action: String, stage: String,
    profile: String, target: String, selector: [UInt8],
    amount callAmount: IOSUInt256? = nil, chainId: String? = nil
  ) {
    let call = IOSEarnWorkflowCatalog.expectedCall(
      vaultId: vaultId, variantId: variantId, action: action, stage: stage,
      amount: callAmount ?? amount, owner: owner, profile: profile
    )
    XCTAssertEqual(call?.target, target)
    XCTAssertEqual(call.map { Data($0.data.prefix(4)) }, Data(selector))
    if let chainId { XCTAssertEqual(call?.chainId, chainId) }
  }

  func testEveryAdmittedDirectAndUnlockedRouteProfile() {
    for (vault, target, asset, chain) in [
      ("ethereum-yvusds-1", "0x182863131F9a4630fF9E27830d945B1413e347E8", "0xdC035D45d973E3EC169d2276DDab16f1e407384F", "eip155:1"),
      ("ethereum-yvweth-1", "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "eip155:1"),
      ("base-yvusdc-h", "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "eip155:8453"),
      ("katana-yvvbusdc", "0x80c34BD3A3569E126e7055831036aa7b212cB159", "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36", "eip155:747474"),
      ("katana-yvvbeth", "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37", "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62", "eip155:747474"),
      ("katana-yvvbusdt", "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B", "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2", "eip155:747474"),
    ] {
      assertCall(vaultId: vault, variantId: "direct", action: "deposit", stage: "single", profile: "approval-reset", target: asset, selector: [0x09, 0x5e, 0xa7, 0xb3], chainId: chain)
      assertCall(vaultId: vault, variantId: "direct", action: "deposit", stage: "single", profile: "approval-exact", target: asset, selector: [0x09, 0x5e, 0xa7, 0xb3], chainId: chain)
      assertCall(vaultId: vault, variantId: "direct", action: "deposit", stage: "single", profile: "action", target: target, selector: [0x6e, 0x55, 0x3f, 0x65], chainId: chain)
      assertCall(vaultId: vault, variantId: "direct", action: "withdraw", stage: "single", profile: "action", target: target, selector: [0xb4, 0x60, 0xaf, 0x94], chainId: chain)
      assertCall(vaultId: vault, variantId: "direct", action: "withdraw", stage: "redeem", profile: "action", target: target, selector: [0xba, 0x08, 0x7e, 0xab], chainId: chain)
      let redeem = IOSEarnWorkflowCatalog.expectedCall(vaultId: vault, variantId: "direct", action: "withdraw", stage: "redeem", amount: amount, owner: owner, profile: "action")
      XCTAssertTrue(redeem?.symbol.hasPrefix("yv") == true)
    }
    for profile in ["approval-reset", "approval-exact", "action"] {
      assertCall(vaultId: "ethereum-yvusd", variantId: "unlocked", action: "deposit", stage: "single", profile: profile, target: profile == "action" ? "0x696d02Db93291651ED510704c9b286841d506987" : "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", selector: profile == "action" ? [0x6e, 0x55, 0x3f, 0x65] : [0x09, 0x5e, 0xa7, 0xb3])
    }
    assertCall(vaultId: "ethereum-yvusd", variantId: "unlocked", action: "withdraw", stage: "single", profile: "action", target: "0x696d02Db93291651ED510704c9b286841d506987", selector: [0xb4, 0x60, 0xaf, 0x94])
    assertCall(vaultId: "ethereum-yvusd", variantId: "unlocked", action: "withdraw", stage: "redeem", profile: "action", target: "0x696d02Db93291651ED510704c9b286841d506987", selector: [0xba, 0x08, 0x7e, 0xab])
    XCTAssertEqual(IOSEarnWorkflowCatalog.expectedCall(vaultId: "ethereum-yvusd", variantId: "unlocked", action: "withdraw", stage: "redeem", amount: amount, owner: owner, profile: "action")?.symbol, "yvUSD")
  }

  func testEveryAdmittedLockedYvUsdRouteProfile() {
    for profile in ["approval-reset", "approval-exact", "action"] {
      assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "deposit", stage: "single", profile: profile, target: profile == "action" ? "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA" : "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", selector: profile == "action" ? [0xda, 0xbe, 0xae, 0xcf] : [0x09, 0x5e, 0xa7, 0xb3])
    }
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "start-cooldown", stage: "single", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0x67, 0x2e, 0x1f, 0xd8])
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "cancel-cooldown", stage: "single", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0x76, 0x74, 0xe4, 0x4e], amount: .zero)
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "withdraw", stage: "locked-unlock", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0xb4, 0x60, 0xaf, 0x94])
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "withdraw", stage: "locked-unlock-redeem", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0xba, 0x08, 0x7e, 0xab])
    XCTAssertEqual(IOSEarnWorkflowCatalog.expectedCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "withdraw", stage: "locked-unlock-redeem", amount: amount, owner: owner, profile: "action")?.symbol, "Locked yvUSD")
  }

  func testEveryAdmittedYBoldRouteProfileAndPinnedZeroLoss() {
    for profile in ["approval-reset", "approval-exact", "action"] {
      assertCall(vaultId: "ethereum-ybold", variantId: "direct", action: "stake", stage: "single", profile: profile, target: profile == "action" ? "0x23346B04a7f55b8760E5860AA5A77383D63491cD" : "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8", selector: profile == "action" ? [0x6e, 0x55, 0x3f, 0x65] : [0x09, 0x5e, 0xa7, 0xb3])
      assertCall(vaultId: "ethereum-ybold", variantId: "staked", action: "deposit", stage: "single", profile: profile, target: profile == "action" ? "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58" : "0x6440f144b7e50D6a8439336510312d2F54beB01D", selector: profile == "action" ? [0xda, 0xbe, 0xae, 0xcf] : [0x09, 0x5e, 0xa7, 0xb3])
      assertCall(vaultId: "ethereum-ybold", variantId: "staked", action: "withdraw", stage: "single", profile: profile, target: profile == "action" ? "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58" : "0x23346B04a7f55b8760E5860AA5A77383D63491cD", selector: profile == "action" ? [0x77, 0x96, 0x0e, 0x39] : [0x09, 0x5e, 0xa7, 0xb3])
    }
    let call = IOSEarnWorkflowCatalog.expectedCall(vaultId: "ethereum-ybold", variantId: "staked", action: "withdraw", stage: "single", amount: amount, owner: owner, profile: "action")
    XCTAssertEqual(call?.data.count, 100)
    XCTAssertEqual(call.map { Data($0.data.suffix(32)) }, Data(repeating: 0, count: 32))
  }

  func testRejectsNonCatalogStagesProfilesAndAmountSemantics() {
    XCTAssertNil(IOSEarnWorkflowCatalog.expectedCall(vaultId: "base-yvusdc-h", variantId: "direct", action: "deposit", stage: "redeem", amount: amount, owner: owner, profile: "action"))
    XCTAssertNil(IOSEarnWorkflowCatalog.expectedCall(vaultId: "katana-yvvbusdc", variantId: "direct", action: "withdraw", stage: "single", amount: amount, owner: owner, profile: "approval-exact"))
    XCTAssertNil(IOSEarnWorkflowCatalog.expectedCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "cancel-cooldown", stage: "single", amount: amount, owner: owner, profile: "action"))
    XCTAssertNil(IOSEarnWorkflowCatalog.expectedCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "withdraw", stage: "locked-unlock-redeem", amount: .zero, owner: owner, profile: "action"))
  }

  func testSourceKeepsDedicatedEarnParserFeesAndCancellationFailClosed() throws {
    let earn = try source("IOSEarnWorkflow.swift")
    let call = try source("IOSContractCallFlowController.swift")
    let module = try source("WrenVaultModule.swift")
    XCTAssertTrue(earn.contains("IOSContractCallRequestParser.parseFixedEarn"))
    XCTAssertTrue(earn.contains("This approval is limited to the exact amount shown. It is not a standing or unlimited approval."))
    XCTAssertTrue(earn.contains("This is a smart-contract interaction. Wren cannot guarantee execution or the contract outcome."))
    XCTAssertTrue(earn.contains("Signing returns only this step's raw transaction. Wren does not submit it or authorize a later step from this review."))
    XCTAssertTrue(call.contains("private enum Rail: Equatable { case generic; case fixedEarn }"))
    XCTAssertTrue(call.contains("if rail == .fixedEarn { keys.insert(\"additionalFee\") }"))
    XCTAssertTrue(call.contains("if rail == .generic, hasFeeEdit { keys.insert(\"feeEdit\") }"))
    XCTAssertTrue(call.contains("0x420000000000000000000000000000000000000F"))
    XCTAssertTrue(call.contains("valueAndNetworkFee.adding(request.additionalFee?.l1Fee ?? .zero)"))
    XCTAssertTrue(earn.contains("chainId: \"eip155:1\", chainName: \"Ethereum\""))
    XCTAssertTrue(module.contains("private static let qualificationEarnWorkflowSigningFlowsEnabled = false"))
    XCTAssertTrue(module.contains("\"canExecuteEarnWorkflow\": Self.earnWorkflowSigningFlowsEnabled"))
    XCTAssertTrue(module.contains("AsyncFunction(\"cancelEarnWorkflowSigningFlowAsync\")"))
    XCTAssertTrue(module.contains("earnWorkflowOperationId == operationId"))
  }

  private func source(_ name: String) throws -> String {
    let iosDirectory = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: iosDirectory.appendingPathComponent(name), encoding: .utf8)
  }
}
