import Foundation
import XCTest
@testable import WrenVault

final class IOSEarnWorkflowPolicyTests: XCTestCase {
  private let owner = Data(repeating: 0x11, count: 20)
  private let amount = IOSUInt256(decimal: "123456", maximumDigits: 78)!

  private func assertCall(
    vaultId: String, variantId: String, action: String, stage: String,
    profile: String, target: String, selector: [UInt8]
  ) {
    let call = IOSEarnWorkflowCatalog.expectedCall(
      vaultId: vaultId, variantId: variantId, action: action, stage: stage,
      amount: amount, owner: owner, profile: profile
    )
    XCTAssertEqual(call?.target, target)
    XCTAssertEqual(call.map { Data($0.data.prefix(4)) }, Data(selector))
  }

  func testEveryAdmittedDirectAndUnlockedRouteProfile() {
    for (vault, target) in [
      ("ethereum-yvusds-1", "0x182863131F9a4630fF9E27830d945B1413e347E8"),
      ("ethereum-yvweth-1", "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0"),
    ] {
      assertCall(vaultId: vault, variantId: "direct", action: "deposit", stage: "single", profile: "approval-reset", target: vault == "ethereum-yvusds-1" ? "0xdC035D45d973E3EC169d2276DDab16f1e407384F" : "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", selector: [0x09, 0x5e, 0xa7, 0xb3])
      assertCall(vaultId: vault, variantId: "direct", action: "deposit", stage: "single", profile: "approval-exact", target: vault == "ethereum-yvusds-1" ? "0xdC035D45d973E3EC169d2276DDab16f1e407384F" : "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", selector: [0x09, 0x5e, 0xa7, 0xb3])
      assertCall(vaultId: vault, variantId: "direct", action: "deposit", stage: "single", profile: "action", target: target, selector: [0x6e, 0x55, 0x3f, 0x65])
      assertCall(vaultId: vault, variantId: "direct", action: "withdraw", stage: "single", profile: "action", target: target, selector: [0xb4, 0x60, 0xaf, 0x94])
    }
    for profile in ["approval-reset", "approval-exact", "action"] {
      assertCall(vaultId: "ethereum-yvusd", variantId: "unlocked", action: "deposit", stage: "single", profile: profile, target: profile == "action" ? "0x696d02Db93291651ED510704c9b286841d506987" : "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", selector: profile == "action" ? [0x6e, 0x55, 0x3f, 0x65] : [0x09, 0x5e, 0xa7, 0xb3])
    }
    assertCall(vaultId: "ethereum-yvusd", variantId: "unlocked", action: "withdraw", stage: "single", profile: "action", target: "0x696d02Db93291651ED510704c9b286841d506987", selector: [0xb4, 0x60, 0xaf, 0x94])
  }

  func testEveryAdmittedLockedYvUsdRouteProfile() {
    for profile in ["approval-reset", "approval-exact", "action"] {
      assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "deposit", stage: "single", profile: profile, target: profile == "action" ? "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA" : "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", selector: profile == "action" ? [0xda, 0xbe, 0xae, 0xcf] : [0x09, 0x5e, 0xa7, 0xb3])
    }
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "start-cooldown", stage: "single", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0x67, 0x2e, 0x1f, 0xd8])
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "cancel-cooldown", stage: "single", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0x76, 0x74, 0xe4, 0x4e])
    assertCall(vaultId: "ethereum-yvusd", variantId: "locked", action: "withdraw", stage: "locked-unlock", profile: "action", target: "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", selector: [0xb4, 0x60, 0xaf, 0x94])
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
}
