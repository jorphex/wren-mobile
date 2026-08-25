import CoreFoundation
import Foundation
import UIKit

enum IOSNativeTransferRequestError: Error { case invalid }

/// Small fixed-width integer used only for parsing and rendering public EVM
/// quantities. Secret material and signing arithmetic remain in Rust.
struct IOSUInt256: Equatable, Comparable, Sendable {
  private(set) var limbs: [UInt64]

  static let zero = IOSUInt256(limbs: [0, 0, 0, 0])
  static let maximum = IOSUInt256(limbs: [.max, .max, .max, .max])

  init(limbs: [UInt64]) {
    precondition(limbs.count == 4)
    self.limbs = limbs
  }

  init?(decimal text: String, maximumDigits: Int) {
    guard (1...maximumDigits).contains(text.utf8.count),
      text == "0" || (text.first != "0" && text.utf8.allSatisfy({ (48...57).contains($0) }))
    else { return nil }
    var value = Self.zero
    for byte in text.utf8 {
      guard let multiplied = value.multiplied(by: 10),
        let next = multiplied.adding(IOSUInt256(limbs: [UInt64(byte - 48), 0, 0, 0]))
      else { return nil }
      value = next
    }
    self = value
  }

  init(bigEndian data: Data) {
    precondition(data.count == 32)
    var decoded = [UInt64](repeating: 0, count: 4)
    for byte in data {
      var carry = UInt64(byte)
      for index in 0..<4 {
        let next = (decoded[index] << 8) | carry
        carry = decoded[index] >> 56
        decoded[index] = next
      }
    }
    limbs = decoded
  }

  static func < (lhs: IOSUInt256, rhs: IOSUInt256) -> Bool {
    for index in stride(from: 3, through: 0, by: -1) {
      if lhs.limbs[index] != rhs.limbs[index] { return lhs.limbs[index] < rhs.limbs[index] }
    }
    return false
  }

  func adding(_ other: IOSUInt256) -> IOSUInt256? {
    var output = [UInt64](repeating: 0, count: 4)
    var carry = false
    for index in 0..<4 {
      let (partial, overflowOne) = limbs[index].addingReportingOverflow(other.limbs[index])
      let (sum, overflowTwo) = partial.addingReportingOverflow(carry ? 1 : 0)
      output[index] = sum
      carry = overflowOne || overflowTwo
    }
    return carry ? nil : IOSUInt256(limbs: output)
  }

  func subtracting(_ other: IOSUInt256) -> IOSUInt256? {
    guard self >= other else { return nil }
    var output = [UInt64](repeating: 0, count: 4)
    var borrow = false
    for index in 0..<4 {
      let (partial, underflowOne) = limbs[index].subtractingReportingOverflow(other.limbs[index])
      let (difference, underflowTwo) = partial.subtractingReportingOverflow(borrow ? 1 : 0)
      output[index] = difference
      borrow = underflowOne || underflowTwo
    }
    return borrow ? nil : IOSUInt256(limbs: output)
  }

  func multiplied(by multiplier: UInt64) -> IOSUInt256? {
    var output = [UInt64](repeating: 0, count: 4)
    var carry: UInt64 = 0
    for index in 0..<4 {
      let product = limbs[index].multipliedFullWidth(by: multiplier)
      let (low, overflow) = product.low.addingReportingOverflow(carry)
      output[index] = low
      let (nextCarry, highOverflow) = product.high.addingReportingOverflow(overflow ? 1 : 0)
      guard !highOverflow else { return nil }
      carry = nextCarry
    }
    return carry == 0 ? IOSUInt256(limbs: output) : nil
  }

  var decimal: String {
    if self == .zero { return "0" }
    var value = limbs
    var digits = [UInt8]()
    while value.contains(where: { $0 != 0 }) {
      var remainder: UInt64 = 0
      for index in stride(from: 3, through: 0, by: -1) {
        let result = UInt64(10).dividingFullWidth((high: remainder, low: value[index]))
        value[index] = result.quotient
        remainder = result.remainder
      }
      digits.append(UInt8(remainder) + 48)
    }
    return String(bytes: digits.reversed(), encoding: .utf8)!
  }

  var exactUInt64: UInt64? {
    limbs[1] == 0 && limbs[2] == 0 && limbs[3] == 0 ? limbs[0] : nil
  }
}

struct IOSNativeTransferSigner: Sendable {
  let id: String
  let vaultId: String
  let accountType: String
  let address: String
  var addressBytes: Data
  let derivationPath: String?
}

struct IOSNativeTransferChain: Sendable {
  let id: String
  let name: String
  let testnet: Bool
  let currencySymbol: String
  let currencyDecimals: Int
}

struct IOSNativeTransferContact: Sendable {
  let label: String
  let address: String
}

struct IOSNativeTransferRequest: Sendable {
  let operationId: String
  var signer: IOSNativeTransferSigner
  let chain: IOSNativeTransferChain
  let recipientAddress: String
  var recipientBytes: Data
  let contact: IOSNativeTransferContact?
  let transactionChainId: IOSUInt256
  let nonce: IOSUInt256
  let value: IOSUInt256
  let gasLimit: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  let unsignedTransactionHex: String
  var unsignedTransaction: Data
  let availableBalance: IOSUInt256
  let simulationBlockNumber: IOSUInt256
  let simulationGasUsed: IOSUInt256
  let recipientCode: String
  let additionalFee: IOSContractCallAdditionalFee? = nil
  let evidenceExpiresAtMs: Int64
  let createdAtMs: Int64
  var feeEdit: IOSEip1559FeeEditProof? = nil

  /// Best-effort hygiene for public, value-semantic Data. Copies may retain
  /// their backing storage; this is not a deterministic secret wipe.
  mutating func clearBuffers() {
    signer.addressBytes.resetBytes(in: 0..<signer.addressBytes.count)
    recipientBytes.resetBytes(in: 0..<recipientBytes.count)
    unsignedTransaction.resetBytes(in: 0..<unsignedTransaction.count)
    signer.addressBytes.removeAll(keepingCapacity: false)
    recipientBytes.removeAll(keepingCapacity: false)
    unsignedTransaction.removeAll(keepingCapacity: false)
    feeEdit?.clear()
  }
}

enum IOSNativeTransferRequestParser {
  private static let rootKeys: Set<String> = ["kind", "phase", "confirmable", "operationId", "signer", "chain", "recipient", "transaction", "reviewEvidence", "preflightFingerprint", "configFingerprint", "evidenceExpiresAtMs", "createdAtMs"]
  private static let signerKeys: Set<String> = ["id", "type", "address", "vaultId", "derivationPath"]
  private static let chainKeys: Set<String> = ["id", "name", "testnet", "currency"]
  private static let currencyKeys: Set<String> = ["symbol", "decimals"]
  private static let contactKeys: Set<String> = ["contactId", "label", "address", "contactUpdatedAt", "trust"]
  private static let transactionKeys: Set<String> = ["type", "chainId", "nonce", "to", "value", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "data", "accessList", "unsignedSerialized"]
  private static let evidenceKeys: Set<String> = ["availableBalance", "simulation", "recipientCode"]
  private static let simulationKeys: Set<String> = ["blockNumber", "gasUsed", "succeeded"]
  private static let maximumSafeTimeInteger: Int64 = 9_007_199_254_740_991
  private static let maximumEvidenceTTL: Int64 = 60_000
  private static let maximumGas = IOSUInt256(limbs: [12_500_000, 0, 0, 0])
  private static let maximumFee = IOSUInt256(limbs: [9_999_000_000_000, 0, 0, 0])
  private static let maximumSafeNonce = IOSUInt256(limbs: [9_007_199_254_740_991, 0, 0, 0])
  private static let maximumUInt64 = IOSUInt256(limbs: [.max, 0, 0, 0])

