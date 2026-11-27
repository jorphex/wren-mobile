import CoreFoundation
import Foundation
import UIKit

/// Keep iOS ordinary and qualification exposure independently closed until
/// device parity is compiled and qualified. The source boundary below is
/// intentionally testable without silently granting product execution.
enum IOSReplacementCapabilityPolicy {
  static let distributionEnabled = false
  static let effectiveCapability = false
}

enum IOSReplacementCancellationPolicy {
  static func matches(activeOperationId: String, requestedOperationId: String) -> Bool {
    requestedOperationId.range(of: "^txra:[0-9a-f]{32}$", options: .regularExpression) != nil &&
      activeOperationId == requestedOperationId
  }
}

/// Native review produces no broadcast instruction. A later, separately
/// authorized application path may decide whether to submit the exact signed
/// attempt; even then, same-nonce replacement never guarantees the outcome.
enum IOSReplacementReviewCopy {
  static let attemptOnly = "This signs a separate same-nonce attempt. Signing alone does not submit it. If it is submitted later, the original transaction may still confirm first."
  static let acknowledgement = "I reviewed the full parent and replacement calldata and understand this is a separate same-nonce attempt; signing or later submission cannot guarantee the outcome."

  static func consequence(for kind: IOSEip1559ReplacementKind) -> String {
    switch kind {
    case .speedUp:
      return "Destination, value, calldata, and gas are unchanged from the parent. Only EIP-1559 fees may increase. If later submitted, this attempt can still lose to the original transaction."
    case .cancel:
      return "Destination is your selected signer, value is zero, and calldata is empty. This is a cancellation attempt only; the original transaction may confirm first."
    }
  }
}

/// Dedicated type-2 replacement bridge. This is deliberately not a generic
/// transaction signer: the core sees the exact signed parent and replacement
/// pair, bounded same-nonce candidates, and an account/config/intent admission
/// tuple on both analyze and finalize.
enum IOSEip1559ReplacementKind: UInt8, Sendable {
  case speedUp = 0
  case cancel = 1

  init?(wireValue: String) {
    switch wireValue {
    case "speed-up": self = .speedUp
    case "cancel": self = .cancel
    default: return nil
    }
  }

  var title: String { self == .speedUp ? "Speed up transaction" : "Cancel transaction" }
}

struct IOSEip1559ReplacementAdmission: Sendable {
  var signer: Data
  let chainId: IOSUInt256
  var configFingerprint: Data
  var intentFingerprint: Data

  func encoded() -> Data? {
    guard signer.count == 20, signer.contains(where: { $0 != 0 }), chainId > .zero,
      configFingerprint.count == 32, intentFingerprint.count == 32,
      configFingerprint.contains(where: { $0 != 0 }), intentFingerprint.contains(where: { $0 != 0 })
    else { return nil }
    var result = Data(repeating: 0, count: Int(WREN_EIP1559_REPLACEMENT_ADMISSION_LENGTH))
    result.replaceSubrange(0..<20, with: signer)
    result.replaceSubrange(20..<52, with: replacementWord(chainId))
    result.replaceSubrange(52..<84, with: configFingerprint)
    result.replaceSubrange(84..<116, with: intentFingerprint)
    return result
  }

  mutating func clear() {
    signer.resetBytes(in: 0..<signer.count); configFingerprint.resetBytes(in: 0..<configFingerprint.count)
    intentFingerprint.resetBytes(in: 0..<intentFingerprint.count)
    signer.removeAll(keepingCapacity: false); configFingerprint.removeAll(keepingCapacity: false)
    intentFingerprint.removeAll(keepingCapacity: false)
  }
}

struct IOSEip1559ReplacementRequest: Sendable {
  let operationId: String
  let kind: IOSEip1559ReplacementKind
  var signer: IOSNativeTransferSigner
  let chainId: String
  var signedParent: Data
  var declaredParentHash: Data
  var replacementUnsigned: Data
  var candidatesFrame: Data
  var admission: IOSEip1559ReplacementAdmission
  let configFingerprint: String
  let observedAtMs: Int64
  let evidenceExpiresAtMs: Int64

  mutating func clearBuffers() {
    signer.addressBytes.resetBytes(in: 0..<signer.addressBytes.count)
    signedParent.resetBytes(in: 0..<signedParent.count); declaredParentHash.resetBytes(in: 0..<declaredParentHash.count)
    replacementUnsigned.resetBytes(in: 0..<replacementUnsigned.count); candidatesFrame.resetBytes(in: 0..<candidatesFrame.count)
    signer.addressBytes.removeAll(keepingCapacity: false); signedParent.removeAll(keepingCapacity: false)
    declaredParentHash.removeAll(keepingCapacity: false); replacementUnsigned.removeAll(keepingCapacity: false)
    candidatesFrame.removeAll(keepingCapacity: false); admission.clear()
  }
}

