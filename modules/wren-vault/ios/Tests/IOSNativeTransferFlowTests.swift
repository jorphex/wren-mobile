import XCTest
@testable import WrenVault

final class IOSNativeTransferFlowTests: XCTestCase {
  private let signer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
  private let recipient = "0x1111111111111111111111111111111111111111"
  private let unsigned = "0x02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0"

  func testParsesExactRequestAndRustAnalysisKnownAnswer() throws {
    let parsed = try XCTUnwrap(IOSNativeTransferRequestParser.parse(request(), nowMs: 1_010))
    XCTAssertEqual(parsed.operationId, "txop:0123456789abcdef0123456789abcdef")
    XCTAssertEqual(parsed.signer.address, signer)
    XCTAssertEqual(parsed.transactionChainId.decimal, "1")
    XCTAssertEqual(parsed.value.decimal, "123456789000000000")

    let analysis = try XCTUnwrap(IOSNativeTransferAnalyzer.analyze(parsed))
    XCTAssertEqual(analysis.nonce.decimal, "7")
    XCTAssertEqual(analysis.maxPriorityFeePerGas.decimal, "1500000000")
    XCTAssertEqual(analysis.maxFeePerGas.decimal, "30000000000")
    XCTAssertEqual(analysis.gasLimit.decimal, "21000")
    XCTAssertEqual(analysis.digest.map { String(format: "%02x", $0) }.joined(),
                   "5a08a2946c18e2bd0aced5e1cdf86e50fd6dc21b042b061fc9520bff798b5d39")
  }

