import CoreFoundation
import Foundation
import UIKit

enum IOSEIP712V4RequestError: Error { case invalid }

/// The bridge accepts only public request metadata and exact JSON bytes. In
/// particular, it has no digest, hash, risk, review, or rendering fields.
struct IOSEIP712V4Request {
  let identity: String
  let vaultId: String
  let accountType: String
  let address: String
  let derivationPath: String?
  let chainId: String
  let expiresAt: Int64
  let requesterLabel: String
  let requesterURL: String?
  var typedData: Data
  var expectedAddress: Data

  init(record: [String: Any], nowSeconds: Int64 = IOSPersonalSignRequest.nowSeconds) throws {
    let keys: Set<String> = [
      "kind", "identity", "vaultId", "accountType", "address", "derivationPath",
      "chainId", "expiresAt", "requesterLabel", "requesterUrl", "typedDataHex",
    ]
    guard Set(record.keys) == keys,
      record["kind"] as? String == "eip712V4",
      let typedDataHex = record["typedDataHex"] as? String,
      let typedData = Self.(typedDataHex)
    else { throw IOSEIP712V4RequestError.invalid }

    // Reuse the exact established parser for the shared signer tuple,
    // requester, path, chain, expiry, and canonical address rules.
    var common = record
    common["kind"] = "personalSign"
    common.removeValue(forKey: "typedDataHex")
    common["messageHex"] = "0x"
    let parsed = try IOSPersonalSignRequest(record: common, nowSeconds: nowSeconds)
    identity = parsed.identity
    vaultId = parsed.vaultId
    accountType = parsed.accountType
    address = parsed.address
    derivationPath = parsed.derivationPath
    chainId = parsed.chainId
    expiresAt = parsed.expiresAt
    requesterLabel = parsed.requesterLabel
    requesterURL = parsed.requesterURL
    expectedAddress = parsed.expectedAddress
    self.typedData = typedData
    var mutableParsed = parsed
    mutableParsed.clearBuffers()
  }

  mutating func clearBuffers() {
    typedData.resetBytes(in: 0..<typedData.count)
    expectedAddress.resetBytes(in: 0..<expectedAddress.count)
    typedData.removeAll(keepingCapacity: false)
    expectedAddress.removeAll(keepingCapacity: false)
  }

  private static func IOSEIP712Validation.decodeTypedData(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count >= 2,
      (value.utf8.count - 2).isMultiple(of: 2),
      (value.utf8.count - 2) / 2 <= 32_768
    else { return nil }
    let digits = value.dropFirst(2)
    guard digits.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else {
      return nil
    }
    var output = Data(capacity: digits.utf8.count / 2)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      output.append(byte)
      index = next
    }
    // Rust separately parses it, but rejecting non-UTF-8 here prevents any
    // request from reaching UI/storage before it has a text byte contract.
    guard String(data: output, encoding: .utf8) != nil else {
      output.resetBytes(in: 0..<output.count)
      return nil
    }
    return output
  }
}

enum IOSEIP712AuthorityRisk: String, CaseIterable, Hashable {
  case tokenSpendAuthority = "token-spend-authority"
  case tokenTransferAuthority = "token-transfer-authority"
  case maximumAmount = "maximum-amount"
  case unlimitedAllowance = "unlimited-allowance"
  case expired
  case notYetValid
  case invalidWindow
  case noncanonicalPermit2Contract = "noncanonical-permit2-contract"
  case zeroSpender = "zero-spender"
}

struct IOSEIP2612PermitAuthority: Equatable {
  let owner: String
  let spender: String
  let value: String
  let nonce: String
  let deadline: String
  let verifyingContract: String
  let domainChainId: String
  let grantsAuthority: Bool
  let maximumAmount: Bool
  let structuralRisks: [IOSEIP712AuthorityRisk]
}

struct IOSDaiPermitAuthority: Equatable {
  let holder: String
  let spender: String
  let nonce: String
  let expiry: String
  let unboundedExpiry: Bool
  let allowed: Bool
  let verifyingContract: String
  let domainChainId: String
  let grantsAuthority: Bool
  let unlimitedAllowance: Bool
  let structuralRisks: [IOSEIP712AuthorityRisk]
}

struct IOSPermit2Permission: Equatable {
  let token: String
  let amount: String
  let expiration: String?
  let nonce: String?
}

struct IOSPermit2Authority: Equatable {
  let kind: String
  let primaryType: String
  let verifyingContract: String
  let domainChainId: String
  let canonicalContract: Bool
  let spender: String
  let deadline: String
  let permissions: [IOSPermit2Permission]
  let batch: Bool
  let witness: Bool
  let grantsAuthority: Bool
  let maximumAmount: Bool
  let structuralRisks: [IOSEIP712AuthorityRisk]
  let nonce: String?
  let witnessHash: String?
}

struct IOSErc3009TransferAuthority: Equatable {
  let kind: String
  let primaryType: String
  let from: String
  let to: String
  let value: String
  let validAfter: String
  let validBefore: String
  let nonce: String
  let verifyingContract: String
  let domainChainId: String
  let grantsAuthority: Bool
  let maximumAmount: Bool
  let structuralRisks: [IOSEIP712AuthorityRisk]
}

struct IOSErc3009CancelAuthority: Equatable {
  let primaryType: String
  let authorizer: String
  let nonce: String
  let verifyingContract: String
  let domainChainId: String
}

enum IOSEIP712V4Authority: Equatable {
  case eip2612(IOSEIP2612PermitAuthority)
  case dai(IOSDaiPermitAuthority)
  case permit2(IOSPermit2Authority)
  case erc3009Transfer(IOSErc3009TransferAuthority)
  case erc3009Cancel(IOSErc3009CancelAuthority)

  func admitsSigner(_ address: String) -> Bool {
    switch self {
    case .eip2612(let authority): return authority.owner == address
    case .dai(let authority): return authority.holder == address
    case .permit2: return address.range(of: #"^0x[0-9a-f]{40}$"#, options: .regularExpression) != nil
    case .erc3009Transfer(let authority): return authority.from == address
    case .erc3009Cancel(let authority): return authority.authorizer == address
    }
  }
}

struct IOSEIP712AuthorityVerdict: Equatable {
  let authority: IOSEIP712V4Authority
  let expired: Bool
  let risks: [IOSEIP712AuthorityRisk]
}

enum IOSEIP712V4PermitReview: Equatable {
  case unrecognized
  case recognized(IOSEIP712AuthorityVerdict)

  var isRecognized: Bool {
    if case .recognized = self { return true }
    return false
  }

  var isExpired: Bool {
    guard case .recognized(let verdict) = self else { return false }
    return verdict.expired
  }

  var expirationBoundary: Int64? {
    guard case .recognized(let verdict) = self else { return nil }
    func inclusive(_ value: String) -> Int64? {
      guard let seconds = Int64(value), seconds < Int64.max else { return nil }
      return seconds + 1
    }
    switch verdict.authority {
    case .eip2612(let authority): return inclusive(authority.deadline)
    case .dai(let authority): return authority.unboundedExpiry ? nil : inclusive(authority.expiry)
    case .permit2(let authority):
      let boundaries = [inclusive(authority.deadline)] + authority.permissions.map { permission in
        permission.expiration.flatMap { inclusive($0) }
      }
      return boundaries.compactMap { $0 }.min()
    case .erc3009Transfer(let authority): return Int64(authority.validBefore)
    case .erc3009Cancel: return nil
    }
  }

  func admitsOwner(_ admittedAddress: String) -> Bool {
    guard case .recognized(let verdict) = self else { return true }
    return verdict.authority.admitsSigner(admittedAddress)
  }
}

/// Stable wall time advanced only by system uptime, so wall-clock edits cannot alter a review.
final class IOSEIP712AuthorityClock: @unchecked Sendable {
  private let wallStart: Int64
  private let monotonicStart: TimeInterval
  private let monotonicNow: () -> TimeInterval

  init(
    wallStart: Int64 = Int64(Date().timeIntervalSince1970.rounded(.down)),
    monotonicStart: TimeInterval = ProcessInfo.processInfo.systemUptime,
    monotonicNow: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
  ) {
    self.wallStart = max(0, wallStart); self.monotonicStart = max(0, monotonicStart); self.monotonicNow = monotonicNow
  }

  func nowSeconds() -> Int64 {
    let elapsed = max(0, monotonicNow() - monotonicStart)
    let bounded = min(elapsed.rounded(.down), TimeInterval(Int64.max - wallStart))
    return wallStart + Int64(bounded)
  }
}

struct IOSEIP712V4StrictReview {
  let object: [String: Any]
  let permit: IOSEIP712V4PermitReview
}

struct IOSEIP712V4Analysis: Equatable {
  var reviewJSON: String
  var reviewBytes: Data
  var analysisBytes: Data
  var digest: Data
  let riskFlags: UInt8
  var reviewObject: [String: Any]
  let permit: IOSEIP712V4PermitReview

  mutating func clearBuffers() {
    reviewBytes.resetBytes(in: 0..<reviewBytes.count)
    analysisBytes.resetBytes(in: 0..<analysisBytes.count)
    digest.resetBytes(in: 0..<digest.count)
    reviewBytes.removeAll(keepingCapacity: false)
    analysisBytes.removeAll(keepingCapacity: false)
    digest.removeAll(keepingCapacity: false)
    reviewJSON.removeAll(keepingCapacity: false)
    reviewObject.removeAll(keepingCapacity: false)
  }

  static func == (lhs: IOSEIP712V4Analysis, rhs: IOSEIP712V4Analysis) -> Bool {
    lhs.reviewBytes == rhs.reviewBytes && lhs.analysisBytes == rhs.analysisBytes &&
      lhs.permit == rhs.permit
  }
}

enum IOSEIP712V4Analyzer {
  private static let statusOK: Int32 = 0
  private static let reviewCapacity = 262_144
  private static let analysisLength = 100
  private static let allowedRisks: UInt8 = 0x1f