  static func parse(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSNativeTransferRequest? {
    guard Set(value.keys) == rootKeys,
      value["kind"] as? String == "nativeTransfer",
      value["phase"] as? String == "native-transfer-signing-request",
      exactBool(value["confirmable"]) == false,
      let operationId = value["operationId"] as? String,
      matches(operationId, "^txop:[0-9a-f]{32}$"),
      let signerRecord = record(value["signer"], keys: signerKeys),
      let signer = parseSigner(signerRecord),
      let chainRecord = record(value["chain"], keys: chainKeys),
      let chain = parseChain(chainRecord),
      let recipientRaw = value["recipient"] as? [String: Any]
    else { return nil }
    let hasContact = recipientRaw.keys.contains("contact")
    guard Set(recipientRaw.keys) == (hasContact ? ["address", "contact"] : ["address"]),
      let recipient = recipientRaw["address"] as? String,
      let recipientBytes = decodeAddress(recipient), recipientBytes.contains(where: { $0 != 0 })
    else { return nil }
    let contact: IOSNativeTransferContact?
    if hasContact {
      guard let candidate = record(recipientRaw["contact"], keys: contactKeys),
        let parsed = parseContact(candidate, recipient: recipient)
      else { return nil }
      contact = parsed
    } else { contact = nil }
    guard let transaction = record(value["transaction"], keys: transactionKeys),
      let fields = parseTransaction(transaction, chain: chain, recipient: recipient),
      let evidence = value["reviewEvidence"] as? [String: Any],
      Set(evidence.keys) == evidenceKeys
        .union(evidence.keys.contains("feeEdit") ? ["feeEdit"] : [])
        .union(evidence.keys.contains("additionalFee") ? ["additionalFee"] : []),
      let simulation = record(evidence["simulation"], keys: simulationKeys),
      let balance = decimal(evidence["availableBalance"], digits: 78),
      let block = decimal(simulation["blockNumber"], digits: 20), block <= maximumUInt64,
      let gasUsed = decimal(simulation["gasUsed"], digits: 8), gasUsed > .zero,
      gasUsed <= fields.gasLimit,
      exactBool(simulation["succeeded"]) == true,
      let recipientCode = evidence["recipientCode"] as? String,
      ["no-code", "contract", "eip-7702-delegation"].contains(recipientCode),
      let preflightFingerprint = value["preflightFingerprint"] as? String, isHash(preflightFingerprint),
      let configFingerprint = value["configFingerprint"] as? String, isHash(configFingerprint),
      let createdAt = safeInteger(value["createdAtMs"]),
      let expiresAt = safeInteger(value["evidenceExpiresAtMs"]),
      nowMs >= 0, createdAt >= 0, createdAt <= nowMs,
      expiresAt > createdAt,
      expiresAt - createdAt <= maximumEvidenceTTL
    else { return nil }
    let additionalFee: IOSContractCallAdditionalFee?
    if let candidate = evidence["additionalFee"] {
      guard chain.id == "eip155:8453",
        let additional = record(candidate, keys: ["kind", "l1Fee", "oracle", "unsignedTransaction"]),
        additional["kind"] as? String == "op-stack-l1-fee",
        let l1Fee = decimal(additional["l1Fee"], digits: 78),
        additional["oracle"] as? String == "0x420000000000000000000000000000000000000F",
        additional["unsignedTransaction"] as? String == fields.hex
      else { return nil }
      additionalFee = .opStackL1Fee(
        l1Fee: l1Fee,
        oracle: "0x420000000000000000000000000000000000000F",
        unsignedTransaction: fields.hex
      )
    } else {
      guard chain.id != "eip155:8453" else { return nil }
      additionalFee = nil
    }
    let feeEdit: IOSEip1559FeeEditProof?
    if let candidate = evidence["feeEdit"] {
      guard let parsed = IOSEip1559FeeEditParser.parse(
        candidate,
        expected: IOSEip1559FeeEditExpectation(
          profile: "native-transfer-type2-v1", operationId: operationId,
          chainId: chain.id, configFingerprint: configFingerprint,
          signerId: signer.id, signerAddress: signer.address,
          nonce: fields.nonce, to: recipient, value: fields.value, data: "0x",
          gasLimit: fields.gasLimit, maxFeePerGas: fields.maximumFee,
          maxPriorityFeePerGas: fields.priorityFee, unsignedSerialized: fields.hex,
          evidenceExpiresAtMs: expiresAt
        ),
        nowMs: nowMs
      ) else { return nil }
      feeEdit = parsed
    } else { feeEdit = nil }
    return IOSNativeTransferRequest(
      operationId: operationId, signer: signer, chain: chain,
      recipientAddress: recipient, recipientBytes: recipientBytes, contact: contact,
      transactionChainId: fields.chainId, nonce: fields.nonce, value: fields.value,
      gasLimit: fields.gasLimit, maxFeePerGas: fields.maximumFee,
      maxPriorityFeePerGas: fields.priorityFee,
      unsignedTransactionHex: fields.hex, unsignedTransaction: fields.bytes,
      availableBalance: balance, simulationBlockNumber: block,
      simulationGasUsed: gasUsed, recipientCode: recipientCode,
      additionalFee: additionalFee,
      evidenceExpiresAtMs: expiresAt, createdAtMs: createdAt, feeEdit: feeEdit
    )
  }

  private static func parseSigner(_ value: [String: Any]) -> IOSNativeTransferSigner? {
    guard let vaultId = value["vaultId"] as? String,
      matches(vaultId, "^[0-9a-f]{32}$"),
      let accountType = value["type"] as? String,
      accountType == "seed" || accountType == "private-key",
      let address = value["address"] as? String, canonicalAddress(address),
      let addressBytes = decodeAddress(address), addressBytes.contains(where: { $0 != 0 }),
      let id = value["id"] as? String,
      id == "local:\(vaultId):\(address.lowercased())"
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

  private static func parseChain(_ value: [String: Any]) -> IOSNativeTransferChain? {
    guard let id = value["id"] as? String, matches(id, "^eip155:[1-9][0-9]{0,77}$"),
      decimal(String(id.dropFirst(7)), digits: 78) != nil,
      let name = value["name"] as? String, canonicalChainText(name, maximum: 128),
      let testnet = exactBool(value["testnet"]),
      let currency = record(value["currency"], keys: currencyKeys),
      let symbol = currency["symbol"] as? String, canonicalChainText(symbol, maximum: 32),
      let decimals = safeInteger(currency["decimals"]), decimals >= 0, decimals <= 255
    else { return nil }
    let builtInMatches =
      (id == "eip155:1" && name == "Mainnet" && !testnet && symbol == "ETH" && decimals == 18) ||
      (id == "eip155:11155111" && name == "Sepolia" && testnet && symbol == "sepETH" && decimals == 18) ||
      (id == "eip155:8453" && name == "Base" && !testnet && symbol == "ETH" && decimals == 18)
    guard builtInMatches else { return nil }
    return IOSNativeTransferChain(id: id, name: name, testnet: testnet,
                                  currencySymbol: symbol, currencyDecimals: Int(decimals))
  }

  private static func parseContact(_ value: [String: Any], recipient: String) -> IOSNativeTransferContact? {
    guard let address = value["address"] as? String, canonicalAddress(address),
      address == recipient, value["trust"] as? String == "local-unverified",
      let id = value["contactId"] as? String,
      matches(id, "^contact:[0-9a-f]{32}$"),
      let label = value["label"] as? String, canonicalContactLabel(label),
      let updated = safeInteger(value["contactUpdatedAt"]), updated > 0
    else { return nil }
    return IOSNativeTransferContact(label: label, address: address)
  }

  private struct TransactionFields {
    let chainId: IOSUInt256; let nonce: IOSUInt256; let value: IOSUInt256
    let gasLimit: IOSUInt256; let maximumFee: IOSUInt256; let priorityFee: IOSUInt256
    let hex: String; let bytes: Data
  }

  private static func parseTransaction(_ value: [String: Any], chain: IOSNativeTransferChain,
                                       recipient: String) -> TransactionFields? {
    guard value["type"] as? String == "eip1559",
      value["chainId"] as? String == String(chain.id.dropFirst(7)),
      value["to"] as? String == recipient, value["data"] as? String == "0x",
      let accessList = value["accessList"] as? [Any], accessList.isEmpty,
      let chainId = decimal(value["chainId"], digits: 78), chainId > .zero,
      let nonce = decimal(value["nonce"], digits: 16), nonce <= maximumSafeNonce,
      let amount = decimal(value["value"], digits: 78),
      let gas = decimal(value["gasLimit"], digits: 8), gas > .zero, gas <= maximumGas,
      let maximum = decimal(value["maxFeePerGas"], digits: 78), maximum <= maximumFee,
      let priority = decimal(value["maxPriorityFeePerGas"], digits: 78), priority <= maximum,
      let hex = value["unsignedSerialized"] as? String,
      (4...(2 + 1_024 * 2)).contains(hex.utf8.count), hex.utf8.count.isMultiple(of: 2),
      hex.hasPrefix("0x02"), let bytes = decodeLowerHex(hex)
    else { return nil }
    return TransactionFields(chainId: chainId, nonce: nonce, value: amount, gasLimit: gas,
                             maximumFee: maximum, priorityFee: priority, hex: hex, bytes: bytes)
  }

  private static func record(_ value: Any?, keys: Set<String>) -> [String: Any]? {
    guard let result = value as? [String: Any], Set(result.keys) == keys else { return nil }
    return result
  }

  private static func decimal(_ value: Any?, digits: Int) -> IOSUInt256? {
    guard let text = value as? String else { return nil }
    return IOSUInt256(decimal: text, maximumDigits: digits)
  }

  private static func exactBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  private static func safeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double.rounded(.towardZero) == double,
      abs(double) <= Double(maximumSafeTimeInteger)
    else { return nil }
    return Int64(double)
  }

  private static func canonicalPath(_ value: String) -> Bool {
    guard (3...128).contains(value.utf8.count), value.hasPrefix("m/") else { return false }
    return value.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false).allSatisfy { segment in
      var digits = segment
      if digits.last == "'" { digits = digits.dropLast() }
      guard !digits.isEmpty, digits == "0" || digits.first != "0",
        digits.utf8.allSatisfy({ (48...57).contains($0) }),
        let index = UInt64(digits), index <= 0x7fff_ffff
      else { return false }
      return true
    }
  }

