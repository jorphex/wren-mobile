import Foundation
import XCTest

@testable import WrenVault

final class IOSEIP712V4PolicyTests: XCTestCase {
  private let now: Int64 = 1_800_000_000

  func testAcceptsExactV4RequestWithoutJSDerivedFields() throws {
    var request = try IOSEIP712V4Request(record: validRecord(), nowSeconds: now)
    defer { request.clearBuffers() }
    XCTAssertEqual(request.chainId, "eip155:1")
    XCTAssertEqual(String(data: request.typedData, encoding: .utf8), "{}")
  }

  func testRejectsDerivedFieldsUppercaseAndNonUTF8Payload() {
    var digest = validRecord(); digest["digest"] = "0x" + String(repeating: "00", count: 32)
    XCTAssertThrowsError(try IOSEIP712V4Request(record: digest, nowSeconds: now))

    var uppercase = validRecord(); uppercase["typedDataHex"] = "0x7B7D"
    XCTAssertThrowsError(try IOSEIP712V4Request(record: uppercase, nowSeconds: now))

    var invalidUTF8 = validRecord(); invalidUTF8["typedDataHex"] = "0xff"
    XCTAssertThrowsError(try IOSEIP712V4Request(record: invalidUTF8, nowSeconds: now))
  }

  func testRejectsWrongSignerTuplePathFormAndOversizedTypedData() {
    var privateKeyPath = validRecord()
    privateKeyPath["accountType"] = "private-key"
    privateKeyPath["derivationPath"] = "m/44'/60'/0'/0/0"
    XCTAssertThrowsError(try IOSEIP712V4Request(record: privateKeyPath, nowSeconds: now))

    var oversized = validRecord()
    oversized["typedDataHex"] = "0x" + String(repeating: "61", count: 32_769)
    XCTAssertThrowsError(try IOSEIP712V4Request(record: oversized, nowSeconds: now))
  }

  func testStrictReviewSchemaRejectsUnknownOrMalformedTypeFields() throws {
    let valid = try XCTUnwrap(
      IOSEIP712V4Analyzer.strictReviewObject(Data("""
      {"version":2,"primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string"}]},"domain":{},"message":{"contents":"hello"},"permit":{"recognized":false}}
      """.utf8))
    )
    XCTAssertEqual(valid["primaryType"] as? String, "Mail")

    XCTAssertNil(IOSEIP712V4Analyzer.strictReviewObject(Data("""
      {"version":2,"primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string","display":"ignored"}]},"domain":{},"message":{},"permit":{"recognized":false}}
      """.utf8)))
    XCTAssertNil(IOSEIP712V4Analyzer.strictReviewObject(Data("""
      {"version":1,"primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[]},"domain":{},"message":{},"permit":{"recognized":false}}
      """.utf8)))
    XCTAssertNil(IOSEIP712V4Analyzer.strictReviewObject(Data("""
      {"version":2,"primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[]},"domain":{},"message":{}}
      """.utf8)))
  }

  func testStrictReviewRejectsDuplicateKeysBeforeFoundationCollapsesThem() {
    XCTAssertNil(IOSEIP712V4Analyzer.strictReviewObject(Data("""
      {"version":2,"version":2,"primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[]},"domain":{},"message":{},"permit":{"recognized":false}}
      """.utf8)))
    XCTAssertNil(IOSEIP712V4Analyzer.strictReviewObject(Data("""
      {"version":2,"primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[]},"domain":{},"message":{"amount":"1","\\u0061mount":"2"},"permit":{"recognized":false}}
      """.utf8)))
  }

  func testApprovalRequiresRawDataEveryDisclosureAndRiskAcknowledgements() {
    let missingPermitDetail = IOSEIP712V4ApprovalRequirements(
      rawDisclosed: true, allBranchesExpanded: true, requesterAcknowledged: true,
      structuralAcknowledged: true, hiddenAcknowledged: true,
      requiresStructural: true, requiresHidden: true,
      requiresPermitDetails: true, permitDetailsAcknowledged: false,
      requiredPermitRisks: [.tokenSpendAuthority, .maximumAmount],
      acknowledgedPermitRisks: [.tokenSpendAuthority, .maximumAmount]
    )
    XCTAssertFalse(missingPermitDetail.satisfied)

    let missingOneRisk = IOSEIP712V4ApprovalRequirements(
      rawDisclosed: true, allBranchesExpanded: true, requesterAcknowledged: true,
      structuralAcknowledged: true, hiddenAcknowledged: true,
      requiresStructural: true, requiresHidden: true,
      requiresPermitDetails: true, permitDetailsAcknowledged: true,
      requiredPermitRisks: [.tokenSpendAuthority, .maximumAmount],
      acknowledgedPermitRisks: [.tokenSpendAuthority]
    )
    XCTAssertFalse(missingOneRisk.satisfied)

    let complete = IOSEIP712V4ApprovalRequirements(
      rawDisclosed: true, allBranchesExpanded: true, requesterAcknowledged: true,
      structuralAcknowledged: true, hiddenAcknowledged: true,
      requiresStructural: true, requiresHidden: true,
      requiresPermitDetails: true, permitDetailsAcknowledged: true,
      requiredPermitRisks: [.tokenSpendAuthority, .maximumAmount],
      acknowledgedPermitRisks: [.tokenSpendAuthority, .maximumAmount]
    )
    XCTAssertTrue(complete.satisfied)
  }

