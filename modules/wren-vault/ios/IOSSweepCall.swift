import CoreFoundation
import Foundation
import UIKit

/** Complete dormant iOS source path; no iOS build or qualification may enable it yet. */
enum IOSSweepCallCapabilityPolicy {
  static let distributionEnabled = false
  static let qualificationEnabled = false
  static let effectiveCapability = distributionEnabled || qualificationEnabled
  static var rejectsBeforeParse: Bool { !effectiveCapability }
}

enum IOSSweepCallCancellationPolicy {
  private static let operation = try! NSRegularExpression(pattern: #"^txop:[0-9a-f]{32}$"#)

  static func matches(activeOperationId: String, requestedOperationId: String) -> Bool {
    let range = NSRange(requestedOperationId.startIndex..., in: requestedOperationId)
    return activeOperationId == requestedOperationId &&
      operation.firstMatch(in: requestedOperationId, range: range)?.range == range
  }
}

enum IOSSweepCallReviewCopy {
  static let partialCompletion =
    "A transfer that succeeds onchain cannot be undone. If a later transfer does not succeed, the Sweep is only partly complete."
  static let noAutomaticSuffix =
    "Signing this transfer does not approve, sign, or send the rest. Each remaining transfer needs a fresh Wren action and review."
  static let priorNativeSession =
    "Prior transfers shown above were signed in this native session. Each transfer is reviewed and signed separately. Native Wren has not verified broadcast or receipt success."
}

struct IOSSweepConfirmedCall: Equatable, Sendable {
  let index: Int
  let operationId: String
  let transactionHash: String
}

struct IOSSweepSimulation: Equatable, Sendable {
  let source: String
  let blockNumber: IOSUInt256?
  let blockHash: String?
  let parentHash: String?
  let gasUsed: IOSUInt256?
  let returnData: String
}

struct IOSSweepCallRequest: Sendable {
  let operationId: String
  let sweepId: String
  let evidenceFingerprint: String
  let recipient: String
  let callIndex: Int
  let callCount: Int
  let continuationSessionId: String?
  let profile: String
  var signer: IOSNativeTransferSigner
  let chain: IOSNativeTransferChain
  let configFingerprint: String
  let callKind: String
  let callTo: String
  let callData: String
  let callValue: IOSUInt256
  let anchorNumber: IOSUInt256
  let anchorHash: String
  let nonce: IOSUInt256
  let anchoredNativeBalance: IOSUInt256
  let pendingNativeBalance: IOSUInt256
  let senderCodeHash: String
  let targetCodeHash: String
  let tokenAddress: String?
  let tokenBalance: IOSUInt256?
  let tokenDecimals: Int?
  let gasEstimate: IOSUInt256
  let gasLimit: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  let executionMaximumFee: IOSUInt256
  let l1Fee: IOSUInt256
  let simulation: IOSSweepSimulation
  let unsignedTransactionHex: String
  let observedAtMs: Int64
  let expiresAtMs: Int64
  let reviewCreatedAtMs: Int64
  let reviewUpdatedAtMs: Int64
  var nativeTransfer: IOSNativeTransferRequest?
  var erc20Transfer: IOSErc20TransferReviewRequest?

  var remainingCallCount: Int { callCount - callIndex - 1 }

  mutating func clearBuffers() {
    signer.addressBytes.resetBytes(in: 0..<signer.addressBytes.count)
    signer.addressBytes.removeAll(keepingCapacity: false)
    if var nativeTransfer { nativeTransfer.clearBuffers(); self.nativeTransfer = nativeTransfer }
    if var erc20Transfer { erc20Transfer.clear(); self.erc20Transfer = erc20Transfer }
  }
}

enum IOSSweepPreparedProfile {
  case native(IOSNativeTransferRequest, IOSNativeTransferAnalysis, IOSNativeTransferReview)
  case erc20(IOSErc20TransferReviewRequest, IOSErc20TransferReviewFacts)

  mutating func clearBuffers() {
    switch self {
    case .native(var request, var analysis, let review):
      request.clearBuffers(); analysis.clearBuffers()
      self = .native(request, analysis, review)
    case .erc20(var request, var facts):
      request.clear(); facts.clear()
      self = .erc20(request, facts)
    }
  }
}

/** Exact public-only parser that reuses the two existing profile parsers. */
enum IOSSweepCallRequestParser {
  private static let rootKeys: Set<String> = [
    "kind", "phase", "confirmable", "operationId", "sweepId", "evidenceFingerprint",
    "recipient", "callIndex", "callCount", "continuationSessionId", "profile", "signer",
    "chain", "call", "preflight", "review", "evidenceExpiresAtMs", "execution",
    "nonAtomicWarning", "remainingCallsAutoRun",
  ]
  private static let signerKeys: Set<String> = ["id", "address"]
  private static let chainKeys: Set<String> = ["id", "configFingerprint"]
  private static let callKeys: Set<String> = ["index", "kind", "to", "data", "value"]
  private static let preflightKeys: Set<String> = [
    "kind", "evidenceFingerprint", "configFingerprint", "callIndex", "profile", "anchor",
    "nonce", "nativeBalance", "code", "token", "fee", "simulation", "unsignedTransaction",
    "observedAtMs", "expiresAtMs",
  ]
  private static let anchorKeys: Set<String> = ["number", "hash"]
  private static let balanceKeys: Set<String> = ["anchored", "pending"]
  private static let codeKeys: Set<String> = ["senderHash", "targetHash"]
  private static let tokenKeys: Set<String> = ["address", "balance", "decimals", "allowance"]
  private static let feeKeys: Set<String> = [
    "gasEstimate", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas",
    "executionMaximumFee", "l1Fee",
  ]
  private static let simulationKeys: Set<String> = [
    "source", "blockNumber", "blockHash", "parentHash", "gasUsed", "succeeded", "returnData",
  ]
  private static let reviewKeys: Set<String> = [
    "operationId", "profile", "chainId", "configFingerprint", "preflightFingerprint",
    "signerId", "signerAddress", "unsignedTransaction", "state", "rawTransaction", "hash",
    "createdAt", "updatedAt",
  ]
  private static let maximumSafeInteger: Int64 = 9_007_199_254_740_991
  private static let maximumGas = IOSUInt256(limbs: [12_500_000, 0, 0, 0])
  private static let maximumFee = IOSUInt256(limbs: [9_999_000_000_000, 0, 0, 0])
  private static let emptyCodeHash =
    "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
  private static let trueWord = "0x" + String(repeating: "0", count: 63) + "1"