  static func canonicalChainText(_ value: String, maximum: Int) -> Bool {
    guard !hasUnsafeText(value),
      value == trimUnicodeWhitespace(value),
      (1...maximum).contains(value.unicodeScalars.count)
    else { return false }
    return true
  }

  static func canonicalContactLabel(_ value: String) -> Bool {
    guard value.utf16.count <= 80 * 4 + 32, !hasUnsafeText(value) else { return false }
    let normalized = value.precomposedStringWithCanonicalMapping
    let trimmed = trimUnicodeWhitespace(normalized)
    var canonical = ""
    var pendingSpace = false
    for scalar in trimmed.unicodeScalars {
      if isUnicodeWhitespace(scalar.value) {
        pendingSpace = !canonical.isEmpty
      } else {
        if pendingSpace { canonical.append(" "); pendingSpace = false }
        canonical.append(Character(String(scalar)))
      }
    }
    return value.utf8.elementsEqual(canonical.utf8) &&
      (1...80).contains(canonical.unicodeScalars.count)
  }

  private static func hasUnsafeText(_ value: String) -> Bool {
    value.unicodeScalars.contains { scalar in
      let category = scalar.properties.generalCategory
      return category == .control || category == .format || category == .surrogate ||
        category == .lineSeparator || category == .paragraphSeparator || isNoncharacter(scalar.value)
    }
  }

  private static func isNoncharacter(_ value: UInt32) -> Bool {
    (0xfdd0...0xfdef).contains(value) || (value & 0xffff) == 0xfffe ||
      (value & 0xffff) == 0xffff
  }

  private static func isUnicodeWhitespace(_ value: UInt32) -> Bool {
    (0x0009...0x000d).contains(value) || value == 0x0020 || value == 0x0085 ||
      value == 0x00a0 || value == 0x1680 || (0x2000...0x200a).contains(value) ||
      value == 0x2028 || value == 0x2029 || value == 0x202f || value == 0x205f ||
      value == 0x3000 || value == 0xfeff
  }

  private static func trimUnicodeWhitespace(_ value: String) -> String {
    let scalars = Array(value.unicodeScalars)
    guard let first = scalars.firstIndex(where: { !isUnicodeWhitespace($0.value) }),
      let last = scalars.lastIndex(where: { !isUnicodeWhitespace($0.value) })
    else { return "" }
    var result = ""
    for scalar in scalars[first...last] { result.append(Character(String(scalar))) }
    return result
  }

  private static func decodeAddress(_ value: String) -> Data? {
    guard value.utf8.count == 42, value.hasPrefix("0x") else { return nil }
    return decodeHexDigits(value.dropFirst(2), lowercaseOnly: false)
  }

  static func canonicalAddress(_ value: String) -> Bool {
    guard let bytes = decodeAddress(value), bytes.contains(where: { $0 != 0 }) else { return false }
    let lower = value.dropFirst(2).lowercased()
    let digest = IOSKeccak256.hash(Data(lower.utf8))
    var expected = "0x"
    for (index, character) in lower.enumerated() {
      guard character >= "a" && character <= "f" else { expected.append(character); continue }
      let byte = digest[index / 2]
      let nibble = index.isMultiple(of: 2) ? byte >> 4 : byte & 0x0f
      expected.append(nibble >= 8 ? Character(character.uppercased()) : character)
    }
    return expected == value
  }