  static func analyze(
    typedData: Data, chainId: String,
    nowSeconds: Int64 = IOSPersonalSignRequest.nowSeconds
  ) -> IOSEIP712V4Analysis? {
    guard nowSeconds >= 0, typedData.count <= 32_768,
      let chain = chainId.data(using: .utf8), chain.count <= 85
    else { return nil }
    var review = Data(count: reviewCapacity)
    var analysis = Data(count: analysisLength)
    var written = 0
    let status = typedData.withUnsafeBytes { typedBytes in
      chain.withUnsafeBytes { chainBytes in
        review.withUnsafeMutableBytes { reviewBytes in
          analysis.withUnsafeMutableBytes { analysisBytes in
            wren_eip712_v4_analyze(
              typedBytes.eip712UInt8BaseAddress, typedBytes.count,
              chainBytes.eip712UInt8BaseAddress, chainBytes.count,
              reviewBytes.eip712UInt8BaseAddress, reviewBytes.count, &written,
              analysisBytes.eip712UInt8BaseAddress, analysisBytes.count
            )
          }
        }
      }
    }
    defer {
      review.resetBytes(in: 0..<review.count)
      analysis.resetBytes(in: 0..<analysis.count)
    }
    guard status == statusOK, written > 0, written <= reviewCapacity,
      analysis.count == analysisLength,
      analysis[96] == 2,
      analysis[97] & ~allowedRisks == 0,
      analysis[98] == 0, analysis[99] == 0
    else { return nil }
    var exactReview = Data(review.prefix(written))
    guard let json = String(data: exactReview, encoding: .utf8),
      let review = strictReview(exactReview, nowSeconds: nowSeconds)
    else {
      exactReview.resetBytes(in: 0..<exactReview.count)
      return nil
    }
    let digest = analysis.subdata(in: 64..<96)
    return IOSEIP712V4Analysis(
      reviewJSON: json,
      reviewBytes: exactReview,
      analysisBytes: analysis,
      digest: digest,
      riskFlags: analysis[97],
      reviewObject: review.object,
      permit: review.permit
    )
  }

  /// Rust emits canonical JSON, but native UI still checks the whole ABI
  /// contract so a malformed/badly-versioned library result cannot be shown.
  static func strictReviewObject(_ json: Data) -> [String: Any]? {
    strictReview(json, nowSeconds: 0)?.object
  }

  static func strictReview(
    _ json: Data, nowSeconds: Int64
  ) -> IOSEIP712V4StrictReview? {
    guard IOSStrictJSONDuplicateKeyScanner.accepts(json),
      let root = try? JSONSerialization.jsonObject(with: json, options: []),
      let object = root as? [String: Any],
      nowSeconds >= 0,
      Set(object.keys) == Set(["version", "primaryType", "types", "domain", "message", "permit"]),
      (object["version"]) == 2,
      let primary = object["primaryType"] as? String, !primary.isEmpty,
      let types = object["types"] as? [String: Any], !types.isEmpty,
      let domain = object["domain"] as? [String: Any],
      let message = object["message"] as? [String: Any],
      types["EIP712Domain"] != nil, types[primary] != nil,
      (types), (domain), IOSEIP712Validation.validateValue(message),
      let permit = parsePermit(
        object["permit"], primary: primary, types: types,
        domain: domain, message: message, nowSeconds: nowSeconds
      )
    else { return nil }
    return IOSEIP712V4StrictReview(object: object, permit: permit)
  }

  private static let eip2612Fields: [(String, String)] = [
    ("owner", "address"), ("spender", "address"), ("value", "uint256"),
    ("nonce", "uint256"), ("deadline", "uint256"),
  ]
  private static let daiFields: [(String, String)] = [
    ("holder", "address"), ("spender", "address"), ("nonce", "uint256"),
    ("expiry", "uint256"), ("allowed", "bool"),
  ]
  private static let tokenDomainFields: [(String, String)] = [
    ("name", "string"), ("version", "string"), ("chainId", "uint256"),
    ("verifyingContract", "address"),
  ]
  private static let permit2DomainFields: [(String, String)] = [
    ("name", "string"), ("chainId", "uint256"), ("verifyingContract", "address"),
  ]
  private static let maximumUInt256 =
    "115792089237316195423570985008687907853269984665640564039457584007913129639935"
  private static let maximumUInt160 =
    "1461501637330902918203684832716283019655932542975"
  private static let maximumUInt48 = "281474976710655"
  private static let permit2Contract = "0x000000000022d473030f116ddee9f6b43ac78ba3"
  private static let zeroAddress = "0x0000000000000000000000000000000000000000"

  private struct Permit2Shape {
    let allowance: Bool
    let batch: Bool
    let witness: Bool
  }

  private static func parsePermit(
    _ candidate: Any?, primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any], nowSeconds: Int64
  ) -> IOSEIP712V4PermitReview? {
    guard let permit = candidate as? [String: Any],
      let recognized = (permit["recognized"])
    else { return nil }

    let recognizedSchema = recognizedAuthorityShape(primary: primary, types: types, domain: domain)
    if !recognized {
      guard Set(permit.keys) == Set(["recognized"]), !recognizedSchema else { return nil }
      return .unrecognized
    }

    guard recognizedSchema,
      Set(permit.keys) == Set(["recognized", "authority"]),
      let authority = permit["authority"] as? [String: Any],
      let parsed = parseAuthority(
        authority, primary: primary, types: types, domain: domain, message: message
      )
    else { return nil }
    return .recognized(evaluate(parsed, nowSeconds: nowSeconds))
  }

