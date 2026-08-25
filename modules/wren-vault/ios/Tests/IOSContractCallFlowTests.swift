import Foundation
import XCTest
@testable import WrenVault

final class IOSContractCallFlowTests: XCTestCase {
  private let signer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
  private let target = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
  private let unsigned = "0x02ea0107843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0"
  private let anchorHash = "0x" + String(repeating: "a", count: 64)

  func testParsesExactRequestAndMatchesCoreLayoutKnownAnswer() throws {
    let request = try XCTUnwrap(IOSContractCallRequestParser.parse(candidate(), nowMs: 1_030))
    XCTAssertEqual(request.value, .zero)
    XCTAssertEqual(request.gasLimit.exactUInt64, 75_000)
    XCTAssertEqual(request.calldata, Data([0x12, 0x34]))
    let analysis = try XCTUnwrap(IOSContractCallAnalyzer.analyze(request))
    XCTAssertEqual(analysis.wireBytes.count, 1_116)
    XCTAssertEqual(analysis.digest.hex,
      "6a89a481adaabcd6e1fef316e717c88b253a7b77545ab19e8f888fbf8a07c90f")
    XCTAssertEqual(analysis.reviewCommitment.hex,
      "c7fe0f5dae0991451c8896c4842b2670530d38ed4c6a3dc0a28aebf23d0d47c0")
    XCTAssertEqual(
      IOSContractCallFingerprint.compute(request: request, analysis: analysis),
      "0x6b43e402f168ac884ed5923c8dcc315ab5a5a43d429dbfbeb6e302a89c8dbc2b"
    )
    XCTAssertEqual(analysis.riskFlags, 1)
    XCTAssertEqual(analysis.targetClass, 1)
  }

  func testRejectsShapeAndEveryCrossBoundaryMismatch() {
    var extra = candidate(); extra["digest"] = "0x" + String(repeating: "0", count: 64)
    XCTAssertNil(IOSContractCallRequestParser.parse(extra, nowMs: 1_030))

    mutate(&extra, root: "intent", child: "account", value: target)
    XCTAssertNil(IOSContractCallRequestParser.parse(extra, nowMs: 1_030))

    for (container, field, value) in [
      ("transaction", "to", signer), ("transaction", "value", "1"),
      ("transaction", "data", "0x"), ("reviewEvidence", "gasEstimated", "49999")
    ] {
      var request = candidate(); mutate(&request, root: container, child: field, value: value)
      XCTAssertNil(IOSContractCallRequestParser.parse(request, nowMs: 1_030))
    }
  }

  func testGenericBaseRequiresAndBindsExactL1FeeEvidence() throws {
    var value = candidate()
    var intent = value["intent"] as! [String: Any]
    intent["chainId"] = "eip155:8453"
    value["intent"] = intent
    value["chain"] = [
      "id": "eip155:8453", "name": "Base", "testnet": false,
      "currency": ["symbol": "ETH", "decimals": NSNumber(value: 18)],
    ]
    let baseUnsigned =
      "0x02ec82210507843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0"
    var transaction = value["transaction"] as! [String: Any]
    transaction["chainId"] = "8453"
    transaction["unsignedSerialized"] = baseUnsigned
    value["transaction"] = transaction
    var evidence = value["reviewEvidence"] as! [String: Any]
    evidence["additionalFee"] = [
      "kind": "op-stack-l1-fee", "l1Fee": "123",
      "oracle": "0x420000000000000000000000000000000000000F",
      "unsignedTransaction": baseUnsigned,
    ]
    value["reviewEvidence"] = evidence

    let request = try XCTUnwrap(IOSContractCallRequestParser.parse(value, nowMs: 1_030))
    XCTAssertEqual(request.chain.id, "eip155:8453")
    XCTAssertEqual(request.additionalFee?.l1Fee.decimal, "123")

    evidence.removeValue(forKey: "additionalFee")
    value["reviewEvidence"] = evidence
    XCTAssertNil(IOSContractCallRequestParser.parse(value, nowMs: 1_030))
  }