  private static func decodeLowerHex(_ value: String) -> Data? {
    guard value.hasPrefix("0x") else { return nil }
    return decodeHexDigits(value.dropFirst(2), lowercaseOnly: true)
  }

  private static func decodeHexDigits(_ digits: Substring, lowercaseOnly: Bool) -> Data? {
    guard digits.utf8.count.isMultiple(of: 2), digits.utf8.allSatisfy({ byte in
      (48...57).contains(byte) || (97...102).contains(byte) || (!lowercaseOnly && (65...70).contains(byte))
    }) else { return nil }
    var output = Data(capacity: digits.utf8.count / 2)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      output.append(byte); index = next
    }
    return output
  }

  private static func isHash(_ value: Any?) -> Bool {
    guard let text = value as? String else { return false }
    return matches(text, "^0x[0-9a-f]{64}$")
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
  }

  static var currentTimeMs: Int64 {
    Int64((Date().timeIntervalSince1970 * 1_000).rounded(.down))
  }
}

/// Compact Keccak-256 used only to enforce canonical EIP-55 address spelling
/// at the native bridge. Rust still owns transaction hashing and signing.
enum IOSKeccak256 {
  private static let roundConstants: [UInt64] = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808a, 0x8000000080008000,
    0x000000000000808b, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008a, 0x0000000000000088, 0x0000000080008009, 0x000000008000000a,
    0x000000008000808b, 0x800000000000008b, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800a, 0x800000008000000a,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
  ]
  private static let rotations = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
                                  27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44]

  static func hash(_ input: Data) -> Data {
    let rate = 136
    var padded = input
    padded.append(0x01)
    while padded.count % rate != rate - 1 { padded.append(0) }
    padded.append(0x80)
    var state = [UInt64](repeating: 0, count: 25)
    for offset in stride(from: 0, to: padded.count, by: rate) {
      for index in 0..<(rate / 8) {
        var lane: UInt64 = 0
        for byte in 0..<8 { lane |= UInt64(padded[offset + index * 8 + byte]) << UInt64(byte * 8) }
        state[index] ^= lane
      }
      permute(&state)
    }
    var output = Data(capacity: 32)
    for lane in state.prefix(4) {
      for byte in 0..<8 { output.append(UInt8(truncatingIfNeeded: lane >> UInt64(byte * 8))) }
    }
    return output
  }

  private static func permute(_ state: inout [UInt64]) {
    for round in 0..<24 {
      var columns = [UInt64](repeating: 0, count: 5)
      for x in 0..<5 { columns[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20] }
      for x in 0..<5 {
        let delta = columns[(x + 4) % 5] ^ columns[(x + 1) % 5].rotatedLeft(1)
        for y in 0..<5 { state[x + 5 * y] ^= delta }
      }
      var x = 1; var y = 0; var current = state[1]
      for rotation in rotations {
        let nextX = y; let nextY = (2 * x + 3 * y) % 5; let index = nextX + 5 * nextY
        let displaced = state[index]; state[index] = current.rotatedLeft(rotation)
        current = displaced; x = nextX; y = nextY
      }
      for y in 0..<5 {
        let row = Array(state[(5 * y)..<(5 * y + 5)])
        for x in 0..<5 { state[x + 5 * y] = row[x] ^ ((~row[(x + 1) % 5]) & row[(x + 2) % 5]) }
      }
      state[0] ^= roundConstants[round]
    }
  }
}

private extension UInt64 {
  func rotatedLeft(_ count: Int) -> UInt64 {
    let shift = count & 63
    return shift == 0 ? self : (self << UInt64(shift)) | (self >> UInt64(64 - shift))
  }
}

struct IOSNativeTransferAnalysis: Equatable, Sendable {
  var wireBytes: Data
  let chainId: IOSUInt256
  let nonce: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let gasLimit: IOSUInt256
  let value: IOSUInt256
  var destination: Data
  var digest: Data

  /// Best-effort hygiene for public analysis bytes; Data copies are not
  /// claimed to be deterministically wiped.
  mutating func clearBuffers() {
    wireBytes.resetBytes(in: 0..<wireBytes.count); wireBytes.removeAll(keepingCapacity: false)
    destination.resetBytes(in: 0..<destination.count); destination.removeAll(keepingCapacity: false)
    digest.resetBytes(in: 0..<digest.count); digest.removeAll(keepingCapacity: false)
  }
}

enum IOSNativeTransferAnalyzer {
  static func analyze(_ request: IOSNativeTransferRequest) -> IOSNativeTransferAnalysis? {
    var output = Data(count: 248)
    let status = request.unsignedTransaction.withUnsafeBytes { input in
      output.withUnsafeMutableBytes { result in
        wren_native_transfer_analyze(input.nativeTransferUInt8BaseAddress, input.count,
                                     result.nativeTransferUInt8BaseAddress, result.count)
      }
    }
    guard status == 0, let analysis = decode(output, request: request),
      validatesFeeEditSource(request: request, edited: analysis)
    else {
      output.resetBytes(in: 0..<output.count)
      return nil
    }
    return analysis
  }

  private static func validatesFeeEditSource(
    request: IOSNativeTransferRequest,
    edited: IOSNativeTransferAnalysis
  ) -> Bool {
    guard let proof = request.feeEdit else { return true }
    var source = IOSNativeTransferRequest(
      operationId: proof.sourceOperationId, signer: request.signer, chain: request.chain,
      recipientAddress: request.recipientAddress, recipientBytes: request.recipientBytes,
      contact: request.contact, transactionChainId: proof.original.chainId == "eip155:1"
        ? IOSUInt256(limbs: [1, 0, 0, 0]) : IOSUInt256(limbs: [11_155_111, 0, 0, 0]),
      nonce: proof.original.nonce, value: proof.original.value,
      gasLimit: proof.original.gasLimit, maxFeePerGas: proof.original.maxFeePerGas,
      maxPriorityFeePerGas: proof.original.maxPriorityFeePerGas,
      unsignedTransactionHex: proof.original.unsignedSerialized,
      unsignedTransaction: proof.original.unsignedBytes,
      availableBalance: request.availableBalance,
      simulationBlockNumber: request.simulationBlockNumber,
      simulationGasUsed: request.simulationGasUsed, recipientCode: request.recipientCode,
      evidenceExpiresAtMs: proof.expiresAtMs, createdAtMs: proof.observedAtMs, feeEdit: nil
    )
    defer { source.clearBuffers() }
    guard var original = analyze(source) else { return false }
    defer { original.clearBuffers() }
    return original.chainId == edited.chainId && original.nonce == edited.nonce &&
      original.gasLimit == edited.gasLimit && original.value == edited.value &&
      original.destination == edited.destination
  }