  private static func parseAuthority(
    _ authority: [String: Any], primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any]
  ) -> IOSEIP712V4Authority? {
    switch authority["kind"] as? String {
    case "eip2612-permit": return parseEIP2612(authority, primary: primary, types: types, domain: domain, message: message)
    case "dai-permit": return parseDai(authority, primary: primary, types: types, domain: domain, message: message)
    case "permit2-allowance", "permit2-transfer": return parsePermit2(authority, primary: primary, types: types, domain: domain, message: message)
    case "erc3009-transfer", "erc3009-receive", "erc3009-cancel": return parseERC3009(authority, primary: primary, types: types, domain: domain, message: message)
    default: return nil
    }
  }

  private static func parseEIP2612(
    _ authority: [String: Any], primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any]
  ) -> IOSEIP712V4Authority? {
    let authorityKeys = Set([
      "kind", "version", "owner", "spender", "value", "nonce", "deadline",
      "verifyingContract", "domainChainId", "grantsAuthority", "maximumAmount", "structuralRisks",
    ])
    guard primary == "Permit", Set(types.keys) == Set(["EIP712Domain", "Permit"]),
      (types["Permit"], eip2612Fields), standardTokenDomain(types),
      Set(authority.keys) == authorityKeys, authority["kind"] as? String == "eip2612-permit",
      IOSEIP712Validation.exactInteger(authority["version"]) == 1,
      Set(domain.keys) == Set(["name", "version", "chainId", "verifyingContract"]),
      domain["name"] is String, domain["version"] is String,
      Set(message.keys) == Set(["owner", "spender", "value", "nonce", "deadline"]),
      let owner = (authority["owner"]),
      let spender = IOSEIP712Validation.canonicalAddress(authority["spender"]),
      let value = canonicalUInt256(authority["value"]),
      let nonce = canonicalUInt256(authority["nonce"]),
      let deadline = canonicalUInt256(authority["deadline"]),
      let verifyingContract = IOSEIP712Validation.canonicalAddress(authority["verifyingContract"]),
      let domainChainId = canonicalUInt256(authority["domainChainId"]),
      owner == IOSEIP712Validation.canonicalAddress(message["owner"]),
      spender == IOSEIP712Validation.canonicalAddress(message["spender"]),
      value == canonicalUInt256(message["value"]),
      nonce == canonicalUInt256(message["nonce"]),
      deadline == canonicalUInt256(message["deadline"]),
      verifyingContract == IOSEIP712Validation.canonicalAddress(domain["verifyingContract"]),
      domainChainId == canonicalUInt256(domain["chainId"]),
      let grantsAuthority = IOSEIP712Validation.exactBoolean(authority["grantsAuthority"]),
      let maximumAmount = IOSEIP712Validation.exactBoolean(authority["maximumAmount"]),
      let riskNames = authority["structuralRisks"] as? [Any]
    else { return nil }

    let expectedGrantsAuthority = value != "0"
    let expectedMaximumAmount = value == maximumUInt256
    var expectedStructuralRisks = [IOSEIP712AuthorityRisk]()
    if expectedGrantsAuthority { expectedStructuralRisks.append(.tokenSpendAuthority) }
    if expectedMaximumAmount { expectedStructuralRisks.append(.maximumAmount) }
    if spender == zeroAddress { expectedStructuralRisks.append(.zeroSpender) }
    let structuralRisks = riskNames.compactMap { value -> IOSEIP712AuthorityRisk? in
      guard let name = value as? String else { return nil }
      return IOSEIP712AuthorityRisk(rawValue: name)
    }
    guard structuralRisks.count == riskNames.count,
      structuralRisks == expectedStructuralRisks,
      grantsAuthority == expectedGrantsAuthority,
      maximumAmount == expectedMaximumAmount
    else { return nil }

    return .eip2612(IOSEIP2612PermitAuthority(
      owner: owner, spender: spender, value: value, nonce: nonce,
      deadline: deadline, verifyingContract: verifyingContract,
      domainChainId: domainChainId, grantsAuthority: grantsAuthority,
      maximumAmount: maximumAmount, structuralRisks: structuralRisks
    ))
  }

  private static func parseDai(
    _ authority: [String: Any], primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any]
  ) -> IOSEIP712V4Authority? {
    let keys = Set([
      "kind", "version", "holder", "spender", "nonce", "expiry", "unboundedExpiry", "allowed",
      "verifyingContract", "domainChainId", "grantsAuthority", "unlimitedAllowance", "structuralRisks",
    ])
    guard primary == "Permit", Set(types.keys) == Set(["EIP712Domain", "Permit"]),
      IOSEIP712Validation.matchesFields(types["Permit"], daiFields), standardTokenDomain(types),
      Set(authority.keys) == keys, authority["kind"] as? String == "dai-permit", IOSEIP712Validation.exactInteger(authority["version"]) == 1,
      Set(domain.keys) == Set(["name", "version", "chainId", "verifyingContract"]),
      domain["name"] is String, domain["version"] is String,
      Set(message.keys) == Set(["holder", "spender", "nonce", "expiry", "allowed"]),
      let holder = IOSEIP712Validation.canonicalAddress(authority["holder"]), let spender = IOSEIP712Validation.canonicalAddress(authority["spender"]),
      let nonce = canonicalUInt256(authority["nonce"]), let expiry = canonicalUInt256(authority["expiry"]),
      let verifyingContract = IOSEIP712Validation.canonicalAddress(authority["verifyingContract"]),
      let domainChainId = canonicalUInt256(authority["domainChainId"]),
      let allowed = IOSEIP712Validation.exactBoolean(authority["allowed"]), let unboundedExpiry = IOSEIP712Validation.exactBoolean(authority["unboundedExpiry"]),
      let grantsAuthority = IOSEIP712Validation.exactBoolean(authority["grantsAuthority"]), let unlimitedAllowance = IOSEIP712Validation.exactBoolean(authority["unlimitedAllowance"]),
      holder == IOSEIP712Validation.canonicalAddress(message["holder"]), spender == IOSEIP712Validation.canonicalAddress(message["spender"]),
      nonce == canonicalUInt256(message["nonce"]), expiry == canonicalUInt256(message["expiry"]),
      allowed == IOSEIP712Validation.exactBoolean(message["allowed"]), verifyingContract == IOSEIP712Validation.canonicalAddress(domain["verifyingContract"]),
      domainChainId == canonicalUInt256(domain["chainId"]), unboundedExpiry == (expiry == "0"),
      grantsAuthority == allowed, unlimitedAllowance == allowed
    else { return nil }
    var expected = [IOSEIP712AuthorityRisk]()
    if allowed { expected += [.tokenSpendAuthority, .unlimitedAllowance] }
    if spender == zeroAddress { expected.append(.zeroSpender) }
    guard structuralRisks(authority["structuralRisks"], expected: expected) != nil else { return nil }
    return .dai(IOSDaiPermitAuthority(
      holder: holder, spender: spender, nonce: nonce, expiry: expiry,
      unboundedExpiry: unboundedExpiry, allowed: allowed, verifyingContract: verifyingContract,
      domainChainId: domainChainId, grantsAuthority: grantsAuthority,
      unlimitedAllowance: unlimitedAllowance, structuralRisks: expected
    ))
  }

  private static func parsePermit2(
    _ authority: [String: Any], primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any]
  ) -> IOSEIP712V4Authority? {
    guard let shape = permit2Shape(primary: primary, types: types),
      Set(domain.keys) == Set(["name", "chainId", "verifyingContract"]), domain["name"] as? String == "Permit2"
    else { return nil }
    let expectedKind = shape.allowance ? "permit2-allowance" : "permit2-transfer"
    var keys: Set<String> = [
      "kind", "version", "primaryType", "verifyingContract", "domainChainId", "canonicalContract",
      "spender", "deadline", "permissions", "batch", "witness", "grantsAuthority", "maximumAmount", "structuralRisks",
    ]
    if !shape.allowance { keys.insert("nonce") }; if shape.witness { keys.insert("witnessHash") }
    guard Set(authority.keys) == keys, authority["kind"] as? String == expectedKind,
      authority["primaryType"] as? String == primary, IOSEIP712Validation.exactInteger(authority["version"]) == 1,
      let verifyingContract = IOSEIP712Validation.canonicalAddress(authority["verifyingContract"]),
      let domainChainId = canonicalUInt256(authority["domainChainId"]),
      let spender = IOSEIP712Validation.canonicalAddress(authority["spender"]), let deadline = canonicalUInt256(authority["deadline"]),
      let canonicalContract = IOSEIP712Validation.exactBoolean(authority["canonicalContract"]), let batch = IOSEIP712Validation.exactBoolean(authority["batch"]),
      let witness = IOSEIP712Validation.exactBoolean(authority["witness"]), let grantsAuthority = IOSEIP712Validation.exactBoolean(authority["grantsAuthority"]),
      let maximumAmount = IOSEIP712Validation.exactBoolean(authority["maximumAmount"]), let projected = authority["permissions"] as? [Any],
      verifyingContract == IOSEIP712Validation.canonicalAddress(domain["verifyingContract"]), domainChainId == canonicalUInt256(domain["chainId"]),
      canonicalContract == (verifyingContract == permit2Contract), batch == shape.batch, witness == shape.witness,
      spender == IOSEIP712Validation.canonicalAddress(message["spender"]),
      deadline == canonicalUInt256(message[shape.allowance ? "sigDeadline" : "deadline"])
    else { return nil }
    let messageNode = message[shape.allowance ? "details" : "permitted"]
    let messagePermissions: [Any]
    if shape.batch { guard let array = messageNode as? [Any] else { return nil }; messagePermissions = array }
    else { guard let item = messageNode else { return nil }; messagePermissions = [item] }
    guard projected.count > 0, projected.count <= 256, projected.count == messagePermissions.count else { return nil }
    var permissions = [IOSPermit2Permission]()
    for (projection, source) in zip(projected, messagePermissions) {
      guard let permission = parsePermit2Permission(projection, source: source, allowance: shape.allowance) else { return nil }
      permissions.append(permission)
    }
    let nonce = shape.allowance ? nil : canonicalUInt256(authority["nonce"])
    if !shape.allowance && nonce != canonicalUInt256(message["nonce"]) { return nil }
    let witnessHash = shape.witness ? canonicalBytes32(authority["witnessHash"]) : nil
    if shape.witness && witnessHash == nil { return nil }
    var messageKeys: Set<String> = shape.allowance ? ["details", "spender", "sigDeadline"] : ["permitted", "spender", "nonce", "deadline"]
    if shape.witness { messageKeys.insert("witness") }
    guard Set(message.keys) == messageKeys else { return nil }
    let expectedGrants = permissions.contains { $0.amount != "0" }
    let maximum = shape.allowance ? maximumUInt160 : maximumUInt256
    let expectedMaximum = permissions.contains { $0.amount == maximum }
    var expected = [IOSEIP712AuthorityRisk]()
    if expectedGrants { expected.append(shape.allowance ? .tokenSpendAuthority : .tokenTransferAuthority) }
    if expectedMaximum { expected.append(.maximumAmount) }
    if !canonicalContract { expected.append(.noncanonicalPermit2Contract) }
    if spender == zeroAddress { expected.append(.zeroSpender) }
    guard grantsAuthority == expectedGrants, maximumAmount == expectedMaximum,
      structuralRisks(authority["structuralRisks"], expected: expected) != nil
    else { return nil }
    return .permit2(IOSPermit2Authority(
      kind: expectedKind, primaryType: primary, verifyingContract: verifyingContract,
      domainChainId: domainChainId, canonicalContract: canonicalContract, spender: spender,
      deadline: deadline, permissions: permissions, batch: batch, witness: witness,
      grantsAuthority: grantsAuthority, maximumAmount: maximumAmount, structuralRisks: expected,
      nonce: nonce, witnessHash: witnessHash
    ))
  }

  private static func parsePermit2Permission(
    _ projectionCandidate: Any, source sourceCandidate: Any, allowance: Bool
  ) -> IOSPermit2Permission? {
    guard let projection = projectionCandidate as? [String: Any], let source = sourceCandidate as? [String: Any] else { return nil }
    let keys: Set<String> = allowance ? ["token", "amount", "expiration", "nonce"] : ["token", "amount"]
    let maximum = allowance ? maximumUInt160 : maximumUInt256
    guard Set(projection.keys) == keys, Set(source.keys) == keys,
      let token = IOSEIP712Validation.canonicalAddress(projection["token"]), let amount = canonicalUInt(projection["amount"], maximum: maximum),
      token == IOSEIP712Validation.canonicalAddress(source["token"]), amount == canonicalUInt(source["amount"], maximum: maximum)
    else { return nil }
    let expiration = allowance ? canonicalUInt(projection["expiration"], maximum: maximumUInt48) : nil
    let nonce = allowance ? canonicalUInt(projection["nonce"], maximum: maximumUInt48) : nil
    if allowance && (expiration == nil || nonce == nil || expiration != canonicalUInt(source["expiration"], maximum: maximumUInt48) || nonce != canonicalUInt(source["nonce"], maximum: maximumUInt48)) { return nil }
    return IOSPermit2Permission(token: token, amount: amount, expiration: expiration, nonce: nonce)
  }

  private static func parseERC3009(
    _ authority: [String: Any], primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any]
  ) -> IOSEIP712V4Authority? {
    guard standardTokenDomain(types), Set(domain.keys) == Set(["name", "version", "chainId", "verifyingContract"]),
      domain["name"] is String, domain["version"] is String, IOSEIP712Validation.exactInteger(authority["version"]) == 1,
      let verifyingContract = IOSEIP712Validation.canonicalAddress(authority["verifyingContract"]),
      let domainChainId = canonicalUInt256(authority["domainChainId"]),
      verifyingContract == IOSEIP712Validation.canonicalAddress(domain["verifyingContract"]), domainChainId == canonicalUInt256(domain["chainId"])
    else { return nil }
    if primary == "CancelAuthorization" {
      let keys: Set<String> = ["kind", "version", "primaryType", "authorizer", "nonce", "verifyingContract", "domainChainId", "grantsAuthority", "maximumAmount", "structuralRisks"]
      guard IOSEIP712Validation.matchesFields(types[primary], [("authorizer", "address"), ("nonce", "bytes32")]), Set(authority.keys) == keys,
        Set(message.keys) == Set(["authorizer", "nonce"]), authority["kind"] as? String == "erc3009-cancel",
        authority["primaryType"] as? String == primary, IOSEIP712Validation.exactBoolean(authority["grantsAuthority"]) == false,
        IOSEIP712Validation.exactBoolean(authority["maximumAmount"]) == false, structuralRisks(authority["structuralRisks"], expected: []) != nil,
        let authorizer = IOSEIP712Validation.canonicalAddress(authority["authorizer"]), let nonce = canonicalBytes32(authority["nonce"]),
        authorizer == IOSEIP712Validation.canonicalAddress(message["authorizer"]), nonce == canonicalBytes32(message["nonce"])
      else { return nil }
      return .erc3009Cancel(IOSErc3009CancelAuthority(primaryType: primary, authorizer: authorizer, nonce: nonce, verifyingContract: verifyingContract, domainChainId: domainChainId))
    }
    let expectedKind: String
    if primary == "TransferWithAuthorization" { expectedKind = "erc3009-transfer" }
    else if primary == "ReceiveWithAuthorization" { expectedKind = "erc3009-receive" }
    else { return nil }
    let fields = [("from", "address"), ("to", "address"), ("value", "uint256"), ("validAfter", "uint256"), ("validBefore", "uint256"), ("nonce", "bytes32")]
    let keys: Set<String> = ["kind", "version", "primaryType", "from", "to", "value", "validAfter", "validBefore", "nonce", "verifyingContract", "domainChainId", "grantsAuthority", "maximumAmount", "structuralRisks"]
    guard IOSEIP712Validation.matchesFields(types[primary], fields), Set(authority.keys) == keys,
      Set(message.keys) == Set(["from", "to", "value", "validAfter", "validBefore", "nonce"]),
      authority["kind"] as? String == expectedKind, authority["primaryType"] as? String == primary,
      let from = IOSEIP712Validation.canonicalAddress(authority["from"]), let to = IOSEIP712Validation.canonicalAddress(authority["to"]),
      let value = canonicalUInt256(authority["value"]), let validAfter = canonicalUInt256(authority["validAfter"]),
      let validBefore = canonicalUInt256(authority["validBefore"]), let nonce = canonicalBytes32(authority["nonce"]),
      from == IOSEIP712Validation.canonicalAddress(message["from"]), to == IOSEIP712Validation.canonicalAddress(message["to"]),
      value == canonicalUInt256(message["value"]), validAfter == canonicalUInt256(message["validAfter"]),
      validBefore == canonicalUInt256(message["validBefore"]), nonce == canonicalBytes32(message["nonce"])
    else { return nil }
    let grants = value != "0"; let maximum = value == maximumUInt256
    var expected = [IOSEIP712AuthorityRisk](); if grants { expected.append(.tokenTransferAuthority) }; if maximum { expected.append(.maximumAmount) }
    guard IOSEIP712Validation.exactBoolean(authority["grantsAuthority"]) == grants, IOSEIP712Validation.exactBoolean(authority["maximumAmount"]) == maximum,
      structuralRisks(authority["structuralRisks"], expected: expected) != nil
    else { return nil }
    return .erc3009Transfer(IOSErc3009TransferAuthority(
      kind: expectedKind, primaryType: primary, from: from, to: to, value: value,
      validAfter: validAfter, validBefore: validBefore, nonce: nonce,
      verifyingContract: verifyingContract, domainChainId: domainChainId,
      grantsAuthority: grants, maximumAmount: maximum, structuralRisks: expected
    ))
  }

  private static func evaluate(_ authority: IOSEIP712V4Authority, nowSeconds: Int64) -> IOSEIP712AuthorityVerdict {
    let now = String(nowSeconds)
    let expired: Bool
    let notYetValid: Bool
    let structural: [IOSEIP712AuthorityRisk]
    let invalidWindow: Bool
    switch authority {
    case .eip2612(let value): expired = (value.deadline, now) == .orderedAscending; notYetValid = false; invalidWindow = false; structural = value.structuralRisks
    case .dai(let value): expired = !value.unboundedExpiry && IOSEIP712Validation.compareDecimal(value.expiry, now) == .orderedAscending; notYetValid = false; invalidWindow = false; structural = value.structuralRisks
    case .permit2(let value): expired = IOSEIP712Validation.compareDecimal(value.deadline, now) == .orderedAscending || value.permissions.contains { permission in permission.expiration.map { IOSEIP712Validation.compareDecimal($0, now) == .orderedAscending } ?? false }; notYetValid = false; invalidWindow = false; structural = value.structuralRisks
    case .erc3009Transfer(let value): expired = IOSEIP712Validation.compareDecimal(value.validBefore, now) != .orderedDescending; notYetValid = IOSEIP712Validation.compareDecimal(value.validAfter, now) != .orderedAscending; invalidWindow = IOSEIP712Validation.compareDecimal(value.validAfter, value.validBefore) != .orderedAscending; structural = value.structuralRisks
    case .erc3009Cancel: expired = false; notYetValid = false; invalidWindow = false; structural = []
    }
    var set = Set(structural); if expired { set.insert(.expired) }; if notYetValid { set.insert(.notYetValid) }
    if invalidWindow { set.insert(.invalidWindow) }
    return IOSEIP712AuthorityVerdict(authority: authority, expired: expired, risks: IOSEIP712AuthorityRisk.allCases.filter(set.contains))
  }

  private static func recognizedAuthorityShape(primary: String, types: [String: Any], domain: [String: Any]) -> Bool {
    if primary == "Permit" && standardTokenDomain(types) && (IOSEIP712Validation.matchesFields(types["Permit"], eip2612Fields) || IOSEIP712Validation.matchesFields(types["Permit"], daiFields)) { return true }
    if permit2Shape(primary: primary, types: types) != nil && domain["name"] as? String == "Permit2" { return true }
    if ["TransferWithAuthorization", "ReceiveWithAuthorization"].contains(primary) && standardTokenDomain(types) {
      return IOSEIP712Validation.matchesFields(types[primary], [("from", "address"), ("to", "address"), ("value", "uint256"), ("validAfter", "uint256"), ("validBefore", "uint256"), ("nonce", "bytes32")])
    }
    return primary == "CancelAuthorization" && standardTokenDomain(types) && IOSEIP712Validation.matchesFields(types[primary], [("authorizer", "address"), ("nonce", "bytes32")])
  }

  private static func permit2Shape(primary: String, types: [String: Any]) -> Permit2Shape? {
    let shape: Permit2Shape
    switch primary {
    case "PermitSingle": shape = Permit2Shape(allowance: true, batch: false, witness: false)
    case "PermitBatch": shape = Permit2Shape(allowance: true, batch: true, witness: false)
    case "PermitTransferFrom": shape = Permit2Shape(allowance: false, batch: false, witness: false)
    case "PermitBatchTransferFrom": shape = Permit2Shape(allowance: false, batch: true, witness: false)
    case "PermitWitnessTransferFrom": shape = Permit2Shape(allowance: false, batch: false, witness: true)
    case "PermitBatchWitnessTransferFrom": shape = Permit2Shape(allowance: false, batch: true, witness: true)
    default: return nil
    }
    guard IOSEIP712Validation.matchesFields(types["EIP712Domain"], permit2DomainFields),
      IOSEIP712Validation.matchesFields(types[shape.allowance ? "PermitDetails" : "TokenPermissions"], shape.allowance
        ? [("token", "address"), ("amount", "uint160"), ("expiration", "uint48"), ("nonce", "uint48")]
        : [("token", "address"), ("amount", "uint256")]),
      let fields = types[primary] as? [[String: Any]]
    else { return nil }
    let base: [(String, String)] = shape.allowance
      ? [("details", shape.batch ? "PermitDetails[]" : "PermitDetails"), ("spender", "address"), ("sigDeadline", "uint256")]
      : [("permitted", shape.batch ? "TokenPermissions[]" : "TokenPermissions"), ("spender", "address"), ("nonce", "uint256"), ("deadline", "uint256")]
    guard fields.count == base.count + (shape.witness ? 1 : 0) else { return nil }
    for (index, expected) in base.enumerated() {
      guard Set(fields[index].keys) == Set(["name", "type"]), fields[index]["name"] as? String == expected.0, fields[index]["type"] as? String == expected.1 else { return nil }
    }
    if shape.witness {
      let field = fields.last!
      guard Set(field.keys) == Set(["name", "type"]), field["name"] as? String == "witness",
        let witnessType = field["type"] as? String, witnessType != "TokenPermissions",
        !witnessType.contains("["), types[witnessType] != nil
      else { return nil }
    }
    return shape
  }

  private static func standardTokenDomain(_ types: [String: Any]) -> Bool { IOSEIP712Validation.matchesFields(types["EIP712Domain"], tokenDomainFields) }

  private static func structuralRisks(_ candidate: Any?, expected: [IOSEIP712AuthorityRisk]) -> [IOSEIP712AuthorityRisk]? {
    guard let names = candidate as? [Any] else { return nil }
    let parsed = names.compactMap { item -> IOSEIP712AuthorityRisk? in
      guard let name = item as? String else { return nil }
      return IOSEIP712AuthorityRisk(rawValue: name)
    }
    return parsed.count == names.count && parsed == expected ? parsed : nil
  }

  private static func IOSEIP712Validation.matchesFields(
    _ candidate: Any?, _ expected: [(String, String)]
  ) -> Bool {
    guard let fields = candidate as? [Any], fields.count == expected.count else { return false }
    for (index, expectedField) in expected.enumerated() {
      guard let field = fields[index] as? [String: Any],
        Set(field.keys) == Set(["name", "type"]),
        field["name"] as? String == expectedField.0,
        field["type"] as? String == expectedField.1
      else { return false }
    }
    return true
  }

  private static func IOSEIP712Validation.exactBoolean(_ value: Any?) -> Bool? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) == CFBooleanGetTypeID()
    else { return nil }
    return number.boolValue
  }

  private static func IOSEIP712Validation.canonicalAddress(_ value: Any?) -> String? {
    guard let address = value as? String, address.utf8.count == 42,
      address.hasPrefix("0x"),
      address.dropFirst(2).utf8.allSatisfy({
        (48...57).contains($0) || (97...102).contains($0)
      })
    else { return nil }
    return address
  }

  private static func canonicalUInt256(_ value: Any?) -> String? {
    canonicalUInt(value, maximum: maximumUInt256)
  }

  private static func canonicalUInt(_ value: Any?, maximum: String) -> String? {
    guard let number = value as? String, !number.isEmpty, number.utf8.count <= 78,
      number.utf8.allSatisfy({ (48...57).contains($0) }),
      number == "0" || number.first != "0",
      IOSEIP712Validation.compareDecimal(number, maximum) != .orderedDescending
    else { return nil }
    return number
  }

  private static func canonicalBytes32(_ value: Any?) -> String? {
    guard let bytes = value as? String, bytes.utf8.count == 66, bytes.hasPrefix("0x"),
      bytes.dropFirst(2).utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    return bytes
  }

  private static func IOSEIP712Validation.compareDecimal(_ lhs: String, _ rhs: String) -> ComparisonResult {
    if lhs.count < rhs.count { return .orderedAscending }
    if lhs.count > rhs.count { return .orderedDescending }
    if lhs == rhs { return .orderedSame }
    return lhs.lexicographicallyPrecedes(rhs) ? .orderedAscending : .orderedDescending
  }

  private static func IOSEIP712Validation.validateTypes(_ types: [String: Any]) -> Bool {
    guard types.count <= 64 else { return false }
    for (name, candidate) in types {
      guard !name.isEmpty, name.utf8.count <= 64,
        let fields = candidate as? [Any], fields.count <= 64
      else { return false }
      var fieldNames = Set<String>()
      for field in fields {
        guard let object = field as? [String: Any], Set(object.keys) == ["name", "type"],
          let fieldName = object["name"] as? String, !fieldName.isEmpty,
          let fieldType = object["type"] as? String, !fieldType.isEmpty,
          fieldNames.insert(fieldName).inserted
        else { return false }
      }
    }
    return true
  }

  private static func IOSEIP712Validation.validateValue(_ value: Any, depth: Int = 0) -> Bool {
    guard depth <= 16 else { return false }
    if value is NSNull || value is String { return true }
    if let number = value as? NSNumber {
      return CFGetTypeID(number) == CFBooleanGetTypeID() || number.doubleValue.isFinite
    }
    if let array = value as? [Any] {
      return array.count <= 256 && array.allSatisfy { IOSEIP712Validation.validateValue($0, depth: depth + 1) }
    }
    if let object = value as? [String: Any] {
      return object.count <= 64 && object.allSatisfy { !$0.key.isEmpty && IOSEIP712Validation.validateValue($0.value, depth: depth + 1) }
    }
    return false
  }

  private static func IOSEIP712Validation.exactInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite, !CFNumberIsFloatType(number)
    else { return nil }
    let lexical = number.stringValue
    guard let integer = Int(lexical), String(integer) == lexical else { return nil }
    return integer
  }
}