/// The JavaScript seam carries no copied transaction object and no caller
/// fingerprint. Raw candidate Keccak ordering is re-derived by Rust.
enum IOSEip1559ReplacementRequestParser {
  private static let rootKeys: Set<String> = ["kind", "phase", "profile", "confirmable", "operationId", "replacementKind", "signer", "chain", "parent", "replacement", "candidates", "additionalFee", "configFingerprint", "intentFingerprint", "observedAtMs", "evidenceExpiresAtMs"]
  private static let signerKeys: Set<String> = ["id", "type", "address", "vaultId", "derivationPath"]
  private static let chainKeys: Set<String> = ["id", "name", "testnet"]
  private static let parentKeys: Set<String> = ["signedSerialized", "hash"]
  private static let replacementKeys: Set<String> = ["unsignedSerialized"]
  private static let candidateKeys: Set<String> = ["unsignedSerialized"]
  private static let maximumTime: Int64 = 8_640_000_000_000_000

  static func parse(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSEip1559ReplacementRequest? {
    guard Set(value.keys) == rootKeys,
      value["kind"] as? String == "eip1559Replacement",
      value["phase"] as? String == "eip1559-replacement-signing-request",
      value["profile"] as? String == "eip1559-replacement-type2-v1",
      exactBool(value["confirmable"]) == false,
      let operationId = value["operationId"] as? String, matches(operationId, "^txra:[0-9a-f]{32}$"),
      let replacementKind = value["replacementKind"] as? String, let kind = IOSEip1559ReplacementKind(wireValue: replacementKind),
      let signerRecord = record(value["signer"], keys: signerKeys), let signer = parseSigner(signerRecord),
      let chainRecord = record(value["chain"], keys: chainKeys), let chainId = parseChain(chainRecord),
      let parentRecord = record(value["parent"], keys: parentKeys),
      let signedParentText = parentRecord["signedSerialized"] as? String,
      let signedParent = type2Hex(signedParentText, maximum: Int(WREN_MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH)),
      let parentHashText = parentRecord["hash"] as? String, let parentHash = hash(parentHashText),
      let replacementRecord = record(value["replacement"], keys: replacementKeys),
      let replacementText = replacementRecord["unsignedSerialized"] as? String,
      let replacement = type2Hex(replacementText, maximum: Int(WREN_MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH)),
      let candidateRecords = value["candidates"] as? [Any], (1...32).contains(candidateRecords.count),
      let additionalFee = record(value["additionalFee"], keys: ["kind"]),
      additionalFee["kind"] as? String == "none",
      let configText = value["configFingerprint"] as? String, let config = hash(configText),
      let intentText = value["intentFingerprint"] as? String, let intent = hash(intentText),
      let observed = safeTime(value["observedAtMs"]), let expires = safeTime(value["evidenceExpiresAtMs"]),
      observed <= nowMs, expires > observed, expires - observed <= 60_000
    else { return nil }

    var candidates = [Data](); candidates.reserveCapacity(candidateRecords.count)
    for item in candidateRecords {
      guard let candidate = record(item, keys: candidateKeys),
        let text = candidate["unsignedSerialized"] as? String,
        let bytes = type2Hex(text, maximum: Int(WREN_MAX_EIP1559_REPLACEMENT_UNSIGNED_LENGTH))
      else { return nil }
      candidates.append(bytes)
    }
    let length = 1 + candidates.reduce(0) { $0 + 2 + $1.count }
    guard length <= Int(WREN_MAX_EIP1559_REPLACEMENT_CANDIDATE_SET_LENGTH) else { return nil }
    var frame = Data(); frame.reserveCapacity(length); frame.append(UInt8(candidates.count))
    for candidate in candidates {
      var size = UInt16(candidate.count).bigEndian
      withUnsafeBytes(of: &size) { frame.append(contentsOf: $0) }
      frame.append(candidate)
    }
    for index in candidates.indices { candidates[index].resetBytes(in: 0..<candidates[index].count) }
    guard let chainNumber = IOSUInt256(decimal: String(chainId.dropFirst(7)), maximumDigits: 78) else {
      frame.resetBytes(in: 0..<frame.count); return nil
    }
    return IOSEip1559ReplacementRequest(
      operationId: operationId, kind: kind, signer: signer, chainId: chainId,
      signedParent: signedParent, declaredParentHash: parentHash, replacementUnsigned: replacement,
      candidatesFrame: frame, admission: IOSEip1559ReplacementAdmission(
        signer: signer.addressBytes, chainId: chainNumber, configFingerprint: config, intentFingerprint: intent
      ), configFingerprint: configText, observedAtMs: observed, evidenceExpiresAtMs: expires
    )
  }

  private static func parseSigner(_ value: [String: Any]) -> IOSNativeTransferSigner? {
    guard let vaultId = value["vaultId"] as? String, IOSVaultCryptography.isValidVaultId(vaultId),
      let accountType = value["type"] as? String, accountType == "seed" || accountType == "private-key",
      let address = value["address"] as? String, IOSNativeTransferRequestParser.canonicalAddress(address),
      let addressBytes = addressBytes(address), addressBytes.contains(where: { $0 != 0 }),
      let id = value["id"] as? String, id == "local:\(vaultId):\(address.lowercased())"
    else { return nil }
    let path: String?
    if accountType == "seed" {
      guard let candidate = value["derivationPath"] as? String, canonicalPath(candidate) else { return nil }
      path = candidate
    } else {
      guard value["derivationPath"] is NSNull else { return nil }
      path = nil
    }
    return IOSNativeTransferSigner(id: id, vaultId: vaultId, accountType: accountType,
                                   address: address, addressBytes: addressBytes, derivationPath: path)
  }

  private static func parseChain(_ value: [String: Any]) -> String? {
    guard let id = value["id"] as? String, matches(id, "^eip155:[1-9][0-9]{0,77}$"),
      IOSUInt256(decimal: String(id.dropFirst(7)), maximumDigits: 78) != nil,
      let name = value["name"] as? String, IOSNativeTransferRequestParser.canonicalChainText(name, maximum: 128),
      exactBool(value["testnet"]) != nil
    else { return nil }
    return id
  }

  private static func record(_ value: Any?, keys: Set<String>) -> [String: Any]? {
    guard let record = value as? [String: Any], Set(record.keys) == keys else { return nil }
    return record
  }

  private static func exactBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  private static func safeTime(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double.rounded(.towardZero) == double, abs(double) <= Double(maximumTime) else { return nil }
    return Int64(double)
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
  }

  private static func hash(_ text: String) -> Data? {
    guard matches(text, "^0x[0-9a-f]{64}$") else { return nil }
    return hex(text, maximum: 32)
  }

  private static func type2Hex(_ value: String, maximum: Int) -> Data? {
    guard value.utf8.count >= 4, value.utf8.count <= 2 + maximum * 2,
      value.utf8.count.isMultiple(of: 2), value.hasPrefix("0x02")
    else { return nil }
    return hex(value, maximum: maximum)
  }

  private static func hex(_ value: String, maximum: Int) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count.isMultiple(of: 2),
      value.utf8.count <= 2 + maximum * 2,
      value.dropFirst(2).utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    var result = Data(); result.reserveCapacity((value.utf8.count - 2) / 2)
    var index = value.index(value.startIndex, offsetBy: 2)
    while index < value.endIndex {
      let next = value.index(index, offsetBy: 2)
      guard let byte = UInt8(value[index..<next], radix: 16) else { return nil }
      result.append(byte); index = next
    }
    return result
  }