  static func decode(_ bytes: Data, request: IOSNativeTransferRequest) -> IOSNativeTransferAnalysis? {
    guard bytes.count == 248, bytes[244] == 1, bytes[245] == 0, bytes[246] == 0, bytes[247] == 0 else { return nil }
    let chain = IOSUInt256(bigEndian: bytes.subdata(in: 0..<32))
    let nonce = IOSUInt256(bigEndian: bytes.subdata(in: 32..<64))
    let priority = IOSUInt256(bigEndian: bytes.subdata(in: 64..<96))
    let maximum = IOSUInt256(bigEndian: bytes.subdata(in: 96..<128))
    let gas = IOSUInt256(bigEndian: bytes.subdata(in: 128..<160))
    let value = IOSUInt256(bigEndian: bytes.subdata(in: 160..<192))
    let destination = bytes.subdata(in: 192..<212)
    let digest = bytes.subdata(in: 212..<244)
    guard chain == request.transactionChainId, nonce == request.nonce,
      priority == request.maxPriorityFeePerGas, maximum == request.maxFeePerGas,
      gas == request.gasLimit, value == request.value,
      destination == request.recipientBytes, digest.count == 32
    else { return nil }
    return IOSNativeTransferAnalysis(wireBytes: bytes, chainId: chain, nonce: nonce,
      maxPriorityFeePerGas: priority, maxFeePerGas: maximum, gasLimit: gas,
      value: value, destination: destination, digest: digest)
  }
}

struct IOSNativeTransferReview: Equatable {
  let amount: String
  let maximumFee: String
  let maximumTotal: String
  let balanceAfter: String
  let additionalL1Fee: String?
  let warnings: [String]
  let feeEdit: IOSNativeTransferFeeEditReview? = nil
}

struct IOSNativeTransferFeeEditReview: Equatable {
  let originalMaxBaseFeePerGas: String
  let newMaxBaseFeePerGas: String
  let originalMaxPriorityFeePerGas: String
  let newMaxPriorityFeePerGas: String
  let originalMaxFeePerGas: String
  let newMaxFeePerGas: String
  let originalMaximumNetworkFee: String
  let newMaximumNetworkFee: String
  let originalMaximumTotal: String
  let newMaximumTotal: String
}

struct IOSNativeTransferApprovalRequirements {
  let warningAcknowledgements: [Bool]
  var satisfied: Bool { warningAcknowledgements.allSatisfy { $0 } }
}