/// Foundation dictionaries overwrite duplicate JSON keys. The Rust ABI cannot
/// produce duplicates, but reject them before Foundation sees the review so a
/// malformed or stale linked binary cannot alter what native UI reviews.
private struct IOSStrictJSONDuplicateKeyScanner {
  private let bytes: [UInt8]
  private var index = 0

  static func accepts(_ json: Data) -> Bool {
    var scanner = Self(bytes: Array(json))
    guard scanner.value() else { return false }
    scanner.whitespace()
    return scanner.index == scanner.bytes.count
  }

  private mutating func value() -> Bool {
    whitespace()
    guard let byte = peek else { return false }
    switch byte {
    case 0x7b: return object()
    case 0x5b: return array()
    case 0x22: return stringRange() != nil
    case 0x74, 0x66, 0x6e: return scalar()
    case 0x2d, 0x30...0x39: return scalar()
    default: return false
    }
  }

  private mutating func object() -> Bool {
    index += 1; whitespace()
    if consume(0x7d) { return true }
    var keys = Set<String>()
    while true {
      guard let range = stringRange(), let key = decodedString(range) else { return false }
      guard keys.insert(key).inserted else { return false }
      whitespace(); guard consume(0x3a), value() else { return false }
      whitespace()
      if consume(0x7d) { return true }
      guard consume(0x2c) else { return false }
      whitespace()
    }
  }