  private static func addressBytes(_ value: String) -> Data? {
    guard value.utf8.count == 42, value.hasPrefix("0x") else { return nil }
    let digits = value.dropFirst(2)
    guard digits.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) || (65...70).contains($0) }) else { return nil }
    var result = Data(); result.reserveCapacity(20); var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      result.append(byte); index = next
    }
    return result
  }

  private static func canonicalPath(_ value: String) -> Bool {
    guard (3...128).contains(value.utf8.count), value.hasPrefix("m/") else { return false }
    let parts = value.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 5 else { return false }
    return parts.allSatisfy { part in
      var digits = part; if digits.last == "'" { digits = digits.dropLast() }
      guard !digits.isEmpty, digits == "0" || digits.first != "0",
        digits.utf8.allSatisfy({ (48...57).contains($0) }), let index = UInt64(digits), index <= 0x7fff_ffff
      else { return false }
      return true
    }
  }

  static var currentTimeMs: Int64 {
    Int64((Date().timeIntervalSince1970 * 1_000).rounded(.down))
  }
}

struct IOSEip1559ReplacementFacts: Equatable, Sendable {
  let priority: IOSUInt256
  let maximumFee: IOSUInt256
  let gasLimit: IOSUInt256
  var destination: Data
  let value: IOSUInt256
  var calldataHash: Data
  let calldataLength: Int

  mutating func clear() {
    destination.resetBytes(in: 0..<destination.count); calldataHash.resetBytes(in: 0..<calldataHash.count)
    destination.removeAll(keepingCapacity: false); calldataHash.removeAll(keepingCapacity: false)
  }
}

struct IOSEip1559ReplacementAnalysis: Equatable, Sendable {
  var parentHash: Data
  var parentDigest: Data
  var replacementDigest: Data
  var reviewCommitment: Data
  var candidatesCommitment: Data
  var parentSigner: Data
  let chainId: IOSUInt256
  let nonce: IOSUInt256
  var parent: IOSEip1559ReplacementFacts
  var replacement: IOSEip1559ReplacementFacts
  let kind: IOSEip1559ReplacementKind
  let candidateCount: Int
  var parentCalldata: Data
  var replacementCalldata: Data