enum IOSNativeTransferReviewPolicy {
  static func review(request: IOSNativeTransferRequest, analysis: IOSNativeTransferAnalysis,
                     pendingBackup: Bool) -> IOSNativeTransferReview? {
    guard let gas = analysis.gasLimit.exactUInt64,
      let maximumFee = analysis.maxFeePerGas.multiplied(by: gas),
      let maximumNetworkFee = maximumFee.adding(request.additionalFee?.l1Fee ?? .zero),
      let maximumTotal = analysis.value.adding(maximumNetworkFee),
      let balanceAfter = request.availableBalance.subtracting(maximumTotal),
      request.simulationGasUsed <= analysis.gasLimit
    else { return nil }
    let feeEditReview: IOSNativeTransferFeeEditReview?
    if let proof = request.feeEdit {
      guard let originalGas = proof.original.gasLimit.exactUInt64,
        let originalMaximumNetworkFee = proof.original.maxFeePerGas.multiplied(by: originalGas),
        let originalMaximumTotal = proof.original.value.adding(originalMaximumNetworkFee),
        let originalMaxBase = proof.original.maxFeePerGas.subtracting(proof.original.maxPriorityFeePerGas)
      else { return nil }
      feeEditReview = IOSNativeTransferFeeEditReview(
        originalMaxBaseFeePerGas: originalMaxBase.decimal,
        newMaxBaseFeePerGas: proof.maxBaseFeePerGas.decimal,
        originalMaxPriorityFeePerGas: proof.original.maxPriorityFeePerGas.decimal,
        newMaxPriorityFeePerGas: proof.edited.maxPriorityFeePerGas.decimal,
        originalMaxFeePerGas: proof.original.maxFeePerGas.decimal,
        newMaxFeePerGas: proof.edited.maxFeePerGas.decimal,
        originalMaximumNetworkFee: format(originalMaximumNetworkFee, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
        newMaximumNetworkFee: format(maximumFee, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
        originalMaximumTotal: format(originalMaximumTotal, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
        newMaximumTotal: format(maximumTotal, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol)
      )
    } else { feeEditReview = nil }
    var warnings = [String]()
    if analysis.value == .zero { warnings.append("This transaction sends no native currency, but it can still spend a network fee.") }
    if request.signer.addressBytes == request.recipientBytes { warnings.append("You are sending to this same account.") }
    if request.chain.testnet { warnings.append("This transfer is on a test network.") }
    if request.contact != nil { warnings.append("The saved recipient label is local and not verified.") }
    if request.recipientCode == "contract" { warnings.append("The recipient contains contract code.") }
    if request.recipientCode == "eip-7702-delegation" { warnings.append("The recipient uses an EIP-7702 delegation marker.") }
    if pendingBackup { warnings.append("This wallet backup has not been verified.") }
    if feeEditReview != nil {
      warnings.append("I understand these user-selected fees replace Wren's automatic pricing for this signature only. If submitted, low fees may delay or prevent confirmation; network cost can reach the new maximum shown.")
    }
    return IOSNativeTransferReview(
      amount: format(analysis.value, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
      maximumFee: format(maximumNetworkFee, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
      maximumTotal: format(maximumTotal, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
      balanceAfter: format(balanceAfter, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol),
      additionalL1Fee: request.additionalFee.map {
        format($0.l1Fee, decimals: request.chain.currencyDecimals, symbol: request.chain.currencySymbol)
      },
      warnings: warnings, feeEdit: feeEditReview
    )
  }

  static func format(_ value: IOSUInt256, decimals: Int, symbol: String) -> String {
    var digits = value.decimal
    if decimals == 0 { return "\(digits) \(symbol)" }
    if digits.count <= decimals { digits = String(repeating: "0", count: decimals + 1 - digits.count) + digits }
    let boundary = digits.index(digits.endIndex, offsetBy: -decimals)
    let whole = String(digits[..<boundary])
    let fraction = String(digits[boundary...]).replacingOccurrences(of: "0+$", with: "", options: .regularExpression)
    return fraction.isEmpty ? "\(whole) \(symbol)" : "\(whole).\(fraction) \(symbol)"
  }
}

struct IOSFinalizedNativeTransfer {
  var rawTransaction: Data
  var transactionHash: Data
  var recoveredSigner: Data

  /// Best-effort hygiene for public transaction evidence.
  mutating func clearBuffers() {
    rawTransaction.resetBytes(in: 0..<rawTransaction.count); rawTransaction.removeAll(keepingCapacity: false)
    transactionHash.resetBytes(in: 0..<transactionHash.count); transactionHash.removeAll(keepingCapacity: false)
    recoveredSigner.resetBytes(in: 0..<recoveredSigner.count); recoveredSigner.removeAll(keepingCapacity: false)
  }
}

enum IOSNativeTransferFinalizer {
  static func finalize(unsigned: Data, signature: IOSNativeSecret) -> IOSFinalizedNativeTransfer? {
    var raw = Data(count: 1_024)
    var written = 0
    var hash = Data(count: 32)
    var signer = Data(count: 20)
    let status = signature.withUnsafeBytes { signatureBytes in
      unsigned.withUnsafeBytes { unsignedBytes in
        raw.withUnsafeMutableBytes { rawBytes in
          hash.withUnsafeMutableBytes { hashBytes in
            signer.withUnsafeMutableBytes { signerBytes in
              wren_native_transfer_finalize(
                unsignedBytes.nativeTransferUInt8BaseAddress, unsignedBytes.count,
                signatureBytes.nativeTransferUInt8BaseAddress, signatureBytes.count,
                rawBytes.nativeTransferUInt8BaseAddress, rawBytes.count, &written,
                hashBytes.nativeTransferUInt8BaseAddress, hashBytes.count,
                signerBytes.nativeTransferUInt8BaseAddress, signerBytes.count
              )
            }
          }
        }
      }
    }
    guard status == 0, (1...1_024).contains(written), raw.first == 2 else {
      raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
      return nil
    }
    if written < raw.count { raw.resetBytes(in: written..<raw.count) }
    raw.removeSubrange(written..<raw.count)
    return IOSFinalizedNativeTransfer(rawTransaction: raw, transactionHash: hash, recoveredSigner: signer)
  }
}

enum IOSNativeTransferTerminal {
  case signed(identity: String, rawTransaction: String)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

enum IOSNativeTransferPreOpenDecision: Equatable {
  case proceed
  case expired
  case reviewRequired
}

enum IOSNativeTransferOpenPolicy {
  static func decide(nowMs: Int64, expiresAtMs: Int64, boundaryIsCurrent: Bool)
    -> IOSNativeTransferPreOpenDecision
  {
    if nowMs >= expiresAtMs { return .expired }
    return boundaryIsCurrent ? .proceed : .reviewRequired
  }
}

private enum IOSNativeTransferWorkerOutcome: Sendable {
  case signed(Data)
  case expired
  case interrupted
  case busy
  case storage
  case failed
}

final class IOSNativeTransferFlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private var request: IOSNativeTransferRequest
  private var analysis: IOSNativeTransferAnalysis
  private let review: IOSNativeTransferReview
  private let admissionValidation: (IOSNativeTransferRequest) -> Bool
  private let terminal: (IOSNativeTransferTerminal) -> Void
  private let monitor = NSLock()
  private let workQueue = DispatchQueue(label: "io.github.jorphex.wren.native-transfer", qos: .userInitiated)
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var securityBoundaryActive = false
  private var observers = [NSObjectProtocol]()
  private var navigationController: UINavigationController?
  private var screen: IOSNativeTransferViewController?
  private var privacyCover: UIView?

  init(coordinator: IOSVaultCoordinator, request: IOSNativeTransferRequest,
       analysis: IOSNativeTransferAnalysis, review: IOSNativeTransferReview,
       admissionValidation: @escaping (IOSNativeTransferRequest) -> Bool,
       terminal: @escaping (IOSNativeTransferTerminal) -> Void) {
    self.coordinator = coordinator; self.request = request; self.analysis = analysis
    self.review = review; self.admissionValidation = admissionValidation; self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: request.operationId)); return }
    guard admissionValidation(request) else { finish(.interrupted(identity: request.operationId)); return }
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else {
      finish(.interrupted(identity: request.operationId)); return
    }
    withLock { securityBoundaryActive = true }
    let screen = IOSNativeTransferViewController(flow: self); self.screen = screen
    let navigation = UINavigationController(rootViewController: screen)
    navigation.modalPresentationStyle = .fullScreen; navigation.isModalInPresentation = true
    navigationController = navigation; installInterruptionObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self else { return }
      guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else {
        self.interruptForSecurity(); return
      }
      screen.render(request: self.request, review: self.review)
    }
  }

  func rejectByUser() { finish(.rejected(identity: request.operationId)) }
  func expiredWhileVisible() { finish(.expired(identity: request.operationId)) }

  func approve() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: request.operationId)); return }
    guard securityBoundaryIsCurrent(), admissionValidation(request) else {
      finish(.interrupted(identity: request.operationId)); return
    }
    guard screen?.approvalRequirementsSatisfied == true else { screen?.announceRequirements(); return }
    screen?.setWorking(true)
    let operationRequest = request
    let operationAnalysis = analysis
    workQueue.async { [self] in
      let result = coordinator.nativeTransferSign(
        vaultId: operationRequest.signer.vaultId,
        authenticationReason: "Authenticate to sign this transfer",
        path: Data((operationRequest.signer.derivationPath ?? "").utf8),
        request: operationRequest,
        reviewedAnalysis: operationAnalysis,
        preOpenValidation: { [weak self] in
          self?.operationBoundaryIsCurrent(operationRequest) == true
        },
        willAuthenticate: { [weak self] in self?.setAuthenticationInFlight(true) },
        didAuthenticate: { [weak self] in self?.setAuthenticationInFlight(false) },
        finalValidation: { [weak self] in
          self?.operationBoundaryIsCurrent(operationRequest) == true
        }
      )
      setAuthenticationInFlight(false)
      let outcome = workerOutcome(result)
      DispatchQueue.main.async { [self] in handle(outcome, request: operationRequest) }
    }
  }

  private func handle(
    _ outcome: IOSNativeTransferWorkerOutcome,
    request operationRequest: IOSNativeTransferRequest
  ) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isTerminal else { discardLate(outcome); return }
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured,
      securityBoundaryIsCurrent(), admissionValidation(operationRequest)
    else { discardLate(outcome); interruptForSecurity(); return }
    let identity = operationRequest.operationId
    switch outcome {
    case .interrupted: finish(.interrupted(identity: identity))
    case .busy: finish(.failed(code: "E_NATIVE_TRANSFER_FLOW_BUSY"))
    case .storage: finish(.failed(code: "E_NATIVE_TRANSFER_FLOW_STORAGE"))
    case .failed: finish(.failed(code: "E_NATIVE_TRANSFER_FLOW_FAILED"))
    case .expired: finish(.expired(identity: identity))
    case .signed(var raw):
      let hex = "0x" + raw.map { String(format: "%02x", $0) }.joined()
      raw.resetBytes(in: 0..<raw.count); raw.removeAll(keepingCapacity: false)
      finish(.signed(identity: identity, rawTransaction: hex))
    }
  }

  func interruptForSecurityFromModule() {
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [self] in interruptForSecurity() } }
  }

  @discardableResult
  func cancelForApplication(operationId: String) -> Bool {
    let shouldCancel = withLock { !terminalDelivered && request.operationId == operationId }
    guard shouldCancel else { return false }
    let cancel = { [self] in
      finish(.interrupted(identity: request.operationId), lockCoordinator: false)
    }
    if Thread.isMainThread { cancel() } else { DispatchQueue.main.async(execute: cancel) }
    return true
  }

  private func securityBoundaryIsCurrent() -> Bool {
    withLock { securityBoundaryActive && !terminalDelivered }
  }

  private func operationBoundaryIsCurrent(_ candidate: IOSNativeTransferRequest) -> Bool {
    securityBoundaryIsCurrent() && admissionValidation(candidate) &&
      IOSNativeTransferRequestParser.currentTimeMs < candidate.evidenceExpiresAtMs
  }

  private func installInterruptionObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isAuthenticationInFlight else { return }; self.interruptForSecurity()
      },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
      center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in
        if UIScreen.main.isCaptured { self?.interruptForSecurity() }
      },
      center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
    ]
  }

  private func interruptForSecurity() {
    dispatchPrecondition(condition: .onQueue(.main))
    if privacyCover == nil, let view = navigationController?.view {
      let cover = UIView(frame: view.bounds); cover.backgroundColor = .systemBackground
      cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      cover.isAccessibilityElement = true; cover.accessibilityLabel = "Transfer request hidden"
      view.addSubview(cover); privacyCover = cover
    }
    coordinator.lock(); finish(.interrupted(identity: request.operationId))
  }

  private func finish(_ result: IOSNativeTransferTerminal, lockCoordinator: Bool = true) {
    dispatchPrecondition(condition: .onQueue(.main))
    let deliver = withLock { () -> Bool in
      guard !terminalDelivered else { return false }
      terminalDelivered = true; securityBoundaryActive = false
      return true
    }
    guard deliver else { return }
    if lockCoordinator { coordinator.lock() }
    clearBuffers()
    DispatchQueue.main.async { [self] in
      observers.forEach(NotificationCenter.default.removeObserver); observers.removeAll()
      screen?.clearRequestUI()
      if let navigationController { navigationController.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { self.terminal(result) } }
      else { terminal(result) }
    }
  }

  private func clearBuffers() { request.clearBuffers(); analysis.clearBuffers() }
  private func workerOutcome(
    _ result: IOSVaultOpenResult<IOSVaultNativeTransferOperationResult>
  ) -> IOSNativeTransferWorkerOutcome {
    switch result {
    case .failed(.cancelled), .failed(.crypto(.authenticationRequired)),
      .failed(.crypto(.authenticationFailed)):
      return .interrupted
    case .failed(.busy): return .busy
    case .failed(.storage): return .storage
    case .failed: return .failed
    case .opened(.expired): return .expired
    case .opened(.reviewRequired): return .interrupted
    case .opened(.accountMismatch), .opened(.failed): return .failed
    case .opened(.signed(let raw, var hash)):
      hash.resetBytes(in: 0..<hash.count)
      hash.removeAll(keepingCapacity: false)
      return .signed(raw)
    }
  }
  private func discardLate(_ outcome: IOSNativeTransferWorkerOutcome) {
    if case .signed(var raw) = outcome {
      // Signed transaction bytes are public evidence. Data is value-semantic,
      // so this overwrite is best-effort hygiene rather than a wipe guarantee.
      raw.resetBytes(in: 0..<raw.count); raw.removeAll(keepingCapacity: false)
    }
  }
  private var isExpired: Bool { IOSNativeTransferRequestParser.currentTimeMs >= request.evidenceExpiresAtMs }
  private var isTerminal: Bool { withLock { terminalDelivered } }
  private var isAuthenticationInFlight: Bool { withLock { authenticationInFlight } }
  private func setAuthenticationInFlight(_ value: Bool) { withLock { authenticationInFlight = value } }
  private func withLock<T>(_ operation: () -> T) -> T { monitor.lock(); defer { monitor.unlock() }; return operation() }
  deinit { observers.forEach(NotificationCenter.default.removeObserver); clearBuffers() }
}

