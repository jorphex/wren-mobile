import CoreFoundation
import Foundation
import UIKit

/// Exact two-word calldata only; no claim about the contract's implementation.
struct IOSTokenAuthorization {
  let spender: String
  let amount: String
  let isOperator: Bool
  let riskFlag: UInt8

  static func parse(_ hex: String) -> IOSTokenAuthorization? {
    guard hex.hasPrefix("0x"), hex.count == 138 else { return nil }
    let characters = Array(hex.dropFirst(2))
    var bytes = [UInt8]()
    for index in stride(from: 0, to: characters.count, by: 2) {
      guard let byte = UInt8(String(characters[index...index + 1]), radix: 16) else { return nil }
      bytes.append(byte)
    }
    return parse(Data(bytes))
  }

  static func parse(_ data: Data) -> IOSTokenAuthorization? {
    guard data.count == 68, data[4..<16].allSatisfy({ $0 == 0 }) else { return nil }
    let selector = data.prefix(4).map { String(format: "%02x", $0) }.joined()
    let amountBytes = data.subdata(in: 36..<68)
    let amount = IOSUInt256(bigEndian: amountBytes).decimal
    guard selector == "095ea7b3" || (selector == "a22cb465" && (amount == "0" || amount == "1")) else { return nil }
    let isOperator = selector == "a22cb465"
    let risk: UInt8 = isOperator && amount == "1" ? 64 : (!isOperator && amountBytes.allSatisfy({ $0 == 255 }) ? 32 : 0)
    return IOSTokenAuthorization(spender: "0x" + data[16..<36].map { String(format: "%02x", $0) }.joined(),
      amount: amount, isOperator: isOperator, riskFlag: risk)
  }

  func title(chainId: String, token: String) -> String {
    if !isOperator && IOSReviewedTokenPresentationCatalog.amount(chainId: chainId, contractAddress: token, baseUnits: "0") == nil { return "Review approval call" }
    if isOperator { return amount == "1" ? "Allow operator access" : "Revoke operator access" }
    return amount == "0" ? "Revoke token allowance" : riskFlag == 32 ? "Allow unlimited token access" : "Set token allowance"
  }

  var acknowledgement: String? {
    if riskFlag == 32 { return "I understand a maximum approval can grant unlimited token access." }
    if riskFlag == 64 { return "I understand this requests operator access to all assets in this contract." }
    return nil
  }
}

struct IOSContractCallSigner: Sendable {
  let id: String
  let vaultId: String
  let accountType: String
  let address: String
  var addressBytes: Data
  let derivationPath: String?
}

struct IOSContractCallChain: Sendable {
  let id: String
  let name: String
  let testnet: Bool
  let symbol: String
}

enum IOSContractCallAdditionalFee: Equatable, Sendable {
  case none
  case opStackL1Fee(l1Fee: IOSUInt256, oracle: String, unsignedTransaction: String)

  var l1Fee: IOSUInt256 {
    switch self {
    case .none: return .zero
    case .opStackL1Fee(let l1Fee, _, _): return l1Fee
    }
  }

  var fingerprintFields: [String] {
    switch self {
    case .none:
      return ["additional-fee", "none", "0"]
    case .opStackL1Fee(let l1Fee, let oracle, let unsignedTransaction):
      return ["additional-fee", "op-stack-l1-fee", l1Fee.decimal, oracle, unsignedTransaction]
    }
  }
}

struct IOSContractCallRequest: Sendable {
  let operationId: String
  let intentIdentity: String
  let intentFingerprint: String
  let intentExpiresAtMs: Int64
  let preflightFingerprint: String
  let configFingerprint: String
  var signer: IOSContractCallSigner
  let chain: IOSContractCallChain
  var target: Data
  let targetAddress: String
  let chainId: IOSUInt256
  let nonce: IOSUInt256
  let value: IOSUInt256
  let gasLimit: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  var calldata: Data
  let calldataHex: String
  var unsignedTransaction: Data
  var targetCode: Data
  let anchorNumber: UInt64
  let anchorHash: String
  let anchorGasLimit: UInt64
  let anchoredBalance: IOSUInt256
  let pendingBalance: IOSUInt256
  let gasEstimated: UInt64
  let nextBaseFeePerGas: UInt64
  let simulationBlockNumber: UInt64
  let simulationBlockHash: String
  let simulationParentHash: String
  let simulationGasUsed: UInt64
  let observedAtMs: Int64
  let evaluatedAtMs: Int64
  let evidenceExpiresAtMs: Int64
  let createdAtMs: Int64
  let additionalFee: IOSContractCallAdditionalFee?
  var feeEdit: IOSEip1559FeeEditProof? = nil

  mutating func clearBuffers() {
    // These are public transaction/evidence bytes held by value-semantic Data.
    // Clearing is best-effort hygiene, not a deterministic wipe guarantee.
    signer.addressBytes.resetBytes(in: 0..<signer.addressBytes.count)
    target.resetBytes(in: 0..<target.count)
    calldata.resetBytes(in: 0..<calldata.count)
    unsignedTransaction.resetBytes(in: 0..<unsignedTransaction.count)
    targetCode.resetBytes(in: 0..<targetCode.count)
    signer.addressBytes.removeAll(keepingCapacity: false)
    target.removeAll(keepingCapacity: false)
    calldata.removeAll(keepingCapacity: false)
    unsignedTransaction.removeAll(keepingCapacity: false)
    targetCode.removeAll(keepingCapacity: false)
    feeEdit?.clear()
  }
}

enum IOSContractCallRequestParser {
  private enum Rail: Equatable { case generic; case fixedEarn }
  private struct AdditionalFeeParse { let value: IOSContractCallAdditionalFee? }
  private static let rootKeys: Set<String> = ["kind", "phase", "profile", "confirmable", "operationId", "intent", "signer", "chain", "transaction", "reviewEvidence", "preflightFingerprint", "configFingerprint", "observedAtMs", "evaluatedAtMs", "evidenceExpiresAtMs", "createdAtMs"]
  private static let intentKeys: Set<String> = ["identity", "fingerprint", "expiresAtMs", "account", "chainId", "call"]
  private static let callKeys: Set<String> = ["to", "value", "data"]
  private static let signerKeys: Set<String> = ["id", "type", "address", "vaultId", "derivationPath"]
  private static let chainKeys: Set<String> = ["id", "name", "testnet", "currency"]
  private static let currencyKeys: Set<String> = ["symbol", "decimals"]
  private static let transactionKeys: Set<String> = ["type", "chainId", "nonce", "to", "value", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "data", "accessList", "unsignedSerialized"]
  private static let evidenceKeys: Set<String> = ["anchor", "balances", "nonces", "gasEstimated", "nextBaseFeePerGas", "code", "simulation"]
  private static let anchorKeys: Set<String> = ["number", "hash", "gasLimit"]
  private static let pairKeys: Set<String> = ["anchored", "pending"]
  private static let codeKeys: Set<String> = ["sender", "target"]
  private static let simulationKeys: Set<String> = ["blockNumber", "blockHash", "parentHash", "gasUsed", "callCount", "succeeded"]
  private static let maxSafe: Int64 = 9_007_199_254_740_991
  private static let maxDate: Int64 = 8_640_000_000_000_000
  private static let maxTTL: Int64 = 60_000
  private static let maxGas: UInt64 = 12_500_000
  private static let maxFee: UInt64 = 9_999_000_000_000

  static var currentTimeMs: Int64 {
    Int64((Date().timeIntervalSince1970 * 1_000).rounded(.down))
  }