  static func parse(
    _ value: [String: Any],
    selectedSigner: IOSAdmittedVaultRecord,
    nowMs: Int64 = currentTimeMs
  ) -> IOSSweepCallRequest? {
    guard Set(value.keys) == rootKeys,
      value["kind"] as? String == "sweepCall",
      value["phase"] as? String == "sweep-call-signing-request",
      exactBool(value["confirmable"]) == false,
      value["execution"] as? String == "sequential-non-atomic",
      exactBool(value["nonAtomicWarning"]) == true,
      exactBool(value["remainingCallsAutoRun"]) == false,
      let operationId = value["operationId"] as? String,
      matches(operationId, "^txop:[0-9a-f]{32}$"),
      let sweepId = value["sweepId"] as? String,
      matches(sweepId, "^sweep:[0-9a-f]{32}$"),
      let evidenceFingerprint = value["evidenceFingerprint"] as? String,
      isHash(evidenceFingerprint),
      let recipient = value["recipient"] as? String,
      IOSNativeTransferRequestParser.canonicalAddress(recipient), !isZeroAddress(recipient),
      let callIndex = safeInt(value["callIndex"]), (0..<4).contains(callIndex),
      let callCount = safeInt(value["callCount"]), (1...4).contains(callCount),
      callIndex < callCount,
      let profile = value["profile"] as? String,
      profile == "native-transfer-type2-v1" || profile == "erc20-transfer-type2-v1",
      let signerRecord = record(value["signer"], keys: signerKeys),
      let signerId = signerRecord["id"] as? String,
      let signerAddress = signerRecord["address"] as? String,
      IOSNativeTransferRequestParser.canonicalAddress(signerAddress),
      signerAddress.lowercased() == selectedSigner.address,
      signerId == "local:\(selectedSigner.vaultId):\(selectedSigner.address)",
      let signerBytes = decodeHex(signerAddress), signerBytes.count == 20
    else { return nil }
    let continuationSessionId: String?
    if let candidate = value["continuationSessionId"] as? String {
      guard matches(candidate, "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
      else { return nil }
      continuationSessionId = candidate
    } else if value["continuationSessionId"] is NSNull || value["continuationSessionId"] == nil {
      continuationSessionId = nil
    } else { return nil }
    guard (callIndex == 0) == (continuationSessionId == nil) else { return nil }
    let signer = IOSNativeTransferSigner(
      id: signerId, vaultId: selectedSigner.vaultId, accountType: selectedSigner.accountType,
      address: signerAddress, addressBytes: signerBytes, derivationPath: selectedSigner.derivationPath
    )

    guard let chainRecord = record(value["chain"], keys: chainKeys),
      let chainId = chainRecord["id"] as? String,
      let configFingerprint = chainRecord["configFingerprint"] as? String,
      isHash(configFingerprint), let chain = chain(chainId),
      let call = record(value["call"], keys: callKeys),
      safeInt(call["index"]) == callIndex,
      let callKind = call["kind"] as? String,
      let callTo = call["to"] as? String,
      IOSNativeTransferRequestParser.canonicalAddress(callTo), !isZeroAddress(callTo),
      let callData = lowerData(call["data"], maximumBytes: 8_192),
      let callValue = decimal(call["value"], maximumDigits: 78)
    else { return nil }
    if profile == "native-transfer-type2-v1" {
      guard callKind == "native-transfer", callData == "0x", callValue > .zero,
        callTo == recipient
      else { return nil }
    } else {
      guard callKind == "erc20-transfer", callValue == .zero else { return nil }
    }

    guard let preflight = record(value["preflight"], keys: preflightKeys),
      preflight["kind"] as? String == "sweep-call-preflight-v1",
      preflight["evidenceFingerprint"] as? String == evidenceFingerprint,
      preflight["configFingerprint"] as? String == configFingerprint,
      safeInt(preflight["callIndex"]) == callIndex,
      preflight["profile"] as? String == profile,
      let anchor = record(preflight["anchor"], keys: anchorKeys),
      let anchorNumber = decimal(anchor["number"], maximumDigits: 78),
      let anchorHash = anchor["hash"] as? String, isHash(anchorHash),
      let nonce = decimal(preflight["nonce"], maximumDigits: 16), nonce.exactUInt64 != nil,
      let balances = record(preflight["nativeBalance"], keys: balanceKeys),
      let anchoredBalance = decimal(balances["anchored"], maximumDigits: 78),
      let pendingBalance = decimal(balances["pending"], maximumDigits: 78),
      let code = record(preflight["code"], keys: codeKeys),
      let senderCodeHash = code["senderHash"] as? String, isHash(senderCodeHash),
      let targetCodeHash = code["targetHash"] as? String, isHash(targetCodeHash)
    else { return nil }

    let token: [String: Any]?
    if preflight["token"] is NSNull { token = nil }
    else {
      guard let parsed = record(preflight["token"], keys: tokenKeys) else { return nil }
      token = parsed
    }
    let tokenAddress = token?["address"] as? String
    let tokenBalance = token.flatMap { decimal($0["balance"], maximumDigits: 78) }
    let tokenDecimals = token.flatMap { safeInt($0["decimals"]) }
    if profile == "native-transfer-type2-v1" {
      guard token == nil else { return nil }
    } else {
      guard let tokenAddress, IOSNativeTransferRequestParser.canonicalAddress(tokenAddress),
        tokenAddress == callTo, let tokenBalance, tokenBalance > .zero,
        let tokenDecimals, (0...255).contains(tokenDecimals),
        token?["allowance"] as? String == "not-applicable-direct-transfer",
        exactTransferCalldata(callData, recipient: recipient, amount: tokenBalance)
      else { return nil }
    }

    guard let fee = record(preflight["fee"], keys: feeKeys),
      let gasEstimate = decimal(fee["gasEstimate"], maximumDigits: 8), gasEstimate > .zero,
      let gasLimit = decimal(fee["gasLimit"], maximumDigits: 8), gasLimit > .zero,
      gasLimit <= maximumGas, gasEstimate <= gasLimit,
      let maxFeePerGas = decimal(fee["maxFeePerGas"], maximumDigits: 78),
      maxFeePerGas <= maximumFee,
      let priority = decimal(fee["maxPriorityFeePerGas"], maximumDigits: 78),
      priority <= maxFeePerGas,
      let executionFee = decimal(fee["executionMaximumFee"], maximumDigits: 78),
      let gas64 = gasLimit.exactUInt64,
      maxFeePerGas.multiplied(by: gas64) == executionFee,
      let l1Fee = decimal(fee["l1Fee"], maximumDigits: 78), l1Fee == .zero,
      let required = callValue.adding(executionFee)?.adding(l1Fee), pendingBalance >= required,
      let simulation = parseSimulation(
        preflight["simulation"], anchorNumber: anchorNumber, anchorHash: anchorHash,
        gasLimit: gasLimit, callKind: callKind
      ),
      let unsigned = preflight["unsignedTransaction"] as? String, isTypeTwo(unsigned),
      let observedAt = safeInteger(preflight["observedAtMs"]),
      let expiresAt = safeInteger(preflight["expiresAtMs"]),
      let rootExpiresAt = safeInteger(value["evidenceExpiresAtMs"]),
      nowMs > 0, observedAt > 0, observedAt <= nowMs, expiresAt == rootExpiresAt,
      expiresAt > observedAt, expiresAt - observedAt <= 60_000,
      let review = record(value["review"], keys: reviewKeys),
      let createdAt = safeInteger(review["createdAt"]),
      let updatedAt = safeInteger(review["updatedAt"]),
      review["operationId"] as? String == operationId,
      review["profile"] as? String == profile,
      review["chainId"] as? String == chainId,
      review["configFingerprint"] as? String == configFingerprint,
      review["preflightFingerprint"] as? String == evidenceFingerprint,
      review["signerId"] as? String == signerId,
      review["signerAddress"] as? String == signerAddress,
      review["unsignedTransaction"] as? String == unsigned,
      review["state"] as? String == "reviewing",
      review["rawTransaction"] is NSNull, review["hash"] is NSNull,
      createdAt >= observedAt, createdAt <= nowMs, updatedAt >= createdAt, updatedAt <= nowMs
    else { return nil }

    let signerMap: [String: Any] = [
      "id": signer.id, "type": signer.accountType, "address": signer.address,
      "vaultId": signer.vaultId, "derivationPath": signer.derivationPath ?? NSNull(),
    ]
    let chainMap: [String: Any] = [
      "id": chain.id, "name": chain.name, "testnet": chain.testnet,
      "currency": ["symbol": chain.currencySymbol, "decimals": chain.currencyDecimals],
    ]
    let nativeRequest: IOSNativeTransferRequest?
    let erc20Request: IOSErc20TransferReviewRequest?
    if profile == "native-transfer-type2-v1" {
      let nested: [String: Any] = [
        "kind": "nativeTransfer", "phase": "native-transfer-signing-request",
        "confirmable": false, "operationId": operationId, "signer": signerMap,
        "chain": chainMap, "recipient": ["address": recipient],
        "transaction": [
          "type": "eip1559", "chainId": String(chain.id.dropFirst(7)),
          "nonce": nonce.decimal, "to": recipient, "value": callValue.decimal,
          "gasLimit": gasLimit.decimal, "maxFeePerGas": maxFeePerGas.decimal,
          "maxPriorityFeePerGas": priority.decimal, "data": "0x", "accessList": [] as [Any],
          "unsignedSerialized": unsigned,
        ],
        "reviewEvidence": [
          "availableBalance": pendingBalance.decimal,
          "simulation": [
            "blockNumber": (simulation.blockNumber ?? .zero).decimal,
            "gasUsed": (simulation.gasUsed ?? gasLimit).decimal, "succeeded": true,
          ],
          "recipientCode": targetCodeHash == emptyCodeHash ? "no-code" : "contract",
        ],
        "preflightFingerprint": evidenceFingerprint,
        "configFingerprint": configFingerprint,
        "evidenceExpiresAtMs": expiresAt, "createdAtMs": createdAt,
      ]
      nativeRequest = IOSNativeTransferRequestParser.parse(nested, nowMs: createdAt)
      erc20Request = nil
    } else {
      guard let tokenAddress, let tokenBalance, let tokenDecimals,
        let nativeAfter = pendingBalance.subtracting(executionFee)
      else { return nil }
      var warnings = [String]()
      if chain.testnet { warnings.append("testnet") }
      warnings.append("unverified-recipient"); warnings.append("custom-token")
      let nested: [String: Any] = [
        "kind": "erc20Transfer", "phase": "erc20-transfer-signing-request",
        "profile": "erc20-transfer-type2-v1", "confirmable": false,
        "operationId": operationId, "signer": signerMap, "chain": chainMap,
        "token": [
          "contractAddress": tokenAddress, "decimals": tokenDecimals,
          "provenanceFingerprint": evidenceFingerprint,
        ],
        "transfer": ["recipient": recipient, "amount": tokenBalance.decimal],
        "transaction": [
          "chainId": String(chain.id.dropFirst(7)), "nonce": nonce.decimal,
          "to": tokenAddress, "value": "0", "data": callData,
          "gasLimit": gasLimit.decimal, "maxFeePerGas": maxFeePerGas.decimal,
          "maxPriorityFeePerGas": priority.decimal, "unsignedSerialized": unsigned,
        ],
        "reviewEvidence": [
          "maximumNativeFee": executionFee.decimal, "tokenBalanceAfter": "0",
          "nativeBalanceAfter": nativeAfter.decimal, "provenance": "custom",
          "warnings": warnings,
        ],
        "configFingerprint": configFingerprint,
        "preflightReviewFingerprint": evidenceFingerprint,
        "evidenceExpiresAtMs": expiresAt, "createdAtMs": createdAt,
      ]
      nativeRequest = nil
      erc20Request = IOSErc20TransferRequestParser.parse(nested, nowMs: createdAt)
    }
    guard (nativeRequest == nil) != (erc20Request == nil) else { return nil }

    return IOSSweepCallRequest(
      operationId: operationId, sweepId: sweepId, evidenceFingerprint: evidenceFingerprint,
      recipient: recipient, callIndex: callIndex, callCount: callCount,
      continuationSessionId: continuationSessionId,
      profile: profile, signer: signer, chain: chain, configFingerprint: configFingerprint,
      callKind: callKind, callTo: callTo, callData: callData, callValue: callValue,
      anchorNumber: anchorNumber, anchorHash: anchorHash, nonce: nonce,
      anchoredNativeBalance: anchoredBalance, pendingNativeBalance: pendingBalance,
      senderCodeHash: senderCodeHash, targetCodeHash: targetCodeHash,
      tokenAddress: tokenAddress, tokenBalance: tokenBalance, tokenDecimals: tokenDecimals,
      gasEstimate: gasEstimate, gasLimit: gasLimit, maxFeePerGas: maxFeePerGas,
      maxPriorityFeePerGas: priority, executionMaximumFee: executionFee, l1Fee: l1Fee,
      simulation: simulation, unsignedTransactionHex: unsigned, observedAtMs: observedAt,
      expiresAtMs: expiresAt, reviewCreatedAtMs: createdAt, reviewUpdatedAtMs: updatedAt,
      nativeTransfer: nativeRequest, erc20Transfer: erc20Request
    )
  }

  static var currentTimeMs: Int64 { Int64(Date().timeIntervalSince1970 * 1_000) }

  private static func parseSimulation(
    _ value: Any?, anchorNumber: IOSUInt256, anchorHash: String,
    gasLimit: IOSUInt256, callKind: String
  ) -> IOSSweepSimulation? {
    guard let simulation = record(value, keys: simulationKeys),
      exactBool(simulation["succeeded"]) == true,
      let source = simulation["source"] as? String,
      let returnData = lowerData(simulation["returnData"], maximumBytes: 8_192),
      callKind != "erc20-transfer" || returnData == "0x" || returnData == trueWord
    else { return nil }
    if source == "eth-simulate-v1" {
      guard let blockNumber = decimal(simulation["blockNumber"], maximumDigits: 78),
        let nextBlock = anchorNumber.adding(IOSUInt256(limbs: [1, 0, 0, 0])),
        blockNumber == nextBlock,
        let blockHash = simulation["blockHash"] as? String, isHash(blockHash),
        let parentHash = simulation["parentHash"] as? String, parentHash == anchorHash,
        let gasUsed = decimal(simulation["gasUsed"], maximumDigits: 8),
        gasUsed > .zero, gasUsed <= gasLimit
      else { return nil }
      return IOSSweepSimulation(
        source: source, blockNumber: blockNumber, blockHash: blockHash,
        parentHash: parentHash, gasUsed: gasUsed, returnData: returnData
      )
    }
    if source == "eth-call-fallback" {
      guard simulation["blockNumber"] is NSNull, simulation["blockHash"] is NSNull,
        simulation["parentHash"] is NSNull, simulation["gasUsed"] is NSNull
      else { return nil }
      return IOSSweepSimulation(
        source: source, blockNumber: nil, blockHash: nil, parentHash: nil,
        gasUsed: nil, returnData: returnData
      )
    }
    return nil
  }

  private static func chain(_ id: String) -> IOSNativeTransferChain? {
    if id == "eip155:1" {
      return IOSNativeTransferChain(
        id: id, name: "Mainnet", testnet: false, currencySymbol: "ETH", currencyDecimals: 18
      )
    }
    if id == "eip155:11155111" {
      return IOSNativeTransferChain(
        id: id, name: "Sepolia", testnet: true,
        currencySymbol: "sepETH", currencyDecimals: 18
      )
    }
    return nil
  }

  private static func exactTransferCalldata(
    _ value: String, recipient: String, amount: IOSUInt256
  ) -> Bool {
    guard value.utf8.count == 138, value.hasPrefix("0xa9059cbb") else { return false }
    let word = amountWord(amount)
    return String(value.dropFirst(10).prefix(24)) == String(repeating: "0", count: 24) &&
      String(value.dropFirst(34).prefix(40)) == recipient.dropFirst(2).lowercased() &&
      String(value.suffix(64)) == word
  }

  private static func amountWord(_ value: IOSUInt256) -> String {
    var bytes = Data(repeating: 0, count: 32)
    for limbIndex in 0..<4 {
      var limb = value.limbs[limbIndex]
      for byteIndex in 0..<8 {
        bytes[31 - limbIndex * 8 - byteIndex] = UInt8(limb & 0xff); limb >>= 8
      }
    }
    return bytes.map { String(format: "%02x", $0) }.joined()
  }

  private static func record(_ value: Any?, keys: Set<String>) -> [String: Any]? {
    guard let value = value as? [String: Any], Set(value.keys) == keys else { return nil }
    return value
  }

  private static func exactBool(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) == CFBooleanGetTypeID()
    else { return nil }
    return number.boolValue
  }

