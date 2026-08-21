import XCTest
@testable import WrenVault

final class IOSEip1559FeeEditPolicyTests: XCTestCase {
  func testExactV1ProofBindsRetiredSourceAndFreshSuccessor() {
    var parsed = IOSEip1559FeeEditParser.parse(proof(), expected: expectation(), nowMs: Self.now + 1)
    XCTAssertNotNil(parsed)
    XCTAssertEqual(parsed?.sourceOperationId, "txop:" + String(repeating: "a", count: 32))
    XCTAssertEqual(parsed?.maxBaseFeePerGas.decimal, "125")
    XCTAssertEqual(parsed?.original.maxFeePerGas.decimal, "100")
    XCTAssertEqual(parsed?.edited.maxFeePerGas.decimal, "150")
    parsed?.clear()
    XCTAssertTrue(parsed?.original.unsignedBytes.isEmpty == true)
    XCTAssertTrue(parsed?.edited.unsignedBytes.isEmpty == true)
  }

  func testProofRejectsAuthorityLifecycleAndTransactionMutations() {
    var cases = [[String: Any]]()
    cases.append(replacing(proof(), "confirmable", true))
    cases.append(replacing(proof(), "signable", true))
    cases.append(replacing(proof(), "broadcastable", true))
    cases.append(replacing(proof(), "sourceFingerprint", "0x" + String(repeating: "0", count: 64)))
    cases.append(replacing(proof(), "fingerprint", "0x" + String(repeating: "0", count: 64)))
    cases.append(replacing(proof(), "expiresAtMs", Self.now))
    cases.append(replacing(proof(), "expiresAtMs", Self.now + 60_001))
    cases.append(replacing(proof(), "source", replacing(source(), "state", "signed")))
    cases.append(replacing(proof(), "source", replacing(source(), "operationId", expectation().operationId)))
    cases.append(replacing(proof(), "source", replacing(source(), "configFingerprint", "0x" + String(repeating: "9", count: 64))))
    cases.append(replacing(proof(), "edited", replacing(edited(), "nonce", "8")))
    cases.append(replacing(proof(), "edited", replacing(edited(), "accessList", ["not-empty"])))
    cases.append(replacing(proof(), "edited", replacing(edited(), "unsignedSerialized", Self.originalUnsigned)))
    cases.append(replacing(proof(), "fees", replacing(fees(), "policy", "automatic")))
    cases.append(replacing(proof(), "fees", replacing(fees(), "maxBaseFeePerGas", "124")))
    var extra = proof(); extra["extra"] = true; cases.append(extra)
    for (index, candidate) in cases.enumerated() {
      XCTAssertNil(IOSEip1559FeeEditParser.parse(candidate, expected: expectation(), nowMs: Self.now + 1), "case \(index)")
    }
  }

  func testProofMustMatchEveryFeeAwareSuccessorMember() {
    let expectations = [
      expectation(profile: "single-contract-call-type2-v1"),
      expectation(operationId: "txop:" + String(repeating: "a", count: 32)),
      expectation(chainId: "eip155:11155111"),
      expectation(maxFee: "151"),
      expectation(priority: "24"),
      expectation(unsigned: Self.originalUnsigned),
      expectation(expiresAt: Self.now + 60_001),
    ]
    for (index, expected) in expectations.enumerated() {
      XCTAssertNil(IOSEip1559FeeEditParser.parse(proof(), expected: expected, nowMs: Self.now + 1), "case \(index)")
    }
  }