  static func parse(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSContractCallRequest? {
    parse(value, rail: .generic, nowMs: nowMs)
  }

  static func parseFixedEarn(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSContractCallRequest? {
    parse(value, rail: .fixedEarn, nowMs: nowMs)
  }

  private static func parse(
    _ value: [String: Any], rail: Rail, nowMs: Int64
  ) -> IOSContractCallRequest? {
    guard Set(value.keys) == rootKeys,
      value["kind"] as? String == "contractCall",
      value["phase"] as? String == "contract-call-signing-request",
      value["profile"] as? String == "single-contract-call-type2-v1",
      exactBool(value["confirmable"]) == false,
      let operationId = value["operationId"] as? String, operationId.utf8.count == 37,
      matches(operationId, "^txop:[0-9a-f]{32}$"),
      let intent = record(value["intent"], keys: intentKeys),
      let intentCall = record(intent["call"], keys: callKeys),
      let intentIdentity = intent["identity"] as? String,
      (1...256).contains(intentIdentity.utf8.count),
      matches(intentIdentity, "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$"),
      let intentFingerprint = hash(intent["fingerprint"]),
      let intentExpiry = safeInteger(intent["expiresAtMs"]),
      let signerRecord = record(value["signer"], keys: signerKeys),
      let signer = parseSigner(signerRecord),
      intent["account"] as? String == signer.address,
      let chainRecord = record(value["chain"], keys: chainKeys),
      let chain = parseChain(chainRecord, rail: rail), intent["chainId"] as? String == chain.id,
      let targetAddress = intentCall["to"] as? String,
      IOSNativeTransferRequestParser.canonicalAddress(targetAddress),
      let target = decodeAddress(targetAddress),
      let intentValue = decimal(intentCall["value"], digits: 78),
      let intentDataHex = intentCall["data"] as? String,
      let intentData = lowerHex(intentDataHex, maximum: 768, allowEmpty: true),
      let transaction = record(value["transaction"], keys: transactionKeys),
      let fields = parseTransaction(transaction, chain: chain),
      fields.targetAddress == targetAddress, fields.value == intentValue,
      fields.calldata == intentData,
      let evidence = value["reviewEvidence"] as? [String: Any],
      Set(evidence.keys) == expectedEvidenceKeys(
        rail: rail, chain: chain, hasFeeEdit: evidence.keys.contains("feeEdit")
      ),
      let additionalFeeParse = parseAdditionalFee(
        evidence["additionalFee"], rail: rail, chain: chain,
        unsignedTransaction: fields.unsigned,
        unsignedTransactionHex: transaction["unsignedSerialized"] as? String
      ),
      let anchor = record(evidence["anchor"], keys: anchorKeys),
      let balances = record(evidence["balances"], keys: pairKeys),
      let nonces = record(evidence["nonces"], keys: pairKeys),
      let code = record(evidence["code"], keys: codeKeys),
      let simulation = record(evidence["simulation"], keys: simulationKeys),
      let anchorNumber = uint64(anchor["number"], digits: 20),
      let anchorHash = hash(anchor["hash"]),
      let anchorGasLimit = uint64(anchor["gasLimit"], digits: 20), anchorGasLimit > 0,
      let anchoredBalance = decimal(balances["anchored"], digits: 78),
      let pendingBalance = decimal(balances["pending"], digits: 78),
      let anchoredNonce = uint64(nonces["anchored"], digits: 20),
      let pendingNonce = uint64(nonces["pending"], digits: 20),
      anchoredNonce == pendingNonce, IOSUInt256(limbs: [pendingNonce, 0, 0, 0]) == fields.nonce,
      let gasEstimated = uint64(evidence["gasEstimated"], digits: 20), gasEstimated > 0,
      let nextBaseFee = uint64(evidence["nextBaseFeePerGas"], digits: 78), nextBaseFee <= maxFee,
      code["sender"] as? String == "0x", let targetCodeHex = code["target"] as? String,
      let targetCode = lowerHex(targetCodeHex, maximum: 24_576, allowEmpty: false),
      let simulationBlock = uint64(simulation["blockNumber"], digits: 20),
      anchorNumber < UInt64.max, simulationBlock == anchorNumber + 1,
      let simulationBlockHash = hash(simulation["blockHash"]),
      let simulationParentHash = hash(simulation["parentHash"]), simulationParentHash == anchorHash,
      let simulationGas = uint64(simulation["gasUsed"], digits: 20), simulationGas > 0,
      safeInteger(simulation["callCount"]) == 1, exactBool(simulation["succeeded"]) == true,
      let preflightFingerprint = hash(value["preflightFingerprint"]),
      let configFingerprint = hash(value["configFingerprint"]),
      let observedAt = safeInteger(value["observedAtMs"]),
      let evaluatedAt = safeInteger(value["evaluatedAtMs"]),
      let expiresAt = safeInteger(value["evidenceExpiresAtMs"]),
      let createdAt = safeInteger(value["createdAtMs"]),
      nowMs >= 0, observedAt >= 0, observedAt <= evaluatedAt, evaluatedAt <= createdAt,
      createdAt <= nowMs, createdAt < expiresAt, expiresAt <= intentExpiry,
      intentExpiry <= maxDate,
      expiresAt > observedAt, expiresAt - observedAt <= maxTTL,
      gasEstimated <= min(anchorGasLimit, maxGas),
      let expectedGas = paddedGas(estimate: gasEstimated, blockLimit: anchorGasLimit),
      expectedGas == fields.gasLimit.exactUInt64,
      simulationGas <= expectedGas,
      let priority = fields.maxPriorityFeePerGas.exactUInt64,
      let maximum = fields.maxFeePerGas.exactUInt64,
      let derivedFee = derivedMaximumFee(nextBaseFee: nextBaseFee, priority: priority),
      (evidence.keys.contains("feeEdit") || derivedFee == maximum), maximum <= maxFee,
      let maximumFee = fields.maxFeePerGas.multiplied(by: expectedGas),
      let valueAndNetworkFee = fields.value.adding(maximumFee),
      let maximumCost = valueAndNetworkFee.adding(additionalFeeParse.value?.l1Fee ?? .zero),
      let minimumBalance = min(anchoredBalance, pendingBalance),
      minimumBalance >= maximumCost
    else { return nil }

    let feeEdit: IOSEip1559FeeEditProof?
    if let candidate = evidence["feeEdit"] {
      guard let parsed = IOSEip1559FeeEditParser.parse(
        candidate,
        expected: IOSEip1559FeeEditExpectation(
          profile: "single-contract-call-type2-v1", operationId: operationId,
          chainId: chain.id, configFingerprint: configFingerprint,
          signerId: signer.id, signerAddress: signer.address,
          nonce: fields.nonce, to: targetAddress, value: fields.value, data: fields.calldataHex,
          gasLimit: fields.gasLimit, maxFeePerGas: fields.maxFeePerGas,
          maxPriorityFeePerGas: fields.maxPriorityFeePerGas,
          unsignedSerialized: "0x" + fields.unsigned.map { String(format: "%02x", $0) }.joined(),
          evidenceExpiresAtMs: expiresAt
        ),
        nowMs: nowMs
      ) else { return nil }
      feeEdit = parsed
    } else { feeEdit = nil }
    return IOSContractCallRequest(
      operationId: operationId, intentIdentity: intentIdentity,
      intentFingerprint: intentFingerprint, intentExpiresAtMs: intentExpiry,
      preflightFingerprint: preflightFingerprint,
      configFingerprint: configFingerprint, signer: signer, chain: chain,
      target: target, targetAddress: targetAddress, chainId: fields.chainId,
      nonce: fields.nonce, value: fields.value, gasLimit: fields.gasLimit,
      maxFeePerGas: fields.maxFeePerGas, maxPriorityFeePerGas: fields.maxPriorityFeePerGas,
      calldata: fields.calldata, calldataHex: fields.calldataHex,
      unsignedTransaction: fields.unsigned, targetCode: targetCode,
      anchorNumber: anchorNumber, anchorHash: anchorHash, anchorGasLimit: anchorGasLimit,
      anchoredBalance: anchoredBalance, pendingBalance: pendingBalance,
      gasEstimated: gasEstimated, nextBaseFeePerGas: nextBaseFee,
      simulationBlockNumber: simulationBlock, simulationBlockHash: simulationBlockHash,
      simulationParentHash: simulationParentHash,
      simulationGasUsed: simulationGas, observedAtMs: observedAt,
      evaluatedAtMs: evaluatedAt, evidenceExpiresAtMs: expiresAt, createdAtMs: createdAt,
      additionalFee: additionalFeeParse.value,
      feeEdit: feeEdit
    )
  }

  private struct TransactionFields {
    let targetAddress: String; let chainId: IOSUInt256; let nonce: IOSUInt256
    let value: IOSUInt256; let gasLimit: IOSUInt256; let maxFeePerGas: IOSUInt256
    let maxPriorityFeePerGas: IOSUInt256; let calldataHex: String; let calldata: Data
    let unsigned: Data
  }

  private static func parseTransaction(_ value: [String: Any], chain: IOSContractCallChain) -> TransactionFields? {
    guard value["type"] as? String == "eip1559",
      let chainText = value["chainId"] as? String, chainText == String(chain.id.dropFirst(7)),
      let chainId = decimal(chainText, digits: 8), chainId > .zero,
      let nonce = decimal(value["nonce"], digits: 16), nonce.exactUInt64.map({ $0 <= UInt64(maxSafe) }) == true,
      let targetAddress = value["to"] as? String, IOSNativeTransferRequestParser.canonicalAddress(targetAddress),
      let amount = decimal(value["value"], digits: 78),
      let gas = decimal(value["gasLimit"], digits: 8), gas.exactUInt64.map({ (1...maxGas).contains($0) }) == true,
      let maximum = decimal(value["maxFeePerGas"], digits: 78), maximum.exactUInt64.map({ $0 <= maxFee }) == true,
      let priority = decimal(value["maxPriorityFeePerGas"], digits: 78), priority <= maximum,
      let calldataHex = value["data"] as? String,
      let calldata = lowerHex(calldataHex, maximum: 768, allowEmpty: true),
      // Count the Objective-C collection without bridging or enumerating any elements.
      let accessList = value["accessList"] as? NSArray, accessList.count == 0,
      let unsignedHex = value["unsignedSerialized"] as? String,
      let unsigned = lowerHex(unsignedHex, maximum: 1_024, allowEmpty: false), unsigned.first == 2
    else { return nil }
    return TransactionFields(targetAddress: targetAddress, chainId: chainId, nonce: nonce,
      value: amount, gasLimit: gas, maxFeePerGas: maximum, maxPriorityFeePerGas: priority,
      calldataHex: calldataHex, calldata: calldata, unsigned: unsigned)
  }

  private static func parseSigner(_ value: [String: Any]) -> IOSContractCallSigner? {
    guard let vaultId = value["vaultId"] as? String, vaultId.utf8.count == 32,
      matches(vaultId, "^[0-9a-f]{32}$"),
      let type = value["type"] as? String, type == "seed" || type == "private-key",
      let address = value["address"] as? String, IOSNativeTransferRequestParser.canonicalAddress(address),
      let addressBytes = decodeAddress(address), let id = value["id"] as? String,
      id.utf8.count == 81,
      id == "local:\(vaultId):\(address.lowercased())"
    else { return nil }
    let path: String?
    if type == "seed" {
      guard let candidate = value["derivationPath"] as? String, canonicalPath(candidate) else { return nil }
      path = candidate
    } else { guard value["derivationPath"] is NSNull else { return nil }; path = nil }
    return IOSContractCallSigner(id: id, vaultId: vaultId, accountType: type,
      address: address, addressBytes: addressBytes, derivationPath: path)
  }

  private static func paddedGas(estimate: UInt64, blockLimit: UInt64) -> UInt64? {
    let multiplied = estimate.multipliedReportingOverflow(by: 3)
    guard !multiplied.overflow else { return nil }
    let added = multiplied.partialValue.addingReportingOverflow(1)
    guard !added.overflow else { return nil }
    return min(added.partialValue / 2, min(blockLimit, maxGas))
  }

  private static func derivedMaximumFee(nextBaseFee: UInt64, priority: UInt64) -> UInt64? {
    let multiplied = nextBaseFee.multipliedReportingOverflow(by: 81)
    guard !multiplied.overflow else { return nil }
    let rounded = multiplied.partialValue.addingReportingOverflow(63)
    guard !rounded.overflow else { return nil }
    let base = rounded.partialValue / 64
    let total = base.addingReportingOverflow(priority)
    return total.overflow ? nil : total.partialValue
  }

  private static func parseChain(_ value: [String: Any], rail: Rail) -> IOSContractCallChain? {
    guard let currency = record(value["currency"], keys: currencyKeys),
      let id = value["id"] as? String, let name = value["name"] as? String,
      let testnet = exactBool(value["testnet"]), let symbol = currency["symbol"] as? String,
      safeInteger(currency["decimals"]) == 18
    else { return nil }
    if id == "eip155:1", name == "Mainnet", !testnet, symbol == "ETH" {
      return IOSContractCallChain(id: id, name: name, testnet: false, symbol: symbol)
    }
    if rail == .generic, id == "eip155:11155111", name == "Sepolia", testnet, symbol == "sepETH" {
      return IOSContractCallChain(id: id, name: name, testnet: true, symbol: symbol)
    }
    if id == "eip155:8453", name == "Base", !testnet, symbol == "ETH" {
      return IOSContractCallChain(id: id, name: name, testnet: false, symbol: symbol)
    }
    if rail == .fixedEarn, id == "eip155:747474", name == "Katana", !testnet, symbol == "ETH" {
      return IOSContractCallChain(id: id, name: name, testnet: false, symbol: symbol)
    }
    return nil
  }

  private static func expectedEvidenceKeys(
    rail: Rail, chain: IOSContractCallChain, hasFeeEdit: Bool
  ) -> Set<String> {
    var keys = evidenceKeys
    if rail == .fixedEarn || chain.id == "eip155:8453" { keys.insert("additionalFee") }
    if rail == .generic, hasFeeEdit { keys.insert("feeEdit") }
    return keys
  }

  private static func parseAdditionalFee(
    _ candidate: Any?, rail: Rail, chain: IOSContractCallChain,
    unsignedTransaction: Data, unsignedTransactionHex: String?
  ) -> AdditionalFeeParse? {
    guard rail == .fixedEarn || chain.id == "eip155:8453" else {
      return candidate == nil ? AdditionalFeeParse(value: nil) : nil
    }
    guard let value = candidate as? [String: Any], let kind = value["kind"] as? String else {
      return nil
    }
    if kind == "none" {
      guard Set(value.keys) == Set(["kind", "l1Fee"]), value["l1Fee"] as? String == "0",
        chain.id == "eip155:1" || chain.id == "eip155:747474"
      else { return nil }
      return AdditionalFeeParse(value: .none)
    }
    guard kind == "op-stack-l1-fee", chain.id == "eip155:8453",
      Set(value.keys) == Set(["kind", "l1Fee", "oracle", "unsignedTransaction"]),
      value["oracle"] as? String == "0x420000000000000000000000000000000000000F",
      let l1Fee = decimal(value["l1Fee"], digits: 78),
      let encoded = value["unsignedTransaction"] as? String,
      encoded == unsignedTransactionHex,
      lowerHex(encoded, maximum: 1_024, allowEmpty: false) == unsignedTransaction
    else { return nil }
    return AdditionalFeeParse(value: .opStackL1Fee(
      l1Fee: l1Fee, oracle: "0x420000000000000000000000000000000000000F",
      unsignedTransaction: encoded
    ))
  }

  private static func record(_ value: Any?, keys: Set<String>) -> [String: Any]? {
    guard let record = value as? [String: Any], Set(record.keys) == keys else { return nil }
    return record
  }
  private static func exactBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }
  private static func safeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let numberValue = number.doubleValue
    guard numberValue.isFinite, numberValue.rounded(.towardZero) == numberValue,
      numberValue >= 0, numberValue <= Double(maxDate) else { return nil }
    return Int64(numberValue)
  }
  private static func decimal(_ value: Any?, digits: Int) -> IOSUInt256? {
    guard let text = value as? String else { return nil }
    return IOSUInt256(decimal: text, maximumDigits: digits)
  }
  private static func uint64(_ value: Any?, digits: Int) -> UInt64? { decimal(value, digits: digits)?.exactUInt64 }
  private static func hash(_ value: Any?) -> String? {
    guard let text = value as? String, text.utf8.count == 66,
      matches(text, "^0x[0-9a-f]{64}$") else { return nil }
    return text
  }
  private static func lowerHex(_ value: String, maximum: Int, allowEmpty: Bool) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count >= 2,
      value.utf8.count <= 2 + maximum * 2, value.utf8.count.isMultiple(of: 2) else { return nil }
    let digits = value.dropFirst(2)
    guard (allowEmpty || !digits.isEmpty), digits.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
    var output = Data(capacity: digits.utf8.count / 2); var index = digits.startIndex
    while index < digits.endIndex { let next = digits.index(index, offsetBy: 2); guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }; output.append(byte); index = next }
    return output
  }
  private static func decodeAddress(_ value: String) -> Data? {
    guard value.utf8.count == 42 else { return nil }
    let digits = value.dropFirst(2); var output = Data(capacity: 20); var index = digits.startIndex
    while index < digits.endIndex { let next = digits.index(index, offsetBy: 2); guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }; output.append(byte); index = next }
    return output
  }
  private static func canonicalPath(_ value: String) -> Bool {
    guard (3...128).contains(value.utf8.count), value.hasPrefix("m/") else { return false }
    return value.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false).allSatisfy { segment in
      var digits = segment; if digits.last == "'" { digits = digits.dropLast() }
      return !digits.isEmpty && (digits == "0" || digits.first != "0") &&
        digits.utf8.allSatisfy({ (48...57).contains($0) }) && UInt64(digits).map({ $0 <= 0x7fff_ffff }) == true
    }
  }
  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
  }
}