  func testAddressParserRequiresExactEIP55Spelling() {
    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalAddress(signer))
    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalAddress("0x52908400098527886E0F7030069857D2E4169EE7"))
    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalAddress("0xde709f2102306220921060314715629080e2fb77"))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalAddress(signer.lowercased()))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalAddress("0xf39FD6e51aad88F6F4ce6aB8827279cffFb92266"))

    var forged = request()
    var recipientRecord = forged["recipient"] as! [String: Any]
    recipientRecord["address"] = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd"
    forged["recipient"] = recipientRecord
    XCTAssertNil(IOSNativeTransferRequestParser.parse(forged, nowMs: 1_010))
  }

  func testRejectsBroadOrMalformedContactIdentifiers() {
    for malformed in ["contact", "contact:ABC", "address-book:0123456789abcdef0123456789abcdef"] {
      XCTAssertNil(IOSNativeTransferRequestParser.parse(request(contactId: malformed), nowMs: 1_010))
    }
    XCTAssertNotNil(IOSNativeTransferRequestParser.parse(
      request(contactId: "contact:0123456789abcdef0123456789abcdef"), nowMs: 1_010
    ))
  }

  func testExpiredRequestKeepsExplicitTerminalProvenance() {
    let parsed = IOSNativeTransferRequestParser.parse(request(expiresAt: 1_020), nowMs: 2_000)
    XCTAssertNotNil(parsed)
    XCTAssertEqual(parsed?.operationId, "txop:0123456789abcdef0123456789abcdef")
  }

  func testEnforcesSixtySecondEvidenceWindowAndNoFutureCreation() {
    XCTAssertNil(IOSNativeTransferRequestParser.parse(request(createdAt: 1_000, expiresAt: 61_001), nowMs: 1_010))
    XCTAssertNil(IOSNativeTransferRequestParser.parse(request(createdAt: 1_011, expiresAt: 1_020), nowMs: 1_010))
  }

  func testReviewArithmeticAndOneAcknowledgementPerWarning() throws {
    let parsed = try XCTUnwrap(IOSNativeTransferRequestParser.parse(
      request(contactId: "contact:0123456789abcdef0123456789abcdef",
              recipientCode: "contract", availableBalance: "124086789000000000"),
      nowMs: 1_010
    ))
    let analysis = try XCTUnwrap(IOSNativeTransferAnalyzer.analyze(parsed))
    let review = try XCTUnwrap(IOSNativeTransferReviewPolicy.review(
      request: parsed, analysis: analysis, pendingBackup: true
    ))
    XCTAssertEqual(review.amount, "0.123456789 ETH")
    XCTAssertEqual(review.maximumFee, "0.00063 ETH")
    XCTAssertEqual(review.maximumTotal, "0.124086789 ETH")
    XCTAssertEqual(review.balanceAfter, "0 ETH")
    XCTAssertEqual(review.warnings.count, 3)
    XCTAssertFalse(IOSNativeTransferApprovalRequirements(
      warningAcknowledgements: [true, true, false]
    ).satisfied)
    XCTAssertTrue(IOSNativeTransferApprovalRequirements(
      warningAcknowledgements: [true, true, true]
    ).satisfied)
  }

  func testReviewRejectsBalanceUnderflow() throws {
    let parsed = try XCTUnwrap(IOSNativeTransferRequestParser.parse(
      request(availableBalance: "124086788999999999"), nowMs: 1_010
    ))
    let analysis = try XCTUnwrap(IOSNativeTransferAnalyzer.analyze(parsed))
    XCTAssertNil(IOSNativeTransferReviewPolicy.review(
      request: parsed, analysis: analysis, pendingBackup: false
    ))
  }

  func testZeroValueRemainsReviewableAndRequiresAFeeWarningAcknowledgement() throws {
    var candidate = request(availableBalance: "630000000000000")
    var transaction = candidate["transaction"] as! [String: Any]
    transaction["value"] = "0"
    transaction["unsignedSerialized"] = "0x02e801078459682f008506fc23ac008252089411111111111111111111111111111111111111118080c0"
    candidate["transaction"] = transaction
    let parsed = try XCTUnwrap(IOSNativeTransferRequestParser.parse(candidate, nowMs: 1_010))
    let analysis = try XCTUnwrap(IOSNativeTransferAnalyzer.analyze(parsed))
    let review = try XCTUnwrap(IOSNativeTransferReviewPolicy.review(
      request: parsed, analysis: analysis, pendingBackup: false
    ))

    XCTAssertEqual(review.amount, "0 ETH")
    XCTAssertEqual(review.maximumTotal, "0.00063 ETH")
    XCTAssertTrue(review.warnings.first?.contains("no native currency") == true)
  }

  func testRejectsExtraFieldsAndTransactionTextThatDisagreesWithRustBytes() throws {
    var extra = request(); extra["digest"] = String(repeating: "0", count: 64)
    XCTAssertNil(IOSNativeTransferRequestParser.parse(extra, nowMs: 1_010))

    var mismatch = request()
    var transaction = mismatch["transaction"] as! [String: Any]
    transaction["value"] = "1"
    mismatch["transaction"] = transaction
    let parsed = try XCTUnwrap(IOSNativeTransferRequestParser.parse(mismatch, nowMs: 1_010))
    XCTAssertNil(IOSNativeTransferAnalyzer.analyze(parsed))
  }

  func testRejectsBadAnalysisSchemaReservedBytesAndDestination() throws {
    let parsed = try XCTUnwrap(IOSNativeTransferRequestParser.parse(request(), nowMs: 1_010))
    let valid = try XCTUnwrap(IOSNativeTransferAnalyzer.analyze(parsed))
    var badSchema = valid.wireBytes; badSchema[244] = 2
    XCTAssertNil(IOSNativeTransferAnalyzer.decode(badSchema, request: parsed))
    var badReserved = valid.wireBytes; badReserved[247] = 1
    XCTAssertNil(IOSNativeTransferAnalyzer.decode(badReserved, request: parsed))
    var badDestination = valid.wireBytes; badDestination[192] ^= 1
    XCTAssertNil(IOSNativeTransferAnalyzer.decode(badDestination, request: parsed))
  }

  func testMatchesDomainNonceAndCanonicalTextBounds() {
    var maximum = request()
    var transaction = maximum["transaction"] as! [String: Any]
    transaction["nonce"] = "9007199254740991"
    maximum["transaction"] = transaction
    XCTAssertNotNil(IOSNativeTransferRequestParser.parse(maximum, nowMs: 1_010))
    transaction["nonce"] = "9007199254740992"
    maximum["transaction"] = transaction
    XCTAssertNil(IOSNativeTransferRequestParser.parse(maximum, nowMs: 1_010))

    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalChainText(String(repeating: "𐐀", count: 128), maximum: 128))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalChainText(String(repeating: "𐐀", count: 129), maximum: 128))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalChainText(" Mainnet", maximum: 128))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalChainText("\u{00a0}Mainnet", maximum: 128))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalChainText("Bad\u{2028}name", maximum: 128))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalChainText("Bad\u{fdd0}name", maximum: 128))
    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalChainText(String(repeating: "S", count: 32), maximum: 32))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalChainText(String(repeating: "S", count: 33), maximum: 32))
    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalContactLabel("Café Vault"))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalContactLabel("Cafe\u{301} Vault"))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalContactLabel("Two  spaces"))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalContactLabel("Two\u{00a0}spaces"))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalContactLabel("Bad\u{200d}label"))
    XCTAssertTrue(IOSNativeTransferRequestParser.canonicalContactLabel(String(repeating: "𐐀", count: 80)))
    XCTAssertFalse(IOSNativeTransferRequestParser.canonicalContactLabel(String(repeating: "𐐀", count: 81)))
  }

  func testAllowsOnlyExactReachableBuiltInChainMetadata() {
    let mutations: [(inout [String: Any]) -> Void] = [
      { $0["name"] = "Ethereum" },
      { $0["testnet"] = true },
      { var currency = $0["currency"] as! [String: Any]; currency["symbol"] = "WETH"; $0["currency"] = currency },
      { var currency = $0["currency"] as! [String: Any]; currency["decimals"] = NSNumber(value: 17); $0["currency"] = currency },
    ]
    for mutation in mutations {
      var candidate = request()
      var chain = candidate["chain"] as! [String: Any]
      mutation(&chain)
      candidate["chain"] = chain
      XCTAssertNil(IOSNativeTransferRequestParser.parse(candidate, nowMs: 1_010))
    }

    var sepolia = request()
    sepolia["chain"] = [
      "id": "eip155:11155111", "name": "Sepolia", "testnet": true,
      "currency": ["symbol": "sepETH", "decimals": NSNumber(value: 18)],
    ]
    var transaction = sepolia["transaction"] as! [String: Any]
    transaction["chainId"] = "11155111"; sepolia["transaction"] = transaction
    XCTAssertNotNil(IOSNativeTransferRequestParser.parse(sepolia, nowMs: 1_010))

    var unsupported = sepolia
    unsupported["chain"] = [
      "id": "eip155:10", "name": "Optimism", "testnet": false,
      "currency": ["symbol": "ETH", "decimals": NSNumber(value: 18)],
    ]
    transaction["chainId"] = "10"; unsupported["transaction"] = transaction
    XCTAssertNil(IOSNativeTransferRequestParser.parse(unsupported, nowMs: 1_010))
  }

  func testPreOpenPolicyStopsBeforeAuthenticationWhenAuthorityChangedOrExpired() {
    XCTAssertEqual(
      IOSNativeTransferOpenPolicy.decide(
        nowMs: 1_000, expiresAtMs: 2_000, boundaryIsCurrent: true
      ),
      .proceed
    )
    XCTAssertEqual(
      IOSNativeTransferOpenPolicy.decide(
        nowMs: 1_000, expiresAtMs: 2_000, boundaryIsCurrent: false
      ),
      .reviewRequired
    )
    XCTAssertEqual(
      IOSNativeTransferOpenPolicy.decide(
        nowMs: 2_000, expiresAtMs: 2_000, boundaryIsCurrent: true
      ),
      .expired
    )
  }

  private func request(
    contactId: String? = nil,
    recipientCode: String = "no-code",
    availableBalance: String = "124086789000000000",
    createdAt: Int64 = 1_000,
    expiresAt: Int64 = 61_000
  ) -> [String: Any] {
    var recipientRecord: [String: Any] = ["address": recipient]
    if let contactId {
      recipientRecord["contact"] = [
        "contactId": contactId, "label": "Treasury", "address": recipient,
        "contactUpdatedAt": NSNumber(value: 500), "trust": "local-unverified",
      ]
    }
    return [
      "kind": "nativeTransfer",
      "phase": "native-transfer-signing-request",
      "confirmable": false,
      "operationId": "txop:0123456789abcdef0123456789abcdef",
      "signer": [
        "id": "local:0123456789abcdef0123456789abcdef:\(signer.lowercased())",
        "type": "seed", "address": signer,
        "vaultId": "0123456789abcdef0123456789abcdef",
        "derivationPath": "m/44'/60'/0'/0/0",
      ],
      "chain": [
        "id": "eip155:1", "name": "Mainnet", "testnet": false,
        "currency": ["symbol": "ETH", "decimals": NSNumber(value: 18)],
      ],
      "recipient": recipientRecord,
      "transaction": [
        "type": "eip1559", "chainId": "1", "nonce": "7", "to": recipient,
        "value": "123456789000000000", "gasLimit": "21000",
        "maxFeePerGas": "30000000000", "maxPriorityFeePerGas": "1500000000",
        "data": "0x", "accessList": [Any](), "unsignedSerialized": unsigned,
      ],
      "reviewEvidence": [
        "availableBalance": availableBalance,
        "simulation": ["blockNumber": "123", "gasUsed": "21000", "succeeded": true],
        "recipientCode": recipientCode,
      ],
      "preflightFingerprint": "0x" + String(repeating: "1", count: 64),
      "configFingerprint": "0x" + String(repeating: "2", count: 64),
      "evidenceExpiresAtMs": NSNumber(value: expiresAt),
      "createdAtMs": NSNumber(value: createdAt),
    ]
  }
}