  mutating func clearBuffers() {
    parentHash.resetBytes(in: 0..<parentHash.count); parentDigest.resetBytes(in: 0..<parentDigest.count)
    replacementDigest.resetBytes(in: 0..<replacementDigest.count); reviewCommitment.resetBytes(in: 0..<reviewCommitment.count)
    candidatesCommitment.resetBytes(in: 0..<candidatesCommitment.count); parentSigner.resetBytes(in: 0..<parentSigner.count)
    parentCalldata.resetBytes(in: 0..<parentCalldata.count); replacementCalldata.resetBytes(in: 0..<replacementCalldata.count)
    parentHash.removeAll(keepingCapacity: false); parentDigest.removeAll(keepingCapacity: false)
    replacementDigest.removeAll(keepingCapacity: false); reviewCommitment.removeAll(keepingCapacity: false)
    candidatesCommitment.removeAll(keepingCapacity: false); parentSigner.removeAll(keepingCapacity: false)
    parentCalldata.removeAll(keepingCapacity: false); replacementCalldata.removeAll(keepingCapacity: false)
    parent.clear(); replacement.clear()
  }
}

enum IOSEip1559ReplacementCoreBridge {
  static let analysisLength = Int(WREN_EIP1559_REPLACEMENT_ANALYSIS_LENGTH)

  static func analyze(_ request: IOSEip1559ReplacementRequest) -> IOSEip1559ReplacementAnalysis? {
    guard var admission = request.admission.encoded() else { return nil }
    var output = Data(repeating: 0, count: analysisLength)
    let status = request.signedParent.withUnsafeBytes { parent in
      request.replacementUnsigned.withUnsafeBytes { replacement in
        admission.withUnsafeBytes { admissionBytes in
          request.candidatesFrame.withUnsafeBytes { candidates in
            output.withUnsafeMutableBytes { result in
              wren_eip1559_replacement_analyze(
                parent.bindMemory(to: UInt8.self).baseAddress, parent.count,
                replacement.bindMemory(to: UInt8.self).baseAddress, replacement.count,
                admissionBytes.bindMemory(to: UInt8.self).baseAddress, admissionBytes.count,
                request.kind.rawValue,
                candidates.bindMemory(to: UInt8.self).baseAddress, candidates.count,
                result.bindMemory(to: UInt8.self).baseAddress, result.count
              )
            }
          }
        }
      }
    }
    admission.resetBytes(in: 0..<admission.count)
    guard status == 0, let decoded = decode(output, request: request) else {
      output.resetBytes(in: 0..<output.count); return nil
    }
    return decoded
  }

  static func finalize(request: IOSEip1559ReplacementRequest, analysis: IOSEip1559ReplacementAnalysis,
                       signature: IOSNativeSecret) -> IOSFinalizedEip1559Replacement? {
    guard var admission = request.admission.encoded(), analysis.reviewCommitment.count == 32 else { return nil }
    var raw = Data(repeating: 0, count: Int(WREN_MAX_EIP1559_REPLACEMENT_SIGNED_LENGTH))
    var written = 0; var hash = Data(repeating: 0, count: 32); var signer = Data(repeating: 0, count: 20)
    let status = request.signedParent.withUnsafeBytes { parent in
      request.replacementUnsigned.withUnsafeBytes { replacement in admission.withUnsafeBytes { admissionBytes in
        request.candidatesFrame.withUnsafeBytes { candidates in analysis.reviewCommitment.withUnsafeBytes { commitment in
          signature.withUnsafeBytes { signatureBytes in raw.withUnsafeMutableBytes { rawBytes in
            hash.withUnsafeMutableBytes { hashBytes in signer.withUnsafeMutableBytes { signerBytes in
              wren_eip1559_replacement_finalize(
                parent.bindMemory(to: UInt8.self).baseAddress, parent.count,
                replacement.bindMemory(to: UInt8.self).baseAddress, replacement.count,
                admissionBytes.bindMemory(to: UInt8.self).baseAddress, admissionBytes.count,
                request.kind.rawValue,
                candidates.bindMemory(to: UInt8.self).baseAddress, candidates.count,
                commitment.bindMemory(to: UInt8.self).baseAddress, commitment.count,
                signatureBytes.bindMemory(to: UInt8.self).baseAddress, signatureBytes.count,
                rawBytes.bindMemory(to: UInt8.self).baseAddress, rawBytes.count, &written,
                hashBytes.bindMemory(to: UInt8.self).baseAddress, hashBytes.count,
                signerBytes.bindMemory(to: UInt8.self).baseAddress, signerBytes.count
              )
            }}
          }}
        }}
      }}
    }
    admission.resetBytes(in: 0..<admission.count)
    guard status == 0, (1...raw.count).contains(written), raw.first == 2 else {
      raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
      return nil
    }
    raw.resetBytes(in: written..<raw.count); raw.removeSubrange(written..<raw.count)
    return IOSFinalizedEip1559Replacement(raw: raw, hash: hash, signer: signer)
  }