  private mutating func array() -> Bool {
    index += 1; whitespace()
    if consume(0x5d) { return true }
    while true {
      guard value() else { return false }
      whitespace()
      if consume(0x5d) { return true }
      guard consume(0x2c) else { return false }
      whitespace()
    }
  }

  /// Finds one JSON string token. JSONSerialization decodes key semantics
  /// below, including escaped and surrogate-pair spellings, before comparison.
  private mutating func stringRange() -> Range<Int>? {
    guard consume(0x22) else { return nil }
    let start = index - 1
    while index < bytes.count {
      let byte = bytes[index]
      if byte == 0x22 { index += 1; return start..<index }
      guard byte >= 0x20 else { return nil }
      if byte == 0x5c {
        index += 1
        guard index < bytes.count else { return nil }
        if bytes[index] == 0x75 {
          guard index + 4 < bytes.count else { return nil }
          index += 5
        } else {
          index += 1
        }
      } else {
        index += 1
      }
    }
    return nil
  }

  /// Scalars are syntax-validated by JSONSerialization after this scanner has
  /// safely located the surrounding object/array grammar.
  private mutating func scalar() -> Bool {
    let start = index
    while let byte = peek, byte != 0x2c, byte != 0x5d, byte != 0x7d,
      byte != 0x20, byte != 0x09, byte != 0x0a, byte != 0x0d
    { index += 1 }
    return index > start
  }

  private func decodedString(_ range: Range<Int>) -> String? {
    var wrapped = Data([0x5b])
    wrapped.append(contentsOf: bytes[range])
    wrapped.append(contentsOf: [0x5d])
    guard let decoded = try? JSONSerialization.jsonObject(with: wrapped),
      let array = decoded as? [String], array.count == 1
    else { return nil }
    return array[0]
  }

  private mutating func whitespace() {
    while let byte = peek, byte == 0x20 || byte == 0x09 || byte == 0x0a || byte == 0x0d { index += 1 }
  }
  private var peek: UInt8? { index < bytes.count ? bytes[index] : nil }
  private mutating func consume(_ byte: UInt8) -> Bool {
    guard peek == byte else { return false }; index += 1; return true
  }
}

enum IOSEIP712V4Terminal {
  case signed(identity: String, signature: String)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

final class IOSEIP712V4FlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private let identity: String
  private let vaultId: String
  private let address: String
  private let derivationPath: String?
  private let chainId: String
  private let expiresAt: Int64
  private let requesterLabel: String
  private let requesterURL: String?
  private var typedData: Data
  private var expectedAddress: Data
  private var analysis: IOSEIP712V4Analysis
  private let admissionValidation: () -> Bool
  private let terminal: (IOSEIP712V4Terminal) -> Void
  private let monitor = NSLock()
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var observers = [NSObjectProtocol]()
  private var navigationController: UINavigationController?
  private var screen: IOSEIP712V4ViewController?
  private var privacyCover: UIView?
  private let authorityClock = IOSEIP712AuthorityClock()

