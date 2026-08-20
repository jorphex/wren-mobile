import Foundation

enum IOSErc20TransferLaunchGate {
  static let enabled = false
  static var rejectsBeforeParse: Bool { !enabled }
}

/// Native-only bridge for the dormant exact ERC-20 profile. This is intentionally not a request
/// parser or presentation controller: the module gate rejects before either can be reached.
enum IOSErc20TransferCoreBridge {
  static let admissionLength = Int(WREN_ERC20_TRANSFER_ADMISSION_LENGTH)
  static let analysisLength = Int(WREN_ERC20_TRANSFER_ANALYSIS_LENGTH)

  static func analyze(unsigned: Data, admission: Data) -> Data? {
    guard admission.count == admissionLength else { return nil }
    var analysis = Data(repeating: 0, count: analysisLength)
    let status = unsigned.withUnsafeBytes { unsignedBytes in
      admission.withUnsafeBytes { admissionBytes in
        analysis.withUnsafeMutableBytes { output in
          wren_erc20_transfer_analyze(
            unsignedBytes.bindMemory(to: UInt8.self).baseAddress, unsigned.count,
            admissionBytes.bindMemory(to: UInt8.self).baseAddress, admission.count,
            output.bindMemory(to: UInt8.self).baseAddress, analysis.count
          )
        }
      }
    }
    guard status == 0 else { analysis.resetBytes(in: 0..<analysis.count); analysis.removeAll(keepingCapacity: false); return nil }
    return analysis
  }

  static func finalize(
    unsigned: Data, admission: Data, reviewedCommitment: Data, signature: inout Data
  ) -> (rawTransaction: Data, hash: Data, signer: Data)? {
    defer { signature.resetBytes(in: 0..<signature.count); signature.removeAll(keepingCapacity: false) }
    guard admission.count == admissionLength, reviewedCommitment.count == 32, signature.count == 65 else { return nil }
    var raw = Data(repeating: 0, count: Int(WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH))
    var hash = Data(repeating: 0, count: 32); var signer = Data(repeating: 0, count: 20); var written = 0
    let status = unsigned.withUnsafeBytes { unsignedBytes in admission.withUnsafeBytes { admissionBytes in
      reviewedCommitment.withUnsafeBytes { commitmentBytes in signature.withUnsafeBytes { signatureBytes in
        raw.withUnsafeMutableBytes { rawBytes in hash.withUnsafeMutableBytes { hashBytes in signer.withUnsafeMutableBytes { signerBytes in
          wren_erc20_transfer_finalize(
            unsignedBytes.bindMemory(to: UInt8.self).baseAddress, unsigned.count,
            admissionBytes.bindMemory(to: UInt8.self).baseAddress, admission.count,
            commitmentBytes.bindMemory(to: UInt8.self).baseAddress, reviewedCommitment.count,
            signatureBytes.bindMemory(to: UInt8.self).baseAddress, signature.count,
            rawBytes.bindMemory(to: UInt8.self).baseAddress, raw.count, &written,
            hashBytes.bindMemory(to: UInt8.self).baseAddress, hash.count,
            signerBytes.bindMemory(to: UInt8.self).baseAddress, signer.count
          )
        } } }
      } }
    } }
    guard status == 0, written > 0, written <= raw.count else {
      raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
      return nil
    }
    raw.removeSubrange(written..<raw.count)
    return (raw, hash, signer)
  }
}

/// Separate, unreachable review state machine for exact token transfers. It contains no RPC or
/// broadcast operation; the returned evidence is explicitly non-broadcastable.
struct IOSErc20TransferReviewRequest {
  var unsigned: Data
  var admission: Data
  var signer: Data
  let chainId: IOSUInt256
  let tokenContract: Data
  let recipient: Data
  let amount: IOSUInt256
  let tokenDecimals: Int
  let preflightReviewFingerprint: Data
  let maximumNativeFee: IOSUInt256
  let tokenBalanceAfter: IOSUInt256
  let nativeBalanceAfter: IOSUInt256
  let expiresAtMs: Int64
  let provenance: IOSErc20TokenProvenance
  let warnings: Set<IOSErc20TransferWarning>

  mutating func clear() {
    unsigned.resetBytes(in: 0..<unsigned.count); admission.resetBytes(in: 0..<admission.count)
    signer.resetBytes(in: 0..<signer.count); unsigned.removeAll(); admission.removeAll(); signer.removeAll()
  }
}

enum IOSErc20TransferWarning: Hashable { case testnet, staleEvidence, unverifiedRecipient, customToken }
enum IOSErc20TokenProvenance: Hashable { case custom, reviewedCatalog }

struct IOSErc20TransferReviewFacts {
  let tokenContract: Data; let recipient: Data; let amount: IOSUInt256; let tokenDecimals: Int
  let maximumNativeFee: IOSUInt256; let tokenBalanceAfter: IOSUInt256; let nativeBalanceAfter: IOSUInt256
  let expiresAtMs: Int64; let provenance: IOSErc20TokenProvenance; let warnings: Set<IOSErc20TransferWarning>; var commitment: Data
  mutating func clear() { commitment.resetBytes(in: 0..<commitment.count); commitment.removeAll() }
}

enum IOSErc20TransferTerminal: Equatable { case rejected, expired, interrupted, invalid, signed(raw: Data, hash: Data, signer: Data, broadcastable: Bool) }

final class IOSErc20TransferReviewController {
  private var request: IOSErc20TransferReviewRequest
  private let admissionIsCurrent: () -> Bool
  private var facts: IOSErc20TransferReviewFacts?
  private var acknowledgements = Set<IOSErc20TransferWarning>()
  private var terminal: IOSErc20TransferTerminal?

