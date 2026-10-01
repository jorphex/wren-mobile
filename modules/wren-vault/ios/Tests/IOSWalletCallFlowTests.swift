import XCTest
@testable import WrenVault

final class IOSWalletCallFlowTests: XCTestCase {
  private let signer = "0x1111111111111111111111111111111111111111"
  private let target = "0x2222222222222222222222222222222222222222"

  func testBundleParserRequiresExactBoundedSequentialRequest() throws {
    let parsed = try XCTUnwrap(IOSWalletCallBundleReviewParser.parse(bundle(), nowMs: 1_000))
    XCTAssertEqual(parsed.identity, "wallet-call:fixture")
    XCTAssertEqual(parsed.calls, [IOSApprovedWalletCall(to: target, value: "0x0", data: "0x1234")])

    var extra = bundle()
    extra["unexpected"] = true
    XCTAssertNil(IOSWalletCallBundleReviewParser.parse(extra, nowMs: 1_000))

    var atomic = bundle()
    atomic["atomic"] = true
    XCTAssertNil(IOSWalletCallBundleReviewParser.parse(atomic, nowMs: 1_000))

    var expired = bundle()
    expired["expiresAtMs"] = NSNumber(value: 1_000)
    XCTAssertNil(IOSWalletCallBundleReviewParser.parse(expired, nowMs: 1_000))

    var tooLong = bundle()
    tooLong["expiresAtMs"] = NSNumber(value: 901_001)
    XCTAssertNil(IOSWalletCallBundleReviewParser.parse(tooLong, nowMs: 1_000))
  }

  func testSessionBindsOrderSignerNetworkAndExactCallThenAdvancesOnlySigned() throws {
    let sessions = IOSWalletCallSessionRegistry()
    let calls = [
      IOSApprovedWalletCall(to: target, value: "0x0", data: "0x1234"),
      IOSApprovedWalletCall(to: signer, value: "0x1", data: "0x"),
    ]
    let created = try XCTUnwrap(sessions.create(
      identity: "wallet-call:fixture",
      intentFingerprint: "0x" + String(repeating: "a", count: 64),
      requesterLabel: "Example",
      requesterUrl: "https://example.test",
      signerId: "local:0123456789abcdef0123456789abcdef:\(signer)",
      signerAddress: signer,
      chainId: "eip155:1",
      expiresAtMs: 2_000,
      calls: calls,
      nowMs: 1_000
    ))
    XCTAssertNil(sessions.matching(
      sessionId: created.id, callIndex: 1,
      signerId: created.signerId, signerAddress: signer, chainId: "eip155:1",
      to: target, value: "0x0", data: "0x1234", intentFingerprint: nil, nowMs: 1_001
    ))
    XCTAssertNil(sessions.matching(
      sessionId: created.id, callIndex: 0,
      signerId: created.signerId, signerAddress: signer, chainId: "eip155:1",
      to: target, value: "0x0", data: "0x", intentFingerprint: nil, nowMs: 1_001
    ))
    XCTAssertNotNil(sessions.matching(
      sessionId: created.id, callIndex: 0,
      signerId: created.signerId, signerAddress: signer, chainId: "eip155:1",
      to: target, value: "0x0", data: "0x1234", intentFingerprint: created.intentFingerprint, nowMs: 1_001
    ))
    XCTAssertNil(sessions.matching(
      sessionId: created.id, callIndex: 0,
      signerId: created.signerId, signerAddress: signer, chainId: "eip155:1",
      to: target, value: "0x0", data: "0x1234",
      intentFingerprint: "0x" + String(repeating: "b", count: 64), nowMs: 1_001
    ))
    XCTAssertFalse(sessions.advanceSigned(sessionId: created.id, callIndex: 1, nowMs: 1_001))
    XCTAssertTrue(sessions.advanceSigned(sessionId: created.id, callIndex: 0, nowMs: 1_001))
    XCTAssertNotNil(sessions.matching(
      sessionId: created.id, callIndex: 1,
      signerId: created.signerId, signerAddress: signer, chainId: "eip155:1",
      to: signer, value: "0x1", data: "0x", intentFingerprint: nil, nowMs: 1_002
    ))
    sessions.cancel(created.id)
    XCTAssertNil(sessions.matching(
      sessionId: created.id, callIndex: 1,
      signerId: created.signerId, signerAddress: signer, chainId: "eip155:1",
      to: signer, value: "0x1", data: "0x", intentFingerprint: nil, nowMs: 1_003
    ))
  }

  func testFreshPreflightQuantityBindingUsesCanonicalHex() {
    XCTAssertEqual(IOSUInt256.zero.walletCallHexQuantity, "0x0")
    XCTAssertEqual(IOSUInt256(limbs: [1, 0, 0, 0]).walletCallHexQuantity, "0x1")
    XCTAssertEqual(IOSUInt256(limbs: [16, 0, 0, 0]).walletCallHexQuantity, "0x10")
    XCTAssertEqual(IOSUInt256.maximum.walletCallHexQuantity, "0x" + String(repeating: "f", count: 64))
    XCTAssertEqual(IOSUInt256(walletCallHexQuantity: "0x10"), IOSUInt256(limbs: [16, 0, 0, 0]))
    XCTAssertEqual(
      IOSUInt256(walletCallHexQuantity: "0x" + String(repeating: "f", count: 64)),
      IOSUInt256.maximum
    )
    XCTAssertNil(IOSUInt256(walletCallHexQuantity: "0x00"))
  }

  private func bundle() -> [String: Any] {
    [
      "kind": "walletCallBundle",
      "phase": "wallet-call-bundle-review-request",
      "profile": "eip5792-sequential-v1",
      "confirmable": false,
      "identity": "wallet-call:fixture",
      "intentFingerprint": "0x" + String(repeating: "a", count: 64),
      "atomic": false,
      "requesterLabel": "Example",
      "requesterUrl": "https://example.test",
      "signer": [
        "id": "local:0123456789abcdef0123456789abcdef:\(signer)",
        "type": "private-key",
        "address": signer,
        "vaultId": "0123456789abcdef0123456789abcdef",
        "derivationPath": NSNull(),
      ],
      "chain": [
        "id": "eip155:1", "name": "Mainnet", "testnet": false,
        "currency": ["symbol": "ETH", "decimals": NSNumber(value: 18)],
      ],
      "expiresAtMs": NSNumber(value: 2_000),
      "calls": [["to": target, "value": "0x0", "data": "0x1234"]],
    ]
  }
}
