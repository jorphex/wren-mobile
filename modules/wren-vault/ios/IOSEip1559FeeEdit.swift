import CoreFoundation
import Foundation

struct IOSEip1559FeeEditTransaction: Equatable, Sendable {
  let chainId: String
  let nonce: IOSUInt256
  let to: String
  let value: IOSUInt256
  let data: String
  let gasLimit: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  let unsignedSerialized: String
  var unsignedBytes: Data
  let fingerprint: String

  mutating func clear() {
    unsignedBytes.resetBytes(in: 0..<unsignedBytes.count)
    unsignedBytes.removeAll(keepingCapacity: false)
  }
}

struct IOSEip1559FeeEditProof: Sendable {
  let sourceOperationId: String
  let sourceProfile: String
  let sourcePreflightFingerprint: String
  var original: IOSEip1559FeeEditTransaction
  var edited: IOSEip1559FeeEditTransaction
  let maxBaseFeePerGas: IOSUInt256
  let observedAtMs: Int64
  let expiresAtMs: Int64
  let fingerprint: String
  private var sourceUnsignedBytes: Data
  private var sourceFingerprintBytes: Data
  private var preparationFingerprintBytes: Data

  mutating func clear() {
    original.clear(); edited.clear()
    sourceUnsignedBytes.resetBytes(in: 0..<sourceUnsignedBytes.count)
    sourceFingerprintBytes.resetBytes(in: 0..<sourceFingerprintBytes.count)
    preparationFingerprintBytes.resetBytes(in: 0..<preparationFingerprintBytes.count)
    sourceUnsignedBytes.removeAll(keepingCapacity: false)
    sourceFingerprintBytes.removeAll(keepingCapacity: false)
    preparationFingerprintBytes.removeAll(keepingCapacity: false)
  }
}

struct IOSEip1559FeeEditExpectation: Sendable {
  let profile: String
  let operationId: String
  let chainId: String
  let configFingerprint: String
  let signerId: String
  let signerAddress: String
  let nonce: IOSUInt256
  let to: String
  let value: IOSUInt256
  let data: String
  let gasLimit: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  let unsignedSerialized: String
  let evidenceExpiresAtMs: Int64
}