struct IOSContractCallAnalysis: Equatable, Sendable {
  var wireBytes: Data
  let chainId: IOSUInt256; let nonce: IOSUInt256; let maxPriorityFeePerGas: IOSUInt256
  let maxFeePerGas: IOSUInt256; let gasLimit: IOSUInt256; let value: IOSUInt256
  var destination: Data; var calldataHash: Data; var targetCodeHash: Data
  var digest: Data; var reviewCommitment: Data; let riskFlags: UInt8; let targetClass: UInt8
  mutating func clearBuffers() {
    wireBytes.resetBytes(in: 0..<wireBytes.count); destination.resetBytes(in: 0..<destination.count)
    calldataHash.resetBytes(in: 0..<calldataHash.count); targetCodeHash.resetBytes(in: 0..<targetCodeHash.count)
    digest.resetBytes(in: 0..<digest.count); reviewCommitment.resetBytes(in: 0..<reviewCommitment.count)
    wireBytes.removeAll(); destination.removeAll(); calldataHash.removeAll(); targetCodeHash.removeAll()
    digest.removeAll(); reviewCommitment.removeAll()
  }
}

enum IOSContractCallAnalyzer {
  static func analyze(
    _ request: IOSContractCallRequest,
    verifyPreflightFingerprint: Bool = true
  ) -> IOSContractCallAnalysis? {
    var output = Data(count: 1_116)
    let status = request.unsignedTransaction.withUnsafeBytes { unsigned in
      request.targetCode.withUnsafeBytes { targetCode in
        output.withUnsafeMutableBytes { result in
          wren_contract_call_analyze(
            unsigned.contractCallUInt8BaseAddress, unsigned.count, nil, 0,
            targetCode.contractCallUInt8BaseAddress, targetCode.count,
            result.contractCallMutableUInt8BaseAddress, result.count
          )
        }
      }
    }
    guard status == 0, var decoded = decode(output, request: request) else {
      output.resetBytes(in: 0..<output.count); return nil
    }
    guard (!verifyPreflightFingerprint || IOSContractCallFingerprint.matches(request: request, analysis: decoded)),
      validatesFeeEditSource(request: request, edited: decoded)
    else {
      output.resetBytes(in: 0..<output.count); decoded.clearBuffers(); return nil
    }
    return decoded
  }