  private static func safeInteger(_ value: Any?) -> Int64? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let numberValue = number.doubleValue
    guard numberValue.isFinite, numberValue.rounded(.towardZero) == numberValue,
      abs(numberValue) <= Double(maximumSafeInteger)
    else { return nil }
    return Int64(numberValue)
  }

  private static func safeInt(_ value: Any?) -> Int? {
    guard let integer = safeInteger(value), integer >= Int64(Int.min), integer <= Int64(Int.max)
    else { return nil }
    return Int(integer)
  }

  private static func decimal(_ value: Any?, maximumDigits: Int) -> IOSUInt256? {
    guard let text = value as? String else { return nil }
    return IOSUInt256(decimal: text, maximumDigits: maximumDigits)
  }

  private static func lowerData(_ value: Any?, maximumBytes: Int) -> String? {
    guard let text = value as? String, text.hasPrefix("0x"), text.utf8.count.isMultiple(of: 2),
      (text.utf8.count - 2) / 2 <= maximumBytes,
      text.dropFirst(2).utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    return text
  }

  private static func isHash(_ value: String) -> Bool {
    matches(value, "^0x[0-9a-f]{64}$")
  }

  private static func isTypeTwo(_ value: String) -> Bool {
    (4...(2 + 1_024 * 2)).contains(value.utf8.count) && value.utf8.count.isMultiple(of: 2) &&
      matches(value, "^0x02[0-9a-f]+$")
  }