  func testRejectsFeeNonceSimulationCodeAndTimeDrift() {
    var badFee = candidate(); mutate(&badFee, root: "reviewEvidence", child: "nextBaseFeePerGas", value: "999999999")
    XCTAssertNil(IOSContractCallRequestParser.parse(badFee, nowMs: 1_030))

    var badNonce = candidate()
    var evidence = badNonce["reviewEvidence"] as! [String: Any]
    evidence["nonces"] = ["anchored": "7", "pending": "8"]
    badNonce["reviewEvidence"] = evidence
    XCTAssertNil(IOSContractCallRequestParser.parse(badNonce, nowMs: 1_030))

    var badSimulation = candidate(); evidence = badSimulation["reviewEvidence"] as! [String: Any]
    var simulation = evidence["simulation"] as! [String: Any]; simulation["parentHash"] = "0x" + String(repeating: "b", count: 64)
    evidence["simulation"] = simulation; badSimulation["reviewEvidence"] = evidence
    XCTAssertNil(IOSContractCallRequestParser.parse(badSimulation, nowMs: 1_030))

    var oversizedCode = candidate(); evidence = oversizedCode["reviewEvidence"] as! [String: Any]
    evidence["code"] = ["sender": "0x", "target": "0x" + String(repeating: "00", count: 24_577)]
    oversizedCode["reviewEvidence"] = evidence
    XCTAssertNil(IOSContractCallRequestParser.parse(oversizedCode, nowMs: 1_030))

    var oversizedCalldata = candidate()
    let tooMuchData = "0x" + String(repeating: "00", count: 769)
    var intent = oversizedCalldata["intent"] as! [String: Any]
    intent["call"] = ["to": target, "value": "0", "data": tooMuchData]
    oversizedCalldata["intent"] = intent
    var transaction = oversizedCalldata["transaction"] as! [String: Any]
    transaction["data"] = tooMuchData
    oversizedCalldata["transaction"] = transaction
    XCTAssertNil(IOSContractCallRequestParser.parse(oversizedCalldata, nowMs: 1_030))

    var uppercaseCalldata = candidate()
    intent = uppercaseCalldata["intent"] as! [String: Any]
    intent["call"] = ["to": target, "value": "0", "data": "0x12AB"]
    uppercaseCalldata["intent"] = intent
    transaction = uppercaseCalldata["transaction"] as! [String: Any]
    transaction["data"] = "0x12AB"
    uppercaseCalldata["transaction"] = transaction
    XCTAssertNil(IOSContractCallRequestParser.parse(uppercaseCalldata, nowMs: 1_030))

    var longTTL = candidate(); longTTL["evidenceExpiresAtMs"] = NSNumber(value: 61_001)
    XCTAssertNil(IOSContractCallRequestParser.parse(longTTL, nowMs: 1_030))
  }

  func testExpiredValidRequestPreservesExplicitTerminalIdentity() throws {
    let request = try XCTUnwrap(IOSContractCallRequestParser.parse(candidate(), nowMs: 70_000))
    XCTAssertEqual(request.operationId, "txop:0123456789abcdef0123456789abcdef")
    XCTAssertEqual(IOSContractCallOpenPolicy.decide(nowMs: 61_000, expiresAtMs: 61_000,
      boundaryIsCurrent: true), .expired)
  }

  func testRejectsAnalysisSchemaReservedPaddingAndCalldataMismatch() throws {
    let request = try XCTUnwrap(IOSContractCallRequestParser.parse(candidate(), nowMs: 1_030))
    let valid = try XCTUnwrap(IOSContractCallAnalyzer.analyze(request))
    var schema = valid.wireBytes; schema[344] = 2
    XCTAssertNil(IOSContractCallAnalyzer.decode(schema, request: request))
    var reserved = valid.wireBytes; reserved[347] = 1
    XCTAssertNil(IOSContractCallAnalyzer.decode(reserved, request: request))
    var calldata = valid.wireBytes; calldata[348] ^= 1
    XCTAssertNil(IOSContractCallAnalyzer.decode(calldata, request: request))
    var padding = valid.wireBytes; padding[1_115] = 1
    XCTAssertNil(IOSContractCallAnalyzer.decode(padding, request: request))
  }