  private static func decode(_ bytes: Data, request: IOSEip1559ReplacementRequest) -> IOSEip1559ReplacementAnalysis? {
    guard bytes.count == analysisLength, bytes[614] == 1, bytes[615] == 0,
      bytes[612] == request.kind.rawValue, (1...32).contains(Int(bytes[613]))
    else { return nil }
    let parentHash = bytes.subdata(in: 0..<32)
    let parentDigest = bytes.subdata(in: 32..<64)
    let replacementDigest = bytes.subdata(in: 64..<96)
    let reviewCommitment = bytes.subdata(in: 96..<128)
    let candidatesCommitment = bytes.subdata(in: 128..<160)
    let parentSigner = bytes.subdata(in: 160..<180)
    let chainId = IOSUInt256(bigEndian: bytes.subdata(in: 180..<212))
    let nonce = IOSUInt256(bigEndian: bytes.subdata(in: 212..<244))
    guard parentHash == request.declaredParentHash, parentSigner == request.admission.signer,
      let expectedChain = IOSUInt256(decimal: String(request.chainId.dropFirst(7)), maximumDigits: 78),
      chainId == expectedChain, nonce.exactUInt64.map({ $0 <= 9_007_199_254_740_991 }) == true,
      let parent = facts(bytes, offset: 244), let replacement = facts(bytes, offset: 428),
      let parentCalldata = replacementType2Calldata(request.signedParent, fields: 12),
      let replacementCalldata = replacementType2Calldata(request.replacementUnsigned, fields: 9),
      parentCalldata.count == parent.calldataLength, replacementCalldata.count == replacement.calldataLength,
      IOSKeccak256.hash(parentCalldata) == parent.calldataHash,
      IOSKeccak256.hash(replacementCalldata) == replacement.calldataHash
    else { return nil }
    return IOSEip1559ReplacementAnalysis(
      parentHash: parentHash, parentDigest: parentDigest, replacementDigest: replacementDigest,
      reviewCommitment: reviewCommitment, candidatesCommitment: candidatesCommitment, parentSigner: parentSigner,
      chainId: chainId, nonce: nonce, parent: parent, replacement: replacement, kind: request.kind,
      candidateCount: Int(bytes[613]), parentCalldata: parentCalldata, replacementCalldata: replacementCalldata
    )
  }

  private static func facts(_ bytes: Data, offset: Int) -> IOSEip1559ReplacementFacts? {
    guard offset >= 0, offset + 184 <= bytes.count else { return nil }
    let length = bytes[(offset + 180)..<(offset + 184)].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    let destination = bytes.subdata(in: (offset + 96)..<(offset + 116))
    guard length <= 768, destination.contains(where: { $0 != 0 }) else { return nil }
    return IOSEip1559ReplacementFacts(
      priority: IOSUInt256(bigEndian: bytes.subdata(in: offset..<(offset + 32))),
      maximumFee: IOSUInt256(bigEndian: bytes.subdata(in: (offset + 32)..<(offset + 64))),
      gasLimit: IOSUInt256(bigEndian: bytes.subdata(in: (offset + 64)..<(offset + 96))),
      destination: destination,
      value: IOSUInt256(bigEndian: bytes.subdata(in: (offset + 116)..<(offset + 148))),
      calldataHash: bytes.subdata(in: (offset + 148)..<(offset + 180)), calldataLength: Int(length)
    )
  }
}

struct IOSFinalizedEip1559Replacement {
  var raw: Data
  var hash: Data
  var signer: Data

  mutating func clearBuffers() {
    raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
    raw.removeAll(keepingCapacity: false); hash.removeAll(keepingCapacity: false); signer.removeAll(keepingCapacity: false)
  }
}

enum IOSEip1559ReplacementTerminal {
  case signed(identity: String, rawTransaction: String)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

/// iOS counterpart of the Android lifecycle boundary. It serializes one native
/// review, waits for one LocalAuthentication opening through IOSVaultCoordinator,
/// re-runs core analysis and admission immediately before finalize, and never
/// exposes a broadcast action.
final class IOSEip1559ReplacementFlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private var request: IOSEip1559ReplacementRequest
  private var analysis: IOSEip1559ReplacementAnalysis
  private let admissionIsCurrent: (IOSEip1559ReplacementRequest) -> Bool
  private let terminal: (IOSEip1559ReplacementTerminal) -> Void
  private let monitor = NSLock()
  private let workQueue = DispatchQueue(label: "io.github.jorphex.wren.eip1559-replacement", qos: .userInitiated)
  private var settled = false
  private var securityActive = false
  private var authenticationInFlight = false
  private var authenticationBegan = false
  private var postAuthenticationBoundaryCurrent = false
  private var observers = [NSObjectProtocol]()
  private var navigation: UINavigationController?
  private weak var screen: IOSEip1559ReplacementViewController?

