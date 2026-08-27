import Foundation
import UIKit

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
    return signature.withUnsafeBytes {
      finalize(unsigned: unsigned, admission: admission, reviewedCommitment: reviewedCommitment, signatureBytes: $0)
    }
  }

  static func finalize(
    unsigned: Data, admission: Data, reviewedCommitment: Data, signature: IOSNativeSecret
  ) -> (rawTransaction: Data, hash: Data, signer: Data)? {
    signature.withUnsafeBytes {
      finalize(unsigned: unsigned, admission: admission, reviewedCommitment: reviewedCommitment, signatureBytes: $0)
    }
  }

  private static func finalize(
    unsigned: Data, admission: Data, reviewedCommitment: Data, signatureBytes: UnsafeRawBufferPointer
  ) -> (rawTransaction: Data, hash: Data, signer: Data)? {
    guard admission.count == admissionLength, reviewedCommitment.count == 32, signatureBytes.count == 65 else { return nil }
    var raw = Data(repeating: 0, count: Int(WREN_MAX_NATIVE_TRANSFER_SIGNED_LENGTH))
    var hash = Data(repeating: 0, count: 32); var signer = Data(repeating: 0, count: 20); var written = 0
    let status = unsigned.withUnsafeBytes { unsignedBytes in admission.withUnsafeBytes { admissionBytes in
      reviewedCommitment.withUnsafeBytes { commitmentBytes in
        raw.withUnsafeMutableBytes { rawBytes in hash.withUnsafeMutableBytes { hashBytes in signer.withUnsafeMutableBytes { signerBytes in
          wren_erc20_transfer_finalize(
            unsignedBytes.bindMemory(to: UInt8.self).baseAddress, unsigned.count,
            admissionBytes.bindMemory(to: UInt8.self).baseAddress, admission.count,
            commitmentBytes.bindMemory(to: UInt8.self).baseAddress, reviewedCommitment.count,
            signatureBytes.bindMemory(to: UInt8.self).baseAddress, signatureBytes.count,
            rawBytes.bindMemory(to: UInt8.self).baseAddress, raw.count, &written,
            hashBytes.bindMemory(to: UInt8.self).baseAddress, hash.count,
            signerBytes.bindMemory(to: UInt8.self).baseAddress, signer.count
          )
        } } }
      }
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
struct IOSErc20TransferReviewRequest: Sendable {
  let operationId: String
  var signerRecord: IOSNativeTransferSigner
  let chain: IOSNativeTransferChain
  var unsigned: Data
  var admission: Data
  var signer: Data
  let chainId: IOSUInt256
  let tokenContract: Data
  let recipient: Data
  let amount: IOSUInt256
  let tokenDecimals: Int
  let transactionNonce: IOSUInt256 = .zero
  let transactionGasLimit: IOSUInt256 = .zero
  let transactionMaxFeePerGas: IOSUInt256 = .zero
  let transactionMaxPriorityFeePerGas: IOSUInt256 = .zero
  let transactionData: String = "0x"
  let preflightReviewFingerprint: Data
  let configFingerprint: String
  let maximumNativeFee: IOSUInt256
  let additionalFee: IOSContractCallAdditionalFee? = nil
  let tokenBalanceAfter: IOSUInt256
  let nativeBalanceAfter: IOSUInt256
  let expiresAtMs: Int64
  let provenance: IOSErc20TokenProvenance
  let warnings: Set<IOSErc20TransferWarning>
  var feeEdit: IOSEip1559FeeEditProof? = nil

  mutating func clear() {
    unsigned.resetBytes(in: 0..<unsigned.count); admission.resetBytes(in: 0..<admission.count)
    signer.resetBytes(in: 0..<signer.count); signerRecord.addressBytes.resetBytes(in: 0..<signerRecord.addressBytes.count)
    unsigned.removeAll(); admission.removeAll(); signer.removeAll(); signerRecord.addressBytes.removeAll()
    feeEdit?.clear()
  }
}

enum IOSErc20TransferRequestParser {
  private static let rootKeys: Set<String> = ["kind", "phase", "profile", "confirmable", "operationId", "signer", "chain", "token", "transfer", "transaction", "reviewEvidence", "configFingerprint", "preflightReviewFingerprint", "evidenceExpiresAtMs", "createdAtMs"]
  private static let signerKeys: Set<String> = ["id", "type", "address", "vaultId", "derivationPath"]
  private static let chainKeys: Set<String> = ["id", "name", "testnet", "currency"]
  private static let currencyKeys: Set<String> = ["symbol", "decimals"]
  private static let tokenKeys: Set<String> = ["contractAddress", "decimals", "provenanceFingerprint"]
  private static let transferKeys: Set<String> = ["recipient", "amount"]
  private static let transactionKeys: Set<String> = ["chainId", "nonce", "to", "value", "data", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "unsignedSerialized"]
  private static let evidenceKeys: Set<String> = ["maximumNativeFee", "tokenBalanceAfter", "nativeBalanceAfter", "provenance", "warnings"]
  private static let maxSafeInteger: Int64 = 9_007_199_254_740_991

  static var currentTimeMs: Int64 { Int64(Date().timeIntervalSince1970 * 1_000) }

  static func parse(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSErc20TransferReviewRequest? {
    guard Set(value.keys) == rootKeys, value["kind"] as? String == "erc20Transfer",
      value["phase"] as? String == "erc20-transfer-signing-request",
      value["profile"] as? String == "erc20-transfer-type2-v1",
      (value["confirmable"] as? Bool) == false,
      let operationId = value["operationId"] as? String, matches(operationId, "^txop:[0-9a-f]{32}$"),
      let signerValue = record(value["signer"], signerKeys), let signer = parseSigner(signerValue),
      let chainValue = record(value["chain"], chainKeys), let chain = parseChain(chainValue),
      let token = record(value["token"], tokenKeys),
      let tokenAddress = token["contractAddress"] as? String, IOSNativeTransferRequestParser.canonicalAddress(tokenAddress),
      let tokenBytes = decodeHex(tokenAddress),
      let decimals = safeInteger(token["decimals"]), (0...255).contains(decimals),
      let provenanceFingerprintText = token["provenanceFingerprint"] as? String, isHash(provenanceFingerprintText),
      let provenanceFingerprint = decodeHex(provenanceFingerprintText),
      let transfer = record(value["transfer"], transferKeys),
      let recipientAddress = transfer["recipient"] as? String, IOSNativeTransferRequestParser.canonicalAddress(recipientAddress),
      let recipient = decodeHex(recipientAddress),
      let amount = decimal(transfer["amount"], 78),
      let transaction = record(value["transaction"], transactionKeys),
      transaction["to"] as? String == tokenAddress, transaction["value"] as? String == "0",
      transaction["chainId"] as? String == String(chain.id.dropFirst("eip155:".count)),
      let nonce = decimal(transaction["nonce"], 16), nonce.exactUInt64 != nil,
      let gas = decimal(transaction["gasLimit"], 8), gas > .zero,
      let maximum = decimal(transaction["maxFeePerGas"], 78),
      let priority = decimal(transaction["maxPriorityFeePerGas"], 78), priority <= maximum,
      let calldata = transaction["data"] as? String,
      exactTransferCalldata(calldata, recipient: recipientAddress, amount: amount),
      let unsignedHex = transaction["unsignedSerialized"] as? String,
      unsignedHex.utf8.count >= 4, unsignedHex.utf8.count <= 2_050,
      unsignedHex.utf8.count % 2 == 0, matches(unsignedHex, "^0x02[0-9a-f]+$"),
      let unsigned = decodeHex(unsignedHex),
      let evidence = value["reviewEvidence"] as? [String: Any],
      Set(evidence.keys) == evidenceKeys
        .union(evidence.keys.contains("feeEdit") ? ["feeEdit"] : [])
        .union(evidence.keys.contains("additionalFee") ? ["additionalFee"] : []),
      let maximumNativeFee = decimal(evidence["maximumNativeFee"], 78),
      let tokenAfter = decimal(evidence["tokenBalanceAfter"], 78),
      let nativeAfter = decimal(evidence["nativeBalanceAfter"], 78),
      let gas64 = gas.exactUInt64, let executionFee = maximum.multiplied(by: gas64),
      let provenanceText = evidence["provenance"] as? String,
      let provenance = parseProvenance(provenanceText),
      let warningStrings = evidence["warnings"] as? [String], warningStrings.count <= 3,
      Set(warningStrings).count == warningStrings.count,
      let warnings = parseWarnings(warningStrings, chain: chain, provenance: provenance),
      let configText = value["configFingerprint"] as? String, isHash(configText), let config = decodeHex(configText),
      let reviewText = value["preflightReviewFingerprint"] as? String, isHash(reviewText), let review = decodeHex(reviewText),
      let createdAt = safeInteger(value["createdAtMs"]), let expiresAt = safeInteger(value["evidenceExpiresAtMs"]),
      nowMs >= 0, createdAt >= 0, createdAt <= nowMs, expiresAt > createdAt, expiresAt - createdAt <= 60_000,
      let chainId = IOSUInt256(decimal: String(chain.id.dropFirst("eip155:".count)), maximumDigits: 20)
    else { return nil }
    let additionalFee: IOSContractCallAdditionalFee?
    if let candidate = evidence["additionalFee"] {
      guard chain.id == "eip155:8453",
        let additional = record(candidate, ["kind", "l1Fee", "oracle", "unsignedTransaction"]),
        additional["kind"] as? String == "op-stack-l1-fee",
        let l1Fee = decimal(additional["l1Fee"], 78),
        additional["oracle"] as? String == "0x420000000000000000000000000000000000000F",
        additional["unsignedTransaction"] as? String == unsignedHex,
        executionFee.adding(l1Fee) == maximumNativeFee
      else { return nil }
      additionalFee = .opStackL1Fee(
        l1Fee: l1Fee,
        oracle: "0x420000000000000000000000000000000000000F",
        unsignedTransaction: unsignedHex
      )
    } else {
      guard chain.id != "eip155:8453", executionFee == maximumNativeFee else { return nil }
      additionalFee = nil
    }
    let feeEdit: IOSEip1559FeeEditProof?
    if let candidate = evidence["feeEdit"] {
      guard let parsed = IOSEip1559FeeEditParser.parse(
        candidate,
        expected: IOSEip1559FeeEditExpectation(
          profile: "erc20-transfer-type2-v1", operationId: operationId,
          chainId: chain.id, configFingerprint: configText,
          signerId: signer.id, signerAddress: signer.address,
          nonce: nonce, to: tokenAddress, value: .zero, data: calldata,
          gasLimit: gas, maxFeePerGas: maximum, maxPriorityFeePerGas: priority,
          unsignedSerialized: unsignedHex, evidenceExpiresAtMs: expiresAt
        ),
        nowMs: nowMs
      ) else { return nil }
      feeEdit = parsed
    } else { feeEdit = nil }
    var admission = Data(); admission.append(signer.addressBytes); admission.append(word(chainId)); admission.append(config)
    admission.append(tokenBytes); admission.append(provenanceFingerprint); admission.append(UInt8(decimals)); admission.append(review)
    guard admission.count == IOSErc20TransferCoreBridge.admissionLength else { return nil }
    return IOSErc20TransferReviewRequest(
      operationId: operationId, signerRecord: signer, chain: chain, unsigned: unsigned,
      admission: admission, signer: signer.addressBytes, chainId: chainId,
      tokenContract: tokenBytes, recipient: recipient, amount: amount, tokenDecimals: Int(decimals),
      transactionNonce: nonce, transactionGasLimit: gas,
      transactionMaxFeePerGas: maximum, transactionMaxPriorityFeePerGas: priority,
      transactionData: calldata,
      preflightReviewFingerprint: review, configFingerprint: configText,
      maximumNativeFee: maximumNativeFee,
      additionalFee: additionalFee,
      tokenBalanceAfter: tokenAfter, nativeBalanceAfter: nativeAfter, expiresAtMs: expiresAt,
      provenance: provenance, warnings: warnings, feeEdit: feeEdit
    )
  }

  private static func parseSigner(_ value: [String: Any]) -> IOSNativeTransferSigner? {
    guard let vaultId = value["vaultId"] as? String, matches(vaultId, "^[0-9a-f]{32}$"),
      let type = value["type"] as? String, type == "seed" || type == "private-key",
      let address = value["address"] as? String, IOSNativeTransferRequestParser.canonicalAddress(address),
      let bytes = decodeHex(address), let id = value["id"] as? String,
      id == "local:\(vaultId):\(address.lowercased())"
    else { return nil }
    let path = value["derivationPath"] as? String
    if type == "seed" { guard let path, canonicalPath(path) else { return nil } }
    else if !(value["derivationPath"] is NSNull) { return nil }
    return IOSNativeTransferSigner(id: id, vaultId: vaultId, accountType: type, address: address, addressBytes: bytes, derivationPath: path)
  }

  private static func parseChain(_ value: [String: Any]) -> IOSNativeTransferChain? {
    guard let id = value["id"] as? String, let currency = record(value["currency"], currencyKeys),
      safeInteger(currency["decimals"]) == 18 else { return nil }
    if id == "eip155:1", value["name"] as? String == "Mainnet", value["testnet"] as? Bool == false,
      currency["symbol"] as? String == "ETH" {
      return IOSNativeTransferChain(id: id, name: "Mainnet", testnet: false, currencySymbol: "ETH", currencyDecimals: 18)
    }
    if id == "eip155:11155111", value["name"] as? String == "Sepolia", value["testnet"] as? Bool == true,
      currency["symbol"] as? String == "sepETH" {
      return IOSNativeTransferChain(id: id, name: "Sepolia", testnet: true, currencySymbol: "sepETH", currencyDecimals: 18)
    }
    if id == "eip155:8453", value["name"] as? String == "Base", value["testnet"] as? Bool == false,
      currency["symbol"] as? String == "ETH" {
      return IOSNativeTransferChain(id: id, name: "Base", testnet: false, currencySymbol: "ETH", currencyDecimals: 18)
    }
    return nil
  }

  private static func parseWarnings(_ values: [String], chain: IOSNativeTransferChain, provenance: IOSErc20TokenProvenance) -> Set<IOSErc20TransferWarning>? {
    let expected = (chain.testnet ? ["testnet"] : []) + ["unverified-recipient"] + (provenance == .custom ? ["custom-token"] : [])
    guard values == expected else { return nil }
    return Set(values.compactMap { $0 == "testnet" ? .testnet : $0 == "unverified-recipient" ? .unverifiedRecipient : $0 == "custom-token" ? .customToken : nil })
  }

  private static func parseProvenance(_ value: String) -> IOSErc20TokenProvenance? {
    value == "custom" ? .custom : value == "reviewed-catalog" ? .reviewedCatalog : nil
  }

  private static func record(_ value: Any?, _ keys: Set<String>) -> [String: Any]? {
    guard let value = value as? [String: Any], Set(value.keys) == keys else { return nil }
    return value
  }
  private static func safeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double.rounded() == double, abs(double) <= Double(maxSafeInteger) else { return nil }
    return Int64(double)
  }
  private static func decimal(_ value: Any?, _ digits: Int) -> IOSUInt256? {
    guard let text = value as? String else { return nil }
    return IOSUInt256(decimal: text, maximumDigits: digits)
  }
  private static func isHash(_ value: String) -> Bool { matches(value, "^0x[0-9a-f]{64}$") }
  private static func matches(_ value: String, _ pattern: String) -> Bool { value.range(of: pattern, options: .regularExpression) != nil }
  private static func canonicalPath(_ value: String) -> Bool {
    guard (3...128).contains(value.utf8.count), value.hasPrefix("m/") else { return false }
    return value.dropFirst(2).split(separator: "/").allSatisfy { matches(String($0), "^(0|[1-9][0-9]*)(')?$") }
  }
  private static func decodeHex(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count % 2 == 0 else { return nil }
    let hex = value.dropFirst(2); var output = Data(capacity: hex.count / 2); var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2); guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
      output.append(byte); index = next
    }
    return output
  }
  private static func word(_ value: IOSUInt256) -> Data {
    var bytes = Data(repeating: 0, count: 32)
    for limbIndex in 0..<4 { var limb = value.limbs[limbIndex]; for byteIndex in 0..<8 { bytes[31 - limbIndex * 8 - byteIndex] = UInt8(limb & 0xff); limb >>= 8 } }
    return bytes
  }
  private static func exactTransferCalldata(_ value: String, recipient: String, amount: IOSUInt256) -> Bool {
    guard value.utf8.count == 138, value.hasPrefix("0xa9059cbb") else { return false }
    let amountWord = word(amount).map { String(format: "%02x", $0) }.joined()
    return String(value.dropFirst(10).prefix(24)) == String(repeating: "0", count: 24) &&
      String(value.dropFirst(34).prefix(40)) == recipient.dropFirst(2).lowercased() && String(value.suffix(64)) == amountWord
  }
}

enum IOSErc20TransferWarning: Hashable, Sendable { case testnet, staleEvidence, unverifiedRecipient, customToken }
enum IOSErc20TokenProvenance: Hashable, Sendable { case custom, reviewedCatalog }

struct IOSErc20TransferReviewFacts: Equatable, Sendable {
  let tokenContract: Data; let recipient: Data; let amount: IOSUInt256; let tokenDecimals: Int
  let maximumNativeFee: IOSUInt256; let tokenBalanceAfter: IOSUInt256; let nativeBalanceAfter: IOSUInt256
  let expiresAtMs: Int64; let provenance: IOSErc20TokenProvenance; let warnings: Set<IOSErc20TransferWarning>; var digest: Data; var commitment: Data
  mutating func clear() { digest.resetBytes(in: 0..<digest.count); commitment.resetBytes(in: 0..<commitment.count); digest.removeAll(); commitment.removeAll() }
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
    guard let decoded = decode(bytes, requestValue: request),
      validatesFeeEditSource(edited: decoded)
    else { _ = settle(.invalid); return nil }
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

  private func validatesFeeEditSource(edited: IOSErc20TransferReviewFacts) -> Bool {
    guard let proof = request.feeEdit,
      let sourcePreflight = decodeHex(proof.sourcePreflightFingerprint), sourcePreflight.count == 32,
      let originalGas = proof.original.gasLimit.exactUInt64,
      let originalMaximumNativeFee = proof.original.maxFeePerGas.multiplied(by: originalGas)
    else { return request.feeEdit == nil }
    var sourceAdmission = request.admission
    sourceAdmission.replaceSubrange(137..<169, with: sourcePreflight)
    var source = IOSErc20TransferReviewRequest(
      operationId: proof.sourceOperationId, signerRecord: request.signerRecord,
      chain: request.chain, unsigned: proof.original.unsignedBytes,
      admission: sourceAdmission, signer: request.signer, chainId: request.chainId,
      tokenContract: request.tokenContract, recipient: request.recipient, amount: request.amount,
      tokenDecimals: request.tokenDecimals, transactionNonce: proof.original.nonce,
      transactionGasLimit: proof.original.gasLimit,
      transactionMaxFeePerGas: proof.original.maxFeePerGas,
      transactionMaxPriorityFeePerGas: proof.original.maxPriorityFeePerGas,
      transactionData: proof.original.data, preflightReviewFingerprint: sourcePreflight,
      configFingerprint: request.configFingerprint, maximumNativeFee: originalMaximumNativeFee,
      additionalFee: nil,
      tokenBalanceAfter: request.tokenBalanceAfter, nativeBalanceAfter: request.nativeBalanceAfter,
      expiresAtMs: proof.expiresAtMs, provenance: request.provenance,
      warnings: request.warnings, feeEdit: nil
    )
    defer { source.clear() }
    guard var bytes = IOSErc20TransferCoreBridge.analyze(unsigned: source.unsigned, admission: source.admission) else { return false }
    defer { bytes.resetBytes(in: 0..<bytes.count); bytes.removeAll(keepingCapacity: false) }
    guard var original = decode(bytes, requestValue: source) else { return false }
    defer { original.clear() }
    return original.tokenContract == edited.tokenContract && original.recipient == edited.recipient &&
      original.amount == edited.amount && original.tokenDecimals == edited.tokenDecimals
  }

  private func decode(_ bytes: Data, requestValue: IOSErc20TransferReviewRequest) -> IOSErc20TransferReviewFacts? {
    guard bytes.count == IOSErc20TransferCoreBridge.analysisLength, bytes[296] == 1,
      bytes[297..<344].allSatisfy({ $0 == 0 })
    else { return nil }
    let chain = IOSUInt256(bigEndian: bytes.subdata(in: 0..<32)); let priority = IOSUInt256(bigEndian: bytes.subdata(in: 64..<96))
    let maximum = IOSUInt256(bigEndian: bytes.subdata(in: 96..<128)); let gas = IOSUInt256(bigEndian: bytes.subdata(in: 128..<160))
    let token = bytes.subdata(in: 160..<180); let recipient = bytes.subdata(in: 180..<200); let amount = IOSUInt256(bigEndian: bytes.subdata(in: 200..<232))
    guard requestValue.signer.count == 20, requestValue.admission[0..<20].elementsEqual(requestValue.signer),
      IOSUInt256(bigEndian: requestValue.admission.subdata(in: 20..<52)) == requestValue.chainId,
      requestValue.admission[84..<104].elementsEqual(requestValue.tokenContract),
      chain == requestValue.chainId, priority == requestValue.transactionMaxPriorityFeePerGas,
      maximum == requestValue.transactionMaxFeePerGas, gas == requestValue.transactionGasLimit,
      gas > .zero, token == requestValue.tokenContract,
      recipient == requestValue.recipient, amount == requestValue.amount,
      (0...255).contains(requestValue.tokenDecimals),
      requestValue.admission[136] == UInt8(requestValue.tokenDecimals), requestValue.preflightReviewFingerprint.count == 32,
      requestValue.admission[137..<169].elementsEqual(requestValue.preflightReviewFingerprint),
      let fee = maximum.exactUInt64.flatMap({ gas.multiplied(by: $0) }),
      let networkFee = fee?.adding(requestValue.additionalFee?.l1Fee ?? .zero),
      networkFee == requestValue.maximumNativeFee,
      requestValue.tokenBalanceAfter >= .zero, requestValue.nativeBalanceAfter >= .zero
    else { return nil }
    return IOSErc20TransferReviewFacts(tokenContract: token, recipient: recipient, amount: amount, tokenDecimals: requestValue.tokenDecimals,
      maximumNativeFee: requestValue.maximumNativeFee, tokenBalanceAfter: requestValue.tokenBalanceAfter, nativeBalanceAfter: requestValue.nativeBalanceAfter,
      expiresAtMs: requestValue.expiresAtMs, provenance: requestValue.provenance, warnings: requestValue.warnings,
      digest: bytes.subdata(in: 232..<264), commitment: bytes.subdata(in: 264..<296))
  }

  private func decodeHex(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count % 2 == 0 else { return nil }
    let digits = Array(value.dropFirst(2).utf8); var output = Data(capacity: digits.count / 2)
    for index in stride(from: 0, to: digits.count, by: 2) {
      func nibble(_ byte: UInt8) -> UInt8? {
        if (48...57).contains(byte) { return byte - 48 }
        if (97...102).contains(byte) { return byte - 87 }
        return nil
      }
      guard let high = nibble(digits[index]), let low = nibble(digits[index + 1]) else { return nil }
      output.append((high << 4) | low)
    }
    return output
  }

  func decodeAnalysisForTest(_ bytes: Data) -> IOSErc20TransferReviewFacts? { decode(bytes, requestValue: request) }
  func injectReviewedFactsForTest(_ value: IOSErc20TransferReviewFacts) { facts = value }
}

enum IOSErc20TransferFlowTerminal {
  case signed(identity: String, rawTransaction: String)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

private enum IOSErc20TransferWorkerOutcome: Sendable {
  case signed(Data)
  case expired
  case interrupted
  case busy
  case storage
  case failed
}

final class IOSErc20TransferFlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private var request: IOSErc20TransferReviewRequest
  private var facts: IOSErc20TransferReviewFacts
  private let pendingBackup: Bool
  private let admissionValidation: (IOSErc20TransferReviewRequest) -> Bool
  private let terminal: (IOSErc20TransferFlowTerminal) -> Void
  private let monitor = NSLock()
  private let queue = DispatchQueue(label: "io.github.jorphex.wren.erc20-transfer", qos: .userInitiated)
  private var delivered = false
  private var authenticating = false
  private var boundaryActive = false
  private var observers = [NSObjectProtocol]()
  private var navigation: UINavigationController?
  private var screen: IOSErc20TransferViewController?

  init(
    coordinator: IOSVaultCoordinator,
    request: IOSErc20TransferReviewRequest,
    facts: IOSErc20TransferReviewFacts,
    pendingBackup: Bool,
    admissionValidation: @escaping (IOSErc20TransferReviewRequest) -> Bool,
    terminal: @escaping (IOSErc20TransferFlowTerminal) -> Void
  ) {
    self.coordinator = coordinator; self.request = request; self.facts = facts
    self.pendingBackup = pendingBackup
    self.admissionValidation = admissionValidation; self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard IOSErc20TransferRequestParser.currentTimeMs < request.expiresAtMs,
      admissionValidation(request), UIApplication.shared.applicationState == .active,
      !UIScreen.main.isCaptured
    else { finish(.interrupted(identity: request.operationId)); return }
    locked { boundaryActive = true }
    let screen = IOSErc20TransferViewController(flow: self); self.screen = screen
    let navigation = UINavigationController(rootViewController: screen)
    navigation.setNavigationBarHidden(true, animated: false)
    navigation.modalPresentationStyle = .fullScreen; navigation.isModalInPresentation = true
    self.navigation = navigation; installObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self, UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else {
        self?.interruptForSecurity(); return
      }
      screen.render(request: self.request, facts: self.facts, pendingBackup: self.pendingBackup)
    }
  }

  func rejectByUser() { finish(.rejected(identity: request.operationId)) }

  func approve() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard operationBoundaryIsCurrent(request) else { interruptForSecurity(); return }
    screen?.setWorking(true)
    let operationRequest = request; let reviewedFacts = facts
    queue.async { [self] in
      let result = coordinator.erc20TransferSign(
        vaultId: operationRequest.signerRecord.vaultId,
        authenticationReason: "Authenticate to sign this token transfer",
        path: Data((operationRequest.signerRecord.derivationPath ?? "").utf8),
        request: operationRequest, reviewedFacts: reviewedFacts,
        preOpenValidation: { [weak self] in self?.operationBoundaryIsCurrent(operationRequest) == true },
        willAuthenticate: { [weak self] in self?.setAuthenticating(true) },
        didAuthenticate: { [weak self] in self?.setAuthenticating(false) },
        finalValidation: { [weak self] in self?.operationBoundaryIsCurrent(operationRequest) == true }
      )
      setAuthenticating(false)
      DispatchQueue.main.async { [self] in handle(workerOutcome(result), request: operationRequest) }
    }
  }

  func interruptForSecurityFromModule() {
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [self] in interruptForSecurity() } }
  }

  @discardableResult
  func cancelForApplication(operationId: String) -> Bool {
    let shouldCancel = locked { !delivered && request.operationId == operationId }
    guard shouldCancel else { return false }
    let cancel = { [self] in
      finish(.interrupted(identity: request.operationId), lockCoordinator: false)
    }
    if Thread.isMainThread { cancel() } else { DispatchQueue.main.async(execute: cancel) }
    return true
  }

  private func handle(_ outcome: IOSErc20TransferWorkerOutcome, request: IOSErc20TransferReviewRequest) {
    guard !isDelivered, operationBoundaryIsCurrent(request) else { discard(outcome); interruptForSecurity(); return }
    switch outcome {
    case .signed(var raw):
      let hex = "0x" + raw.map { String(format: "%02x", $0) }.joined()
      raw.resetBytes(in: 0..<raw.count); raw.removeAll()
      finish(.signed(identity: request.operationId, rawTransaction: hex))
    case .expired: finish(.expired(identity: request.operationId))
    case .interrupted: finish(.interrupted(identity: request.operationId))
    case .busy: finish(.failed(code: "E_ERC20_TRANSFER_BUSY"))
    case .storage: finish(.failed(code: "E_ERC20_TRANSFER_STORAGE"))
    case .failed: finish(.failed(code: "E_ERC20_TRANSFER_FAILED"))
    }
  }

  private func workerOutcome(_ result: IOSVaultOpenResult<IOSVaultErc20TransferOperationResult>) -> IOSErc20TransferWorkerOutcome {
    switch result {
    case .failed(.cancelled), .failed(.crypto(.authenticationRequired)), .failed(.crypto(.authenticationFailed)): return .interrupted
    case .failed(.busy): return .busy
    case .failed(.storage): return .storage
    case .failed: return .failed
    case .opened(.expired): return .expired
    case .opened(.reviewRequired): return .interrupted
    case .opened(.accountMismatch), .opened(.failed): return .failed
    case .opened(.signed(var raw, var hash, var signer)):
      hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
      return .signed(raw)
    }
  }

  private func operationBoundaryIsCurrent(_ candidate: IOSErc20TransferReviewRequest) -> Bool {
    locked { boundaryActive && !delivered } &&
      IOSErc20TransferRequestParser.currentTimeMs < candidate.expiresAtMs && admissionValidation(candidate)
  }

  private func installObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isAuthenticating else { return }; self.interruptForSecurity()
      },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
      center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in if UIScreen.main.isCaptured { self?.interruptForSecurity() } },
      center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
    ]
  }

  private func interruptForSecurity() {
    dispatchPrecondition(condition: .onQueue(.main)); coordinator.lock()
    finish(.interrupted(identity: request.operationId))
  }

  private func finish(_ result: IOSErc20TransferFlowTerminal, lockCoordinator: Bool = true) {
    dispatchPrecondition(condition: .onQueue(.main))
    let shouldDeliver = locked { guard !delivered else { return false }; delivered = true; boundaryActive = false; return true }
    guard shouldDeliver else { return }
    if lockCoordinator { coordinator.lock() }
    request.clear(); facts.clear()
    observers.forEach(NotificationCenter.default.removeObserver); observers.removeAll()
    screen?.clearRequestUI()
    if let navigation { navigation.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { self.terminal(result) } }
    else { terminal(result) }
  }

  private var isAuthenticating: Bool { locked { authenticating } }
  private var isDelivered: Bool { locked { delivered } }
  private func setAuthenticating(_ value: Bool) { locked { authenticating = value } }
  private func locked<T>(_ operation: () -> T) -> T { monitor.lock(); defer { monitor.unlock() }; return operation() }
  private func discard(_ outcome: IOSErc20TransferWorkerOutcome) {
    if case .signed(var raw) = outcome { raw.resetBytes(in: 0..<raw.count); raw.removeAll() }
  }
}