  private static func validatesFeeEditSource(
    request: IOSContractCallRequest,
    edited: IOSContractCallAnalysis
  ) -> Bool {
    guard let proof = request.feeEdit else { return true }
    var source = IOSContractCallRequest(
      operationId: proof.sourceOperationId, intentIdentity: request.intentIdentity,
      intentFingerprint: request.intentFingerprint, intentExpiresAtMs: request.intentExpiresAtMs,
      preflightFingerprint: proof.sourcePreflightFingerprint,
      configFingerprint: request.configFingerprint, signer: request.signer, chain: request.chain,
      target: request.target, targetAddress: request.targetAddress,
      chainId: proof.original.chainId == "eip155:1"
        ? IOSUInt256(limbs: [1, 0, 0, 0]) : IOSUInt256(limbs: [11_155_111, 0, 0, 0]),
      nonce: proof.original.nonce, value: proof.original.value,
      gasLimit: proof.original.gasLimit, maxFeePerGas: proof.original.maxFeePerGas,
      maxPriorityFeePerGas: proof.original.maxPriorityFeePerGas,
      calldata: request.calldata, calldataHex: proof.original.data,
      unsignedTransaction: proof.original.unsignedBytes, targetCode: request.targetCode,
      anchorNumber: request.anchorNumber, anchorHash: request.anchorHash,
      anchorGasLimit: request.anchorGasLimit, anchoredBalance: request.anchoredBalance,
      pendingBalance: request.pendingBalance, gasEstimated: request.gasEstimated,
      nextBaseFeePerGas: request.nextBaseFeePerGas,
      simulationBlockNumber: request.simulationBlockNumber,
      simulationBlockHash: request.simulationBlockHash,
      simulationParentHash: request.simulationParentHash,
      simulationGasUsed: request.simulationGasUsed, observedAtMs: proof.observedAtMs,
      evaluatedAtMs: proof.observedAtMs, evidenceExpiresAtMs: proof.expiresAtMs,
      createdAtMs: proof.observedAtMs, additionalFee: request.additionalFee, feeEdit: nil
    )
    defer { source.clearBuffers() }
    guard var original = analyze(source, verifyPreflightFingerprint: false) else { return false }
    defer { original.clearBuffers() }
    return original.chainId == edited.chainId && original.nonce == edited.nonce &&
      original.gasLimit == edited.gasLimit && original.value == edited.value &&
      original.destination == edited.destination && original.calldataHash == edited.calldataHash &&
      original.targetCodeHash == edited.targetCodeHash && original.targetClass == edited.targetClass
  }

  static func decode(_ bytes: Data, request: IOSContractCallRequest) -> IOSContractCallAnalysis? {
    guard bytes.count == 1_116, bytes[344] == 1, bytes[347] == 0,
      bytes[346] == 1 || bytes[346] == 2 else { return nil }
    let calldataLength = bytes[340..<344].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }
    guard calldataLength <= 768, Int(calldataLength) == request.calldata.count,
      bytes[348..<(348 + Int(calldataLength))].elementsEqual(request.calldata),
      bytes[(348 + Int(calldataLength))..<1_116].allSatisfy({ $0 == 0 }) else { return nil }
    let chain = IOSUInt256(bigEndian: bytes.subdata(in: 0..<32)); let nonce = IOSUInt256(bigEndian: bytes.subdata(in: 32..<64))
    let priority = IOSUInt256(bigEndian: bytes.subdata(in: 64..<96)); let maximum = IOSUInt256(bigEndian: bytes.subdata(in: 96..<128))
    let gas = IOSUInt256(bigEndian: bytes.subdata(in: 128..<160)); let value = IOSUInt256(bigEndian: bytes.subdata(in: 160..<192))
    let destination = bytes.subdata(in: 192..<212)
    let expectedClass: UInt8 = request.targetCode.count == 23 && request.targetCode.prefix(3).elementsEqual([0xef, 0x01, 0x00]) ? 2 : 1
    var expectedRisk: UInt8 = 1
    if value > .zero { expectedRisk |= 2 }; if request.calldata.isEmpty { expectedRisk |= 4 }
    if request.chain.testnet { expectedRisk |= 8 }; if expectedClass == 2 { expectedRisk |= 16 }
    expectedRisk |= IOSTokenAuthorization.parse(request.calldata)?.riskFlag ?? 0
    guard chain == request.chainId, nonce == request.nonce, priority == request.maxPriorityFeePerGas,
      maximum == request.maxFeePerGas, gas == request.gasLimit, value == request.value,
      destination == request.target, bytes[345] == expectedRisk, bytes[346] == expectedClass else { return nil }
    return IOSContractCallAnalysis(wireBytes: bytes, chainId: chain, nonce: nonce,
      maxPriorityFeePerGas: priority, maxFeePerGas: maximum, gasLimit: gas, value: value,
      destination: destination, calldataHash: bytes.subdata(in: 212..<244),
      targetCodeHash: bytes.subdata(in: 244..<276), digest: bytes.subdata(in: 276..<308),
      reviewCommitment: bytes.subdata(in: 308..<340), riskFlags: bytes[345], targetClass: bytes[346])
  }
}

/// Exact counterpart of the TypeScript length-framed preflight commitment.
/// Every canonical UTF-8 field is prefixed by a UInt32 big-endian byte length.
enum IOSContractCallFingerprint {
  static func matches(request: IOSContractCallRequest, analysis: IOSContractCallAnalysis) -> Bool {
    compute(request: request, analysis: analysis) == request.preflightFingerprint
  }

  static func compute(request: IOSContractCallRequest, analysis: IOSContractCallAnalysis) -> String? {
    guard let gas = analysis.gasLimit.exactUInt64,
      let maximumFee = analysis.maxFeePerGas.multiplied(by: gas),
      let valueAndNetworkFee = analysis.value.adding(maximumFee),
      let maximumCost = valueAndNetworkFee.adding(request.additionalFee?.l1Fee ?? .zero)
    else { return nil }
    let automaticMaximumBase = (request.nextBaseFeePerGas * 81 + 63) / 64
    let maximumBase = request.feeEdit?.maxBaseFeePerGas.decimal ?? String(automaticMaximumBase)
    let targetClassification = analysis.targetClass == 2 ? "eip-7702-delegation" : "contract"
    var preparationFields = [
      preparationDomain,
      request.intentIdentity,
      request.intentFingerprint,
      String(request.intentExpiresAtMs),
      request.signer.address,
      String(request.chain.id.dropFirst(7)),
      request.targetAddress,
      request.value.decimal,
      request.calldataHex,
      request.signer.id,
      request.signer.accountType,
      request.signer.address,
      request.signer.vaultId,
      request.signer.derivationPath == nil ? "1" : "0",
      request.signer.derivationPath ?? "",
      String(request.chain.id.dropFirst(7)),
      request.chain.name,
      request.chain.testnet ? "1" : "0",
      request.chain.symbol,
      "18",
      request.targetAddress,
      request.value.decimal,
      request.calldataHex,
      request.configFingerprint,
      String(request.anchorNumber),
      request.anchorHash,
      String(request.anchorGasLimit),
      request.anchoredBalance.decimal,
      request.pendingBalance.decimal,
      request.nonce.decimal,
      request.nonce.decimal,
      hex(IOSKeccak256.hash(Data())),
      "no-code",
      hex(analysis.targetCodeHash),
      targetClassification,
      String(request.gasEstimated),
      request.gasLimit.decimal,
      String(request.nextBaseFeePerGas),
      maximumBase,
      request.maxPriorityFeePerGas.decimal,
      request.maxFeePerGas.decimal,
      maximumFee.decimal,
      maximumCost.decimal,
      hex(request.unsignedTransaction),
    ]
    if let additionalFee = request.additionalFee {
      preparationFields.append(contentsOf: additionalFee.fingerprintFields)
    }
    if let feeEdit = request.feeEdit {
      preparationFields.append(contentsOf: ["fee-policy", "user-override", feeEdit.fingerprint])
    }
    preparationFields.append(contentsOf: [String(request.observedAtMs), String(request.evidenceExpiresAtMs)])
    let preparation = digest(preparationFields)
    var risks = ["opaque-contract-call"]
    if analysis.riskFlags & 2 != 0 { risks.append("native-value") }
    if analysis.riskFlags & 4 != 0 { risks.append("empty-calldata") }
    if analysis.riskFlags & 8 != 0 { risks.append("testnet") }
    if analysis.riskFlags & 16 != 0 { risks.append("target-eip-7702-delegation") }
    if analysis.riskFlags & 32 != 0 { risks.append("maximum-token-approval") }
    if analysis.riskFlags & 64 != 0 { risks.append("token-operator-approval") }
    return digest([
      evidenceDomain,
      preparation,
      String(request.simulationBlockNumber),
      request.simulationBlockHash,
      request.simulationParentHash,
      String(request.simulationGasUsed),
      "1",
      "1",
      String(request.evaluatedAtMs),
      String(risks.count),
    ] + risks)
  }