  func testWarningsStayInCoreRiskOrderAndEachRequiresAcknowledgement() throws {
    var value = candidate(chainId: "eip155:11155111")
    var intent = value["intent"] as! [String: Any]
    intent["call"] = ["to": target, "value": "1", "data": "0x"]
    value["intent"] = intent
    var transaction = value["transaction"] as! [String: Any]
    transaction["value"] = "1"; transaction["data"] = "0x"
    transaction["unsignedSerialized"] = "0x02eb83aa36a707843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa960450180c0"
    value["transaction"] = transaction
    var evidence = value["reviewEvidence"] as! [String: Any]
    evidence["code"] = ["sender": "0x", "target": "0xef0100" + String(repeating: "11", count: 20)]
    value["reviewEvidence"] = evidence
    value["preflightFingerprint"] = "0xd581638965cafdb0f5b458d549d5351918d084658bc5a81af64a9d5d8c3307ba"
    let request = try XCTUnwrap(IOSContractCallRequestParser.parse(value, nowMs: 1_030))
    let analysis = try XCTUnwrap(IOSContractCallAnalyzer.analyze(request))
    XCTAssertEqual(analysis.riskFlags, 31)
    let review = try XCTUnwrap(IOSContractCallReviewPolicy.review(
      request: request, analysis: analysis, pendingBackup: true
    ))
    XCTAssertEqual(review.warnings, [
      "Opaque contract call. Verify the contract and full calldata.",
      "This call transfers native currency.",
      "This contract call has empty calldata.",
      "This call is on a test network.",
      "The target uses an EIP-7702 delegation marker.",
      "Configured-RPC evidence is unverified; it does not guarantee execution.",
      "This wallet backup has not been verified.",
    ])
    XCTAssertFalse(IOSContractCallApprovalRequirements(
      detailAcknowledged: true, warningAcknowledgements: [true, true, true, true, true, false, true],
      requiredWarningCount: 7
    ).satisfied)
    XCTAssertTrue(IOSContractCallApprovalRequirements(
      detailAcknowledged: true, warningAcknowledgements: Array(repeating: true, count: 7),
      requiredWarningCount: 7
    ).satisfied)
    XCTAssertFalse(IOSContractCallApprovalRequirements(
      detailAcknowledged: false, warningAcknowledgements: Array(repeating: true, count: 7),
      requiredWarningCount: 7
    ).satisfied)
    XCTAssertFalse(IOSContractCallApprovalRequirements(
      detailAcknowledged: true, warningAcknowledgements: Array(repeating: true, count: 6),
      requiredWarningCount: 7
    ).satisfied)
  }

  func testSecurityGenerationRequiresFreshActiveUncapturedStateAfterAuthentication() throws {
    var policy = IOSContractCallSecurityGenerationPolicy()
    let reviewGeneration = try XCTUnwrap(policy.activate(isActive: true, isCaptured: false))
    XCTAssertTrue(policy.admitsInitial(reviewGeneration))
    XCTAssertTrue(policy.beginAuthentication(from: reviewGeneration))
    XCTAssertFalse(policy.admitsPostAuthentication())
    let authenticatedGeneration = try XCTUnwrap(
      policy.completeAuthentication(isActive: true, isCaptured: false)
    )
    XCTAssertNotEqual(authenticatedGeneration, reviewGeneration)
    XCTAssertTrue(policy.admitsPostAuthentication())
    XCTAssertFalse(policy.admitsInitial(reviewGeneration))
  }

  func testEveryResignInterruptsIncludingFirstResignDuringAuthentication() throws {
    var beforeAuthentication = IOSContractCallSecurityGenerationPolicy()
    _ = try XCTUnwrap(beforeAuthentication.activate(isActive: true, isCaptured: false))
    beforeAuthentication.willResignActive()
    XCTAssertTrue(beforeAuthentication.invalidated)

    var firstResignDuringAuthentication = IOSContractCallSecurityGenerationPolicy()
    let review = try XCTUnwrap(firstResignDuringAuthentication.activate(isActive: true, isCaptured: false))
    XCTAssertTrue(firstResignDuringAuthentication.beginAuthentication(from: review))
    firstResignDuringAuthentication.willResignActive()
    XCTAssertTrue(firstResignDuringAuthentication.invalidated)
    XCTAssertNil(firstResignDuringAuthentication.completeAuthentication(isActive: true, isCaptured: false))
  }

  func testSecurityGenerationInterruptsBackgroundCaptureAndLateWindows() throws {

    var inactiveAfterAuthentication = IOSContractCallSecurityGenerationPolicy()
    let inactiveReview = try XCTUnwrap(inactiveAfterAuthentication.activate(isActive: true, isCaptured: false))
    XCTAssertTrue(inactiveAfterAuthentication.beginAuthentication(from: inactiveReview))
    XCTAssertNil(inactiveAfterAuthentication.completeAuthentication(isActive: false, isCaptured: false))

    var captureAfterAuthentication = IOSContractCallSecurityGenerationPolicy()
    let captureReview = try XCTUnwrap(captureAfterAuthentication.activate(isActive: true, isCaptured: false))
    XCTAssertTrue(captureAfterAuthentication.beginAuthentication(from: captureReview))
    XCTAssertNil(captureAfterAuthentication.completeAuthentication(isActive: true, isCaptured: true))

    var backgroundOrLateCapture = IOSContractCallSecurityGenerationPolicy()
    let lateReview = try XCTUnwrap(backgroundOrLateCapture.activate(isActive: true, isCaptured: false))
    XCTAssertTrue(backgroundOrLateCapture.beginAuthentication(from: lateReview))
    _ = try XCTUnwrap(backgroundOrLateCapture.completeAuthentication(isActive: true, isCaptured: false))
    backgroundOrLateCapture.invalidate()
    XCTAssertFalse(backgroundOrLateCapture.admitsPostAuthentication())
  }