  private static func isZeroAddress(_ value: String) -> Bool {
    value.dropFirst(2).allSatisfy { $0 == "0" }
  }

  private static func matches(_ value: String, _ pattern: String) -> Bool {
    value.range(of: pattern, options: .regularExpression) != nil
  }

  private static func decodeHex(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count.isMultiple(of: 2) else { return nil }
    let hex = value.dropFirst(2); var output = Data(capacity: hex.count / 2)
    var index = hex.startIndex
    while index < hex.endIndex {
      let next = hex.index(index, offsetBy: 2)
      guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
      output.append(byte); index = next
    }
    return output
  }
}

/** Volatile, native-owned authority for one exact sequential Sweep suffix. */
enum IOSSweepContinuationRegistry {
  struct Admission: Sendable {
    let priorSignedCalls: [IOSSweepConfirmedCall]
  }

  enum AdvanceResult {
    case accepted(continuationSessionId: String?)
    case rejected
  }

  private struct Header: Equatable {
    let sweepId: String
    let evidenceFingerprint: String
    let signerId: String
    let signerVaultId: String
    let signerAccountType: String
    let signerAddress: String
    let signerDerivationPath: String?
    let chainId: String
    let configFingerprint: String
    let callCount: Int
    let recipient: String
    let expiresAtMs: Int64
  }

  private struct State {
    let sessionId: String
    let header: Header
    let completed: [IOSSweepConfirmedCall]
  }

  private static let monitor = NSLock()
  private static var state: State?