  init(coordinator: IOSVaultCoordinator, request: IOSEIP712V4Request, analysis: IOSEIP712V4Analysis,
       admissionValidation: @escaping () -> Bool,
       terminal: @escaping (IOSEIP712V4Terminal) -> Void) {
    self.coordinator = coordinator
    identity = request.identity; vaultId = request.vaultId; address = request.address
    derivationPath = request.derivationPath; chainId = request.chainId; expiresAt = request.expiresAt
    requesterLabel = request.requesterLabel; requesterURL = request.requesterURL
    typedData = request.typedData; expectedAddress = request.expectedAddress; self.analysis = analysis
    self.admissionValidation = admissionValidation
    self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: identity)); return }
    guard admissionValidation() else { finish(.interrupted(identity: identity)); return }
    guard let fresh = IOSEIP712V4Analyzer.analyze(
      typedData: typedData, chainId: chainId, nowSeconds: authorityClock.nowSeconds()
    ), fresh.permit.admitsOwner(address) else {
      finish(.failed(code: "E_SIGNING_FLOW_FAILED")); return
    }
    guard !fresh.permit.isExpired else { finish(.expired(identity: identity)); return }
    var stale = analysis
    analysis = fresh
    stale.clearBuffers()
    let screen = IOSEIP712V4ViewController(flow: self)
    self.screen = screen
    let navigation = UINavigationController(rootViewController: screen)
    navigation.modalPresentationStyle = .fullScreen; navigation.isModalInPresentation = true
    navigationController = navigation
    installInterruptionObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self else { return }
      guard !UIScreen.main.isCaptured else { self.interruptForSecurity(); return }
      let rawSource = "0x" + self.typedData.map { String(format: "%02x", $0) }.joined()
      screen.render(requesterLabel: self.requesterLabel, requesterURL: self.requesterURL,
                    address: self.address, chainId: self.chainId, review: self.analysis.reviewObject,
                    permit: self.analysis.permit, rawSource: rawSource,
                    risks: self.analysis.riskFlags,
                    expiresAt: min(self.expiresAt, self.analysis.permit.expirationBoundary ?? self.expiresAt))
    }
  }

  func rejectByUser() { finish(.rejected(identity: identity)) }
  func expiredWhileVisible() {
    UIAccessibility.post(notification: .announcement, argument: "Request is expired")
    finish(.expired(identity: identity))
  }
  func interruptForSecurityFromModule() {
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [self] in interruptForSecurity() } }
  }

  func approve() {
    guard !isExpired else { finish(.expired(identity: identity)); return }
    guard !authorityExpiredNow() else { finish(.expired(identity: identity)); return }
    guard admissionValidation() else { finish(.interrupted(identity: identity)); return }
    guard analysisStillMatchesExactBytes() else { screen?.announceAnalysisChanged(); return }
    guard screen?.approvalRequirementsSatisfied == true else { screen?.announceRequirements(); return }
    screen?.setWorking(true); setAuthenticationInFlight(true)
    let path = Data((derivationPath ?? "").utf8)
    let result = coordinator.eip712V4Sign(
      vaultId: vaultId,
      authenticationReason: analysis.permit.isRecognized
        ? "Authenticate to sign this recognized authorization" : "Authenticate to sign this typed-data request",
      path: path,
      digest: analysis.digest, expectedAddress: expectedAddress, expiresAt: expiresAt,
      finalValidation: { [weak self] in
        self?.admissionValidation() == true && self?.analysisStillMatchesExactBytes() == true
      }
    )
    setAuthenticationInFlight(false)
    guard !isTerminal else { return }
    guard admissionValidation() else { finish(.interrupted(identity: identity)); return }
    switch result {
    case .failed(.cancelled), .failed(.crypto(.authenticationRequired)), .failed(.crypto(.authenticationFailed)):
      finish(.interrupted(identity: identity))
    case .failed(.busy): finish(.failed(code: "E_SIGNING_FLOW_BUSY"))
    case .failed(.storage): finish(.failed(code: "E_SIGNING_FLOW_STORAGE"))
    case .failed: finish(.failed(code: "E_SIGNING_FLOW_FAILED"))
    case .opened(.expired): finish(.expired(identity: identity))
    case .opened(.reviewRequired):
      screen?.setWorking(false); screen?.announceAnalysisChanged()
    case .opened(.accountMismatch), .opened(.failed): finish(.failed(code: "E_SIGNING_FLOW_FAILED"))
    case .opened(.signed(let signature)):
      let rpc = signature.consume { bytes -> String? in
        guard bytes.count == 65, let base = bytes.baseAddress else { return nil }
        let values = base.assumingMemoryBound(to: UInt8.self)
        guard values[64] == 0 || values[64] == 1 else { return nil }
        return "0x" + (0..<64).map { String(format: "%02x", values[$0]) }.joined() + (values[64] == 0 ? "1b" : "1c")
      }
      guard let rpc else { finish(.failed(code: "E_SIGNING_FLOW_FAILED")); return }
      finish(.signed(identity: identity, signature: rpc))
    }
  }

  private func analysisStillMatchesExactBytes() -> Bool {
    guard admissionValidation(), signingSecurityBoundaryIsCurrent(),
      let fresh = IOSEIP712V4Analyzer.analyze(
        typedData: typedData, chainId: chainId, nowSeconds: authorityClock.nowSeconds()
      )
    else { return false }
    var mutableFresh = fresh
    defer { mutableFresh.clearBuffers() }
    return admissionValidation() && signingSecurityBoundaryIsCurrent() && !fresh.permit.isExpired && fresh.permit.admitsOwner(address) &&
      fresh == analysis && fresh.digest == analysis.digest
  }

  private func authorityExpiredNow() -> Bool {
    guard var fresh = IOSEIP712V4Analyzer.analyze(
      typedData: typedData, chainId: chainId, nowSeconds: authorityClock.nowSeconds()
    ) else { return false }
    defer { fresh.clearBuffers() }
    return fresh.permit.isExpired
  }

  private func signingSecurityBoundaryIsCurrent() -> Bool {
    !isTerminal && !isExpired && UIApplication.shared.applicationState == .active && !UIScreen.main.isCaptured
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
    guard privacyCover == nil, let view = navigationController?.view else { finish(.interrupted(identity: identity)); return }
    let cover = UIView(frame: view.bounds); cover.backgroundColor = .systemBackground
    cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]; view.addSubview(cover); privacyCover = cover
    UIAccessibility.post(notification: .announcement, argument: "Request is interrupted")
    coordinator.lock(); finish(.interrupted(identity: identity))
  }

  private func finish(_ result: IOSEIP712V4Terminal) {
    let deliver = withLock { () -> Bool in guard !terminalDelivered else { return false }; terminalDelivered = true; return true }
    guard deliver else { return }
    coordinator.lock(); clearBuffers()
    // Retain the controller through dismissal and terminal delivery. OnDestroy
    // clears the module reference while the queued main-thread cleanup is
    // pending, and the screen only holds this controller weakly.
    DispatchQueue.main.async { [self] in
      self.observers.forEach(NotificationCenter.default.removeObserver); self.observers.removeAll()
      self.screen?.clearRequestUI()
      if let navigation = self.navigationController { navigation.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { self.terminal(result) } }
      else { self.terminal(result) }
    }
  }

  private func clearBuffers() {
    typedData.resetBytes(in: 0..<typedData.count); typedData.removeAll(keepingCapacity: false)
    expectedAddress.resetBytes(in: 0..<expectedAddress.count); expectedAddress.removeAll(keepingCapacity: false)
    analysis.clearBuffers()
  }
  private var isExpired: Bool { Int64(Date().timeIntervalSince1970.rounded(.down)) >= expiresAt }
  private var isTerminal: Bool { withLock { terminalDelivered } }
  private var isAuthenticationInFlight: Bool { withLock { authenticationInFlight } }
  private func setAuthenticationInFlight(_ value: Bool) { withLock { authenticationInFlight = value } }
  private func withLock<T>(_ work: () -> T) -> T { monitor.lock(); defer { monitor.unlock() }; return work() }
  deinit { observers.forEach(NotificationCenter.default.removeObserver); clearBuffers() }
}

struct IOSEIP712V4ApprovalRequirements {
  let rawDisclosed: Bool
  let allBranchesExpanded: Bool
  let requesterAcknowledged: Bool
  let structuralAcknowledged: Bool
  let hiddenAcknowledged: Bool
  let requiresStructural: Bool
  let requiresHidden: Bool
  let requiresPermitDetails: Bool
  let permitDetailsAcknowledged: Bool
  let requiredPermitRisks: Set<IOSEIP712AuthorityRisk>
  let acknowledgedPermitRisks: Set<IOSEIP712AuthorityRisk>

  var satisfied: Bool {
    rawDisclosed && allBranchesExpanded && requesterAcknowledged &&
      (!requiresStructural || structuralAcknowledged) &&
      (!requiresHidden || hiddenAcknowledged) &&
      (!requiresPermitDetails || permitDetailsAcknowledged) &&
      requiredPermitRisks.isSubset(of: acknowledgedPermitRisks)
  }
}

private final class IOSEIP712V4ViewController: UIViewController {
  private weak var flow: IOSEIP712V4FlowController?
  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private var approveButton: UIButton?
  private var rawButton: UIButton?
  private var rawLabel: UILabel?
  private var requesterCheck: UIButton?
  private var structuralCheck: UIButton?
  private var hiddenCheck: UIButton?
  private var permitDetailsCheck: UIButton?
  private var permitRiskChecks = [IOSEIP712AuthorityRisk: UIButton]()
  private var expiryTimer: Timer?
  private var rawDisclosed = false
  private var requesterAcknowledged = false
  private var structuralAcknowledged = false
  private var hiddenAcknowledged = false
  private var requiresStructural = false
  private var requiresHidden = false
  private var requiresPermitDetails = false
  private var permitDetailsAcknowledged = false
  private var requiredPermitRisks = Set<IOSEIP712AuthorityRisk>()
  private var acknowledgedPermitRisks = Set<IOSEIP712AuthorityRisk>()
  private var requiredBranches = Set<String>()
  private var expandedBranches = Set<String>()
  private var renderInput: RenderInput?

  private struct RenderInput {
    let requesterLabel: String; let requesterURL: String?; let address: String; let chainId: String
    let review: [String: Any]; let permit: IOSEIP712V4PermitReview
    let rawSource: String; let risks: UInt8; let expiresAt: Int64
  }