  private static func digest(_ fields: [String]) -> String {
    var framed = Data()
    for field in fields {
      let bytes = Data(field.utf8)
      var length = UInt32(bytes.count).bigEndian
      Swift.withUnsafeBytes(of: &length) { framed.append(contentsOf: $0) }
      framed.append(bytes)
    }
    return hex(IOSKeccak256.hash(framed))
  }

  private static func hex(_ bytes: Data) -> String {
    "0x" + bytes.map { String(format: "%02x", $0) }.joined()
  }

  private static let preparationDomain =
    "wren.contract-call-preflight.preparation.framed.v1"
  private static let evidenceDomain =
    "wren.contract-call-preflight.evidence.framed.v1"
}

struct IOSContractCallReview: Equatable {
  let value: String; let maximumFee: String; let maximumCost: String; let balanceAfter: String
  let calldataHash: String; let targetCodeHash: String
  let warnings: [String]
  let additionalFee: String? = nil
  let maximumNetworkCost: String? = nil
  let feeEdit: IOSContractCallFeeEditReview? = nil
}

struct IOSContractCallFeeEditReview: Equatable {
  let originalMaxBaseFeePerGas: String; let newMaxBaseFeePerGas: String
  let originalMaxPriorityFeePerGas: String; let newMaxPriorityFeePerGas: String
  let originalMaxFeePerGas: String; let newMaxFeePerGas: String
  let originalMaximumNetworkFee: String; let newMaximumNetworkFee: String
  let originalMaximumTotal: String; let newMaximumTotal: String
}

/// Optional fixed-purpose copy layered on top of the core review. It may add
/// disclosures, but never removes the analyzer-derived transaction fields or
/// core warnings.
struct IOSContractCallReviewPresentation: Sendable {
  let title: String
  let approvalLabel: String
  let detailAcknowledgement: String
  let supplementalWarnings: [String]
  let summary: String?
  let networkName: String? = nil

  static let generic = IOSContractCallReviewPresentation(
    title: "Review contract call",
    approvalLabel: "Sign contract call",
    detailAcknowledgement: "I reviewed the contract, exact calldata, value, and fees",
    supplementalWarnings: [],
    summary: nil
  )
}

struct IOSContractCallApprovalRequirements {
  let detailAcknowledged: Bool; let warningAcknowledgements: [Bool]; let requiredWarningCount: Int
  var satisfied: Bool { detailAcknowledged && warningAcknowledgements.allSatisfy { $0 } }
}

enum IOSContractCallReviewPolicy {
  static func review(request: IOSContractCallRequest, analysis: IOSContractCallAnalysis,
                     pendingBackup: Bool) -> IOSContractCallReview? {
    guard let gas = analysis.gasLimit.exactUInt64,
      let fee = analysis.maxFeePerGas.multiplied(by: gas),
      let networkCost = fee.adding(request.additionalFee?.l1Fee ?? .zero),
      let cost = analysis.value.adding(networkCost),
      let balance = min(request.anchoredBalance, request.pendingBalance).subtracting(cost),
      request.simulationGasUsed <= gas else { return nil }
    let feeEditReview: IOSContractCallFeeEditReview?
    if let proof = request.feeEdit {
      guard let originalGas = proof.original.gasLimit.exactUInt64,
        let originalMaximumNetworkFee = proof.original.maxFeePerGas.multiplied(by: originalGas),
        let originalMaximumTotal = proof.original.value.adding(originalMaximumNetworkFee),
        let originalMaxBase = proof.original.maxFeePerGas.subtracting(proof.original.maxPriorityFeePerGas)
      else { return nil }
      feeEditReview = IOSContractCallFeeEditReview(
        originalMaxBaseFeePerGas: originalMaxBase.decimal, newMaxBaseFeePerGas: proof.maxBaseFeePerGas.decimal,
        originalMaxPriorityFeePerGas: proof.original.maxPriorityFeePerGas.decimal,
        newMaxPriorityFeePerGas: proof.edited.maxPriorityFeePerGas.decimal,
        originalMaxFeePerGas: proof.original.maxFeePerGas.decimal, newMaxFeePerGas: proof.edited.maxFeePerGas.decimal,
        originalMaximumNetworkFee: IOSNativeTransferReviewPolicy.format(originalMaximumNetworkFee, decimals: 18, symbol: request.chain.symbol),
        newMaximumNetworkFee: IOSNativeTransferReviewPolicy.format(fee, decimals: 18, symbol: request.chain.symbol),
        originalMaximumTotal: IOSNativeTransferReviewPolicy.format(originalMaximumTotal, decimals: 18, symbol: request.chain.symbol),
        newMaximumTotal: IOSNativeTransferReviewPolicy.format(cost, decimals: 18, symbol: request.chain.symbol)
      )
    } else { feeEditReview = nil }
    var warnings = ["Opaque contract call. Verify the contract and full calldata."]
    if analysis.value > .zero { warnings.append("This call transfers native currency.") }
    if request.calldata.isEmpty { warnings.append("This contract call has empty calldata.") }
    if request.chain.testnet { warnings.append("This call is on a test network.") }
    if analysis.targetClass == 2 { warnings.append("The target uses an EIP-7702 delegation marker.") }
    warnings.append("Configured-RPC evidence is unverified; it does not guarantee execution.")
    if case .some(.opStackL1Fee(_, _, _)) = request.additionalFee {
      warnings.append("The Base L1 data fee is an app-observed maximum-cost input from the fixed GasPriceOracle; it is not derived by Rust transaction analysis.")
    }
    if pendingBackup { warnings.append("This wallet backup has not been verified.") }
    if feeEditReview != nil {
      warnings.append("I understand these user-selected fees replace Wren's automatic pricing for this signature only. If submitted, low fees may delay or prevent confirmation; network cost can reach the new maximum shown.")
    }
    return IOSContractCallReview(
      value: IOSNativeTransferReviewPolicy.format(analysis.value, decimals: 18, symbol: request.chain.symbol),
      maximumFee: IOSNativeTransferReviewPolicy.format(fee, decimals: 18, symbol: request.chain.symbol),
      maximumCost: IOSNativeTransferReviewPolicy.format(cost, decimals: 18, symbol: request.chain.symbol),
      balanceAfter: IOSNativeTransferReviewPolicy.format(balance, decimals: 18, symbol: request.chain.symbol),
      calldataHash: hex(analysis.calldataHash), targetCodeHash: hex(analysis.targetCodeHash),
      warnings: warnings,
      additionalFee: request.additionalFee.map {
        switch $0 {
        case .none:
          return IOSNativeTransferReviewPolicy.format(.zero, decimals: 18, symbol: request.chain.symbol)
        case .opStackL1Fee(let l1Fee, _, _):
          return IOSNativeTransferReviewPolicy.format(l1Fee, decimals: 18, symbol: request.chain.symbol)
        }
      },
      maximumNetworkCost: request.additionalFee.map { _ in
        IOSNativeTransferReviewPolicy.format(networkCost, decimals: 18, symbol: request.chain.symbol)
      },
      feeEdit: feeEditReview)
  }

  private static func hex(_ bytes: Data) -> String {
    "0x" + bytes.map { String(format: "%02x", $0) }.joined()
  }
}

