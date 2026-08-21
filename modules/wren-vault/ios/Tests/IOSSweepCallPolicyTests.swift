import XCTest
@testable import WrenVault

final class IOSSweepCallPolicyTests: XCTestCase {
  override func setUp() {
    super.setUp()
    IOSSweepContinuationRegistry.clear()
  }
  func testIOSCapabilityRemainsClosedBeforeParsing() {
    XCTAssertFalse(IOSSweepCallCapabilityPolicy.distributionEnabled)
    XCTAssertFalse(IOSSweepCallCapabilityPolicy.qualificationEnabled)
    XCTAssertFalse(IOSSweepCallCapabilityPolicy.effectiveCapability)
    XCTAssertTrue(IOSSweepCallCapabilityPolicy.rejectsBeforeParse)
  }

  func testCancellationIsExactOperationScoped() {
    let active = "txop:" + String(repeating: "a", count: 32)
    XCTAssertTrue(IOSSweepCallCancellationPolicy.matches(
      activeOperationId: active,
      requestedOperationId: active
    ))
    XCTAssertFalse(IOSSweepCallCancellationPolicy.matches(
      activeOperationId: active,
      requestedOperationId: "txop:" + String(repeating: "b", count: 32)
    ))
    XCTAssertFalse(IOSSweepCallCancellationPolicy.matches(
      activeOperationId: active,
      requestedOperationId: "invalid"
    ))
  }

  func testReviewCopyStatesPartialCompletionAndFreshSuffixAction() {
    XCTAssertTrue(IOSSweepCallReviewCopy.partialCompletion.contains("partly complete"))
    XCTAssertTrue(IOSSweepCallReviewCopy.noAutomaticSuffix.contains("does not approve, sign, or send"))
    XCTAssertTrue(IOSSweepCallReviewCopy.noAutomaticSuffix.contains("fresh Wren action"))
    XCTAssertTrue(IOSSweepCallReviewCopy.priorNativeSession.contains("signed in this native session"))
    XCTAssertTrue(IOSSweepCallReviewCopy.priorNativeSession.contains("has not verified"))
  }

  func testExactNativeParserBindsParentPreflightAndSelectedAuthority() {
    let request = nativeRequest()
    var parsed = IOSSweepCallRequestParser.parse(request, selectedSigner: selected(), nowMs: Self.now)
    XCTAssertNotNil(parsed)
    XCTAssertEqual(parsed?.profile, "native-transfer-type2-v1")
    XCTAssertNotNil(parsed?.nativeTransfer)
    XCTAssertNil(parsed?.erc20Transfer)
    parsed?.clearBuffers()

    var extra = request; extra["extra"] = true
    XCTAssertNil(IOSSweepCallRequestParser.parse(extra, selectedSigner: selected(), nowMs: Self.now))
    var automatic = request; automatic["remainingCallsAutoRun"] = true
    XCTAssertNil(IOSSweepCallRequestParser.parse(automatic, selectedSigner: selected(), nowMs: Self.now))
    var changedReview = request["review"] as! [String: Any]
    changedReview["unsignedTransaction"] = "0x02bb"
    var changed = request; changed["review"] = changedReview
    XCTAssertNil(IOSSweepCallRequestParser.parse(changed, selectedSigner: selected(), nowMs: Self.now))
  }

  func testExactErc20ParserRejectsTokenAmountMutation() {
    let request = erc20Request()
    var parsed = IOSSweepCallRequestParser.parse(request, selectedSigner: selected(), nowMs: Self.now)
    XCTAssertNotNil(parsed)
    XCTAssertNotNil(parsed?.erc20Transfer)
    XCTAssertEqual(parsed?.tokenBalance?.decimal, "42")
    parsed?.clearBuffers()

    var preflight = request["preflight"] as! [String: Any]
    var token = preflight["token"] as! [String: Any]
    token["balance"] = "43"; preflight["token"] = token
    var changed = request; changed["preflight"] = preflight
    XCTAssertNil(IOSSweepCallRequestParser.parse(changed, selectedSigner: selected(), nowMs: Self.now))
  }