  func testSecurityGenerationFailsClosedForPreOpenAndLateOutcomes() throws {
    var policy = IOSContractCallSecurityGenerationPolicy()
    let first = try XCTUnwrap(policy.activate(isActive: true, isCaptured: false))
    XCTAssertFalse(policy.beginAuthentication(from: first &+ 1))
    XCTAssertTrue(policy.beginAuthentication(from: first))
    policy.authenticationEndedWithoutSuccess()
    XCTAssertTrue(policy.invalidated)
    XCTAssertFalse(policy.admitsInitial(first))
    XCTAssertFalse(policy.admitsPostAuthentication())

    var late = IOSContractCallSecurityGenerationPolicy()
    let lateReview = try XCTUnwrap(late.activate(isActive: true, isCaptured: false))
    XCTAssertTrue(late.beginAuthentication(from: lateReview))
    _ = try XCTUnwrap(late.completeAuthentication(isActive: true, isCaptured: false))
    late.willResignActive()
    XCTAssertFalse(late.admitsPostAuthentication())
  }

  func testParserAppliesCheapIdentityHashAndAccessListBounds() {
    var operation = candidate(); operation["operationId"] = "txop:" + String(repeating: "a", count: 1_000_000)
    XCTAssertNil(IOSContractCallRequestParser.parse(operation, nowMs: 1_030))

    var identity = candidate(); mutate(&identity, root: "intent", child: "identity", value: String(repeating: "a", count: 1_000_000))
    XCTAssertNil(IOSContractCallRequestParser.parse(identity, nowMs: 1_030))

    var fingerprint = candidate(); fingerprint["preflightFingerprint"] = "0x" + String(repeating: "a", count: 1_000_000)
    XCTAssertNil(IOSContractCallRequestParser.parse(fingerprint, nowMs: 1_030))

    var vault = candidate(); mutate(&vault, root: "signer", child: "vaultId", value: String(repeating: "a", count: 1_000_000))
    XCTAssertNil(IOSContractCallRequestParser.parse(vault, nowMs: 1_030))

    var signerId = candidate(); mutate(&signerId, root: "signer", child: "id", value: String(repeating: "a", count: 1_000_000))
    XCTAssertNil(IOSContractCallRequestParser.parse(signerId, nowMs: 1_030))

    var accessList = candidate(); mutate(&accessList, root: "transaction", child: "accessList", value: NSArray(object: NSObject()))
    XCTAssertNil(IOSContractCallRequestParser.parse(accessList, nowMs: 1_030))
  }

  func testSourceKeepsDormantFlowFailClosedAndAuthorityAdjacent() throws {
    let module = try source("WrenVaultModule.swift")
    let controller = try source("IOSContractCallFlowController.swift")
    let coordinator = try source("IOSVaultCoordinator.swift")

    XCTAssertTrue(module.contains("private static let contractCallSigningFlowsEnabled = false"))
    assertOrdered(module, [
      "AsyncFunction(\"presentContractCallSigningFlowAsync\")",
      "guard Self.contractCallSigningFlowsEnabled",
      "IOSContractCallRequestParser.parse",
      "contractCallAdmission(for:",
      "IOSContractCallAnalyzer.analyze",
      "IOSContractCallFlowController(",
    ])
    XCTAssertTrue(module.contains("nativeTransferSigningFlow == nil, contractCallSigningFlow == nil"))
    XCTAssertTrue(module.contains("reconciliationEpoch.mayPublish(epoch: token.epoch)"))
    XCTAssertTrue(module.contains("== token.pendingBackup"))
    XCTAssertTrue(module.contains("latestSelectedChainAuthority == token.selectedChainAuthority"))
    XCTAssertTrue(module.contains("guard let admission = signingAdmission"))
    XCTAssertTrue(module.contains("signingAdmissionIsCurrent(admission)"))
    XCTAssertTrue(module.contains("guard latestSelectedSigner == signer"))
    XCTAssertFalse(module.contains("guard latestAdmittedSigners.contains(signer)"))
    XCTAssertTrue(controller.contains("IOSContractCallFingerprint.matches"))

    assertOrdered(controller, ["queue.async", "coordinator.contractCallSign"])
    XCTAssertTrue(controller.contains("preOpenValidation:"))
    XCTAssertTrue(controller.contains("postAuthenticationBoundary"))
    XCTAssertTrue(controller.contains("terminalDelivered"))
    XCTAssertTrue(controller.contains("Configured-RPC evidence is unverified"))
    XCTAssertTrue(controller.contains("UIApplication.willResignActiveNotification"))
    XCTAssertTrue(controller.contains("{ [weak self] _ in self?.interrupt() }"))
    XCTAssertFalse(controller.contains("awaitAuthenticationRefresh"))
    XCTAssertTrue(module.contains("source-identifiable"))

    assertOrdered(coordinator, [
      "private func contractCallSign(",
      "IOSContractCallAnalyzer.analyze(request)",
      "signEvmDigestNative(",
      "IOSContractCallFinalizer.finalize(",
      "finalized.signer == request.signer.addressBytes",
    ])
    for forbidden in ["WalletConnect", "eth_send", "broadcastTransaction"] {
      XCTAssertFalse(controller.contains(forbidden))
      XCTAssertFalse(coordinator.contains(forbidden))
    }
  }