struct IOSFinalizedContractCall {
  var raw: Data; var hash: Data; var signer: Data
  mutating func clearBuffers() {
    raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count)
    signer.resetBytes(in: 0..<signer.count); raw.removeAll(); hash.removeAll(); signer.removeAll()
  }
}

enum IOSContractCallFinalizer {
  static func finalize(request: IOSContractCallRequest, commitment: Data,
                       signature: IOSNativeSecret) -> IOSFinalizedContractCall? {
    var raw = Data(count: 1_024); var written = 0; var hash = Data(count: 32); var signer = Data(count: 20)
    let status = request.unsignedTransaction.withUnsafeBytes { unsigned in
      request.targetCode.withUnsafeBytes { targetCode in commitment.withUnsafeBytes { commitmentBytes in
        signature.withUnsafeBytes { signatureBytes in raw.withUnsafeMutableBytes { rawBytes in
          hash.withUnsafeMutableBytes { hashBytes in signer.withUnsafeMutableBytes { signerBytes in
            wren_contract_call_finalize(unsigned.contractCallUInt8BaseAddress, unsigned.count,
              nil, 0, targetCode.contractCallUInt8BaseAddress, targetCode.count,
              commitmentBytes.contractCallUInt8BaseAddress, commitmentBytes.count,
              signatureBytes.contractCallUInt8BaseAddress, signatureBytes.count,
              rawBytes.contractCallMutableUInt8BaseAddress, rawBytes.count, &written,
              hashBytes.contractCallMutableUInt8BaseAddress, hashBytes.count,
              signerBytes.contractCallMutableUInt8BaseAddress, signerBytes.count)
          }}
        }}
      }}
    }
    guard status == 0, (1...1_024).contains(written), raw.first == 2 else {
      raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count); return nil
    }
    if written < raw.count { raw.resetBytes(in: written..<raw.count); raw.removeSubrange(written..<raw.count) }
    return IOSFinalizedContractCall(raw: raw, hash: hash, signer: signer)
  }
}

enum IOSContractCallTerminal { case signed(identity: String, rawTransaction: String); case rejected(identity: String); case expired(identity: String); case interrupted(identity: String); case failed(code: String) }
enum IOSContractCallPreOpenDecision: Equatable { case proceed; case expired; case reviewRequired }
enum IOSContractCallOpenPolicy {
  static func decide(nowMs: Int64, expiresAtMs: Int64, boundaryIsCurrent: Bool) -> IOSContractCallPreOpenDecision {
    nowMs >= expiresAtMs ? .expired : (boundaryIsCurrent ? .proceed : .reviewRequired)
  }
}

/// Pure generation policy for the contract-call security boundary. Every
/// generation is sampled on main while active and not captured. Any resign,
/// background, or capture permanently invalidates the flow, including while
/// LocalAuthentication is active. Authentication must mint a fresh generation
/// before any post-auth worker validation can succeed.
struct IOSContractCallSecurityGenerationPolicy {
  private(set) var generation: UInt64 = 0
  private(set) var currentGeneration: UInt64?
  private(set) var postAuthenticationGeneration: UInt64?
  private var authenticationGeneration: UInt64?
  private(set) var invalidated = true

  mutating func activate(isActive: Bool, isCaptured: Bool) -> UInt64? {
    guard isActive, !isCaptured else { return nil }
    invalidated = false
    generation &+= 1
    currentGeneration = generation
    postAuthenticationGeneration = nil
    authenticationGeneration = nil
    return generation
  }

  mutating func beginAuthentication(from expected: UInt64) -> Bool {
    guard !invalidated, currentGeneration == expected,
      authenticationGeneration == nil, postAuthenticationGeneration == nil
    else { return false }
    authenticationGeneration = expected
    return true
  }

  mutating func willResignActive() { invalidate() }

  mutating func completeAuthentication(isActive: Bool, isCaptured: Bool) -> UInt64? {
    guard !invalidated, authenticationGeneration != nil, isActive, !isCaptured else {
      invalidate()
      return nil
    }
    generation &+= 1
    currentGeneration = generation
    postAuthenticationGeneration = generation
    authenticationGeneration = nil
    return generation
  }

  mutating func authenticationEndedWithoutSuccess() {
    if authenticationGeneration != nil { invalidate() }
  }

  func admitsInitial(_ expected: UInt64) -> Bool {
    !invalidated && currentGeneration == expected && postAuthenticationGeneration == nil
  }

  func admitsPostAuthentication() -> Bool {
    !invalidated && currentGeneration != nil &&
      currentGeneration == postAuthenticationGeneration && authenticationGeneration == nil
  }

  mutating func invalidate() {
    invalidated = true
    generation &+= 1
    currentGeneration = nil
    postAuthenticationGeneration = nil
    authenticationGeneration = nil
  }
}

private enum IOSContractCallWorkerOutcome: Sendable { case signed(Data); case expired; case interrupted; case busy; case storage; case failed }

