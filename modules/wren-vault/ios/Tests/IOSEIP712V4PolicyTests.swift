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
    guard case .recognized(let verdict) = review.permit,
      case .eip2612(let authority) = verdict.authority
    else {
      return XCTFail("expected recognized permit")
    }
    XCTAssertEqual(authority.owner, permitOwner)
    XCTAssertEqual(authority.spender, permitSpender)
    XCTAssertEqual(authority.value, "42")
    XCTAssertEqual(authority.nonce, "7")
    XCTAssertEqual(authority.deadline, String(now + 60))
    XCTAssertEqual(authority.verifyingContract, permitContract)
    XCTAssertEqual(authority.domainChainId, "1")
    XCTAssertTrue(authority.grantsAuthority)
    XCTAssertFalse(authority.maximumAmount)
    XCTAssertEqual(authority.structuralRisks, [.tokenSpendAuthority])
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
    guard case .eip2612(let afterAuthority) = afterVerdict.authority else {
      return XCTFail("expected EIP-2612 authority")
    }
    XCTAssertEqual(afterAuthority.structuralRisks, [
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

  func testDaiAuthorityBindsHolderExpiryAndUnlimitedAllowance() throws {
    let review = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(daiReview(), nowSeconds: now))
    guard case .recognized(let verdict) = review.permit, case .dai(let authority) = verdict.authority else {
      return XCTFail("expected DAI authority")
    }
    XCTAssertEqual(authority.holder, permitOwner)
    XCTAssertEqual(authority.expiry, String(now + 60))
    XCTAssertTrue(authority.allowed); XCTAssertTrue(authority.unlimitedAllowance)
    XCTAssertEqual(authority.structuralRisks, [.tokenSpendAuthority, .unlimitedAllowance])
    XCTAssertTrue(review.permit.admitsOwner(permitOwner)); XCTAssertFalse(review.permit.admitsOwner(zeroAddress))
    let wrongHolder = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(daiReview(holder: zeroAddress), nowSeconds: now))
    XCTAssertFalse(wrongHolder.permit.admitsOwner(permitOwner))
    XCTAssertNil(IOSEIP712V4Analyzer.strictReview(daiReview(recognized: false), nowSeconds: now))
  }

  func testAllSixPermit2FormsBindPermissionsWitnessAndClock() throws {
    let forms = [
      ("PermitSingle", false, false), ("PermitBatch", true, false),
      ("PermitTransferFrom", false, false), ("PermitBatchTransferFrom", true, false),
      ("PermitWitnessTransferFrom", false, true), ("PermitBatchWitnessTransferFrom", true, true),
    ]
    for (primary, batch, witness) in forms {
      let review = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(permit2Review(primary), nowSeconds: now))
      guard case .recognized(let verdict) = review.permit, case .permit2(let authority) = verdict.authority else {
        return XCTFail("expected Permit2 authority")
      }
      XCTAssertEqual(authority.primaryType, primary); XCTAssertEqual(authority.batch, batch); XCTAssertEqual(authority.witness, witness)
      XCTAssertEqual(authority.permissions.count, batch ? 2 : 1)
      XCTAssertEqual(authority.permissions.first?.token, token); XCTAssertEqual(authority.permissions.first?.amount, "42")
      XCTAssertEqual(authority.witnessHash != nil, witness)
      XCTAssertTrue(review.permit.admitsOwner(permitOwner))
      let expired = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(permit2Review(primary), nowSeconds: now + 61))
      guard case .recognized(let expiredVerdict) = expired.permit else { return XCTFail("expected Permit2 verdict") }
      XCTAssertTrue(expiredVerdict.expired); XCTAssertTrue(expiredVerdict.risks.contains(.expired))
    }
    XCTAssertNil(IOSEIP712V4Analyzer.strictReview(permit2Review("PermitSingle", recognized: false), nowSeconds: now))
  }

  func testERC3009TransferReceiveAndCancelBindSignerAndWindows() throws {
    for primary in ["TransferWithAuthorization", "ReceiveWithAuthorization"] {
      let atStart = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(erc3009Review(primary), nowSeconds: now))
      guard case .recognized(let verdict) = atStart.permit, case .erc3009Transfer(let authority) = verdict.authority else {
        return XCTFail("expected ERC-3009 transfer authority")
      }
      XCTAssertEqual(authority.from, permitOwner); XCTAssertEqual(authority.to, otherOwner); XCTAssertEqual(authority.nonce, nonce32)
      XCTAssertTrue(verdict.risks.contains(.notYetValid)); XCTAssertFalse(verdict.expired)
      let active = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(erc3009Review(primary), nowSeconds: now + 1))
      guard case .recognized(let activeVerdict) = active.permit else { return XCTFail("expected active ERC-3009") }
      XCTAssertFalse(activeVerdict.risks.contains(.notYetValid)); XCTAssertFalse(activeVerdict.expired)
      let expired = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(erc3009Review(primary), nowSeconds: now + 10))
      guard case .recognized(let expiredVerdict) = expired.permit else { return XCTFail("expected expired ERC-3009") }
      XCTAssertTrue(expiredVerdict.expired)
      let wrongSigner = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(erc3009Review(primary, signer: zeroAddress), nowSeconds: now))
      XCTAssertFalse(wrongSigner.permit.admitsOwner(permitOwner))
    }
    let cancel = try XCTUnwrap(IOSEIP712V4Analyzer.strictReview(erc3009Review("CancelAuthorization"), nowSeconds: now))
    guard case .recognized(let verdict) = cancel.permit, case .erc3009Cancel(let authority) = verdict.authority else {
      return XCTFail("expected ERC-3009 cancel authority")
    }
    XCTAssertEqual(authority.authorizer, permitOwner); XCTAssertEqual(authority.nonce, nonce32)
    XCTAssertTrue(cancel.permit.admitsOwner(permitOwner)); XCTAssertFalse(cancel.permit.admitsOwner(zeroAddress))
  }

  func testAuthorityClockUsesOnlyMonotonicElapsedTime() {
    var elapsed: TimeInterval = 10
    let clock = IOSEIP712AuthorityClock(wallStart: now, monotonicStart: elapsed) { elapsed }
    XCTAssertEqual(clock.nowSeconds(), now)
    elapsed += 0.9; XCTAssertEqual(clock.nowSeconds(), now)
    elapsed += 0.1; XCTAssertEqual(clock.nowSeconds(), now + 1)
    elapsed = 0; XCTAssertEqual(clock.nowSeconds(), now)
  }

  private var permitOwner: String { "0x1111111111111111111111111111111111111111" }
  private var permitSpender: String { "0x2222222222222222222222222222222222222222" }
  private var permitContract: String { "0xcccccccccccccccccccccccccccccccccccccccc" }
  private var otherOwner: String { "0x3333333333333333333333333333333333333333" }
  private var token: String { "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
  private var permit2: String { "0x000000000022d473030f116ddee9f6b43ac78ba3" }
  private var nonce32: String { "0x" + String(repeating: "11", count: 32) }
  private var witnessHash: String { "0x" + String(repeating: "22", count: 32) }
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

  private func daiReview(holder: String? = nil, recognized: Bool = true) -> Data {
    let actualHolder = holder ?? permitOwner
    let expiry = String(now + 60)
    let projection = recognized ? """
      {"authority":{"allowed":true,"domainChainId":"1","expiry":"\(expiry)","grantsAuthority":true,"holder":"\(actualHolder)","kind":"dai-permit","nonce":"7","spender":"\(permitSpender)","structuralRisks":["token-spend-authority","unlimited-allowance"],"unboundedExpiry":false,"unlimitedAllowance":true,"verifyingContract":"\(permitContract)","version":1},"recognized":true}
      """ : #"{"recognized":false}"#
    return Data("""
      {"domain":{"chainId":"1","name":"Dai Stablecoin","verifyingContract":"\(permitContract)","version":"1"},"message":{"allowed":true,"expiry":"\(expiry)","holder":"\(actualHolder)","nonce":"7","spender":"\(permitSpender)"},"permit":\(projection),"primaryType":"Permit","types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"Permit":[{"name":"holder","type":"address"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"expiry","type":"uint256"},{"name":"allowed","type":"bool"}]},"version":2}
      """.utf8)
  }

  private func permit2Review(_ primary: String, recognized: Bool = true) -> Data {
    let allowance = primary == "PermitSingle" || primary == "PermitBatch"
    let batch = primary.contains("Batch"), witness = primary.contains("Witness")
    let permissionType = allowance ? "PermitDetails" : "TokenPermissions"
    let permissionFields = allowance
      ? #"[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}]"#
      : #"[{"name":"token","type":"address"},{"name":"amount","type":"uint256"}]"#
    let deadline = String(now + 60)
    let permission = allowance
      ? #"{"amount":"42","expiration":"\#(deadline)","nonce":"7","token":"\#(token)"}"#
      : #"{"amount":"42","token":"\#(token)"}"#
    let sourcePermissions = batch ? "[\(permission),\(permission)]" : permission
    let projected = batch ? "[\(permission),\(permission)]" : "[\(permission)]"
    var fields = ["{\"name\":\"\(allowance ? "details" : "permitted")\",\"type\":\"\(permissionType)\(batch ? "[]" : "")\"}", "{\"name\":\"spender\",\"type\":\"address\"}"]
    if !allowance { fields.append("{\"name\":\"nonce\",\"type\":\"uint256\"}") }
    fields.append("{\"name\":\"\(allowance ? "sigDeadline" : "deadline")\",\"type\":\"uint256\"}")
    if witness { fields.append("{\"name\":\"witness\",\"type\":\"ExampleWitness\"}") }
    var message = ["\"\(allowance ? "details" : "permitted")\":\(sourcePermissions)", "\"spender\":\"\(permitSpender)\""]
    if !allowance { message.append("\"nonce\":\"9\"") }
    message.append("\"\(allowance ? "sigDeadline" : "deadline")\":\"\(deadline)\"")
    if witness { message.append("\"witness\":{\"salt\":\"\(nonce32)\"}") }
    let kind = allowance ? "permit2-allowance" : "permit2-transfer"
    let risks = allowance ? #"["token-spend-authority"]"# : #"["token-transfer-authority"]"#
    var authority = ["\"batch\":\(batch)", "\"canonicalContract\":true", "\"deadline\":\"\(deadline)\"", "\"domainChainId\":\"1\"", "\"grantsAuthority\":true", "\"kind\":\"\(kind)\"", "\"maximumAmount\":false"]
    if !allowance { authority.append("\"nonce\":\"9\"") }
    authority += ["\"permissions\":\(projected)", "\"primaryType\":\"\(primary)\"", "\"spender\":\"\(permitSpender)\"", "\"structuralRisks\":\(risks)", "\"verifyingContract\":\"\(permit2)\"", "\"version\":1", "\"witness\":\(witness)"]
    if witness { authority.append("\"witnessHash\":\"\(witnessHash)\"") }
    let projection = recognized ? "{\"authority\":{\(authority.joined(separator: ","))},\"recognized\":true}" : #"{"recognized":false}"#
    let witnessType = witness ? ",\"ExampleWitness\":[{\"name\":\"salt\",\"type\":\"bytes32\"}]" : ""
    return Data("""
      {"domain":{"chainId":"1","name":"Permit2","verifyingContract":"\(permit2)"},"message":{\(message.joined(separator: ","))},"permit":\(projection),"primaryType":"\(primary)","types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"\(permissionType)":\(permissionFields),"\(primary)":[\(fields.joined(separator: ","))]\(witnessType)},"version":2}
      """.utf8)
  }

  private func erc3009Review(_ primary: String, signer: String? = nil) -> Data {
    let actualSigner = signer ?? permitOwner, cancel = primary == "CancelAuthorization"
    let validBefore = String(now + 10)
    let message = cancel
      ? "{\"authorizer\":\"\(actualSigner)\",\"nonce\":\"\(nonce32)\"}"
      : "{\"from\":\"\(actualSigner)\",\"nonce\":\"\(nonce32)\",\"to\":\"\(otherOwner)\",\"validAfter\":\"\(now)\",\"validBefore\":\"\(validBefore)\",\"value\":\"42\"}"
    let fields = cancel
      ? #"[{"name":"authorizer","type":"address"},{"name":"nonce","type":"bytes32"}]"#
      : #"[{"name":"from","type":"address"},{"name":"to","type":"address"},{"name":"value","type":"uint256"},{"name":"validAfter","type":"uint256"},{"name":"validBefore","type":"uint256"},{"name":"nonce","type":"bytes32"}]"#
    let kind = primary == "TransferWithAuthorization" ? "erc3009-transfer" : (primary == "ReceiveWithAuthorization" ? "erc3009-receive" : "erc3009-cancel")
    let authority = cancel
      ? "{\"authorizer\":\"\(actualSigner)\",\"domainChainId\":\"1\",\"grantsAuthority\":false,\"kind\":\"\(kind)\",\"maximumAmount\":false,\"nonce\":\"\(nonce32)\",\"primaryType\":\"\(primary)\",\"structuralRisks\":[],\"verifyingContract\":\"\(permitContract)\",\"version\":1}"
      : "{\"domainChainId\":\"1\",\"from\":\"\(actualSigner)\",\"grantsAuthority\":true,\"kind\":\"\(kind)\",\"maximumAmount\":false,\"nonce\":\"\(nonce32)\",\"primaryType\":\"\(primary)\",\"structuralRisks\":[\"token-transfer-authority\"],\"to\":\"\(otherOwner)\",\"validAfter\":\"\(now)\",\"validBefore\":\"\(validBefore)\",\"value\":\"42\",\"verifyingContract\":\"\(permitContract)\",\"version\":1}"
    return Data("""
      {"domain":{"chainId":"1","name":"Token","verifyingContract":"\(permitContract)","version":"1"},"message":\(message),"permit":{"authority":\(authority),"recognized":true},"primaryType":"\(primary)","types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"\(primary)":\(fields)},"version":2}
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