  static func admit(
    _ request: IOSSweepCallRequest,
    nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1_000)
  ) -> Admission? {
    locked { admitLocked(request, nowMs: nowMs) }
  }

  static func advance(
    _ request: IOSSweepCallRequest, transactionHash: String,
    nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1_000)
  ) -> AdvanceResult {
    locked {
      guard transactionHash.range(
        of: #"^0x[0-9a-f]{64}$"#, options: .regularExpression
      ) != nil, let admission = admitLocked(request, nowMs: nowMs) else { return .rejected }
      let completed = admission.priorSignedCalls + [IOSSweepConfirmedCall(
        index: request.callIndex,
        operationId: request.operationId,
        transactionHash: transactionHash
      )]
      guard completed.count < request.callCount else {
        state = nil
        return .accepted(continuationSessionId: nil)
      }
      let sessionId = request.continuationSessionId ?? UUID().uuidString.lowercased()
      state = State(sessionId: sessionId, header: header(request), completed: completed)
      return .accepted(continuationSessionId: sessionId)
    }
  }

  @discardableResult
  static func cancel(operationId: String) -> Bool {
    locked {
      guard state?.completed.last?.operationId == operationId else { return false }
      state = nil
      return true
    }
  }

  @discardableResult
  static func cancelSession(continuationSessionId: String) -> Bool {
    locked {
      guard continuationSessionId.range(
        of: #"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"#,
        options: .regularExpression
      ) != nil, state?.sessionId == continuationSessionId else { return false }
      state = nil
      return true
    }
  }

  static func drop(_ request: IOSSweepCallRequest) {
    locked {
      if state?.header == header(request) { state = nil }
    }
  }

  static func clear() { locked { state = nil } }

  private static func admitLocked(
    _ request: IOSSweepCallRequest,
    nowMs: Int64
  ) -> Admission? {
    if let active = state, nowMs >= active.header.expiresAtMs { state = nil }
    guard nowMs < request.expiresAtMs else { return nil }
    if request.callIndex == 0 {
      return request.continuationSessionId == nil && state == nil
        ? Admission(priorSignedCalls: []) : nil
    }
    guard let state, request.continuationSessionId == state.sessionId,
      state.header == header(request), request.callIndex == state.completed.count,
      !state.completed.contains(where: { $0.operationId == request.operationId })
    else { return nil }
    return Admission(priorSignedCalls: state.completed)
  }

  private static func header(_ request: IOSSweepCallRequest) -> Header {
    Header(
      sweepId: request.sweepId, evidenceFingerprint: request.evidenceFingerprint,
      signerId: request.signer.id, signerVaultId: request.signer.vaultId,
      signerAccountType: request.signer.accountType, signerAddress: request.signer.address,
      signerDerivationPath: request.signer.derivationPath, chainId: request.chain.id,
      configFingerprint: request.configFingerprint, callCount: request.callCount,
      recipient: request.recipient, expiresAtMs: request.expiresAtMs
    )
  }

  private static func locked<T>(_ body: () -> T) -> T {
    monitor.lock(); defer { monitor.unlock() }; return body()
  }
}

struct IOSSweepCallSignedResult: Sendable {
  let identity: String
  let operationId: String
  let rawTransaction: String
  let transactionHash: String
  let evidenceFingerprint: String
  let evidenceExpiresAtMs: Int64
  let profile: String
  let unsignedTransaction: String
  let callIndex: Int
  let callCount: Int
  let continuationSessionId: String?
  let configFingerprint: String
}

enum IOSSweepCallFlowTerminal {
  case signed(IOSSweepCallSignedResult)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

private enum IOSSweepCallWorkerOutcome: Sendable {
  case signed(raw: Data, hash: Data)
  case expired
  case interrupted
  case busy
  case storage
  case failed
}

/** One full-screen review and one fresh device authentication for one exact call. */
final class IOSSweepCallFlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private var request: IOSSweepCallRequest
  private var prepared: IOSSweepPreparedProfile
  private let continuationAdmission: IOSSweepContinuationRegistry.Admission
  private let pendingBackup: Bool
  private let admissionValidation: (IOSSweepCallRequest) -> Bool
  private let terminal: (IOSSweepCallFlowTerminal) -> Void
  private let monitor = NSLock()
  private let workQueue = DispatchQueue(
    label: "io.github.jorphex.wren.sweep-call", qos: .userInitiated
  )
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var securityBoundaryActive = false
  private var observers = [NSObjectProtocol]()
  private var navigationController: UINavigationController?
  private var screen: IOSSweepCallViewController?
  private var privacyCover: UIView?