private final class IOSNativeTransferViewController: UIViewController {
  private weak var flow: IOSNativeTransferFlowController?
  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private var approveButton: UIButton?
  private var warningChecks = [UIButton]()
  private var warningAcknowledged = [Bool]()
  private var expiryTimer: Timer?
  private var detailsButton: UIButton?
  private var detailsLabel: UILabel?

  init(flow: IOSNativeTransferFlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad(); view.backgroundColor = UIColor(red: 7.0 / 255.0, green: 9.0 / 255.0, blue: 7.0 / 255.0, alpha: 1)
    scroll.translatesAutoresizingMaskIntoConstraints = false; scroll.alwaysBounceVertical = true; view.addSubview(scroll)
    stack.axis = .vertical; stack.spacing = 14; stack.translatesAutoresizingMaskIntoConstraints = false
    stack.isLayoutMarginsRelativeArrangement = true; stack.layoutMargins = UIEdgeInsets(top: 24, left: 20, bottom: 24, right: 20)
    scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
    ])
  }

  func render(request: IOSNativeTransferRequest, review: IOSNativeTransferReview) {
    title = "Review transfer"; addHeading("Review transfer", style: .title1)
    let nativeFrom = nativeAddress(request.signer.addressBytes)
    let nativeTo = nativeAddress(request.recipientBytes)
    addField("From", nativeFrom, mono: true)
    addField("To", nativeTo, mono: true)
    if let contact = request.contact { addNote("Saved label: \(contact.label) — not verified") }
    addField("Amount", review.amount)
    addField("Maximum fee", review.maximumFee)
    if let additionalL1Fee = review.additionalL1Fee {
      addField("L1 data fee", additionalL1Fee)
    }
    addField("Maximum total", review.maximumTotal)
    addField("Balance after", review.balanceAfter)
    if let fee = review.feeEdit {
      addHeading("Fees edited", style: .headline)
      addField("Original max base fee per gas", "\(fee.originalMaxBaseFeePerGas) wei", mono: true)
      addField("New max base fee per gas", "\(fee.newMaxBaseFeePerGas) wei", mono: true)
      addField("Original max priority fee per gas", "\(fee.originalMaxPriorityFeePerGas) wei", mono: true)
      addField("New max priority fee per gas", "\(fee.newMaxPriorityFeePerGas) wei", mono: true)
      addField("Original max fee per gas", "\(fee.originalMaxFeePerGas) wei", mono: true)
      addField("New max fee per gas", "\(fee.newMaxFeePerGas) wei", mono: true)
      addField("Original maximum execution fee", fee.originalMaximumNetworkFee, mono: true)
      addField("New maximum execution fee", fee.newMaximumNetworkFee, mono: true)
      addField("Original amount + execution fee", fee.originalMaximumTotal, mono: true)
      addField("New amount + execution fee", fee.newMaximumTotal, mono: true)
    }
    let detailsButton = makeButton("Transaction details", filled: false)
    detailsButton.contentHorizontalAlignment = .leading
    detailsButton.accessibilityHint = "Shows nonce and fee parameters"
    detailsButton.addTarget(self, action: #selector(showDetails), for: .touchUpInside)
    stack.addArrangedSubview(detailsButton); self.detailsButton = detailsButton
    let details = makeLabel("Network \(request.chain.name) · \(request.chain.id)\nValue (base units) \(request.value.decimal)\nNonce \(request.nonce.decimal)\nGas limit \(request.gasLimit.decimal)\nMax priority fee \(request.maxPriorityFeePerGas.decimal) wei\nMax fee per gas \(request.maxFeePerGas.decimal) wei", mono: true)
    details.backgroundColor = UIColor(red: 7.0 / 255.0, green: 10.0 / 255.0, blue: 8.0 / 255.0, alpha: 1); details.layer.cornerRadius = 0
    details.isAccessibilityElement = true; details.isHidden = true
    stack.addArrangedSubview(details); detailsLabel = details
    addField(
      "Network check (not a guarantee)",
      "RPC simulation reported success for proposed block \(request.simulationBlockNumber.decimal). This is not a guarantee."
    )
    if !review.warnings.isEmpty {
      addHeading("Warnings", style: .headline)
      warningAcknowledged = Array(repeating: false, count: review.warnings.count)
      for (index, warning) in review.warnings.enumerated() {
        let button = makeButton("☐ \(warning)", filled: false)
        button.contentHorizontalAlignment = .leading; button.tag = index
        button.accessibilityLabel = warning; button.accessibilityValue = "Not checked"
        button.addTarget(self, action: #selector(toggleWarning(_:)), for: .touchUpInside)
        warningChecks.append(button); stack.addArrangedSubview(button)
      }
    }
    let formatter = DateFormatter(); formatter.dateStyle = .medium; formatter.timeStyle = .medium
    addField("Expires", formatter.string(from: Date(timeIntervalSince1970: TimeInterval(request.evidenceExpiresAtMs) / 1_000)))
    let separator = UIView(); separator.backgroundColor = UIColor(red: 61.0 / 255.0, green: 73.0 / 255.0, blue: 63.0 / 255.0, alpha: 1)
    separator.heightAnchor.constraint(equalToConstant: 1).isActive = true; stack.addArrangedSubview(separator)
    let reject = makeButton("Reject", filled: false); reject.addTarget(self, action: #selector(reject), for: .touchUpInside); stack.addArrangedSubview(reject)
    let approve = makeButton("Sign transfer", filled: true); approve.addTarget(self, action: #selector(approve), for: .touchUpInside)
    stack.addArrangedSubview(approve); approveButton = approve; updateApproval()
    scheduleExpiry(request.evidenceExpiresAtMs)
    UIAccessibility.post(notification: .screenChanged, argument: stack.arrangedSubviews.first)
  }

  var approvalRequirementsSatisfied: Bool {
    IOSNativeTransferApprovalRequirements(warningAcknowledgements: warningAcknowledged).satisfied
  }
  func announceRequirements() { UIAccessibility.post(notification: .announcement, argument: "Acknowledge each warning before signing.") }
  func setWorking(_ working: Bool) { approveButton?.isEnabled = !working && approvalRequirementsSatisfied; warningChecks.forEach { $0.isEnabled = !working } }
  func clearRequestUI() { expiryTimer?.invalidate(); expiryTimer = nil; warningAcknowledged.removeAll(); warningChecks.removeAll(); detailsButton = nil; detailsLabel = nil; stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() } }

  private func addHeading(_ text: String, style: UIFont.TextStyle) { let label = makeLabel(text); let fallback = UIFont.preferredFont(forTextStyle: style); let base = UIFont(name: "Recursive-SansLinearStatic", size: fallback.pointSize) ?? fallback; label.font = UIFontMetrics(forTextStyle: style).scaledFont(for: base); label.accessibilityTraits = .header; stack.addArrangedSubview(label) }
  private func addField(_ heading: String, _ value: String, mono: Bool = false) { addHeading(heading, style: .caption1); stack.addArrangedSubview(makeLabel(value, mono: mono)) }
  private func addNote(_ text: String) { let label = makeLabel(text); label.textColor = UIColor(red: 221.0 / 255.0, green: 180.0 / 255.0, blue: 103.0 / 255.0, alpha: 1); stack.addArrangedSubview(label) }
  private func makeLabel(_ text: String, mono: Bool = false) -> UILabel { let label = UILabel(); label.text = text; label.textColor = UIColor(red: 242.0 / 255.0, green: 244.0 / 255.0, blue: 239.0 / 255.0, alpha: 1); label.numberOfLines = 0; label.lineBreakMode = .byCharWrapping; label.adjustsFontForContentSizeCategory = true; let base = mono ? (UIFont(name: "FiraCode-Regular", size: 14) ?? .monospacedSystemFont(ofSize: 14, weight: .regular)) : (UIFont(name: "Recursive-SansLinearStatic", size: 16) ?? .preferredFont(forTextStyle: .body)); label.font = UIFontMetrics(forTextStyle: mono ? .callout : .body).scaledFont(for: base); return label }
  private func makeButton(_ text: String, filled: Bool) -> UIButton { var config = filled ? UIButton.Configuration.filled() : .plain(); config.title = text; config.baseForegroundColor = filled ? UIColor(red: 18.0 / 255.0, green: 21.0 / 255.0, blue: 15.0 / 255.0, alpha: 1) : UIColor(red: 242.0 / 255.0, green: 244.0 / 255.0, blue: 239.0 / 255.0, alpha: 1); config.background.backgroundColor = filled ? UIColor(red: 135.0 / 255.0, green: 168.0 / 255.0, blue: 128.0 / 255.0, alpha: 1) : UIColor(red: 23.0 / 255.0, green: 29.0 / 255.0, blue: 25.0 / 255.0, alpha: 1); config.background.cornerRadius = filled ? 7 : 5; let button = UIButton(configuration: config); button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true; button.titleLabel?.numberOfLines = 0; button.titleLabel?.adjustsFontForContentSizeCategory = true; return button }
  private func nativeAddress(_ bytes: Data) -> String { "0x" + bytes.map { String(format: "%02x", $0) }.joined() }
  private func updateWarning(_ button: UIButton, text: String, checked: Bool) { var config = button.configuration; config?.title = "\(checked ? "☑︎" : "☐") \(text)"; button.configuration = config; button.accessibilityValue = checked ? "Checked" : "Not checked"; if checked { button.accessibilityTraits.insert(.selected) } else { button.accessibilityTraits.remove(.selected) } }
  private func updateApproval() { approveButton?.isEnabled = approvalRequirementsSatisfied; approveButton?.accessibilityHint = approvalRequirementsSatisfied ? "Signs the exact transfer shown" : "Acknowledge every warning first" }
  private func scheduleExpiry(_ milliseconds: Int64) { expiryTimer?.invalidate(); let interval = max(0, TimeInterval(milliseconds) / 1_000 - Date().timeIntervalSince1970); let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in self?.flow?.expiredWhileVisible() }; expiryTimer = timer; RunLoop.main.add(timer, forMode: .common) }
  @objc private func toggleWarning(_ sender: UIButton) { guard warningAcknowledged.indices.contains(sender.tag) else { return }; warningAcknowledged[sender.tag].toggle(); updateWarning(sender, text: sender.accessibilityLabel ?? "Warning", checked: warningAcknowledged[sender.tag]); updateApproval() }
  @objc private func showDetails() { detailsLabel?.isHidden = false; detailsButton?.isHidden = true; UIAccessibility.post(notification: .layoutChanged, argument: detailsLabel) }
  @objc private func reject() { flow?.rejectByUser() }
  @objc private func approve() { flow?.approve() }
}

private extension UnsafeRawBufferPointer { var nativeTransferUInt8BaseAddress: UnsafePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
private extension UnsafeMutableRawBufferPointer { var nativeTransferUInt8BaseAddress: UnsafeMutablePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