/// Dormant, fail-closed counterpart of the Android fee-edit proof boundary. The iOS capability
/// remains false, but its parser is kept reviewable and vector-tested so enabling it cannot fall
/// through to a weaker bridge shape later.
enum IOSEip1559FeeEditParser {
  static func parse(
    _ candidate: Any?,
    expected: IOSEip1559FeeEditExpectation,
    nowMs: Int64
  ) -> IOSEip1559FeeEditProof? {
    guard let root = record(candidate, rootKeys),
      root["kind"] as? String == "eip1559-fee-edit-preparation",
      root["phase"] as? String == "user-fees-prepared",
      safeInteger(root["schemaVersion"]) == 1,
      root["profile"] as? String == "eip1559-user-fee-edit-preparation-v1",
      exactBool(root["confirmable"]) == false,
      exactBool(root["signable"]) == false,
      exactBool(root["broadcastable"]) == false,
      let source = record(root["source"], sourceKeys),
      source["state"] as? String == "reviewing",
      source["profile"] as? String == expected.profile,
      (source["operationId"] as? String) != expected.operationId,
      source["chainId"] as? String == expected.chainId,
      source["configFingerprint"] as? String == expected.configFingerprint,
      source["signerId"] as? String == expected.signerId,
      source["signerAddress"] as? String == expected.signerAddress,
      let sourceOperationId = source["operationId"] as? String,
      matches(sourceOperationId, "^txop:[0-9a-f]{32}$"),
      let sourceProfile = source["profile"] as? String, profiles.contains(sourceProfile),
      let sourceChainId = source["chainId"] as? String, chains.contains(sourceChainId),
      let sourceConfig = hash(source["configFingerprint"]),
      let sourcePreflight = hash(source["preflightFingerprint"]),
      let sourceSignerId = source["signerId"] as? String,
      matches(sourceSignerId, "^local:[0-9a-f]{32}:0x[0-9a-f]{40}$"),
      let sourceSignerAddress = source["signerAddress"] as? String,
      IOSNativeTransferRequestParser.canonicalAddress(sourceSignerAddress),
      sourceSignerId.hasSuffix(":" + sourceSignerAddress.lowercased()),
      let sourceUnsigned = unsigned(source["unsignedTransaction"]),
      let sourceCreatedAt = safeTime(source["createdAt"]),
      let sourceUpdatedAt = safeTime(source["updatedAt"]), sourceUpdatedAt >= sourceCreatedAt,
      var original = parseTransaction(root["original"]),
      var edited = parseTransaction(root["edited"])
    else { return nil }

    var sourceUnsignedBytes = sourceUnsigned.bytes
    func reject() -> IOSEip1559FeeEditProof? {
      sourceUnsignedBytes.resetBytes(in: 0..<sourceUnsignedBytes.count)
      original.clear(); edited.clear()
      return nil
    }
    guard sourceUnsigned.text == original.unsignedSerialized,
      original.chainId == sourceChainId, original.chainId == edited.chainId,
      original.nonce == edited.nonce, original.to == edited.to,
      original.value == edited.value, original.data == edited.data,
      original.gasLimit == edited.gasLimit,
      original.unsignedSerialized != edited.unsignedSerialized,
      original.fingerprint != edited.fingerprint,
      (original.maxFeePerGas != edited.maxFeePerGas ||
        original.maxPriorityFeePerGas != edited.maxPriorityFeePerGas),
      (sourceProfile != "native-transfer-type2-v1" ||
        (original.value > .zero && original.data == "0x")),
      (sourceProfile != "erc20-transfer-type2-v1" ||
        (original.value == .zero && matches(original.data, erc20TransferPattern))),
      let fees = record(root["fees"], feeKeys),
      fees["policy"] as? String == "user-override",
      let maxBase = uint(fees["maxBaseFeePerGas"]),
      let maxPriority = uint(fees["maxPriorityFeePerGas"]),
      let maxFee = uint(fees["maxFeePerGas"]), maxFee > .zero,
      maxPriority <= maxFee, maxFee.subtracting(maxPriority) == maxBase,
      edited.maxFeePerGas == maxFee, edited.maxPriorityFeePerGas == maxPriority,
      let observedAt = safeTime(root["observedAtMs"]),
      let expiresAt = safeTime(root["expiresAtMs"]),
      nowMs >= 0, observedAt >= sourceUpdatedAt, expiresAt > observedAt,
      expiresAt - observedAt <= maximumTTL, nowMs < expiresAt,
      expected.evidenceExpiresAtMs <= expiresAt
    else { return reject() }

    let sourceFingerprint = framed([
      "wren.eip1559-fee-edit.source.v1", sourceOperationId, sourceProfile, sourceChainId,
      sourceConfig, sourcePreflight, sourceSignerId, sourceSignerAddress, sourceUnsigned.text,
      "reviewing", String(sourceCreatedAt), String(sourceUpdatedAt),
    ])
    guard let suppliedSourceFingerprint = hash(root["sourceFingerprint"]),
      let suppliedFingerprint = hash(root["fingerprint"])
    else { return reject() }
    let preparationFingerprint = framed([
      "wren.eip1559-fee-edit.preparation.v1", "eip1559-user-fee-edit-preparation-v1",
      sourceFingerprint, original.fingerprint, edited.fingerprint, maxBase.decimal,
      maxPriority.decimal, maxFee.decimal, String(observedAt), String(expiresAt),
    ])
    guard suppliedSourceFingerprint == sourceFingerprint,
      suppliedFingerprint == preparationFingerprint,
      edited.chainId == expected.chainId, edited.nonce == expected.nonce,
      edited.to == expected.to, edited.value == expected.value, edited.data == expected.data,
      edited.gasLimit == expected.gasLimit, edited.maxFeePerGas == expected.maxFeePerGas,
      edited.maxPriorityFeePerGas == expected.maxPriorityFeePerGas,
      edited.unsignedSerialized == expected.unsignedSerialized,
      let sourceFingerprintBytes = decodeHex(suppliedSourceFingerprint),
      let preparationFingerprintBytes = decodeHex(suppliedFingerprint)
    else { return reject() }
    return IOSEip1559FeeEditProof(
      sourceOperationId: sourceOperationId, sourceProfile: sourceProfile,
      sourcePreflightFingerprint: sourcePreflight, original: original, edited: edited,
      maxBaseFeePerGas: maxBase, observedAtMs: observedAt, expiresAtMs: expiresAt,
      fingerprint: suppliedFingerprint, sourceUnsignedBytes: sourceUnsignedBytes,
      sourceFingerprintBytes: sourceFingerprintBytes,
      preparationFingerprintBytes: preparationFingerprintBytes
    )
  }

