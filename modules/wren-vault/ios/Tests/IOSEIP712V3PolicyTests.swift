import Foundation
import XCTest

@testable import WrenVault

final class IOSEIP712V3PolicyTests: XCTestCase {
  private let now: Int64 = 1_800_000_000
  private let commitment = "0x" + String(repeating: "11", count: 32)

  func testBothIOSGatesRemainClosedBeforeParsing() {
    XCTAssertFalse(IOSEIP712V3CapabilityPolicy.distributionEnabled)
    XCTAssertFalse(IOSEIP712V3CapabilityPolicy.qualificationEnabled)
    XCTAssertFalse(IOSEIP712V3CapabilityPolicy.effectiveCapability)
    XCTAssertTrue(IOSEIP712V3CapabilityPolicy.rejectsBeforeParse)
  }

  func testAcceptsOnlyExactPublicV3SourceRequest() throws {
    var request = try IOSEIP712V3Request(record: validRecord(), nowSeconds: now)
    defer { request.clearBuffers() }
    XCTAssertEqual(request.chainId, "eip155:1")
    XCTAssertEqual(String(data: request.typedData, encoding: .utf8), "{}")
    XCTAssertEqual(request.sourceCommitment, commitment)

    var callerDigest = validRecord()
    callerDigest["digest"] = "0x" + String(repeating: "22", count: 32)
    XCTAssertThrowsError(try IOSEIP712V3Request(record: callerDigest, nowSeconds: now))
    var upperSource = validRecord(); upperSource["typedDataHex"] = "0x7B7D"
    XCTAssertThrowsError(try IOSEIP712V3Request(record: upperSource, nowSeconds: now))
    var wrongCommitment = validRecord(); wrongCommitment["sourceCommitment"] = "0X" + String(repeating: "11", count: 32)
    XCTAssertThrowsError(try IOSEIP712V3Request(record: wrongCommitment, nowSeconds: now))
    var invalidUTF8 = validRecord(); invalidUTF8["typedDataHex"] = "0xff"
    XCTAssertThrowsError(try IOSEIP712V3Request(record: invalidUTF8, nowSeconds: now))
    var oversized = validRecord(); oversized["typedDataHex"] = "0x" + String(repeating: "61", count: 32_769)
    XCTAssertThrowsError(try IOSEIP712V3Request(record: oversized, nowSeconds: now))
  }

  func testStrictV3ReviewBindsCommitmentAndRejectsArraysAndDuplicateKeys() throws {
    let accepted = try XCTUnwrap(IOSEIP712V3Analyzer.strictReviewObject(
      validReview(), expectedCommitment: commitment
    ))
    XCTAssertEqual(accepted["encoding"] as? String, "V3")
    XCTAssertEqual(accepted["inputCommitment"] as? String, commitment)

    XCTAssertNil(IOSEIP712V3Analyzer.strictReviewObject(
      validReview(), expectedCommitment: "0x" + String(repeating: "22", count: 32)
    ))
    XCTAssertNil(IOSEIP712V3Analyzer.strictReviewObject(Data("""
      {"version":1,"encoding":"V3","inputCommitment":"\(commitment)","primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string"}]},"domain":{},"message":{"contents":["hello"]},"omittedFields":[],"permit":{"recognized":false}}
      """.utf8), expectedCommitment: commitment))
    XCTAssertNil(IOSEIP712V3Analyzer.strictReviewObject(Data("""
      {"version":1,"version":1,"encoding":"V3","inputCommitment":"\(commitment)","primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[]},"domain":{},"message":{},"omittedFields":[],"permit":{"recognized":false}}
      """.utf8), expectedCommitment: commitment))
    XCTAssertNil(IOSEIP712V3Analyzer.strictReviewObject(Data("""
      {"version":1,"encoding":"V3","inputCommitment":"\(commitment)","primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[]},"domain":{},"message":{},"omittedFields":[],"permit":{"recognized":true}}
      """.utf8), expectedCommitment: commitment))
  }

  func testApprovalRequiresRawBranchesRequesterAndV3OmissionConsent() {
    let incomplete = IOSEIP712V3ApprovalRequirements(
      rawDisclosed: true, allBranchesExpanded: true, requesterAcknowledged: true,
      v3OmissionAcknowledged: false, structuralAcknowledged: true,
      hiddenAcknowledged: true, requiresStructural: false, requiresHidden: false,
      requiresPermitDetails: false, permitDetailsAcknowledged: false,
      requiredPermitRisks: [], acknowledgedPermitRisks: []
    )
    XCTAssertFalse(incomplete.satisfied)
    let complete = IOSEIP712V3ApprovalRequirements(
      rawDisclosed: true, allBranchesExpanded: true, requesterAcknowledged: true,
      v3OmissionAcknowledged: true, structuralAcknowledged: false,
      hiddenAcknowledged: false, requiresStructural: false, requiresHidden: false,
      requiresPermitDetails: false, permitDetailsAcknowledged: false,
      requiredPermitRisks: [], acknowledgedPermitRisks: []
    )
    XCTAssertTrue(complete.satisfied)
  }

  func testCancellationIsExactIdentityScoped() {
    XCTAssertTrue(IOSEIP712V3CancellationPolicy.matches(
      activeIdentity: "topic:42", requestedIdentity: "topic:42"
    ))
    XCTAssertFalse(IOSEIP712V3CancellationPolicy.matches(
      activeIdentity: "topic:42", requestedIdentity: "topic:43"
    ))
    XCTAssertFalse(IOSEIP712V3CancellationPolicy.matches(
      activeIdentity: "topic:42", requestedIdentity: "bad identity"
    ))
  }

  private func validReview() -> Data {
    Data("""
      {"version":1,"encoding":"V3","inputCommitment":"\(commitment)","primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string"}]},"domain":{},"message":{"contents":"hello"},"omittedFields":[],"permit":{"recognized":false}}
      """.utf8)
  }

  private func validRecord() -> [String: Any] {
    [
      "kind": "eip712V3", "identity": "topic:42",
      "vaultId": "33333333333333333333333333333333", "accountType": "seed",
      "address": "0x1111111111111111111111111111111111111111",
      "derivationPath": "m/44'/60'/0'/0/0", "chainId": "eip155:1",
      "expiresAt": NSNumber(value: now + 60), "requesterLabel": "Example",
      "requesterUrl": "https://example.com/", "typedDataHex": "0x7b7d",
      "sourceCommitment": commitment,
    ]
  }
}