  func testNativeContinuationRejectsFabricationReplayAndCrossSweep() {
    var firstWire = nativeRequest(); firstWire["callCount"] = 2
    var first = IOSSweepCallRequestParser.parse(
      firstWire, selectedSigner: selected(), nowMs: Self.now
    )!
    XCTAssertNotNil(IOSSweepContinuationRegistry.admit(first, nowMs: Self.now))
    let sessionId: String
    switch IOSSweepContinuationRegistry.advance(
      first, transactionHash: "0x" + String(repeating: "c", count: 64), nowMs: Self.now
    ) {
    case .accepted(let candidate): sessionId = candidate!
    case .rejected: return XCTFail("first exact call should create a native session")
    }

    let nextOperation = "txop:" + String(repeating: "b", count: 32)
    var nextWire = nativeRequest()
    nextWire["operationId"] = nextOperation
    nextWire["callIndex"] = 1; nextWire["callCount"] = 2
    nextWire["continuationSessionId"] = sessionId
    var call = nextWire["call"] as! [String: Any]; call["index"] = 1; nextWire["call"] = call
    var preflight = nextWire["preflight"] as! [String: Any]
    preflight["callIndex"] = 1; nextWire["preflight"] = preflight
    var review = nextWire["review"] as! [String: Any]
    review["operationId"] = nextOperation; nextWire["review"] = review
    var next = IOSSweepCallRequestParser.parse(
      nextWire, selectedSigner: selected(), nowMs: Self.now
    )!
    XCTAssertEqual(IOSSweepContinuationRegistry.admit(next, nowMs: Self.now)?.priorSignedCalls.count, 1)
    var forgedWire = nextWire
    forgedWire["continuationSessionId"] = "00000000-0000-4000-8000-000000000000"
    var forged = IOSSweepCallRequestParser.parse(
      forgedWire, selectedSigner: selected(), nowMs: Self.now
    )!
    XCTAssertNil(IOSSweepContinuationRegistry.admit(forged, nowMs: Self.now))
    var crossedWire = nextWire
    crossedWire["sweepId"] = "sweep:" + String(repeating: "9", count: 32)
    var crossed = IOSSweepCallRequestParser.parse(
      crossedWire, selectedSigner: selected(), nowMs: Self.now
    )!
    XCTAssertNil(IOSSweepContinuationRegistry.admit(crossed, nowMs: Self.now))
    XCTAssertFalse(IOSSweepContinuationRegistry.cancelSession(
      continuationSessionId: "00000000-0000-4000-8000-000000000000"
    ))
    XCTAssertTrue(IOSSweepContinuationRegistry.cancelSession(continuationSessionId: sessionId))
    XCTAssertNil(IOSSweepContinuationRegistry.admit(next, nowMs: Self.now))
    first.clearBuffers(); next.clearBuffers(); forged.clearBuffers(); crossed.clearBuffers()
  }

  func testExpiredAbandonedNativeContinuationSelfClearsForFreshSweep() {
    var firstWire = nativeRequest(); firstWire["callCount"] = 2
    var first = IOSSweepCallRequestParser.parse(
      firstWire, selectedSigner: selected(), nowMs: Self.now
    )!
    switch IOSSweepContinuationRegistry.advance(
      first, transactionHash: "0x" + String(repeating: "c", count: 64), nowMs: Self.now
    ) {
    case .accepted(let sessionId): XCTAssertNotNil(sessionId)
    case .rejected: XCTFail("first exact call should create a native session")
    }

    let freshOperation = "txop:" + String(repeating: "d", count: 32)
    var freshWire = nativeRequest()
    freshWire["operationId"] = freshOperation
    freshWire["sweepId"] = "sweep:" + String(repeating: "e", count: 32)
    var review = freshWire["review"] as! [String: Any]
    review["operationId"] = freshOperation; freshWire["review"] = review
    var fresh = IOSSweepCallRequestParser.parse(
      freshWire, selectedSigner: selected(), nowMs: Self.now
    )!
    XCTAssertNil(IOSSweepContinuationRegistry.admit(fresh, nowMs: Self.now + 60_000))

    var futureWire = nativeRequest(nowMs: Self.now + 60_000, expiresAtMs: Self.now + 120_000)
    let futureOperation = "txop:" + String(repeating: "f", count: 32)
    futureWire["operationId"] = futureOperation
    futureWire["sweepId"] = "sweep:" + String(repeating: "0", count: 32)
    var futureReview = futureWire["review"] as! [String: Any]
    futureReview["operationId"] = futureOperation; futureWire["review"] = futureReview
    var future = IOSSweepCallRequestParser.parse(
      futureWire, selectedSigner: selected(), nowMs: Self.now + 60_000
    )!
    XCTAssertNotNil(IOSSweepContinuationRegistry.admit(future, nowMs: Self.now + 60_000))
    first.clearBuffers(); fresh.clearBuffers(); future.clearBuffers()
  }

  func testSimulationEvidenceIsSourceSpecificAndParentBound() {
    let request = nativeRequest()
    var fallbackPreflight = request["preflight"] as! [String: Any]
    var fallback = fallbackPreflight["simulation"] as! [String: Any]
    fallback["blockHash"] = "0x" + String(repeating: "9", count: 64)
    fallbackPreflight["simulation"] = fallback
    var invalidFallback = request; invalidFallback["preflight"] = fallbackPreflight
    XCTAssertNil(IOSSweepCallRequestParser.parse(
      invalidFallback, selectedSigner: selected(), nowMs: Self.now
    ))

    var simulatedPreflight = request["preflight"] as! [String: Any]
    simulatedPreflight["simulation"] = [
      "source": "eth-simulate-v1", "blockNumber": "11",
      "blockHash": "0x" + String(repeating: "8", count: 64),
      "parentHash": "0x" + String(repeating: "4", count: 64),
      "gasUsed": "21000", "succeeded": true, "returnData": "0x",
    ]
    var simulated = request; simulated["preflight"] = simulatedPreflight
    var parsed = IOSSweepCallRequestParser.parse(
      simulated, selectedSigner: selected(), nowMs: Self.now
    )
    XCTAssertEqual(parsed?.simulation.source, "eth-simulate-v1")
    parsed?.clearBuffers()

    var wrongParent = simulatedPreflight["simulation"] as! [String: Any]
    wrongParent["parentHash"] = "0x" + String(repeating: "7", count: 64)
    simulatedPreflight["simulation"] = wrongParent; simulated["preflight"] = simulatedPreflight
    XCTAssertNil(IOSSweepCallRequestParser.parse(
      simulated, selectedSigner: selected(), nowMs: Self.now
    ))
  }