  private func candidate(chainId: String = "eip155:1") -> [String: Any] {
    let sepolia = chainId == "eip155:11155111"
    return [
      "kind": "contractCall", "phase": "contract-call-signing-request",
      "profile": "single-contract-call-type2-v1", "confirmable": false,
      "operationId": "txop:0123456789abcdef0123456789abcdef",
      "intent": ["identity": "wallet-call:fixture", "fingerprint": "0x" + String(repeating: "1", count: 64),
        "expiresAtMs": NSNumber(value: 61_000), "account": signer, "chainId": chainId,
        "call": ["to": target, "value": "0", "data": "0x1234"]],
      "signer": ["id": "local:0123456789abcdef0123456789abcdef:\(signer.lowercased())",
        "type": "seed", "address": signer, "vaultId": "0123456789abcdef0123456789abcdef",
        "derivationPath": "m/44'/60'/0'/0/0"],
      "chain": ["id": chainId, "name": sepolia ? "Sepolia" : "Mainnet", "testnet": sepolia,
        "currency": ["symbol": sepolia ? "sepETH" : "ETH", "decimals": NSNumber(value: 18)]],
      "transaction": ["type": "eip1559", "chainId": sepolia ? "11155111" : "1", "nonce": "7",
        "to": target, "value": "0", "gasLimit": "75000", "maxFeePerGas": "2265625000",
        "maxPriorityFeePerGas": "1000000000", "data": "0x1234", "accessList": [Any](),
        "unsignedSerialized": unsigned],
      "reviewEvidence": [
        "anchor": ["number": "100", "hash": anchorHash, "gasLimit": "30000000"],
        "balances": ["anchored": "1000000000000000000", "pending": "1000000000000000000"],
        "nonces": ["anchored": "7", "pending": "7"], "gasEstimated": "50000",
        "nextBaseFeePerGas": "1000000000", "code": ["sender": "0x", "target": "0x6000"],
        "simulation": ["blockNumber": "101", "blockHash": "0x" + String(repeating: "b", count: 64),
          "parentHash": anchorHash, "gasUsed": "50000", "callCount": NSNumber(value: 1), "succeeded": true]],
      "preflightFingerprint": "0x6b43e402f168ac884ed5923c8dcc315ab5a5a43d429dbfbeb6e302a89c8dbc2b",
      "configFingerprint": "0x" + String(repeating: "3", count: 64),
      "observedAtMs": NSNumber(value: 1_000), "evaluatedAtMs": NSNumber(value: 1_010),
      "evidenceExpiresAtMs": NSNumber(value: 61_000), "createdAtMs": NSNumber(value: 1_020),
    ]
  }

  private func mutate(_ request: inout [String: Any], root: String, child: String, value: Any) {
    var record = request[root] as! [String: Any]; record[child] = value; request[root] = record
  }

  private func source(_ name: String) throws -> String {
    let iosDirectory = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    return try String(contentsOf: iosDirectory.appendingPathComponent(name), encoding: .utf8)
  }

  private func assertOrdered(_ source: String, _ needles: [String], file: StaticString = #filePath, line: UInt = #line) {
    var cursor = source.startIndex
    for needle in needles {
      guard let range = source.range(of: needle, range: cursor..<source.endIndex) else {
        XCTFail("missing or out-of-order source marker: \(needle)", file: file, line: line)
        return
      }
      cursor = range.upperBound
    }
  }
}

private extension Data {
  var hex: String { map { String(format: "%02x", $0) }.joined() }
}