final class IOSContractCallFlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator; private var request: IOSContractCallRequest
  private var analysis: IOSContractCallAnalysis; private let review: IOSContractCallReview
  private let presentation: IOSContractCallReviewPresentation
  private let admissionValidation: (IOSContractCallRequest) -> Bool; private let terminal: (IOSContractCallTerminal) -> Void
  private let monitor = NSLock(); private let queue = DispatchQueue(label: "io.github.jorphex.wren.contract-call", qos: .userInitiated)
  private var terminalDelivered = false; private var securityPolicy = IOSContractCallSecurityGenerationPolicy(); private var approvalInFlight = false
  private var observers = [NSObjectProtocol](); private var navigation: UINavigationController?; private var screen: IOSContractCallViewController?; private var privacyCover: UIView?

  init(coordinator: IOSVaultCoordinator, request: IOSContractCallRequest, analysis: IOSContractCallAnalysis,
       review: IOSContractCallReview, admissionValidation: @escaping (IOSContractCallRequest) -> Bool,
       presentation: IOSContractCallReviewPresentation = .generic,
       terminal: @escaping (IOSContractCallTerminal) -> Void) {
    self.coordinator = coordinator; self.request = request; self.analysis = analysis; self.review = review
    self.presentation = presentation
    self.admissionValidation = admissionValidation; self.terminal = terminal
  }
  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired, admissionValidation(request), UIApplication.shared.applicationState == .active,
      !UIScreen.main.isCaptured else { finish(isExpired ? .expired(identity: request.operationId) : .interrupted(identity: request.operationId)); return }
    guard locked({ securityPolicy.activate(isActive: true, isCaptured: false) != nil }) else {
      finish(.interrupted(identity: request.operationId)); return
    }
    let screen = IOSContractCallViewController(flow: self); self.screen = screen
    let navigation = UINavigationController(rootViewController: screen); navigation.modalPresentationStyle = .fullScreen; navigation.isModalInPresentation = true; self.navigation = navigation
    installObservers(); controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self else { return }; guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else { self.interrupt(); return }
      screen.render(request: self.request, review: self.review, presentation: self.presentation)
    }
  }
  func rejectByUser() { finish(.rejected(identity: request.operationId)) }
  func expiredWhileVisible() { finish(.expired(identity: request.operationId)) }
  func approve() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: request.operationId)); return }
    guard let reviewGeneration = locked({ securityPolicy.currentGeneration }),
      initialBoundary(request, generation: reviewGeneration),
      screen?.approvalRequirementsSatisfied == true
    else { if screen?.approvalRequirementsSatisfied != true { screen?.announceRequirements() } else { finish(.interrupted(identity: request.operationId)) }; return }
    guard locked({ if approvalInFlight { return false }; approvalInFlight = true; return true }) else { return }
    screen?.setWorking(true); let operationRequest = request; let reviewed = analysis
    queue.async { [self] in
      let result = coordinator.contractCallSign(vaultId: operationRequest.signer.vaultId,
        authenticationReason: "Authenticate to sign this contract call",
        path: Data((operationRequest.signer.derivationPath ?? "").utf8), request: operationRequest,
        reviewedAnalysis: reviewed,
        preOpenValidation: { [weak self] in self?.initialBoundary(operationRequest, generation: reviewGeneration) == true },
        willAuthenticate: { [weak self] in self?.beginAuthentication(from: reviewGeneration) },
        didAuthenticate: { [weak self] in self?.completeAuthenticationOnMain() },
        finalValidation: { [weak self] in self?.postAuthenticationBoundary(operationRequest) == true })
      endAuthenticationAttempt(); let outcome = workerOutcome(result)
      DispatchQueue.main.async { [self] in handle(outcome, request: operationRequest) }
    }
  }
  func interruptForSecurityFromModule() { if Thread.isMainThread { interrupt() } else { DispatchQueue.main.async { [self] in interrupt() } } }
  @discardableResult func cancelForApplication(operationId: String) -> Bool {
    let shouldCancel = locked { !terminalDelivered && request.operationId == operationId }
    guard shouldCancel else { return false }
    let cancel = { [self] in
      locked { securityPolicy.invalidate() }
      finish(.interrupted(identity: request.operationId), lockCoordinator: false)
    }
    if Thread.isMainThread { cancel() } else { DispatchQueue.main.async(execute: cancel) }
    return true
  }
  private func handle(_ outcome: IOSContractCallWorkerOutcome, request: IOSContractCallRequest) {
    guard !isTerminal else { discard(outcome); return }
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured,
      postAuthenticationBoundary(request) else { discard(outcome); interrupt(); return }
    switch outcome {
    case .signed(var raw): let hex = "0x" + raw.map { String(format: "%02x", $0) }.joined(); raw.resetBytes(in: 0..<raw.count); finish(.signed(identity: request.operationId, rawTransaction: hex))
    case .expired: finish(.expired(identity: request.operationId)); case .interrupted: finish(.interrupted(identity: request.operationId))
    case .busy: finish(.failed(code: "E_CONTRACT_CALL_FLOW_BUSY")); case .storage: finish(.failed(code: "E_CONTRACT_CALL_FLOW_STORAGE")); case .failed: finish(.failed(code: "E_CONTRACT_CALL_FLOW_FAILED"))
    }
  }
  private func installObservers() { let center = NotificationCenter.default; observers = [
    center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.interrupt() },
    center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.interrupt() },
    center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in if UIScreen.main.isCaptured { self?.interrupt() } },
    center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in self?.interrupt() }] }
  private func installPrivacyCover() { dispatchPrecondition(condition: .onQueue(.main)); if privacyCover == nil, let view = navigation?.view { let cover = UIView(frame: view.bounds); cover.backgroundColor = .systemBackground; cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]; cover.accessibilityLabel = "Contract call hidden"; view.addSubview(cover); privacyCover = cover } }
  private func interrupt() { dispatchPrecondition(condition: .onQueue(.main)); installPrivacyCover(); locked { securityPolicy.invalidate() }; coordinator.lock(); finish(.interrupted(identity: request.operationId)) }
  private func finish(_ result: IOSContractCallTerminal, lockCoordinator: Bool = true) { dispatchPrecondition(condition: .onQueue(.main)); let deliver = locked { guard !terminalDelivered else { return false }; terminalDelivered = true; securityPolicy.invalidate(); return true }; guard deliver else { return }; if lockCoordinator { coordinator.lock() }; clear(); DispatchQueue.main.async { [self] in observers.forEach(NotificationCenter.default.removeObserver); observers.removeAll(); screen?.clearRequestUI(); if let navigation { navigation.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { self.terminal(result) } } else { terminal(result) } } }
  private func initialBoundary(_ candidate: IOSContractCallRequest, generation: UInt64) -> Bool { locked { !terminalDelivered && securityPolicy.admitsInitial(generation) } && admissionValidation(candidate) && IOSContractCallRequestParser.currentTimeMs < candidate.evidenceExpiresAtMs }
  private func postAuthenticationBoundary(_ candidate: IOSContractCallRequest) -> Bool { let mainSecure: Bool; if Thread.isMainThread { mainSecure = postAuthenticationIsCurrentOnMain() } else { mainSecure = DispatchQueue.main.sync { postAuthenticationIsCurrentOnMain() } }; return mainSecure && admissionValidation(candidate) && IOSContractCallRequestParser.currentTimeMs < candidate.evidenceExpiresAtMs }
  private func beginAuthentication(from generation: UInt64) { guard locked({ securityPolicy.beginAuthentication(from: generation) }) else { coordinator.lock(); return } }
  private func completeAuthenticationOnMain() { let completed: Bool; if Thread.isMainThread { completed = refreshAuthenticationGenerationOnMain() } else { completed = DispatchQueue.main.sync { refreshAuthenticationGenerationOnMain() } }; if !completed { coordinator.lock() } }
  private func refreshAuthenticationGenerationOnMain() -> Bool { dispatchPrecondition(condition: .onQueue(.main)); let active = UIApplication.shared.applicationState == .active; let captured = UIScreen.main.isCaptured; let refreshed = locked { securityPolicy.completeAuthentication(isActive: active, isCaptured: captured) != nil }; if refreshed { privacyCover?.removeFromSuperview(); privacyCover = nil }; return refreshed }
  private func postAuthenticationIsCurrentOnMain() -> Bool { dispatchPrecondition(condition: .onQueue(.main)); guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else { locked { securityPolicy.invalidate() }; return false }; return locked { !terminalDelivered && securityPolicy.admitsPostAuthentication() } }
  private func endAuthenticationAttempt() { locked { securityPolicy.authenticationEndedWithoutSuccess() } }
  private func workerOutcome(_ result: IOSVaultOpenResult<IOSVaultContractCallOperationResult>) -> IOSContractCallWorkerOutcome { switch result { case .failed(.cancelled), .failed(.crypto(.authenticationRequired)), .failed(.crypto(.authenticationFailed)): return .interrupted; case .failed(.busy): return .busy; case .failed(.storage): return .storage; case .failed: return .failed; case .opened(.expired): return .expired; case .opened(.reviewRequired): return .interrupted; case .opened(.accountMismatch), .opened(.failed): return .failed; case .opened(.signed(let raw)): return .signed(raw) } }
  private func discard(_ outcome: IOSContractCallWorkerOutcome) { if case .signed(var raw) = outcome { raw.resetBytes(in: 0..<raw.count); raw.removeAll() } }
  private func clear() { request.clearBuffers(); analysis.clearBuffers() }
  private var isExpired: Bool { IOSContractCallRequestParser.currentTimeMs >= request.evidenceExpiresAtMs }; private var isTerminal: Bool { locked { terminalDelivered } }
  private func locked<T>(_ body: () -> T) -> T { monitor.lock(); defer { monitor.unlock() }; return body() }
  deinit { observers.forEach(NotificationCenter.default.removeObserver); clear() }
}