  init(coordinator: IOSVaultCoordinator, request: IOSEip1559ReplacementRequest,
       analysis: IOSEip1559ReplacementAnalysis,
       admissionIsCurrent: @escaping (IOSEip1559ReplacementRequest) -> Bool,
       terminal: @escaping (IOSEip1559ReplacementTerminal) -> Void) {
    self.coordinator = coordinator; self.request = request; self.analysis = analysis
    self.admissionIsCurrent = admissionIsCurrent; self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard isCurrent else { finish(isExpired ? .expired(identity: request.operationId) : .interrupted(identity: request.operationId)); return }
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else { finish(.interrupted(identity: request.operationId)); return }
    withLock { securityActive = true }
    let screen = IOSEip1559ReplacementViewController(flow: self); self.screen = screen
    let navigation = UINavigationController(rootViewController: screen); navigation.modalPresentationStyle = .fullScreen
    navigation.isModalInPresentation = true; self.navigation = navigation; installObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self else { return }
      self.screen?.render(request: self.request, analysis: self.analysis)
    }
  }

  func approve() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard isCurrent, screen?.acknowledgementSatisfied == true else {
      if isExpired { finish(.expired(identity: request.operationId)) } else { screen?.announceAcknowledgement() }
      return
    }
    screen?.setWorking(true); let operationRequest = request; let reviewed = analysis
    workQueue.async { [self] in
      let result = coordinator.eip1559ReplacementSign(
        vaultId: operationRequest.signer.vaultId,
        authenticationReason: "Authenticate to sign this replacement",
        path: Data((operationRequest.signer.derivationPath ?? "").utf8), request: operationRequest,
        reviewedAnalysis: reviewed,
        preOpenValidation: { [weak self] in self?.boundaryIsCurrent(operationRequest) == true },
        willAuthenticate: { [weak self] in self?.beginAuthenticationBoundary() },
        didAuthenticate: { [weak self] in self?.completeAuthenticationBoundary() },
        finalValidation: { [weak self] in self?.boundaryIsCurrent(operationRequest) == true }
      )
      setAuthenticationInFlight(false)
      DispatchQueue.main.async { [weak self] in self?.handle(result, identity: operationRequest.operationId) }
    }
  }

  func reject() { finish(.rejected(identity: request.operationId)) }
  func expire() { finish(.expired(identity: request.operationId)) }
  /// Idempotent deadline cancellation. The bridge cannot affect a different
  /// wallet flow because it first binds the requested operation ID to this
  /// controller's exact operation before cancelling auth and wiping review data.
  func cancelForApplication(operationId: String) -> Bool {
    guard IOSReplacementCancellationPolicy.matches(
      activeOperationId: request.operationId, requestedOperationId: operationId
    ) else { return false }
    let cancel = {
      self.finish(.interrupted(identity: self.request.operationId), cancelOnlyCurrentOpening: true)
    }
    if Thread.isMainThread { cancel() } else { DispatchQueue.main.sync(execute: cancel) }
    return true
  }
  func interruptForSecurityFromModule() {
    if Thread.isMainThread { finish(.interrupted(identity: request.operationId)) }
    else { DispatchQueue.main.async { [weak self] in self?.finish(.interrupted(identity: self?.request.operationId ?? "")) } }
  }

  private func handle(_ result: IOSVaultOpenResult<IOSVaultEip1559ReplacementOperationResult>, identity: String) {
    guard isCurrent else { discard(result); finish(isExpired ? .expired(identity: identity) : .interrupted(identity: identity)); return }
    switch result {
    case .failed(.cancelled), .failed(.crypto(.authenticationRequired)), .failed(.crypto(.authenticationFailed)):
      finish(.interrupted(identity: identity))
    case .opened(.expired): finish(.expired(identity: identity))
    case .opened(.reviewRequired): finish(.interrupted(identity: identity))
    case .opened(.accountMismatch), .opened(.failed), .failed: finish(.failed(code: "E_EIP1559_REPLACEMENT_FAILED"))
    case .opened(.signed(var raw, _, _)):
      let rendered = replacementHex(raw); raw.resetBytes(in: 0..<raw.count); raw.removeAll(keepingCapacity: false)
      finish(.signed(identity: identity, rawTransaction: rendered))
    }
  }

  private func installObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isAuthenticationInFlight else { return }; self.interruptForSecurityFromModule()
      },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurityFromModule() },
      center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in if UIScreen.main.isCaptured { self?.interruptForSecurityFromModule() } },
      center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurityFromModule() },
    ]
  }

  private func finish(
    _ result: IOSEip1559ReplacementTerminal,
    cancelOnlyCurrentOpening: Bool = false
  ) {
    let deliver = withLock { () -> Bool in
      guard !settled else { return false }; settled = true; securityActive = false; return true
    }
    guard deliver else { return }
    if cancelOnlyCurrentOpening { coordinator.cancelCurrentOpening() } else { coordinator.lock() }
    clearBuffers()
    let complete = { [self] in observers.forEach(NotificationCenter.default.removeObserver); observers.removeAll(); screen?.clearRequestUI(); terminal(result) }
    if Thread.isMainThread, let navigation { navigation.dismiss(animated: !UIAccessibility.isReduceMotionEnabled, completion: complete) }
    else { DispatchQueue.main.async { [weak self] in guard let self else { return }; if let navigation = self.navigation { navigation.dismiss(animated: !UIAccessibility.isReduceMotionEnabled, completion: complete) } else { complete() } } }
  }

  private var isExpired: Bool { IOSEip1559ReplacementRequestParser.currentTimeMs >= request.evidenceExpiresAtMs }
  private var isCurrent: Bool {
    !isExpired && admissionIsCurrent(request) && withLock { !settled }
  }
  private var isAuthenticationInFlight: Bool { withLock { authenticationInFlight } }
  private func boundaryIsCurrent(_ candidate: IOSEip1559ReplacementRequest) -> Bool {
    withLock {
      securityActive && !settled && !authenticationInFlight &&
        (!authenticationBegan || postAuthenticationBoundaryCurrent)
    } && !isExpired && admissionIsCurrent(candidate)
  }
  private func beginAuthenticationBoundary() {
    withLock {
      authenticationBegan = true; authenticationInFlight = true; postAuthenticationBoundaryCurrent = false
    }
  }
  private func completeAuthenticationBoundary() {
    let establish = {
      let current = UIApplication.shared.applicationState == .active && !UIScreen.main.isCaptured
      self.withLock {
        self.authenticationInFlight = false
        self.postAuthenticationBoundaryCurrent = current && self.securityActive && !self.settled
      }
      if !current { self.finish(.interrupted(identity: self.request.operationId)) }
    }
    if Thread.isMainThread { establish() } else { DispatchQueue.main.sync(execute: establish) }
  }
  private func setAuthenticationInFlight(_ value: Bool) { withLock { authenticationInFlight = value } }
  private func clearBuffers() { request.clearBuffers(); analysis.clearBuffers() }
  private func discard(_ result: IOSVaultOpenResult<IOSVaultEip1559ReplacementOperationResult>) {
    if case .opened(.signed(var raw, var hash, var signer)) = result {
      raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
    }
  }
  private func withLock<T>(_ body: () -> T) -> T { monitor.lock(); defer { monitor.unlock() }; return body() }
  deinit { observers.forEach(NotificationCenter.default.removeObserver); clearBuffers() }
}