  init(
    coordinator: IOSVaultCoordinator,
    request: IOSSweepCallRequest,
    prepared: IOSSweepPreparedProfile,
    continuationAdmission: IOSSweepContinuationRegistry.Admission,
    pendingBackup: Bool,
    admissionValidation: @escaping (IOSSweepCallRequest) -> Bool,
    terminal: @escaping (IOSSweepCallFlowTerminal) -> Void
  ) {
    self.coordinator = coordinator; self.request = request; self.prepared = prepared
    self.continuationAdmission = continuationAdmission
    self.pendingBackup = pendingBackup; self.admissionValidation = admissionValidation
    self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: request.operationId)); return }
    guard operationAuthorityIsCurrent(request), UIApplication.shared.applicationState == .active,
      !UIScreen.main.isCaptured
    else { finish(.interrupted(identity: request.operationId)); return }
    locked { securityBoundaryActive = true }
    let screen = IOSSweepCallViewController(flow: self); self.screen = screen
    let navigation = UINavigationController(rootViewController: screen)
    navigation.modalPresentationStyle = .fullScreen; navigation.isModalInPresentation = true
    navigationController = navigation; installObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self, UIApplication.shared.applicationState == .active,
        !UIScreen.main.isCaptured, self.operationBoundaryIsCurrent(self.request)
      else { self?.interruptForSecurity(); return }
      screen.render(
        request: self.request, prepared: self.prepared,
        continuationAdmission: self.continuationAdmission,
        pendingBackup: self.pendingBackup
      )
    }
  }

  func rejectByUser() { finish(.rejected(identity: request.operationId)) }
  func expiredWhileVisible() { finish(.expired(identity: request.operationId)) }

  func cancelForApplication(operationId: String) -> Bool {
    guard IOSSweepCallCancellationPolicy.matches(
      activeOperationId: request.operationId, requestedOperationId: operationId
    ) else { return false }
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [weak self] in self?.interruptForSecurity() } }
    return true
  }

  func approve() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard screen?.approvalRequirementsSatisfied == true else {
      screen?.announceRequirements(); return
    }
    guard operationBoundaryIsCurrent(request) else { interruptForSecurity(); return }
    screen?.setWorking(true)
    let operationRequest = request
    let operationPrepared = prepared
    workQueue.async { [self] in
      let outcome: IOSSweepCallWorkerOutcome
      switch operationPrepared {
      case .native(let profileRequest, let analysis, _):
        outcome = nativeOutcome(coordinator.nativeTransferSign(
          vaultId: profileRequest.signer.vaultId,
          authenticationReason: "Authenticate to sign this one Sweep call",
          path: Data((profileRequest.signer.derivationPath ?? "").utf8),
          request: profileRequest, reviewedAnalysis: analysis,
          preOpenValidation: { [weak self] in
            self?.operationBoundaryIsCurrent(operationRequest) == true
          },
          willAuthenticate: { [weak self] in self?.setAuthenticationInFlight(true) },
          didAuthenticate: { [weak self] in self?.setAuthenticationInFlight(false) },
          finalValidation: { [weak self] in
            self?.operationBoundaryIsCurrent(operationRequest) == true
          }
        ))
      case .erc20(let profileRequest, let facts):
        outcome = erc20Outcome(coordinator.erc20TransferSign(
          vaultId: profileRequest.signerRecord.vaultId,
          authenticationReason: "Authenticate to sign this one Sweep call",
          path: Data((profileRequest.signerRecord.derivationPath ?? "").utf8),
          request: profileRequest, reviewedFacts: facts,
          preOpenValidation: { [weak self] in
            self?.operationBoundaryIsCurrent(operationRequest) == true
          },
          willAuthenticate: { [weak self] in self?.setAuthenticationInFlight(true) },
          didAuthenticate: { [weak self] in self?.setAuthenticationInFlight(false) },
          finalValidation: { [weak self] in
            self?.operationBoundaryIsCurrent(operationRequest) == true
          }
        ), expectedSigner: profileRequest.signer)
      }
      setAuthenticationInFlight(false)
      DispatchQueue.main.async { [self] in handle(outcome, request: operationRequest) }
    }
  }

  func interruptForSecurityFromModule() {
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [weak self] in self?.interruptForSecurity() } }
  }

  private func handle(_ outcome: IOSSweepCallWorkerOutcome, request candidate: IOSSweepCallRequest) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isTerminal, operationBoundaryIsCurrent(candidate),
      UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured
    else { discard(outcome); interruptForSecurity(); return }
    switch outcome {
    case .expired: finish(.expired(identity: candidate.operationId))
    case .interrupted: finish(.interrupted(identity: candidate.operationId))
    case .busy: finish(.failed(code: "E_SWEEP_CALL_BUSY"))
    case .storage: finish(.failed(code: "E_SWEEP_CALL_STORAGE"))
    case .failed: finish(.failed(code: "E_SWEEP_CALL_SIGNING"))
    case .signed(var raw, var hash):
      guard !raw.isEmpty, hash.count == 32 else {
        wipe(&raw); wipe(&hash); finish(.interrupted(identity: candidate.operationId)); return
      }
      let transactionHash = hex(hash)
      let continuationSessionId: String?
      switch IOSSweepContinuationRegistry.advance(candidate, transactionHash: transactionHash) {
      case .rejected:
        wipe(&raw); wipe(&hash); IOSSweepContinuationRegistry.drop(candidate)
        finish(.interrupted(identity: candidate.operationId)); return
      case .accepted(let sessionId): continuationSessionId = sessionId
      }
      let signed = IOSSweepCallSignedResult(
        identity: candidate.operationId, operationId: candidate.operationId,
        rawTransaction: hex(raw), transactionHash: transactionHash,
        evidenceFingerprint: candidate.evidenceFingerprint,
        evidenceExpiresAtMs: candidate.expiresAtMs, profile: candidate.profile,
        unsignedTransaction: candidate.unsignedTransactionHex,
        callIndex: candidate.callIndex, callCount: candidate.callCount,
        continuationSessionId: continuationSessionId,
        configFingerprint: candidate.configFingerprint
      )
      wipe(&raw); wipe(&hash); finish(.signed(signed))
    }
  }

  private func nativeOutcome(
    _ result: IOSVaultOpenResult<IOSVaultNativeTransferOperationResult>
  ) -> IOSSweepCallWorkerOutcome {
    switch result {
    case .failed(.cancelled), .failed(.crypto(.authenticationRequired)),
      .failed(.crypto(.authenticationFailed)): return .interrupted
    case .failed(.busy): return .busy
    case .failed(.storage): return .storage
    case .failed: return .failed
    case .opened(.expired): return .expired
    case .opened(.reviewRequired): return .interrupted
    case .opened(.accountMismatch), .opened(.failed): return .failed
    case .opened(.signed(let raw, let hash)): return .signed(raw: raw, hash: hash)
    }
  }

  private func erc20Outcome(
    _ result: IOSVaultOpenResult<IOSVaultErc20TransferOperationResult>,
    expectedSigner: Data
  ) -> IOSSweepCallWorkerOutcome {
    switch result {
    case .failed(.cancelled), .failed(.crypto(.authenticationRequired)),
      .failed(.crypto(.authenticationFailed)): return .interrupted
    case .failed(.busy): return .busy
    case .failed(.storage): return .storage
    case .failed: return .failed
    case .opened(.expired): return .expired
    case .opened(.reviewRequired): return .interrupted
    case .opened(.accountMismatch), .opened(.failed): return .failed
    case .opened(.signed(let raw, let hash, var signer)):
      guard signer == expectedSigner else {
        var mutableRaw = raw
        var mutableHash = hash
        wipe(&signer); wipe(&mutableRaw); wipe(&mutableHash)
        return .failed
      }
      wipe(&signer); return .signed(raw: raw, hash: hash)
    }
  }

  private func operationAuthorityIsCurrent(_ candidate: IOSSweepCallRequest) -> Bool {
    admissionValidation(candidate) && IOSSweepCallRequestParser.currentTimeMs < candidate.expiresAtMs
  }

  private func operationBoundaryIsCurrent(_ candidate: IOSSweepCallRequest) -> Bool {
    locked { securityBoundaryActive && !terminalDelivered } && operationAuthorityIsCurrent(candidate)
  }

  private func installObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        guard let self, !self.isAuthenticationInFlight else { return }
        self.interruptForSecurity()
      },
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak self] _ in self?.interruptForSecurity() },
      center.addObserver(
        forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main
      ) { [weak self] _ in if UIScreen.main.isCaptured { self?.interruptForSecurity() } },
      center.addObserver(
        forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main
      ) { [weak self] _ in self?.interruptForSecurity() },
    ]
  }

  private func interruptForSecurity() {
    dispatchPrecondition(condition: .onQueue(.main))
    if privacyCover == nil, let view = navigationController?.view {
      let cover = UIView(frame: view.bounds); cover.backgroundColor = .systemBackground
      cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      cover.isAccessibilityElement = true; cover.accessibilityLabel = "Sweep review hidden"
      view.addSubview(cover); privacyCover = cover
    }
    coordinator.lock(); finish(.interrupted(identity: request.operationId))
  }

  private func finish(_ result: IOSSweepCallFlowTerminal) {
    dispatchPrecondition(condition: .onQueue(.main))
    let deliver = locked { () -> Bool in
      guard !terminalDelivered else { return false }
      terminalDelivered = true; securityBoundaryActive = false; authenticationInFlight = false
      return true
    }
    guard deliver else { return }
    if case .signed(_) = result {} else { IOSSweepContinuationRegistry.drop(request) }
    coordinator.lock(); request.clearBuffers(); prepared.clearBuffers()
    observers.forEach(NotificationCenter.default.removeObserver); observers.removeAll()
    screen?.clearRequestUI()
    if let navigationController {
      navigationController.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) {
        self.terminal(result)
      }
    } else { terminal(result) }
  }

  private func discard(_ outcome: IOSSweepCallWorkerOutcome) {
    if case .signed(var raw, var hash) = outcome { wipe(&raw); wipe(&hash) }
  }

  private func wipe(_ value: inout Data) {
    value.resetBytes(in: 0..<value.count); value.removeAll(keepingCapacity: false)
  }

  private func hex(_ value: Data) -> String {
    "0x" + value.map { String(format: "%02x", $0) }.joined()
  }

  private var isExpired: Bool { IOSSweepCallRequestParser.currentTimeMs >= request.expiresAtMs }
  private var isTerminal: Bool { locked { terminalDelivered } }
  private var isAuthenticationInFlight: Bool { locked { authenticationInFlight } }
  private func setAuthenticationInFlight(_ value: Bool) { locked { authenticationInFlight = value } }
  private func locked<T>(_ operation: () -> T) -> T {
    monitor.lock(); defer { monitor.unlock() }; return operation()
  }

  deinit {
    observers.forEach(NotificationCenter.default.removeObserver)
    request.clearBuffers(); prepared.clearBuffers()
  }
}