private final class IOSContractCallViewController: UIViewController {
  private weak var flow: IOSContractCallFlowController?; private let scroll = UIScrollView(); private let stack = UIStackView(); private var approveButton: UIButton?
  private var detailAcknowledged = false; private var warningAcknowledged = [Bool](); private var warningButtons = [UIButton](); private var detailButton: UIButton?; private var timer: Timer?
  private var technicalButton: UIButton?; private var technicalLabel: UILabel?
  private var detailAcknowledgement = IOSContractCallReviewPresentation.generic.detailAcknowledgement
  private var approvalLabel = IOSContractCallReviewPresentation.generic.approvalLabel
  init(flow: IOSContractCallFlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }; required init?(coder: NSCoder) { nil }
  override func viewDidLoad() { super.viewDidLoad(); view.backgroundColor = UIColor(red: 7.0/255.0, green: 9.0/255.0, blue: 7.0/255.0, alpha: 1); scroll.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(scroll); stack.axis = .vertical; stack.spacing = 14; stack.translatesAutoresizingMaskIntoConstraints = false; stack.isLayoutMarginsRelativeArrangement = true; stack.layoutMargins = UIEdgeInsets(top: 24, left: 20, bottom: 24, right: 20); scroll.addSubview(stack); NSLayoutConstraint.activate([scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor), scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor), scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor), scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor), stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor), stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor), stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor), stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor), stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor)]) }
  func render(request: IOSContractCallRequest, review: IOSContractCallReview,
              presentation: IOSContractCallReviewPresentation) {
    detailAcknowledgement = presentation.detailAcknowledgement; approvalLabel = presentation.approvalLabel
    let authorization = IOSTokenAuthorization.parse(request.calldata)
    let reviewTitle = authorization?.title(chainId: request.chain.id, token: request.targetAddress) ?? presentation.title
    title = reviewTitle; let firstHeading = heading(reviewTitle, .title1)
    if let authorization {
      field(authorization.isOperator ? "Operator" : "Spender", authorization.spender, mono: true)
      if authorization.isOperator { field("Access", authorization.amount == "1" ? "All assets in this contract" : "None") }
      else if let formatted = IOSReviewedTokenPresentationCatalog.amount(chainId: request.chain.id, contractAddress: request.targetAddress, baseUnits: authorization.amount) {
        field(authorization.riskFlag == 32 ? "Allowance" : "Allowance (catalog units)", authorization.riskFlag == 32 ? "Unlimited" : formatted, mono: true)
      } else { field("Approval argument (uint256)", authorization.amount, mono: true) }
    }
    if let summary = presentation.summary { field("Built-in Earn step", summary) }
    field("Native value", review.value)
    field("Contract", request.targetAddress, mono: true)
    field("Network", presentation.networkName ?? request.chain.name)
    field("From", request.signer.address, mono: true)
    if let additionalFee = review.additionalFee, let networkCost = review.maximumNetworkCost {
      field("Maximum execution fee", review.maximumFee)
      field("Additional L1 data fee", additionalFee)
      field("Maximum network fee", networkCost)
      if review.value != "0 \(request.chain.symbol)" { field("Maximum total", review.maximumCost) }
    } else {
      field("Maximum fee", review.maximumFee)
      if review.value != "0 \(request.chain.symbol)" { field("Maximum total", review.maximumCost) }
    }
    if let fee = review.feeEdit {
      field("Fees edited", "\(fee.originalMaximumNetworkFee) → \(fee.newMaximumNetworkFee)", mono: true)
    }
    let technical = label("Chain \(request.chain.id)\nNonce \(request.nonce.decimal)\nGas limit \(request.gasLimit.decimal)\nMax priority fee \(request.maxPriorityFeePerGas.decimal) wei\nMax fee per gas \(request.maxFeePerGas.decimal) wei\nCalldata \(request.calldataHex)\nCalldata hash \(review.calldataHash)\nGas estimate \(request.gasEstimated)\nSimulation block \(request.simulationBlockNumber), gas used \(request.simulationGasUsed) (execution not guaranteed)\nTarget code hash \(review.targetCodeHash)\nTarget code 0x\(request.targetCode.map { String(format: "%02x", $0) }.joined())", mono: true)
    technical.isHidden = true; technicalLabel = technical
    let technicalAction = button("Show technical details", filled: false); technicalAction.addTarget(self, action: #selector(showTechnical), for: .touchUpInside); stack.insertArrangedSubview(technicalAction, at: max(0, stack.arrangedSubviews.count - 1)); technicalButton = technicalAction
    let detail = button("☐ \(presentation.detailAcknowledgement)", filled: false); detail.tag = -1; detail.accessibilityLabel = presentation.detailAcknowledgement; detail.accessibilityValue = "Not checked"; detail.addTarget(self, action: #selector(toggle(_:)), for: .touchUpInside); stack.addArrangedSubview(detail); detailButton = detail
    let warnings = review.warnings + presentation.supplementalWarnings
    warningAcknowledged = Array(repeating: true, count: warnings.count)
    if let acknowledgement = authorization?.acknowledgement {
      let index = warningAcknowledged.count
      warningAcknowledged.append(false)
      let check = button("☐ \(acknowledgement)", filled: false)
      check.tag = index; check.accessibilityLabel = acknowledgement; check.accessibilityValue = "Not checked"
      check.addTarget(self, action: #selector(toggle(_:)), for: .touchUpInside)
      stack.addArrangedSubview(check); warningButtons.append(check)
    }
    if !warnings.isEmpty { heading("Check", .headline); warnings.forEach { warning($0) } }
    let separator = UIView(); separator.backgroundColor = UIColor(red: 61.0/255.0, green: 73.0/255.0, blue: 63.0/255.0, alpha: 1); separator.heightAnchor.constraint(equalToConstant: 1).isActive = true; stack.addArrangedSubview(separator)
    let reject = button("Reject", filled: false); reject.addTarget(self, action: #selector(reject), for: .touchUpInside); stack.addArrangedSubview(reject)
    let approve = button(presentation.approvalLabel, filled: true); approve.addTarget(self, action: #selector(approve), for: .touchUpInside); stack.addArrangedSubview(approve); approveButton = approve; updateApproval(); schedule(request.evidenceExpiresAtMs)
    UIAccessibility.post(notification: .screenChanged, argument: firstHeading)
  }
  var approvalRequirementsSatisfied: Bool { IOSContractCallApprovalRequirements(detailAcknowledged: detailAcknowledged, warningAcknowledgements: warningAcknowledged, requiredWarningCount: warningButtons.count).satisfied }
  func announceRequirements() { UIAccessibility.post(notification: .announcement, argument: "Confirm the contract, value, data, and maximum fee before signing.") }
  func setWorking(_ value: Bool) { approveButton?.isEnabled = !value && approvalRequirementsSatisfied; detailButton?.isEnabled = !value; warningButtons.forEach { $0.isEnabled = !value } }
  func clearRequestUI() { timer?.invalidate(); timer = nil; detailAcknowledged = false; detailButton = nil; technicalButton = nil; technicalLabel = nil; detailAcknowledgement = IOSContractCallReviewPresentation.generic.detailAcknowledgement; approvalLabel = IOSContractCallReviewPresentation.generic.approvalLabel; warningAcknowledged.removeAll(); warningButtons.removeAll(); stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() } }
  @discardableResult private func heading(_ text: String, _ style: UIFont.TextStyle) -> UILabel { let view = label(text); view.font = UIFontMetrics(forTextStyle: style).scaledFont(for: UIFont(name: "Recursive-SansLinearStatic", size: UIFont.preferredFont(forTextStyle: style).pointSize) ?? .preferredFont(forTextStyle: style)); view.accessibilityTraits = .header; return view }
  private func field(_ name: String, _ value: String, mono: Bool = false) { heading(name, .caption1); label(value, mono: mono) }
  @discardableResult private func label(_ text: String, mono: Bool = false) -> UILabel { let view = UILabel(); view.text = text; view.numberOfLines = 0; view.lineBreakMode = .byCharWrapping; view.textColor = UIColor(red: 242.0/255.0, green: 244.0/255.0, blue: 239.0/255.0, alpha: 1); view.adjustsFontForContentSizeCategory = true; let fallback = UIFont.monospacedSystemFont(ofSize: 14, weight: .regular); let base = mono ? (UIFont(name: "FiraCode-Regular", size: 14) ?? fallback) : (UIFont(name: "Recursive-SansLinearStatic", size: 16) ?? .preferredFont(forTextStyle: .body)); view.font = UIFontMetrics(forTextStyle: mono ? .callout : .body).scaledFont(for: base); stack.addArrangedSubview(view); return view }
  private func warning(_ text: String) { let view = label(text); view.textColor = UIColor(red: 221.0/255.0, green: 180.0/255.0, blue: 103.0/255.0, alpha: 1) }
  private func button(_ title: String, filled: Bool) -> UIButton { var configuration = filled ? UIButton.Configuration.filled() : .plain(); configuration.title = title; configuration.baseForegroundColor = filled ? UIColor(red: 17.0/255.0, green: 19.0/255.0, blue: 15.0/255.0, alpha: 1) : .white; configuration.background.backgroundColor = filled ? UIColor(red: 166.0/255.0, green: 138.0/255.0, blue: 97.0/255.0, alpha: 1) : UIColor(red: 17.0/255.0, green: 23.0/255.0, blue: 19.0/255.0, alpha: 1); configuration.background.cornerRadius = 10; let view = UIButton(configuration: configuration); view.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true; return view }
  private func updateApproval() { let ready = approvalRequirementsSatisfied; approveButton?.isEnabled = ready; approveButton?.accessibilityHint = ready ? "Signs the exact contract call shown" : "Confirm the contract, value, data, and maximum fee" }
  private func schedule(_ milliseconds: Int64) { let interval = max(0, TimeInterval(milliseconds) / 1_000 - Date().timeIntervalSince1970); let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in self?.flow?.expiredWhileVisible() }; self.timer = timer; RunLoop.main.add(timer, forMode: .common) }
  @objc private func toggle(_ sender: UIButton) { let wasReady = approvalRequirementsSatisfied; var checked = false; if sender.tag == -1 { detailAcknowledged.toggle(); checked = detailAcknowledged; sender.configuration?.title = "\(checked ? "☑︎" : "☐") \(detailAcknowledgement)" } else if warningAcknowledged.indices.contains(sender.tag) { warningAcknowledged[sender.tag].toggle(); checked = warningAcknowledged[sender.tag]; sender.configuration?.title = "\(checked ? "☑︎" : "☐") \(sender.accessibilityLabel ?? "Warning")" }; sender.accessibilityValue = checked ? "Checked" : "Not checked"; if checked { sender.accessibilityTraits.insert(.selected) } else { sender.accessibilityTraits.remove(.selected) }; updateApproval(); UIAccessibility.post(notification: .announcement, argument: checked ? "Checked" : "Not checked"); if !wasReady && approvalRequirementsSatisfied { UIAccessibility.post(notification: .announcement, argument: "\(approvalLabel) is available") } }
  @objc private func showTechnical() { technicalLabel?.isHidden = false; technicalButton?.isHidden = true; UIAccessibility.post(notification: .layoutChanged, argument: technicalLabel) }
  @objc private func reject() { flow?.rejectByUser() }; @objc private func approve() { flow?.approve() }
}

private extension UnsafeRawBufferPointer { var contractCallUInt8BaseAddress: UnsafePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
private extension UnsafeMutableRawBufferPointer { var contractCallMutableUInt8BaseAddress: UnsafeMutablePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