  func testRecognizedPermitCrossChecksEveryClaimAgainstNormalizedData() throws {
    let review = try XCTUnwrap(
      IOSEIP712V4Analyzer.strictReview(permitReview(), nowSeconds: now)
    )
    guard case .recognized(let verdict) = review.permit else {
      return XCTFail("expected recognized permit")
    }
    XCTAssertEqual(verdict.authority.owner, permitOwner)
    XCTAssertEqual(verdict.authority.spender, permitSpender)
    XCTAssertEqual(verdict.authority.value, "42")
    XCTAssertEqual(verdict.authority.nonce, "7")
    XCTAssertEqual(verdict.authority.deadline, String(now + 60))
    XCTAssertEqual(verdict.authority.verifyingContract, permitContract)
    XCTAssertEqual(verdict.authority.domainChainId, "1")
    XCTAssertTrue(verdict.authority.grantsAuthority)
    XCTAssertFalse(verdict.authority.maximumAmount)
    XCTAssertEqual(verdict.authority.structuralRisks, [.tokenSpendAuthority])
    XCTAssertEqual(verdict.risks, [.tokenSpendAuthority])

    for mutation in [
      (#""kind":"eip2612-permit""#, #""kind":"other""#),
      (#""verifyingContract":"\#(permitContract)","version":1"#,
       #""verifyingContract":"\#(permitContract)","version":2"#),
      (#"{"authority":{"deadline":"\#(now + 60)""#,
       #"{"authority":{"deadline":"\#(now + 61)""#),
      (#""domainChainId":"1""#, #""domainChainId":"2""#),
      (#""grantsAuthority":true"#, #""grantsAuthority":false"#),
      (#""maximumAmount":false"#, #""maximumAmount":true"#),
      (#""structuralRisks":["token-spend-authority"]"#, #""structuralRisks":[]"#),
      (#""maximumAmount":false,"nonce":"7","owner""#,
       #""maximumAmount":false,"nonce":"8","owner""#),
      (#""maximumAmount":false,"nonce":"7","owner":"\#(permitOwner)","spender"#,
       #""maximumAmount":false,"nonce":"7","owner":"\#(zeroAddress)","spender"#),
      (#""owner":"\#(permitOwner)","spender":"\#(permitSpender)","structuralRisks"#,
       #""owner":"\#(permitOwner)","spender":"\#(zeroAddress)","structuralRisks"#),
      (#""structuralRisks":["token-spend-authority"],"value":"42","verifyingContract"#,
       #""structuralRisks":["token-spend-authority"],"value":"43","verifyingContract"#),
      (#""value":"42","verifyingContract":"\#(permitContract)","version":1"#,
       #""value":"42","verifyingContract":"\#(zeroAddress)","version":1"#),
    ] {
      let source = String(decoding: permitReview(), as: UTF8.self)
      XCTAssertNil(IOSEIP712V4Analyzer.strictReview(
        Data(source.replacingOccurrences(of: mutation.0, with: mutation.1).utf8),
        nowSeconds: now
      ))
    }
  }

  func testRecognizedClaimCannotDowngradeOrChangeExactPermitSchema() {
    XCTAssertNil(IOSEIP712V4Analyzer.strictReview(
      permitReview(permitOverride: #"{"recognized":false}"#), nowSeconds: now
    ))
    let source = String(decoding: permitReview(), as: UTF8.self)
    let reordered = source.replacingOccurrences(
      of: #"{"name":"owner","type":"address"},{"name":"spender","type":"address"}"#,
      with: #"{"name":"spender","type":"address"},{"name":"owner","type":"address"}"#
    )
    XCTAssertNil(IOSEIP712V4Analyzer.strictReview(Data(reordered.utf8), nowSeconds: now))
    let extraType = source.replacingOccurrences(
      of: #""types":{"EIP712Domain""#,
      with: #""types":{"Helper":[],"EIP712Domain""#
    )
    XCTAssertNil(IOSEIP712V4Analyzer.strictReview(Data(extraType.utf8), nowSeconds: now))
    let extra = source.replacingOccurrences(
      of: #""version":1}"#,
      with: #""unexpected":true,"version":1}"#
    )
    XCTAssertNil(IOSEIP712V4Analyzer.strictReview(Data(extra.utf8), nowSeconds: now))
  }

  func testSchemaAndAuthorityVersionsRejectNonIntegerForms() {
    let source = String(decoding: permitReview(), as: UTF8.self)
    for mutation in [
      (#""version":2}"#, #""version":2.0}"#),
      (#""version":2}"#, #""version":2e0}"#),
      (#""version":2}"#, #""version":true}"#),
      (#""version":2}"#, #""version":false}"#),
      (#""verifyingContract":"\#(permitContract)","version":1"#,
       #""verifyingContract":"\#(permitContract)","version":1.0"#),
      (#""verifyingContract":"\#(permitContract)","version":1"#,
       #""verifyingContract":"\#(permitContract)","version":1e0"#),
      (#""verifyingContract":"\#(permitContract)","version":1"#,
       #""verifyingContract":"\#(permitContract)","version":true"#),
      (#""verifyingContract":"\#(permitContract)","version":1"#,
       #""verifyingContract":"\#(permitContract)","version":false"#),
    ] {
      XCTAssertNil(IOSEIP712V4Analyzer.strictReview(
        Data(source.replacingOccurrences(of: mutation.0, with: mutation.1).utf8),
        nowSeconds: now
      ))
    }
  }

  func testPermitDeadlineIsInclusiveAndRiskOrderIsNativeDerived() throws {
    let equal = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(
      permitReview(deadline: String(now)), nowSeconds: now
    ))
    let after = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(
      permitReview(
        spender: zeroAddress, value: maximumUInt256, deadline: String(now)
      ),
      nowSeconds: now + 1
    ))
    guard case .recognized(let equalVerdict) = equal.permit,
      case .recognized(let afterVerdict) = after.permit
    else { return XCTFail("expected recognized permits") }
    XCTAssertFalse(equalVerdict.expired)
    XCTAssertTrue(afterVerdict.expired)
    XCTAssertEqual(afterVerdict.authority.structuralRisks, [
      .tokenSpendAuthority, .maximumAmount, .zeroSpender,
    ])
    XCTAssertEqual(afterVerdict.risks, [
      .tokenSpendAuthority, .maximumAmount, .expired, .zeroSpender,
    ])
  }

  func testOwnerAdmissionAndClockVerdictMustRemainStable() throws {
    let atDeadline = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(
      permitReview(deadline: String(now)), nowSeconds: now
    ))
    let afterDeadline = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(
      permitReview(deadline: String(now)), nowSeconds: now + 1
    ))
    XCTAssertTrue(atDeadline.permit.admitsOwner(permitOwner))
    XCTAssertFalse(atDeadline.permit.admitsOwner(zeroAddress))
    XCTAssertNotEqual(atDeadline.permit, afterDeadline.permit)
  }

  private var permitOwner: String { "0x1111111111111111111111111111111111111111" }
  private var permitSpender: String { "0x2222222222222222222222222222222222222222" }
  private var permitContract: String { "0xcccccccccccccccccccccccccccccccccccccccc" }
  private var zeroAddress: String { "0x0000000000000000000000000000000000000000" }
  private var maximumUInt256: String {
    "115792089237316195423570985008687907853269984665640564039457584007913129639935"
  }

  private func permitReview(
    spender: String? = nil, value: String = "42", deadline: String? = nil,
    permitOverride: String? = nil
  ) -> Data {
    let actualSpender = spender ?? permitSpender
    let actualDeadline = deadline ?? String(now + 60)
    let grants = value != "0"
    let maximum = value == maximumUInt256
    var structuralRisks = [String]()
    if grants { structuralRisks.append("token-spend-authority") }
    if maximum { structuralRisks.append("maximum-amount") }
    if actualSpender == zeroAddress { structuralRisks.append("zero-spender") }
    let risks = structuralRisks.map { "\"\($0)\"" }.joined(separator: ",")
    let permit = permitOverride ?? """
      {"authority":{"deadline":"\(actualDeadline)","domainChainId":"1","grantsAuthority":\(grants),"kind":"eip2612-permit","maximumAmount":\(maximum),"nonce":"7","owner":"\(permitOwner)","spender":"\(actualSpender)","structuralRisks":[\(risks)],"value":"\(value)","verifyingContract":"\(permitContract)","version":1},"recognized":true}
      """
    return Data("""
      {"domain":{"chainId":"1","name":"Example","verifyingContract":"\(permitContract)","version":"1"},"message":{"deadline":"\(actualDeadline)","nonce":"7","owner":"\(permitOwner)","spender":"\(actualSpender)","value":"\(value)"},"permit":\(permit),"primaryType":"Permit","types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Permit":[{"name":"owner","type":"address"},{"name":"spender","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]},"version":2}
      """.utf8)
  }

  private func validRecord() -> [String: Any] {
    [
      "kind": "eip712V4",
      "identity": "topic:42",
      "vaultId": "33333333333333333333333333333333",
      "accountType": "seed",
      "address": "0x1111111111111111111111111111111111111111",
      "derivationPath": "m/44'/60'/0'/0/0",
      "chainId": "eip155:1",
      "expiresAt": NSNumber(value: now + 60),
      "requesterLabel": "Example",
      "requesterUrl": "https://example.com/",
      "typedDataHex": "0x7b7d",
    ]
  }
}