private final class IOSSweepCallViewController: UIViewController {
  private weak var flow: IOSSweepCallFlowController?
  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private var approveButton: UIButton?
  private var acknowledgements = [UIButton]()
  private var acknowledged = [Bool]()
  private var expiryTimer: Timer?

  init(flow: IOSSweepCallFlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(
      red: 7.0 / 255.0, green: 9.0 / 255.0, blue: 7.0 / 255.0, alpha: 1
    )
    scroll.translatesAutoresizingMaskIntoConstraints = false; scroll.alwaysBounceVertical = true
    view.addSubview(scroll)
    stack.axis = .vertical; stack.spacing = 14; stack.translatesAutoresizingMaskIntoConstraints = false
    stack.isLayoutMarginsRelativeArrangement = true
    stack.layoutMargins = UIEdgeInsets(top: 24, left: 20, bottom: 24, right: 20)
    scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
    ])
  }

  func render(
    request: IOSSweepCallRequest,
    prepared: IOSSweepPreparedProfile,
    continuationAdmission: IOSSweepContinuationRegistry.Admission,
    pendingBackup: Bool
  ) {
    title = "Review transfer"
    addHeading("Review transfer \(request.callIndex + 1) of \(request.callCount)", style: .title1)
    addField("Execution", "Sequential and non-atomic")
    addField(
      "Earlier in this native session",
      continuationAdmission.priorSignedCalls.isEmpty
        ? "No prior calls"
        : "\(continuationAdmission.priorSignedCalls.count) transfer(s) signed in this native session"
    )
    for completed in continuationAdmission.priorSignedCalls {
      addField(
        "Transfer \(completed.index + 1) signed in this native session",
        "\(completed.transactionHash)\n\(completed.operationId)", mono: true
      )
    }
    addField("From", request.signer.address, mono: true)
    addField("Network", "\(request.chain.name) · \(request.chain.id)")
    var warnings = [String]()
    switch prepared {
    case .native(_, _, let review):
      addField("Current action", "Send native \(request.chain.currencySymbol)")
      addField("Amount", review.amount)
      addField("Recipient", request.callTo, mono: true)
      warnings.append(contentsOf: review.warnings)
    case .erc20(_, let facts):
      addField("Current action", "Transfer the selected token balance")
      addField(
        "Token amount",
        IOSNativeTransferReviewPolicy.format(
          facts.amount, decimals: facts.tokenDecimals, symbol: "token units"
        )
      )
      addField("Recipient", hex(facts.recipient), mono: true)
      addField("Token contract", request.callTo, mono: true)
      warnings.append(contentsOf: facts.warnings.map(warningCopy).sorted())
      if pendingBackup { warnings.append("This wallet backup has not been verified.") }
    }
    addField("Calldata", request.callData, mono: true)
    addField("Nonce", request.nonce.decimal, mono: true)
    addField("Gas estimate", request.gasEstimate.decimal, mono: true)
    addField("Gas limit", request.gasLimit.decimal, mono: true)
    addField("Maximum fee per gas", request.maxFeePerGas.decimal, mono: true)
    addField("Priority fee per gas", request.maxPriorityFeePerGas.decimal, mono: true)
    addField(
      "Maximum execution fee",
      IOSNativeTransferReviewPolicy.format(
        request.executionMaximumFee, decimals: 18, symbol: request.chain.currencySymbol
      )
    )
    addField(
      "Additional data fee",
      IOSNativeTransferReviewPolicy.format(
        request.l1Fee, decimals: 18, symbol: request.chain.currencySymbol
      )
    )
    addField("Configured-RPC check", simulationCopy(request), mono: true)
    addField("Evidence fingerprint", request.evidenceFingerprint, mono: true)
    addField("Unsigned transaction", request.unsignedTransactionHex, mono: true)
    warnings.append(IOSSweepCallReviewCopy.partialCompletion)
    warnings.append(IOSSweepCallReviewCopy.noAutomaticSuffix)
    if !continuationAdmission.priorSignedCalls.isEmpty {
      warnings.append(IOSSweepCallReviewCopy.priorNativeSession)
    }
    addHeading("Warnings", style: .headline)
    acknowledged = Array(repeating: false, count: warnings.count)
    for (index, warning) in warnings.enumerated() {
      let button = makeButton("☐ \(warning)", filled: false)
      button.contentHorizontalAlignment = .leading; button.tag = index
      button.accessibilityLabel = warning; button.accessibilityValue = "Not checked"
      button.addTarget(self, action: #selector(toggleAcknowledgement(_:)), for: .touchUpInside)
      acknowledgements.append(button); stack.addArrangedSubview(button)
    }
    addField(
      "Transfers remaining after this one", "\(request.remainingCallCount) · each needs a fresh action"
    )
    let formatter = DateFormatter(); formatter.dateStyle = .medium; formatter.timeStyle = .medium
    addField(
      "Review expires",
      formatter.string(from: Date(timeIntervalSince1970: TimeInterval(request.expiresAtMs) / 1_000))
    )
    let separator = UIView()
    separator.backgroundColor = UIColor(
      red: 61.0 / 255.0, green: 73.0 / 255.0, blue: 63.0 / 255.0, alpha: 1
    )
    separator.heightAnchor.constraint(equalToConstant: 1).isActive = true
    stack.addArrangedSubview(separator)
    let reject = makeButton("Reject", filled: false)
    reject.addTarget(self, action: #selector(reject), for: .touchUpInside)
    stack.addArrangedSubview(reject)
    let approve = makeButton("Sign this transfer", filled: true)
    approve.addTarget(self, action: #selector(approve), for: .touchUpInside)
    stack.addArrangedSubview(approve); approveButton = approve; updateApproval()
    scheduleExpiry(request.expiresAtMs)
    UIAccessibility.post(notification: .screenChanged, argument: stack.arrangedSubviews.first)
  }

  var approvalRequirementsSatisfied: Bool { acknowledged.allSatisfy { $0 } }
  func announceRequirements() {
    UIAccessibility.post(
      notification: .announcement,
      argument: "Acknowledge every Sweep warning before signing."
    )
  }
  func setWorking(_ working: Bool) {
    approveButton?.isEnabled = !working && approvalRequirementsSatisfied
    acknowledgements.forEach { $0.isEnabled = !working }
  }
  func clearRequestUI() {
    expiryTimer?.invalidate(); expiryTimer = nil; acknowledged.removeAll(); acknowledgements.removeAll()
    approveButton = nil
    stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
  }

  private func simulationCopy(_ request: IOSSweepCallRequest) -> String {
    if request.simulation.source == "eth-simulate-v1" {
      return "eth_simulateV1 succeeded · block \(request.simulation.blockNumber?.decimal ?? "unavailable") · gas used \(request.simulation.gasUsed?.decimal ?? "unavailable") · \(request.simulation.blockHash ?? "unavailable")"
    }
    return "eth_call fallback succeeded at anchor \(request.anchorNumber.decimal) · gas usage unavailable · \(request.anchorHash)"
  }

  private func warningCopy(_ warning: IOSErc20TransferWarning) -> String {
    switch warning {
    case .testnet: return "This call is on a test network."
    case .staleEvidence: return "The token evidence is close to expiry."
    case .unverifiedRecipient: return "The recipient is not independently verified."
    case .customToken: return "Token metadata is custom and not independently verified."
    }
  }

  private func addHeading(_ text: String, style: UIFont.TextStyle) {
    let label = makeLabel(text); let fallback = UIFont.preferredFont(forTextStyle: style)
    let base = UIFont(name: "Recursive-SansLinearStatic", size: fallback.pointSize) ?? fallback
    label.font = UIFontMetrics(forTextStyle: style).scaledFont(for: base)
    label.accessibilityTraits = .header; stack.addArrangedSubview(label)
  }
  private func addField(_ heading: String, _ value: String, mono: Bool = false) {
    addHeading(heading, style: .caption1); stack.addArrangedSubview(makeLabel(value, mono: mono))
  }
  private func makeLabel(_ text: String, mono: Bool = false) -> UILabel {
    let label = UILabel(); label.text = text
    label.textColor = UIColor(
      red: 242.0 / 255.0, green: 244.0 / 255.0, blue: 239.0 / 255.0, alpha: 1
    )
    label.numberOfLines = 0
    label.lineBreakMode = .byCharWrapping; label.adjustsFontForContentSizeCategory = true
    let base = mono
      ? (UIFont(name: "FiraCode-Regular", size: 14) ?? .monospacedSystemFont(ofSize: 14, weight: .regular))
      : (UIFont(name: "Recursive-SansLinearStatic", size: 16) ?? .preferredFont(forTextStyle: .body))
    label.font = UIFontMetrics(forTextStyle: mono ? .callout : .body).scaledFont(for: base)
    return label
  }
  private func makeButton(_ text: String, filled: Bool) -> UIButton {
    var config = filled ? UIButton.Configuration.filled() : .plain(); config.title = text
    config.baseForegroundColor = filled
      ? UIColor(red: 18.0 / 255.0, green: 21.0 / 255.0, blue: 15.0 / 255.0, alpha: 1)
      : UIColor(red: 242.0 / 255.0, green: 244.0 / 255.0, blue: 239.0 / 255.0, alpha: 1)
    config.background.backgroundColor = filled
      ? UIColor(red: 135.0 / 255.0, green: 168.0 / 255.0, blue: 128.0 / 255.0, alpha: 1)
      : UIColor(red: 23.0 / 255.0, green: 29.0 / 255.0, blue: 25.0 / 255.0, alpha: 1)
    config.background.cornerRadius = filled ? 7 : 5
    let button = UIButton(configuration: config)
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
    button.titleLabel?.numberOfLines = 0; button.titleLabel?.adjustsFontForContentSizeCategory = true
    return button
  }
  private func hex(_ data: Data) -> String {
    "0x" + data.map { String(format: "%02x", $0) }.joined()
  }
  private func updateApproval() {
    approveButton?.isEnabled = approvalRequirementsSatisfied
    approveButton?.accessibilityHint = approvalRequirementsSatisfied
      ? "Signs only the exact current Sweep call" : "Acknowledge every warning first"
  }
  private func scheduleExpiry(_ milliseconds: Int64) {
    expiryTimer?.invalidate()
    let interval = max(0, TimeInterval(milliseconds) / 1_000 - Date().timeIntervalSince1970)
    let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in
      self?.flow?.expiredWhileVisible()
    }
    expiryTimer = timer; RunLoop.main.add(timer, forMode: .common)
  }
  @objc private func toggleAcknowledgement(_ sender: UIButton) {
    guard acknowledged.indices.contains(sender.tag) else { return }
    acknowledged[sender.tag].toggle()
    var config = sender.configuration
    config?.title = "\(acknowledged[sender.tag] ? "☑︎" : "☐") \(sender.accessibilityLabel ?? "Warning")"
    sender.configuration = config
    sender.accessibilityValue = acknowledged[sender.tag] ? "Checked" : "Not checked"
    if acknowledged[sender.tag] { sender.accessibilityTraits.insert(.selected) }
    else { sender.accessibilityTraits.remove(.selected) }
    updateApproval()
  }
  @objc private func reject() { flow?.rejectByUser() }
  @objc private func approve() { flow?.approve() }
}