private final class IOSEip1559ReplacementViewController: UIViewController {
  private weak var flow: IOSEip1559ReplacementFlowController?
  private let scroll = UIScrollView(); private let stack = UIStackView()
  private let acknowledgement = UISwitch(); private var expiryTimer: Timer?
  private var expiresAtMs: Int64?

  init(flow: IOSEip1559ReplacementFlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }
  var acknowledgementSatisfied: Bool { acknowledgement.isOn }

  override func viewDidLoad() {
    super.viewDidLoad(); view.backgroundColor = .systemBackground
    scroll.translatesAutoresizingMaskIntoConstraints = false; stack.axis = .vertical; stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false; scroll.addSubview(stack); view.addSubview(scroll)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 20), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -20),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -28),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -40),
    ])
  }

  func render(request: IOSEip1559ReplacementRequest?, analysis: IOSEip1559ReplacementAnalysis?) {
    guard let request, let analysis else { return }
    expiresAtMs = request.evidenceExpiresAtMs
    title = request.kind.title
    heading(IOSReplacementReviewCopy.attemptOnly)
    field("Parent transaction (Rust-verified)", "Hash \(replacementHex(analysis.parentHash))\nNonce \(analysis.nonce.decimal)\nTo \(replacementHex(analysis.parent.destination))\nValue \(analysis.parent.value.decimal)\nGas \(analysis.parent.gasLimit.decimal)\nPriority fee \(analysis.parent.priority.decimal)\nMax fee \(analysis.parent.maximumFee.decimal)")
    field("Parent calldata — full exact bytes", replacementHex(analysis.parentCalldata), mono: true)
    field("Replacement transaction (Rust-verified)", "To \(replacementHex(analysis.replacement.destination))\nValue \(analysis.replacement.value.decimal)\nGas \(analysis.replacement.gasLimit.decimal)\nPriority fee \(analysis.replacement.priority.decimal)\nMax fee \(analysis.replacement.maximumFee.decimal)\nSame-nonce candidates \(analysis.candidateCount)")
    field("Replacement calldata — full exact bytes", replacementHex(analysis.replacementCalldata), mono: true)
    field("Exact attempt semantics", IOSReplacementReviewCopy.consequence(for: request.kind))
    field("Native commitments", "Parent digest \(replacementHex(analysis.parentDigest))\nReplacement digest \(replacementHex(analysis.replacementDigest))\nReview commitment \(replacementHex(analysis.reviewCommitment))\nCandidate commitment \(replacementHex(analysis.candidatesCommitment))", mono: true)
    let acknowledgeRow = UIStackView(); acknowledgeRow.axis = .horizontal; acknowledgeRow.spacing = 12
    let label = UILabel(); label.numberOfLines = 0; label.text = IOSReplacementReviewCopy.acknowledgement
    acknowledgement.accessibilityLabel = "Acknowledge replacement review"; acknowledgeRow.addArrangedSubview(label); acknowledgeRow.addArrangedSubview(acknowledgement)
    stack.addArrangedSubview(acknowledgeRow)
    let approve = UIButton(type: .system); approve.configuration = .filled(); approve.configuration?.title = "Authenticate and sign"; approve.addTarget(self, action: #selector(approveTapped), for: .touchUpInside)
    let reject = UIButton(type: .system); reject.configuration = .plain(); reject.configuration?.title = "Cancel"; reject.addTarget(self, action: #selector(rejectTapped), for: .touchUpInside)
    stack.addArrangedSubview(approve); stack.addArrangedSubview(reject)
    expiryTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      guard let self, let expiresAtMs = self.expiresAtMs else { return }
      if IOSEip1559ReplacementRequestParser.currentTimeMs >= expiresAtMs { self.flow?.expire() }
    }
  }

  func announceAcknowledgement() { UIAccessibility.post(notification: .announcement, argument: "Review acknowledgement is required before signing.") }
  func setWorking(_ working: Bool) { view.isUserInteractionEnabled = !working }
  func clearRequestUI() { expiryTimer?.invalidate(); expiryTimer = nil; expiresAtMs = nil; acknowledgement.setOn(false, animated: false) }
  @objc private func approveTapped() { flow?.approve() }
  @objc private func rejectTapped() { flow?.reject() }
  private func heading(_ value: String) { let label = UILabel(); label.numberOfLines = 0; label.font = .preferredFont(forTextStyle: .headline); label.text = value; stack.addArrangedSubview(label) }
  private func field(_ title: String, _ value: String, mono: Bool = false) { let label = UILabel(); label.numberOfLines = 0; label.text = "\(title)\n\(value)"; if mono { label.font = .monospacedSystemFont(ofSize: 12, weight: .regular) }; stack.addArrangedSubview(label) }
  deinit { expiryTimer?.invalidate() }
}