private final class IOSErc20TransferViewController: UIViewController {
  private unowned let flow: IOSErc20TransferFlowController
  private let stack = UIStackView()
  private let approve = UIButton(type: .system)
  private let reject = UIButton(type: .system)
  private var detailsButton: UIButton?
  private var detailsLabel: UILabel?

  init(flow: IOSErc20TransferFlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad(); view.backgroundColor = UIColor(red: 7.0 / 255.0, green: 9.0 / 255.0, blue: 7.0 / 255.0, alpha: 1)
    let scroll = UIScrollView(); stack.axis = .vertical; stack.spacing = 12
    let actions = UIStackView(); actions.axis = .vertical; actions.spacing = 10
    scroll.translatesAutoresizingMaskIntoConstraints = false; stack.translatesAutoresizingMaskIntoConstraints = false; actions.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(scroll); scroll.addSubview(stack); view.addSubview(actions)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.bottomAnchor.constraint(equalTo: actions.topAnchor, constant: -12),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
      actions.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20), actions.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
      actions.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16),
    ])
    styleButton(approve, title: "Sign and send", primary: true); approve.addTarget(self, action: #selector(approveTapped), for: .touchUpInside)
    styleButton(reject, title: "Cancel", primary: false); reject.addTarget(self, action: #selector(rejectTapped), for: .touchUpInside)
    actions.addArrangedSubview(reject); actions.addArrangedSubview(approve)
  }

  func render(request: IOSErc20TransferReviewRequest, facts: IOSErc20TransferReviewFacts, pendingBackup: Bool) {
    guard stack.arrangedSubviews.isEmpty else { return }
    let contractAddress = hex(request.tokenContract)
    let reviewedSymbol = facts.provenance == .reviewedCatalog
      ? IOSReviewedTokenPresentationCatalog.symbol(chainId: request.chain.id, contractAddress: contractAddress, decimals: facts.tokenDecimals)
      : nil
    let tokenUnit = reviewedSymbol ?? "token units"
    let heading = UILabel(); heading.font = .preferredFont(forTextStyle: .title1); heading.textColor = .white; heading.text = "Review token transfer"; stack.addArrangedSubview(heading)
    add("Token amount", IOSNativeTransferReviewPolicy.format(facts.amount, decimals: facts.tokenDecimals, symbol: tokenUnit))
    add("Network", request.chain.name)
    add("To", hex(request.recipient))
    add(request.feeEdit == nil ? "Network fee (max)" : "Network fee (max) · Custom", IOSNativeTransferReviewPolicy.format(facts.maximumNativeFee, decimals: 18, symbol: request.chain.currencySymbol))
    add("Token balance after", IOSNativeTransferReviewPolicy.format(facts.tokenBalanceAfter, decimals: facts.tokenDecimals, symbol: tokenUnit))
    add("From", request.signerRecord.address)
    add("Token contract", contractAddress)
    let details = UILabel(); details.numberOfLines = 0; details.textColor = .white
    details.font = .monospacedSystemFont(ofSize: 14, weight: .regular)
    var detailLines = ["Nonce \(request.transactionNonce.decimal)", "Gas limit \(request.transactionGasLimit.decimal)", "Maximum fee per gas \(request.transactionMaxFeePerGas.decimal) wei", "Priority fee per gas \(request.transactionMaxPriorityFeePerGas.decimal) wei", "Native balance after \(IOSNativeTransferReviewPolicy.format(facts.nativeBalanceAfter, decimals: 18, symbol: request.chain.currencySymbol))"]
    if facts.provenance == .custom { detailLines.append("Token metadata added by you and not verified") }
    if let additionalFee = request.additionalFee { detailLines.append("L1 data fee \(IOSNativeTransferReviewPolicy.format(additionalFee.l1Fee, decimals: 18, symbol: request.chain.currencySymbol))") }
    if let proof = request.feeEdit,
      let originalMaximumNetworkFee = proof.original.gasLimit.exactUInt64.flatMap({ proof.original.maxFeePerGas.multiplied(by: $0) })
    { detailLines.append("Fees edited \(IOSNativeTransferReviewPolicy.format(originalMaximumNetworkFee, decimals: 18, symbol: request.chain.currencySymbol)) → \(IOSNativeTransferReviewPolicy.format(facts.maximumNativeFee, decimals: 18, symbol: request.chain.currencySymbol))") }
    details.text = detailLines.joined(separator: "\n")
    details.isHidden = true; stack.addArrangedSubview(details); detailsLabel = details
    let detailAction = UIButton(type: .system); styleDisclosure(detailAction, title: "Show transaction details")
    detailAction.addTarget(self, action: #selector(showDetails), for: .touchUpInside)
    stack.addArrangedSubview(detailAction); detailsButton = detailAction
    if facts.amount == .zero { addNote("Zero-value token transfer: only the network fee is spent.") }
    for warning in facts.warnings.sorted(by: { String(describing: $0) < String(describing: $1) }) where warning != .unverifiedRecipient {
      addNote(warningText(warning))
    }
    if request.feeEdit != nil { addNote("Custom fees can delay confirmation. Network cost can reach the maximum shown.") }
    _ = pendingBackup
  }

  func setWorking(_ value: Bool) { approve.isEnabled = !value; reject.isEnabled = !value }
  func clearRequestUI() { stack.arrangedSubviews.forEach { $0.removeFromSuperview() }; detailsButton = nil; detailsLabel = nil }
  @objc private func showDetails() { detailsLabel?.isHidden = false; detailsButton?.isHidden = true; UIAccessibility.post(notification: .layoutChanged, argument: detailsLabel) }
  @objc private func approveTapped() { UIImpactFeedbackGenerator(style: .medium).impactOccurred(); flow.approve() }
  @objc private func rejectTapped() { flow.rejectByUser() }
  private func add(_ label: String, _ value: String) {
    let title = UILabel(); title.font = .preferredFont(forTextStyle: .caption1); title.textColor = UIColor(white: 0.66, alpha: 1); title.text = label
    let body = UILabel(); body.font = .preferredFont(forTextStyle: .body); body.textColor = .white; body.numberOfLines = 0; body.text = value
    stack.addArrangedSubview(title); stack.addArrangedSubview(body)
  }
  private func addNote(_ text: String) { let label = UILabel(); label.font = .preferredFont(forTextStyle: .callout); label.textColor = UIColor(red: 221.0 / 255.0, green: 180.0 / 255.0, blue: 103.0 / 255.0, alpha: 1); label.numberOfLines = 0; label.text = text; stack.addArrangedSubview(label) }
  private func styleDisclosure(_ button: UIButton, title: String) { var configuration = UIButton.Configuration.plain(); configuration.title = "\(title)  ›"; configuration.baseForegroundColor = UIColor(red: 166.0 / 255.0, green: 138.0 / 255.0, blue: 97.0 / 255.0, alpha: 1); configuration.contentInsets = .zero; button.contentHorizontalAlignment = .leading; button.configuration = configuration; button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true }
  private func styleButton(_ button: UIButton, title: String, primary: Bool) { var configuration = UIButton.Configuration.filled(); configuration.title = title; configuration.baseForegroundColor = primary ? UIColor(red: 17.0 / 255.0, green: 19.0 / 255.0, blue: 15.0 / 255.0, alpha: 1) : .white; configuration.background.backgroundColor = primary ? UIColor(red: 166.0 / 255.0, green: 138.0 / 255.0, blue: 97.0 / 255.0, alpha: 1) : UIColor(red: 17.0 / 255.0, green: 23.0 / 255.0, blue: 19.0 / 255.0, alpha: 1); configuration.background.cornerRadius = 10; button.configuration = configuration; button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true }
  private func hex(_ data: Data) -> String { "0x" + data.map { String(format: "%02x", $0) }.joined() }
  private func warningText(_ value: IOSErc20TransferWarning) -> String {
    switch value {
    case .testnet: return "This transfer is on a test network."
    case .staleEvidence: return "The review evidence is stale."
    case .unverifiedRecipient: return "The recipient is not verified by Wren."
    case .customToken: return "This token was added locally and its metadata is not verified."
    }
  }
}
