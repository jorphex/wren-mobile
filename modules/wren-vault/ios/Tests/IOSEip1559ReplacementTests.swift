import XCTest
@testable import WrenVault

final class IOSEip1559ReplacementTests: XCTestCase {
  private let signer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
  private let parentUnsigned = "0x02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0"
  private let parentSigned = "0x02f87301078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c080a0b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d15a04d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f"
  private let replacement = "0x02f0010784625900808507aef40a008252089411111111111111111111111111111111111111118801b69b4ba574920080c0"

  func testExactBridgeParsesAndCoreDerivesParentAndReplacementFacts() throws {
    let request = try XCTUnwrap(IOSEip1559ReplacementRequestParser.parse(validRequest(), nowMs: 1))
    let analysis = try XCTUnwrap(IOSEip1559ReplacementCoreBridge.analyze(request))
    XCTAssertEqual(analysis.kind, .speedUp)
    XCTAssertEqual(analysis.chainId.decimal, "1")
    XCTAssertEqual(analysis.nonce.decimal, "7")
    XCTAssertEqual(analysis.candidateCount, 1)
    XCTAssertTrue(analysis.parentCalldata.isEmpty)
    XCTAssertTrue(analysis.replacementCalldata.isEmpty)
    XCTAssertEqual(replacementHex(analysis.parentHash), "0x36829c4ba1564880e2a34c3a9a055e38bb30fac0b34e6ee15c79a982f926229c")
  }

  func testRejectsCallerCandidateFingerprintAndParentHashMismatch() {
    var candidateFingerprint = validRequest()
    candidateFingerprint["candidates"] = [[
      "unsignedSerialized": parentUnsigned,
      "fingerprint": "0x" + String(repeating: "0", count: 64),
    ]]
    XCTAssertNil(IOSEip1559ReplacementRequestParser.parse(candidateFingerprint, nowMs: 1))

    var hashMismatch = validRequest()
    hashMismatch["parent"] = [
      "signedSerialized": parentSigned,
      "hash": "0x" + String(repeating: "0", count: 64),
    ]
    let parsed = IOSEip1559ReplacementRequestParser.parse(hashMismatch, nowMs: 1)
    XCTAssertNotNil(parsed)
    XCTAssertNil(parsed.flatMap(IOSEip1559ReplacementCoreBridge.analyze))
  }

  func testExpiryLifecycleAndBroadcastBoundaryRemainClosed() {
    XCTAssertNil(IOSEip1559ReplacementRequestParser.parse(validRequest(expiresAt: 61_002), nowMs: 1))
    XCTAssertFalse(IOSReplacementCapabilityPolicy.distributionEnabled)
    XCTAssertFalse(IOSReplacementCapabilityPolicy.effectiveCapability)
  }

  func testApplicationCancellationCannotTargetAnotherOperation() {
    let active = "txra:" + String(repeating: "1", count: 32)
    XCTAssertTrue(IOSReplacementCancellationPolicy.matches(
      activeOperationId: active, requestedOperationId: active
    ))
    XCTAssertFalse(IOSReplacementCancellationPolicy.matches(
      activeOperationId: active, requestedOperationId: "txra:" + String(repeating: "2", count: 32)
    ))
    XCTAssertFalse(IOSReplacementCancellationPolicy.matches(
      activeOperationId: active, requestedOperationId: "wrong"
    ))
  }

  func testAttemptOnlyCopyDoesNotClaimLaterSubmissionCannotHappen() {
    XCTAssertTrue(IOSReplacementReviewCopy.attemptOnly.contains("Signing alone does not submit"))
    XCTAssertTrue(IOSReplacementReviewCopy.acknowledgement.contains("separate same-nonce attempt"))
    XCTAssertTrue(IOSReplacementReviewCopy.consequence(for: .cancel).contains("may confirm first"))
    XCTAssertFalse(IOSReplacementReviewCopy.attemptOnly.contains("will not broadcast"))
    XCTAssertFalse(IOSReplacementReviewCopy.acknowledgement.contains("not broadcast"))
  }

  private func validRequest(expiresAt: Int64 = 2) -> [String: Any] {
    let vaultId = String(repeating: "0", count: 32)
    return [
      "kind": "eip1559Replacement",
      "phase": "eip1559-replacement-signing-request",
      "profile": "eip1559-replacement-type2-v1",
      "confirmable": false,
      "operationId": "txra:" + String(repeating: "1", count: 32),
      "replacementKind": "speed-up",
      "signer": [
        "id": "local:\(vaultId):\(signer.lowercased())",
        "type": "private-key", "address": signer, "vaultId": vaultId, "derivationPath": NSNull(),
      ],
      "chain": ["id": "eip155:1", "name": "Mainnet", "testnet": false],
      "parent": [
        "signedSerialized": parentSigned,
        "hash": "0x36829c4ba1564880e2a34c3a9a055e38bb30fac0b34e6ee15c79a982f926229c",
      ],
      "replacement": ["unsignedSerialized": replacement],
      "candidates": [["unsignedSerialized": parentUnsigned]],
      "additionalFee": ["kind": "none"],
      "configFingerprint": "0x" + String(repeating: "1", count: 64),
      "intentFingerprint": "0x" + String(repeating: "2", count: 64),
      "observedAtMs": NSNumber(value: 1), "evidenceExpiresAtMs": NSNumber(value: expiresAt),
    ]
  }
}