  private func expectation(
    profile: String = "native-transfer-type2-v1",
    operationId: String = "txop:" + String(repeating: "e", count: 32),
    chainId: String = "eip155:1",
    maxFee: String = "150",
    priority: String = "25",
    unsigned: String = Self.editedUnsigned,
    expiresAt: Int64 = Self.now + 50_000
  ) -> IOSEip1559FeeEditExpectation {
    IOSEip1559FeeEditExpectation(
      profile: profile, operationId: operationId, chainId: chainId,
      configFingerprint: "0x" + String(repeating: "b", count: 64),
      signerId: "local:" + String(repeating: "d", count: 32) + ":0x000000000000000000000000000000000000dead",
      signerAddress: "0x000000000000000000000000000000000000dEaD",
      nonce: IOSUInt256(limbs: [7, 0, 0, 0]), to: Self.target,
      value: IOSUInt256(limbs: [5, 0, 0, 0]), data: "0x",
      gasLimit: IOSUInt256(limbs: [45_000, 0, 0, 0]),
      maxFeePerGas: IOSUInt256(decimal: maxFee, maximumDigits: 78)!,
      maxPriorityFeePerGas: IOSUInt256(decimal: priority, maximumDigits: 78)!,
      unsignedSerialized: unsigned, evidenceExpiresAtMs: expiresAt
    )
  }

  private func proof() -> [String: Any] { [
    "kind": "eip1559-fee-edit-preparation", "phase": "user-fees-prepared", "schemaVersion": 1,
    "profile": "eip1559-user-fee-edit-preparation-v1", "confirmable": false,
    "signable": false, "broadcastable": false, "source": source(),
    "sourceFingerprint": "0xa7f3b40d76e44e31890f42374b64e3c7cad8f64e4e1bad8378cec1acb60a6816",
    "original": original(), "edited": edited(), "fees": fees(),
    "observedAtMs": Self.now, "expiresAtMs": Self.now + 60_000,
    "fingerprint": "0xf0b8eb4b637a7b8ae6e2ce9daca529679d6701a80356154ef89bf3de5084f8ce",
  ] }

  private func source() -> [String: Any] { [
    "operationId": "txop:" + String(repeating: "a", count: 32),
    "profile": "native-transfer-type2-v1", "chainId": "eip155:1",
    "configFingerprint": "0x" + String(repeating: "b", count: 64),
    "preflightFingerprint": "0x" + String(repeating: "c", count: 64),
    "signerId": "local:" + String(repeating: "d", count: 32) + ":0x000000000000000000000000000000000000dead",
    "signerAddress": "0x000000000000000000000000000000000000dEaD",
    "unsignedTransaction": Self.originalUnsigned, "state": "reviewing",
    "createdAt": Self.now - 1, "updatedAt": Self.now,
  ] }

  private func original() -> [String: Any] {
    transaction(maxFee: "100", priority: "10", unsigned: Self.originalUnsigned,
      fingerprint: "0x17e2a7c55ca7100e2ded67d5eb6682127932a4499337f1b0c4dde660d7e43014")
  }

  private func edited() -> [String: Any] {
    transaction(maxFee: "150", priority: "25", unsigned: Self.editedUnsigned,
      fingerprint: "0xdb7abdcb0cc358aee99537ca1ba6ee7fa6ab8250ef9fe0550c56563cad9e3793")
  }

  private func transaction(maxFee: String, priority: String, unsigned: String, fingerprint: String) -> [String: Any] { [
    "type": "eip1559", "chainId": "eip155:1", "nonce": "7", "to": Self.target,
    "value": "5", "data": "0x", "gasLimit": "45000", "maxFeePerGas": maxFee,
    "maxPriorityFeePerGas": priority, "accessList": [Any](),
    "unsignedSerialized": unsigned, "fingerprint": fingerprint,
  ] }

  private func fees() -> [String: Any] { [
    "policy": "user-override", "maxBaseFeePerGas": "125",
    "maxPriorityFeePerGas": "25", "maxFeePerGas": "150",
  ] }

  private func replacing(_ source: [String: Any], _ key: String, _ value: Any) -> [String: Any] {
    var output = source; output[key] = value; return output
  }

  private static let now: Int64 = 1_700_000_000_000
  private static let target = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
  private static let originalUnsigned = "0x02df01070a6482afc894d8da6bf26964af9d7eed9e03e53415d37aa960450580c0"
  private static let editedUnsigned = "0x02e0010719819682afc894d8da6bf26964af9d7eed9e03e53415d37aa960450580c0"
}
