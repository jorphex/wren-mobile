import XCTest
@testable import WrenVault

final class IOSErc20TransferGateTests: XCTestCase {
  func testExactErc20CapabilityRejectsBeforeParse() {
    XCTAssertTrue(IOSErc20TransferLaunchGate.rejectsBeforeParse)
  }

  func testFixedAnalysisDisplaysTokenFactsAndRejectsMutation() {
    let token = Data(repeating: 2, count: 20); let recipient = Data(repeating: 3, count: 20)
    var admission = Data(repeating: 1, count: 169); admission[136] = 6
    var request = IOSErc20TransferReviewRequest(
      operationId: "txop:00000000000000000000000000000000", signerRecord: makeSigner(),
      chain: makeChain(), unsigned: Data([2]), admission: admission, signer: Data(repeating: 1, count: 20),
      chainId: IOSUInt256(limbs: [1, 0, 0, 0]), tokenContract: token, recipient: recipient,
      amount: IOSUInt256(limbs: [7, 0, 0, 0]), tokenDecimals: 6,
      transactionNonce: .zero, transactionGasLimit: IOSUInt256(limbs: [6, 0, 0, 0]),
      transactionMaxFeePerGas: IOSUInt256(limbs: [2, 0, 0, 0]),
      transactionMaxPriorityFeePerGas: IOSUInt256(limbs: [1, 0, 0, 0]), transactionData: "0xa9059cbb",
      preflightReviewFingerprint: Data(repeating: 1, count: 32),
      configFingerprint: "0x" + String(repeating: "1", count: 64),
      maximumNativeFee: IOSUInt256(limbs: [12, 0, 0, 0]), tokenBalanceAfter: .zero,
      nativeBalanceAfter: .zero, expiresAtMs: 2_000, provenance: .custom, warnings: [.customToken]
    )
    let controller = IOSErc20TransferReviewController(request: request, admissionIsCurrent: { true })
    var bytes = Data(repeating: 0, count: 344); putWord(&bytes, 0, 1); putWord(&bytes, 64, 1)
    putWord(&bytes, 96, 2); putWord(&bytes, 128, 6); bytes.replaceSubrange(160..<180, with: token)
    bytes.replaceSubrange(180..<200, with: recipient); putWord(&bytes, 200, 7); bytes[264] = 1; bytes[296] = 1
    XCTAssertNotNil(controller.decodeAnalysisForTest(bytes)); bytes[180] = 9
    XCTAssertNil(controller.decodeAnalysisForTest(bytes)); request.clear()
  }

  private func putWord(_ bytes: inout Data, _ offset: Int, _ value: UInt8) { bytes[offset + 31] = value }

  func testAuthCancellationIdentityLossExpiryAndLifecycleInterrupt() {
    var current = true; let request = makeRequest(); let controller = IOSErc20TransferReviewController(request: request, admissionIsCurrent: { current })
    controller.injectReviewedFactsForTest(makeFacts(request)); controller.acknowledge(.customToken)
    XCTAssertNil(controller.beginAuthentication(nowMs: 1)); XCTAssertNil(controller.authenticationCancelled(nowMs: 1)); current = false
    XCTAssertEqual(controller.resumeAfterAuthentication(nowMs: 1, authenticated: true), .interrupted)
    let cancelled = IOSErc20TransferReviewController(request: makeRequest(), admissionIsCurrent: { true })
    cancelled.injectReviewedFactsForTest(makeFacts(makeRequest())); cancelled.acknowledge(.customToken)
    XCTAssertEqual(cancelled.resumeAfterAuthentication(nowMs: 1, authenticated: false), .rejected)
    let interrupted = IOSErc20TransferReviewController(request: makeRequest(), admissionIsCurrent: { true })
    XCTAssertEqual(interrupted.interruptForLifecycle(), .interrupted)
  }

  func testTerminalFinalizationWipesUnusedSignature() {
    var signature = Data(repeating: 9, count: 65)
    let controller = IOSErc20TransferReviewController(
      request: makeRequest(expiresAtMs: 1), admissionIsCurrent: { true }
    )
    XCTAssertEqual(controller.finalize(nowMs: 1, signature: &signature), .expired)
    XCTAssertTrue(signature.isEmpty)
  }

  private func makeRequest(expiresAtMs: Int64 = 2_000) -> IOSErc20TransferReviewRequest {
    var admission = Data(repeating: 1, count: 169); admission[136] = 6
    return IOSErc20TransferReviewRequest(operationId: "txop:00000000000000000000000000000000", signerRecord: makeSigner(), chain: makeChain(), unsigned: Data([2]), admission: admission, signer: Data(repeating: 1, count: 20), chainId: IOSUInt256(limbs: [1, 0, 0, 0]), tokenContract: Data(repeating: 2, count: 20), recipient: Data(repeating: 3, count: 20), amount: IOSUInt256(limbs: [7, 0, 0, 0]), tokenDecimals: 6, transactionNonce: .zero, transactionGasLimit: IOSUInt256(limbs: [6, 0, 0, 0]), transactionMaxFeePerGas: IOSUInt256(limbs: [2, 0, 0, 0]), transactionMaxPriorityFeePerGas: IOSUInt256(limbs: [1, 0, 0, 0]), transactionData: "0xa9059cbb", preflightReviewFingerprint: Data(repeating: 1, count: 32), configFingerprint: "0x" + String(repeating: "1", count: 64), maximumNativeFee: IOSUInt256(limbs: [12, 0, 0, 0]), tokenBalanceAfter: .zero, nativeBalanceAfter: .zero, expiresAtMs: expiresAtMs, provenance: .custom, warnings: [.customToken])
  }
  private func makeFacts(_ request: IOSErc20TransferReviewRequest) -> IOSErc20TransferReviewFacts {
    IOSErc20TransferReviewFacts(tokenContract: request.tokenContract, recipient: request.recipient, amount: request.amount, tokenDecimals: request.tokenDecimals, maximumNativeFee: request.maximumNativeFee, tokenBalanceAfter: request.tokenBalanceAfter, nativeBalanceAfter: request.nativeBalanceAfter, expiresAtMs: request.expiresAtMs, provenance: request.provenance, warnings: request.warnings, digest: Data(repeating: 2, count: 32), commitment: Data(repeating: 1, count: 32))
  }
  private func makeSigner() -> IOSNativeTransferSigner { IOSNativeTransferSigner(id: "local:00000000000000000000000000000000:0x1111111111111111111111111111111111111111", vaultId: "00000000000000000000000000000000", accountType: "private-key", address: "0x1111111111111111111111111111111111111111", addressBytes: Data(repeating: 1, count: 20), derivationPath: nil) }
  private func makeChain() -> IOSNativeTransferChain { IOSNativeTransferChain(id: "eip155:1", name: "Mainnet", testnet: false, currencySymbol: "ETH", currencyDecimals: 18) }
}