  init(request: IOSErc20TransferReviewRequest, admissionIsCurrent: @escaping () -> Bool) {
    self.request = request; self.admissionIsCurrent = admissionIsCurrent
  }

  func review(nowMs: Int64) -> IOSErc20TransferReviewFacts? {
    if terminal != nil { return nil }
    if nowMs >= request.expiresAtMs { _ = settle(.expired); return nil }
    if !admissionIsCurrent() { _ = settle(.interrupted); return nil }
    guard request.admission.count == IOSErc20TransferCoreBridge.admissionLength,
      var bytes = IOSErc20TransferCoreBridge.analyze(unsigned: request.unsigned, admission: request.admission)
    else { _ = settle(.invalid); return nil }
    defer { bytes.resetBytes(in: 0..<bytes.count); bytes.removeAll(keepingCapacity: false) }
    guard let decoded = decode(bytes) else { _ = settle(.invalid); return nil }
    facts = decoded; return decoded
  }

  func acknowledge(_ warning: IOSErc20TransferWarning) { if request.warnings.contains(warning) { acknowledgements.insert(warning) } }
  func beginAuthentication(nowMs: Int64) -> IOSErc20TransferTerminal? { ready(nowMs) }
  /// Biometric cancellation leaves the reviewed operation retryable and never signs it.
  func authenticationCancelled(nowMs: Int64) -> IOSErc20TransferTerminal? { ready(nowMs) }
  /// Deliberately coarse authentication failure; never surface platform-auth details.
  func authenticationFailed() -> IOSErc20TransferTerminal { settle(.invalid) }
  func resumeAfterAuthentication(nowMs: Int64, authenticated: Bool) -> IOSErc20TransferTerminal? {
    guard authenticated else { return settle(.rejected) }; return ready(nowMs)
  }
  func interruptForLifecycle() -> IOSErc20TransferTerminal { settle(.interrupted) }

  func finalize(nowMs: Int64, signature: inout Data) -> IOSErc20TransferTerminal {
    if let outcome = ready(nowMs) { clear(&signature); return outcome }
    guard let facts else { clear(&signature); return settle(.invalid) }
    guard let signed = IOSErc20TransferCoreBridge.finalize(
      unsigned: request.unsigned, admission: request.admission, reviewedCommitment: facts.commitment, signature: &signature
    ), admissionIsCurrent(), signed.signer == request.signer
    else { return settle(.invalid) }
    return settle(.signed(raw: signed.rawTransaction, hash: signed.hash, signer: signed.signer, broadcastable: false))
  }

  private func ready(_ nowMs: Int64) -> IOSErc20TransferTerminal? {
    if let terminal { return terminal }
    if nowMs >= request.expiresAtMs { return settle(.expired) }
    if !admissionIsCurrent() { return settle(.interrupted) }
    guard facts != nil, request.warnings.isSubset(of: acknowledgements) else { return .invalid }
    return nil
  }

  private func settle(_ value: IOSErc20TransferTerminal) -> IOSErc20TransferTerminal {
    if terminal == nil { terminal = value; var facts = facts; facts?.clear(); self.facts = nil; request.clear(); acknowledgements.removeAll() }
    return terminal!
  }

  private func clear(_ data: inout Data) {
    data.resetBytes(in: 0..<data.count)
    data.removeAll(keepingCapacity: false)
  }

  private func decode(_ bytes: Data) -> IOSErc20TransferReviewFacts? {
    guard bytes.count == IOSErc20TransferCoreBridge.analysisLength, bytes[296] == 1,
      bytes[297..<344].allSatisfy({ $0 == 0 })
    else { return nil }
    let chain = IOSUInt256(bigEndian: bytes.subdata(in: 0..<32)); let priority = IOSUInt256(bigEndian: bytes.subdata(in: 64..<96))
    let maximum = IOSUInt256(bigEndian: bytes.subdata(in: 96..<128)); let gas = IOSUInt256(bigEndian: bytes.subdata(in: 128..<160))
    let token = bytes.subdata(in: 160..<180); let recipient = bytes.subdata(in: 180..<200); let amount = IOSUInt256(bigEndian: bytes.subdata(in: 200..<232))
    guard request.signer.count == 20, request.admission[0..<20].elementsEqual(request.signer),
      IOSUInt256(bigEndian: request.admission.subdata(in: 20..<52)) == request.chainId,
      request.admission[84..<104].elementsEqual(request.tokenContract),
      chain == request.chainId, priority <= maximum, gas > .zero, token == request.tokenContract,
      recipient == request.recipient, amount == request.amount, amount > .zero, (0...255).contains(request.tokenDecimals),
      request.admission[136] == UInt8(request.tokenDecimals), request.preflightReviewFingerprint.count == 32,
      request.admission[137..<169].elementsEqual(request.preflightReviewFingerprint),
      let fee = maximum.exactUInt64.flatMap({ gas.multiplied(by: $0) }), fee == request.maximumNativeFee,
      request.tokenBalanceAfter >= .zero, request.nativeBalanceAfter >= .zero
    else { return nil }
    return IOSErc20TransferReviewFacts(tokenContract: token, recipient: recipient, amount: amount, tokenDecimals: request.tokenDecimals,
      maximumNativeFee: fee, tokenBalanceAfter: request.tokenBalanceAfter, nativeBalanceAfter: request.nativeBalanceAfter,
      expiresAtMs: request.expiresAtMs, provenance: request.provenance, warnings: request.warnings, commitment: bytes.subdata(in: 264..<296))
  }

  func decodeAnalysisForTest(_ bytes: Data) -> IOSErc20TransferReviewFacts? { decode(bytes) }
  func injectReviewedFactsForTest(_ value: IOSErc20TransferReviewFacts) { facts = value }
}