  init(flow: IOSEIP712V4FlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    scroll.translatesAutoresizingMaskIntoConstraints = false; scroll.alwaysBounceVertical = true
    scroll.showsHorizontalScrollIndicator = false; view.addSubview(scroll)
    stack.axis = .vertical; stack.spacing = 16; stack.translatesAutoresizingMaskIntoConstraints = false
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

  func render(requesterLabel: String, requesterURL: String?, address: String, chainId: String,
              review: [String: Any], permit: IOSEIP712V4PermitReview,
              rawSource: String, risks: UInt8, expiresAt: Int64) {
    renderInput = RenderInput(requesterLabel: requesterLabel, requesterURL: requesterURL, address: address,
                              chainId: chainId, review: review, permit: permit,
                              rawSource: rawSource, risks: risks, expiresAt: expiresAt)
    requiresStructural = risks & 0x0f != 0; requiresHidden = risks & 0x10 != 0
    if case .recognized(let verdict) = permit {
      requiresPermitDetails = true
      requiredPermitRisks = Set(verdict.risks)
    } else {
      requiresPermitDetails = false
      requiredPermitRisks.removeAll()
    }
    rebuild(announceScreen: true)
  }

  var approvalRequirementsSatisfied: Bool {
    IOSEIP712V4ApprovalRequirements(rawDisclosed: rawDisclosed,
      allBranchesExpanded: requiredBranches.isSubset(of: expandedBranches),
      requesterAcknowledged: requesterAcknowledged, structuralAcknowledged: structuralAcknowledged,
      hiddenAcknowledged: hiddenAcknowledged, requiresStructural: requiresStructural,
      requiresHidden: requiresHidden, requiresPermitDetails: requiresPermitDetails,
      permitDetailsAcknowledged: permitDetailsAcknowledged,
      requiredPermitRisks: requiredPermitRisks,
      acknowledgedPermitRisks: acknowledgedPermitRisks).satisfied
  }

  func announceRequirements() {
    let reason = !rawDisclosed || !requiredBranches.isSubset(of: expandedBranches)
      ? "Expand to review all data" : "Complete all required acknowledgements before signing."
    UIAccessibility.post(notification: .announcement, argument: reason)
  }
  func announceAnalysisChanged() { UIAccessibility.post(notification: .announcement, argument: "Request is invalid") }
  func setWorking(_ working: Bool) {
    approveButton?.isEnabled = !working && approvalRequirementsSatisfied
    rawButton?.isEnabled = !working
    [requesterCheck, structuralCheck, hiddenCheck, permitDetailsCheck]
      .compactMap { $0 }
      .forEach { $0.isEnabled = !working }
    permitRiskChecks.values.forEach { $0.isEnabled = !working }
  }
  func clearRequestUI() {
    expiryTimer?.invalidate(); expiryTimer = nil; rawDisclosed = false; requesterAcknowledged = false
    structuralAcknowledged = false; hiddenAcknowledged = false; requiredBranches.removeAll(); expandedBranches.removeAll()
    permitDetailsAcknowledged = false; requiredPermitRisks.removeAll(); acknowledgedPermitRisks.removeAll()
    permitRiskChecks.removeAll()
    renderInput = nil; stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
  }

  private func rebuild(announceScreen: Bool = false) {
    guard let input = renderInput else { return }
    stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
    permitRiskChecks.removeAll(); permitDetailsCheck = nil
    title = "Review typed data"
    addHeading("Review typed data", .title1)
    addHeading("Unverified requester", .headline); addValue(input.requesterLabel); if let url = input.requesterURL { addValue(url) }
    addHeading("Account", .headline); addValue(input.address, mono: true)
    addHeading("Network", .headline); addValue(input.chainId, mono: true)
    if case .recognized(let verdict) = input.permit { addPermit(verdict) }
    addHeading("Domain", .headline); addTree(input.review["domain"]!, label: "domain", path: "domain", forceExpanded: true, into: stack)
    addHeading("Warnings", .headline); warningTexts(input.risks).forEach(addWarning)
    addHeading("Message", .headline)
    addValue("primaryType: \(input.review["primaryType"] as? String ?? "invalid")", mono: true)
    addTree(input.review["message"]!, label: "message", path: "message", into: stack)
    addHeading("Type schema", .headline)
    addTree(input.review["types"]!, label: "types", path: "types", into: stack)
    addHeading("Raw data", .headline)
    rawButton = addButton("Reveal exact typed-data hex", .tinted(), #selector(revealRaw))
    rawButton?.isHidden = rawDisclosed
    let raw = makeValue(input.rawSource, mono: true); raw.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .monospacedSystemFont(ofSize: 12, weight: .regular)); raw.isHidden = !rawDisclosed; stack.addArrangedSubview(raw); rawLabel = raw
    addHeading("Before signing", .headline)
    requesterCheck = addCheck("I understand the requester is unverified.", checked: requesterAcknowledged, #selector(toggleRequester))
    if requiresStructural { structuralCheck = addCheck("I reviewed every structural warning above.", checked: structuralAcknowledged, #selector(toggleStructural)) }
    if requiresHidden { hiddenCheck = addCheck("I understand hidden or non-printing characters were escaped above, and I inspected the raw data.", checked: hiddenAcknowledged, #selector(toggleHidden)) }
    if requiresPermitDetails {
      permitDetailsCheck = addCheck("I reviewed every recognized authority detail above.", checked: permitDetailsAcknowledged, #selector(togglePermitDetails))
      if case .recognized(let verdict) = input.permit {
        for risk in verdict.risks {
          permitRiskChecks[risk] = addCheck(
            permitRiskAcknowledgement(risk), checked: acknowledgedPermitRisks.contains(risk)
          ) { [weak self] in self?.togglePermitRisk(risk) }
        }
      }
    }
    let formatter = DateFormatter(); formatter.dateStyle = .medium; formatter.timeStyle = .medium
    addHeading("Review valid until \(formatter.string(from: Date(timeIntervalSince1970: TimeInterval(input.expiresAt))))", .headline)
    _ = addButton("Reject", .tinted(), #selector(reject))
    approveButton = addButton(input.permit.isRecognized ? "Sign authorization" : "Sign typed data", .filled(), #selector(approve))
    updateApproval(); scheduleExpiry(input.expiresAt)
    if announceScreen { UIAccessibility.post(notification: .screenChanged, argument: stack.arrangedSubviews.first) }
  }

  private func addPermit(_ verdict: IOSEIP712AuthorityVerdict) {
    addHeading("Recognized authorization structure", .headline)
    addValue("Recognition explains the exact structure. It does not establish token, contract, or spender trust.")
    addValue("Signing creates only a signature. Wren does not broadcast or execute this authorization.")
    authorityRows(verdict.authority).forEach { row in addValue("\(row.0): \(row.1)", mono: row.0 != "Effect") }
    verdict.risks.forEach { addWarning(permitRiskWarning($0)) }
  }

  private func amountRow(_ chainId: String, _ token: String, _ amount: String) -> (String, String) {
    if renderInput?.chainId == "eip155:\(chainId)",
       let formatted = IOSReviewedTokenPresentationCatalog.amount(chainId: "eip155:\(chainId)", contractAddress: token, baseUnits: amount) {
      return ("Amount (catalog units)", formatted)
    }
    return ("Amount (base units)", amount)
  }

  private func authorityRows(_ authority: IOSEIP712V4Authority) -> [(String, String)] {
    switch authority {
    case .eip2612(let value):
      return [("Effect", value.grantsAuthority ? "Grants the exact token allowance shown." : "Sets the token allowance to zero."),
              ("Contract", value.verifyingContract), ("Owner", value.owner), ("Spender", value.spender),
              amountRow(value.domainChainId, value.verifyingContract, value.value), ("Deadline", value.deadline), ("Nonce", value.nonce),
              ("Domain chain", value.domainChainId)]
    case .dai(let value):
      return [("Effect", value.allowed ? "Grants an unlimited token allowance." : "Revokes the token allowance."),
              ("Contract", value.verifyingContract), ("Holder", value.holder), ("Spender", value.spender),
              ("Allowed", String(value.allowed)), ("Expiry", value.unboundedExpiry ? "0 (no expiry)" : value.expiry),
              ("Unbounded expiry", String(value.unboundedExpiry)), ("Nonce", value.nonce), ("Domain chain", value.domainChainId)]
    case .permit2(let value):
      var rows = [("Effect", value.grantsAuthority ? "Grants the exact Permit2 authority shown." : "Does not grant token authority."),
                  ("Permit2 form", value.primaryType), ("Contract", value.verifyingContract),
                  ("Canonical Permit2 contract", String(value.canonicalContract)), ("Domain chain", value.domainChainId),
                  ("Spender", value.spender),
                  ("Batch", String(value.batch)), ("Witness", value.witness ? "present (content hidden)" : "false")]
      for (index, permission) in value.permissions.enumerated() {
        let position = index + 1
        rows.append(("Permission \(position) token", permission.token))
        let amount = amountRow(value.domainChainId, permission.token, permission.amount)
        rows.append(("Permission \(position) \(amount.0.lowercased())", amount.1))
        if let expiration = permission.expiration { rows.append(("Permission \(position) expiration", expiration)) }
        if let nonce = permission.nonce { rows.append(("Permission \(position) nonce", nonce)) }
      }
      rows.append(("Signature deadline", value.deadline))
      if let nonce = value.nonce { rows.append(("Transfer nonce", nonce)) }
      if let hash = value.witnessHash { rows.append(("Witness hash (only; witness content is hidden)", hash)) }
      return rows
    case .erc3009Transfer(let value):
      return [("Effect", value.grantsAuthority ? "Authorizes the exact token transfer shown." : "Authorizes a zero-amount transfer."),
              ("Authorization form", value.primaryType), ("Contract", value.verifyingContract),
              ("Domain chain", value.domainChainId), ("From", value.from), ("To", value.to),
              amountRow(value.domainChainId, value.verifyingContract, value.value), ("Valid after", value.validAfter),
              ("Valid before", value.validBefore), ("Nonce", value.nonce)]
    case .erc3009Cancel(let value):
      return [("Effect", "Revokes the exact authorization nonce shown. It grants no spending or transfer authority."),
              ("Authorization form", value.primaryType), ("Contract", value.verifyingContract),
              ("Domain chain", value.domainChainId), ("Authorizer", value.authorizer),
              ("Nonce", value.nonce)]
    }
  }

  private func safeUTCDeadline(_ value: String) -> String? {
    guard let seconds = Int64(value), (0...253_402_300_799).contains(seconds) else { return nil }
    let formatter = ISO8601DateFormatter()
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.string(from: Date(timeIntervalSince1970: TimeInterval(seconds)))
  }

  private func permitRiskWarning(_ risk: IOSEIP712AuthorityRisk) -> String {
    switch risk {
    case .tokenSpendAuthority: return "Warning: This grants token-spend authority."
    case .tokenTransferAuthority: return "Warning: This grants token-transfer authority."
    case .maximumAmount: return "Warning: This authorizes the maximum token amount."
    case .unlimitedAllowance: return "Warning: This grants an unlimited token allowance."
    case .expired: return "Warning: An authorization deadline or validity window has passed."
    case .notYetValid: return "Warning: This transfer authorization is not valid yet."
    case .invalidWindow: return "Warning: This authorization has no usable validity window."
    case .noncanonicalPermit2Contract: return "Warning: This is not the canonical Permit2 contract."
    case .zeroSpender: return "Warning: The spender is the zero address."
    }
  }

  private func permitRiskAcknowledgement(_ risk: IOSEIP712AuthorityRisk) -> String {
    switch risk {
    case .tokenSpendAuthority: return "I understand this grants token-spend authority."
    case .tokenTransferAuthority: return "I understand this grants token-transfer authority."
    case .maximumAmount: return "I understand this authorizes the maximum token amount."
    case .unlimitedAllowance: return "I understand this grants an unlimited allowance."
    case .expired: return "I understand an authorization time limit has passed."
    case .notYetValid: return "I understand this transfer authorization is not valid yet."
    case .invalidWindow: return "I understand this authorization has no usable validity window."
    case .noncanonicalPermit2Contract: return "I understand this is not the canonical Permit2 contract."
    case .zeroSpender: return "I understand the spender is the zero address."
    }
  }

  private func addTree(_ value: Any, label: String, path: String, forceExpanded: Bool = false, into container: UIStackView) {
    guard let object = value as? [String: Any] else {
      if let array = value as? [Any] { addArray(array, label: label, path: path, forceExpanded: forceExpanded, into: container); return }
      let rendered = value is NSNull ? "null" : "\(value)"; container.addArrangedSubview(makeValue("\(label): \(rendered)", mono: true)); return
    }
    addBranch(label: label, count: object.count, path: path, forceExpanded: forceExpanded, into: container) { child in
      for key in object.keys.sorted() { self.addTree(object[key]!, label: key, path: "\(path).\(key)", forceExpanded: forceExpanded, into: child) }
    }
  }

  private func addArray(_ array: [Any], label: String, path: String, forceExpanded: Bool, into container: UIStackView) {
    addBranch(label: label, count: array.count, path: path, forceExpanded: forceExpanded, into: container) { child in
      for (index, item) in array.enumerated() { self.addTree(item, label: "[\(index)]", path: "\(path)[\(index)]", forceExpanded: forceExpanded, into: child) }
    }
  }

  private func addBranch(label: String, count: Int, path: String, forceExpanded: Bool, into container: UIStackView, content: (UIStackView) -> Void) {
    let branch = UIStackView(); branch.axis = .vertical; branch.spacing = 8; container.addArrangedSubview(branch)
    branch.addArrangedSubview(makeValue("\(label): \(count) field\(count == 1 ? "" : "s")", mono: true))
    let expanded = forceExpanded || expandedBranches.contains(path)
    if !forceExpanded { requiredBranches.insert(path) }
    if !expanded {
      let button = makeButton("Show \(label)", .tinted())
      button.addAction(UIAction { [weak self] _ in self?.expandBranch(path) }, for: .touchUpInside)
      branch.addArrangedSubview(button)
      return
    }
    let children = UIStackView(); children.axis = .vertical; children.spacing = 8
    children.layoutMargins = UIEdgeInsets(top: 0, left: 12, bottom: 0, right: 0); children.isLayoutMarginsRelativeArrangement = true
    branch.addArrangedSubview(children); content(children)
  }

  private func expandBranch(_ path: String) { expandedBranches.insert(path); rebuild(); UIAccessibility.post(notification: .layoutChanged, argument: stack) }
  private func warningTexts(_ risks: UInt8) -> [String] { var result = [String](); if risks & 1 != 0 { result.append("Chain missing") }; if risks & 2 != 0 { result.append("Chain does not match") }; if risks & 4 != 0 { result.append("Verifying contract missing") }; if risks & 8 != 0 { result.append("Verifying contract is zero") }; if risks & 16 != 0 { result.append("Hidden format characters") }; return result.isEmpty ? ["No structural warnings"] : result }
  private func addHeading(_ value: String, _ style: UIFont.TextStyle) { let label = UILabel(); label.text = value; label.font = .preferredFont(forTextStyle: style); label.adjustsFontForContentSizeCategory = true; label.numberOfLines = 0; label.accessibilityTraits = .header; stack.addArrangedSubview(label) }
  private func makeValue(_ value: String, mono: Bool = false) -> UILabel { let label = UILabel(); label.text = value; label.font = mono ? UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 16, weight: .regular)) : .preferredFont(forTextStyle: .body); label.adjustsFontForContentSizeCategory = true; label.numberOfLines = 0; label.lineBreakMode = .byCharWrapping; return label }
  private func addValue(_ value: String, mono: Bool = false) { stack.addArrangedSubview(makeValue(value, mono: mono)) }
  private func addWarning(_ value: String) { addValue(value) }
  private func makeButton(_ title: String, _ style: UIButton.Configuration) -> UIButton { var config = style; config.title = title; config.background.cornerRadius = 10; let button = UIButton(configuration: config); button.layer.cornerRadius = 10; button.clipsToBounds = true; button.titleLabel?.font = .preferredFont(forTextStyle: .headline); button.titleLabel?.adjustsFontForContentSizeCategory = true; button.titleLabel?.numberOfLines = 0; button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true; return button }
  @discardableResult private func addButton(_ title: String, _ style: UIButton.Configuration, _ action: Selector) -> UIButton { let button = makeButton(title, style); button.addTarget(self, action: action, for: .touchUpInside); stack.addArrangedSubview(button); return button }
  private func addCheck(_ text: String, checked: Bool, _ action: Selector) -> UIButton { let button = addButton("\(checked ? "☑︎" : "☐") \(text)", .tinted(), action); button.contentHorizontalAlignment = .leading; button.accessibilityLabel = text; button.accessibilityValue = checked ? "Checked" : "Not checked"; if checked { button.accessibilityTraits.insert(.selected) }; return button }
  private func addCheck(_ text: String, checked: Bool, action: @escaping () -> Void) -> UIButton { let button = makeButton("\(checked ? "☑︎" : "☐") \(text)", .tinted()); button.addAction(UIAction { _ in action() }, for: .touchUpInside); stack.addArrangedSubview(button); button.contentHorizontalAlignment = .leading; button.accessibilityLabel = text; button.accessibilityValue = checked ? "Checked" : "Not checked"; if checked { button.accessibilityTraits.insert(.selected) }; return button }
  private func updateCheck(_ button: UIButton?, text: String, checked: Bool) { guard let button else { return }; if var configuration = button.configuration { configuration.title = "\(checked ? "☑︎" : "☐") \(text)"; button.configuration = configuration }; button.accessibilityValue = checked ? "Checked" : "Not checked"; if checked { button.accessibilityTraits.insert(.selected) } else { button.accessibilityTraits.remove(.selected) } }
  private func updateApproval() { approveButton?.isEnabled = approvalRequirementsSatisfied; approveButton?.accessibilityHint = approvalRequirementsSatisfied ? "Signs the exact typed data shown" : "Review every detail and complete all acknowledgements" }
  private func scheduleExpiry(_ expiry: Int64) { expiryTimer?.invalidate(); let timer = Timer(timeInterval: max(0, TimeInterval(expiry) - Date().timeIntervalSince1970), repeats: false) { [weak self] _ in self?.flow?.expiredWhileVisible() }; expiryTimer = timer; RunLoop.main.add(timer, forMode: .common) }
  @objc private func revealRaw() { rawDisclosed = true; rawLabel?.isHidden = false; rawButton?.isHidden = true; updateApproval(); UIAccessibility.post(notification: .layoutChanged, argument: rawLabel) }
  @objc private func toggleRequester() { requesterAcknowledged.toggle(); updateCheck(requesterCheck, text: "I understand the requester is unverified.", checked: requesterAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: requesterAcknowledged ? "Checked" : "Not checked") }
  @objc private func toggleStructural() { structuralAcknowledged.toggle(); updateCheck(structuralCheck, text: "I reviewed every structural warning above.", checked: structuralAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: structuralAcknowledged ? "Checked" : "Not checked") }
  @objc private func toggleHidden() { hiddenAcknowledged.toggle(); updateCheck(hiddenCheck, text: "I understand hidden or non-printing characters were escaped above, and I inspected the raw data.", checked: hiddenAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: hiddenAcknowledged ? "Checked" : "Not checked") }
  @objc private func togglePermitDetails() { permitDetailsAcknowledged.toggle(); updateCheck(permitDetailsCheck, text: "I reviewed every recognized authority detail above.", checked: permitDetailsAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: permitDetailsAcknowledged ? "Checked" : "Not checked") }
  private func togglePermitRisk(_ risk: IOSEIP712AuthorityRisk) { if acknowledgedPermitRisks.contains(risk) { acknowledgedPermitRisks.remove(risk) } else { acknowledgedPermitRisks.insert(risk) }; updateCheck(permitRiskChecks[risk], text: permitRiskAcknowledgement(risk), checked: acknowledgedPermitRisks.contains(risk)); updateApproval(); UIAccessibility.post(notification: .announcement, argument: acknowledgedPermitRisks.contains(risk) ? "Checked" : "Not checked") }
  @objc private func reject() { flow?.rejectByUser() }
  @objc private func approve() { flow?.approve() }
}

private extension UnsafeRawBufferPointer { var eip712UInt8BaseAddress: UnsafePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
private extension UnsafeMutableRawBufferPointer { var eip712UInt8BaseAddress: UnsafeMutablePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