  private func selected() -> IOSAdmittedVaultRecord {
    IOSAdmittedVaultRecord(record: [
      "vaultId": Self.vaultId, "accountType": "private-key",
      "address": "0x000000000000000000000000000000000000dead",
      "derivationPath": NSNull(),
    ])!
  }

  private func nativeRequest(
    nowMs: Int64 = Self.now,
    expiresAtMs: Int64? = nil
  ) -> [String: Any] {
    let expiry = expiresAtMs ?? nowMs + 60_000
    let signer = "0x000000000000000000000000000000000000dEaD"
    let recipient = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    let operation = "txop:" + String(repeating: "a", count: 32)
    let evidence = "0x" + String(repeating: "1", count: 64)
    let config = "0x" + String(repeating: "2", count: 64)
    let unsigned = "0x02aa"
    return [
      "kind": "sweepCall", "phase": "sweep-call-signing-request", "confirmable": false,
      "operationId": operation, "sweepId": "sweep:" + String(repeating: "3", count: 32),
      "evidenceFingerprint": evidence, "recipient": recipient,
      "callIndex": 0, "callCount": 1, "continuationSessionId": NSNull(),
      "profile": "native-transfer-type2-v1",
      "signer": ["id": "local:\(Self.vaultId):\(signer.lowercased())", "address": signer],
      "chain": ["id": "eip155:1", "configFingerprint": config],
      "call": [
        "index": 0, "kind": "native-transfer", "to": recipient, "data": "0x", "value": "1",
      ],
      "preflight": [
        "kind": "sweep-call-preflight-v1", "evidenceFingerprint": evidence,
        "configFingerprint": config, "callIndex": 0, "profile": "native-transfer-type2-v1",
        "anchor": ["number": "10", "hash": "0x" + String(repeating: "4", count: 64)],
        "nonce": "7", "nativeBalance": ["anchored": "100000", "pending": "100000"],
        "code": ["senderHash": Self.emptyHash, "targetHash": Self.emptyHash],
        "token": NSNull(),
        "fee": [
          "gasEstimate": "21000", "gasLimit": "21000", "maxFeePerGas": "2",
          "maxPriorityFeePerGas": "1", "executionMaximumFee": "42000", "l1Fee": "0",
        ],
        "simulation": [
          "source": "eth-call-fallback", "blockNumber": NSNull(), "blockHash": NSNull(),
          "parentHash": NSNull(), "gasUsed": NSNull(), "succeeded": true, "returnData": "0x",
        ],
        "unsignedTransaction": unsigned, "observedAtMs": nowMs,
        "expiresAtMs": expiry,
      ],
      "review": [
        "operationId": operation, "profile": "native-transfer-type2-v1",
        "chainId": "eip155:1", "configFingerprint": config,
        "preflightFingerprint": evidence,
        "signerId": "local:\(Self.vaultId):\(signer.lowercased())",
        "signerAddress": signer, "unsignedTransaction": unsigned,
        "state": "reviewing", "rawTransaction": NSNull(), "hash": NSNull(),
        "createdAt": nowMs, "updatedAt": nowMs,
      ],
      "evidenceExpiresAtMs": expiry,
      "execution": "sequential-non-atomic", "nonAtomicWarning": true,
      "remainingCallsAutoRun": false,
    ]
  }

  private func erc20Request() -> [String: Any] {
    var request = nativeRequest()
    let recipient = request["recipient"] as! String
    let token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
    let amount = String(format: "%064x", 42)
    let calldata = "0xa9059cbb" + String(repeating: "0", count: 24) +
      recipient.dropFirst(2).lowercased() + amount
    request["profile"] = "erc20-transfer-type2-v1"
    request["call"] = [
      "index": 0, "kind": "erc20-transfer", "to": token, "data": calldata, "value": "0",
    ]
    var preflight = request["preflight"] as! [String: Any]
    preflight["profile"] = "erc20-transfer-type2-v1"
    preflight["code"] = [
      "senderHash": Self.emptyHash,
      "targetHash": "0x" + String(repeating: "5", count: 64),
    ]
    preflight["token"] = [
      "address": token, "balance": "42", "decimals": 6,
      "allowance": "not-applicable-direct-transfer",
    ]
    request["preflight"] = preflight
    var review = request["review"] as! [String: Any]
    review["profile"] = "erc20-transfer-type2-v1"; request["review"] = review
    return request
  }

  private static let now: Int64 = 1_700_000_000_000
  private static let vaultId = String(repeating: "1", count: 32)
  private static let emptyHash =
    "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
}