  private static func parseTransaction(_ candidate: Any?) -> IOSEip1559FeeEditTransaction? {
    guard let value = record(candidate, transactionKeys),
      value["type"] as? String == "eip1559",
      let chainId = value["chainId"] as? String, chains.contains(chainId),
      let nonce = uint(value["nonce"]), nonce.exactUInt64.map({ $0 <= 9_007_199_254_740_991 }) == true,
      let to = value["to"] as? String, IOSNativeTransferRequestParser.canonicalAddress(to),
      let amount = uint(value["value"]),
      let data = value["data"] as? String, data.utf8.count <= 1_538,
      data.utf8.count % 2 == 0, matches(data, "^0x(?:[0-9a-f]{2})*$"),
      let gas = uint(value["gasLimit"]), let gas64 = gas.exactUInt64,
      (1...12_500_000).contains(gas64),
      let maximum = uint(value["maxFeePerGas"]), let maximum64 = maximum.exactUInt64,
      maximum > .zero, maximum64 <= 9_999_000_000_000,
      let priority = uint(value["maxPriorityFeePerGas"]), priority <= maximum,
      let accessList = value["accessList"] as? [Any], accessList.isEmpty,
      let encoded = unsigned(value["unsignedSerialized"]),
      let maximumNetworkFee = maximum.multiplied(by: gas64),
      amount.adding(maximumNetworkFee) != nil,
      let fingerprint = hash(value["fingerprint"])
    else { return nil }
    let expectedFingerprint = framed([
      "wren.eip1559-fee-edit.transaction.v1", chainId, nonce.decimal, to, amount.decimal, data,
      gas.decimal, maximum.decimal, priority.decimal, "access-list:empty", encoded.text,
    ])
    guard expectedFingerprint == fingerprint else { return nil }
    return IOSEip1559FeeEditTransaction(
      chainId: chainId, nonce: nonce, to: to, value: amount, data: data, gasLimit: gas,
      maxFeePerGas: maximum, maxPriorityFeePerGas: priority,
      unsignedSerialized: encoded.text, unsignedBytes: encoded.bytes, fingerprint: fingerprint
    )
  }

  private static func record(_ value: Any?, _ keys: Set<String>) -> [String: Any]? {
    guard let value = value as? [String: Any], Set(value.keys) == keys else { return nil }
    return value
  }

  private static func uint(_ value: Any?) -> IOSUInt256? {
    guard let text = value as? String else { return nil }
    return IOSUInt256(decimal: text, maximumDigits: 78)
  }

  private static func unsigned(_ value: Any?) -> (text: String, bytes: Data)? {
    guard let text = value as? String, (4...2_050).contains(text.utf8.count),
      text.utf8.count % 2 == 0, matches(text, "^0x02[0-9a-f]+$"),
      let bytes = decodeHex(text)
    else { return nil }
    return (text, bytes)
  }

  private static func safeTime(_ value: Any?) -> Int64? {
    guard let result = safeInteger(value), (1...8_640_000_000_000_000).contains(result) else { return nil }
    return result
  }

  private static func safeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double.rounded() == double,
      abs(double) <= 9_007_199_254_740_991
    else { return nil }
    return Int64(double)
  }

  private static func exactBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  private static func hash(_ value: Any?) -> String? {
    guard let value = value as? String, matches(value, "^0x[0-9a-f]{64}$") else { return nil }
    return value
  }

  private static func decodeHex(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count % 2 == 0 else { return nil }
    let characters = Array(value.dropFirst(2).utf8)
    var output = Data(capacity: characters.count / 2)
    for index in stride(from: 0, to: characters.count, by: 2) {
      guard let high = hexNibble(characters[index]), let low = hexNibble(characters[index + 1]) else { return nil }
      output.append((high << 4) | low)
    }
    return output
  }

  private static func hexNibble(_ value: UInt8) -> UInt8? {
    if (48...57).contains(value) { return value - 48 }
    if (97...102).contains(value) { return value - 87 }
    return nil
  }

  private static func framed(_ fields: [String]) -> String {
    var output = Data()
    for field in fields {
      let bytes = Data(field.utf8)
      var count = UInt32(bytes.count).bigEndian
      Swift.withUnsafeBytes(of: &count) { output.append(contentsOf: $0) }
      output.append(bytes)
    }
    return "0x" + IOSKeccak256.hash(output).map { String(format: "%02x", $0) }.joined()
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
  }

  private static let rootKeys: Set<String> = [
    "kind", "phase", "schemaVersion", "profile", "confirmable", "signable", "broadcastable",
    "source", "sourceFingerprint", "original", "edited", "fees", "observedAtMs", "expiresAtMs",
    "fingerprint",
  ]
  private static let sourceKeys: Set<String> = [
    "operationId", "profile", "chainId", "configFingerprint", "preflightFingerprint", "signerId",
    "signerAddress", "unsignedTransaction", "state", "createdAt", "updatedAt",
  ]
  private static let transactionKeys: Set<String> = [
    "type", "chainId", "nonce", "to", "value", "data", "gasLimit", "maxFeePerGas",
    "maxPriorityFeePerGas", "accessList", "unsignedSerialized", "fingerprint",
  ]
  private static let feeKeys: Set<String> = [
    "policy", "maxBaseFeePerGas", "maxPriorityFeePerGas", "maxFeePerGas",
  ]
  private static let profiles: Set<String> = [
    "native-transfer-type2-v1", "single-contract-call-type2-v1", "erc20-transfer-type2-v1",
  ]
  private static let chains: Set<String> = ["eip155:1", "eip155:11155111"]
  private static let erc20TransferPattern =
    "^0xa9059cbb000000000000000000000000(?!0000000000000000000000000000000000000000)[0-9a-f]{40}(?!0{64})[0-9a-f]{64}$"
  private static let maximumTTL: Int64 = 60_000
}