private struct IOSReplacementRlp {
  let list: Bool; let payloadStart: Int; let length: Int; let next: Int
}

/// Extract field eight after Rust admitted the type-2 envelope. This parser is
/// display-only; the core remains the canonical RLP and Keccak authority.
private func replacementType2Calldata(_ bytes: Data, fields: Int) -> Data? {
  guard bytes.first == 2, let outer = replacementRlp(bytes, offset: 1), outer.list, outer.next == bytes.count else { return nil }
  var offset = outer.payloadStart
  for index in 0..<fields {
    guard let item = replacementRlp(bytes, offset: offset) else { return nil }
    if index == 7 { return item.list ? nil : bytes.subdata(in: item.payloadStart..<(item.payloadStart + item.length)) }
    offset = item.next
  }
  return nil
}

private func replacementRlp(_ bytes: Data, offset: Int) -> IOSReplacementRlp? {
  guard offset >= 0, offset < bytes.count else { return nil }
  let first = Int(bytes[offset])
  if first < 0x80 { return IOSReplacementRlp(list: false, payloadStart: offset, length: 1, next: offset + 1) }
  let list = first >= 0xc0; let shortBase = list ? 0xc0 : 0x80; let longBase = list ? 0xf7 : 0xb7
  if first <= longBase {
    let length = first - shortBase; let start = offset + 1
    guard start + length <= bytes.count else { return nil }
    return IOSReplacementRlp(list: list, payloadStart: start, length: length, next: start + length)
  }
  let lengthBytes = first - longBase
  guard (1...4).contains(lengthBytes), offset + 1 + lengthBytes <= bytes.count else { return nil }
  var length = 0
  for index in 0..<lengthBytes { length = (length << 8) | Int(bytes[offset + 1 + index]) }
  let start = offset + 1 + lengthBytes
  guard length >= 56, start + length <= bytes.count else { return nil }
  return IOSReplacementRlp(list: list, payloadStart: start, length: length, next: start + length)
}

private func replacementWord(_ value: IOSUInt256) -> Data {
  var result = Data(repeating: 0, count: 32)
  for (index, limb) in value.limbs.enumerated() {
    var big = limb.bigEndian
    withUnsafeBytes(of: &big) { result.replaceSubrange((3 - index) * 8..<(4 - index) * 8, with: $0) }
  }
  return result
}

private func replacementHex(_ data: Data) -> String {
  "0x" + data.map { String(format: "%02x", $0) }.joined()
}
