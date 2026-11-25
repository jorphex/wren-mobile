import CoreFoundation
import Foundation
import UIKit

enum IOSEIP712V3RequestError: Error { case invalid }

/// Independent dormant capability. Both iOS build identities remain closed;
/// the complete source path exists only to prevent a later platform fork.
enum IOSEIP712V3CapabilityPolicy {
  static let distributionEnabled = false
  static let qualificationEnabled = false
  static var effectiveCapability: Bool { distributionEnabled || qualificationEnabled }
  static var rejectsBeforeParse: Bool { !effectiveCapability }
}

enum IOSEIP712V3CancellationPolicy {
  static func matches(activeIdentity: String, requestedIdentity: String) -> Bool {
    requestedIdentity == activeIdentity && requestedIdentity.range(
      of: #"^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$"#,
      options: .regularExpression
    ) != nil
  }
}

/// The bridge accepts only public request metadata and exact JSON bytes. In
/// particular, it has no digest, hash, risk, review, or rendering fields.
struct IOSEIP712V3Request {
  let identity: String
  let vaultId: String
  let accountType: String
  let address: String
  let derivationPath: String?
  let chainId: String
  let expiresAt: Int64
  let requesterLabel: String
  let requesterURL: String?
  let sourceCommitment: String
  var typedData: Data
  var expectedAddress: Data
  var sourceCommitmentBytes: Data

  init(record: [String: Any], nowSeconds: Int64 = IOSPersonalSignRequest.nowSeconds) throws {
    let keys: Set<String> = [
      "kind", "identity", "vaultId", "accountType", "address", "derivationPath",
      "chainId", "expiresAt", "requesterLabel", "requesterUrl", "typedDataHex",
      "sourceCommitment",
    ]
    guard Set(record.keys) == keys,
      record["kind"] as? String == "eip712V3",
      let typedDataHex = record["typedDataHex"] as? String,
      let typedData = Self.(typedDataHex),
      let sourceCommitment = record["sourceCommitment"] as? String,
      let sourceCommitmentBytes = Self.decodeCommitment(sourceCommitment)
    else { throw IOSEIP712V3RequestError.invalid }

    // Reuse the exact established parser for the shared signer tuple,
    // requester, path, chain, expiry, and canonical address rules.
    var common = record
    common["kind"] = "personalSign"
    common.removeValue(forKey: "typedDataHex")
    common.removeValue(forKey: "sourceCommitment")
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
    self.sourceCommitment = sourceCommitment
    expectedAddress = parsed.expectedAddress
    self.typedData = typedData
    self.sourceCommitmentBytes = sourceCommitmentBytes
    var mutableParsed = parsed
    mutableParsed.clearBuffers()
  }

  mutating func clearBuffers() {
    typedData.resetBytes(in: 0..<typedData.count)
    expectedAddress.resetBytes(in: 0..<expectedAddress.count)
    sourceCommitmentBytes.resetBytes(in: 0..<sourceCommitmentBytes.count)
    typedData.removeAll(keepingCapacity: false)
    expectedAddress.removeAll(keepingCapacity: false)
    sourceCommitmentBytes.removeAll(keepingCapacity: false)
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

  private static func decodeCommitment(_ value: String) -> Data? {
    guard value.range(of: #"^0x[0-9a-f]{64}$"#, options: .regularExpression) != nil
    else { return nil }
    var output = Data(capacity: 32)
    let digits = value.dropFirst(2)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      output.append(byte); index = next
    }
    return output.count == 32 ? output : nil
  }
}

enum IOSEIP712V3PermitRisk: String, CaseIterable, Hashable {
  case tokenSpendAuthority = "token-spend-authority"
  case maximumAmount = "maximum-amount"
  case expired
  case zeroSpender = "zero-spender"
}

struct IOSEIP712V3PermitAuthority: Equatable {
  let owner: String
  let spender: String
  let value: String
  let nonce: String
  let deadline: String
  let verifyingContract: String
  let domainChainId: String
  let grantsAuthority: Bool
  let maximumAmount: Bool
  let structuralRisks: [IOSEIP712V3PermitRisk]
}

struct IOSEIP712V3PermitVerdict: Equatable {
  let authority: IOSEIP712V3PermitAuthority
  let expired: Bool
  let risks: [IOSEIP712V3PermitRisk]
}

enum IOSEIP712V3PermitReview: Equatable {
  case unrecognized
  case recognized(IOSEIP712V3PermitVerdict)

  var isRecognized: Bool {
    if case .recognized = self { return true }
    return false
  }

  func admitsOwner(_ admittedAddress: String) -> Bool {
    guard case .recognized(let verdict) = self else { return true }
    return verdict.authority.owner == admittedAddress
  }
}

struct IOSEIP712V3StrictReview {
  let object: [String: Any]
  let permit: IOSEIP712V3PermitReview
}

struct IOSEIP712V3Analysis: Equatable {
  var reviewJSON: String
  var reviewBytes: Data
  var analysisBytes: Data
  var digest: Data
  var inputCommitment: Data
  let riskFlags: UInt8
  var reviewObject: [String: Any]
  let permit: IOSEIP712V3PermitReview

  mutating func clearBuffers() {
    reviewBytes.resetBytes(in: 0..<reviewBytes.count)
    analysisBytes.resetBytes(in: 0..<analysisBytes.count)
    digest.resetBytes(in: 0..<digest.count)
    inputCommitment.resetBytes(in: 0..<inputCommitment.count)
    reviewBytes.removeAll(keepingCapacity: false)
    analysisBytes.removeAll(keepingCapacity: false)
    digest.removeAll(keepingCapacity: false)
    inputCommitment.removeAll(keepingCapacity: false)
    reviewJSON.removeAll(keepingCapacity: false)
    reviewObject.removeAll(keepingCapacity: false)
  }

  static func == (lhs: IOSEIP712V3Analysis, rhs: IOSEIP712V3Analysis) -> Bool {
    lhs.reviewBytes == rhs.reviewBytes && lhs.analysisBytes == rhs.analysisBytes &&
      lhs.inputCommitment == rhs.inputCommitment && lhs.permit == rhs.permit
  }
}

enum IOSEIP712V3Analyzer {
  private static let statusOK: Int32 = 0
  private static let reviewCapacity = 262_144
  private static let analysisLength = 132
  private static let allowedRisks: UInt8 = 0x1f

  static func analyze(
    typedData: Data, chainId: String, expectedCommitment: Data,
    nowSeconds: Int64 = IOSPersonalSignRequest.nowSeconds
  ) -> IOSEIP712V3Analysis? {
    guard nowSeconds >= 0, typedData.count <= 32_768, expectedCommitment.count == 32,
      let chain = chainId.data(using: .utf8), chain.count <= 85
    else { return nil }
    var review = Data(count: reviewCapacity)
    var analysis = Data(count: analysisLength)
    var written = 0
    let status = typedData.withUnsafeBytes { typedBytes in
      chain.withUnsafeBytes { chainBytes in
        review.withUnsafeMutableBytes { reviewBytes in
          analysis.withUnsafeMutableBytes { analysisBytes in
            wren_eip712_v3_analyze(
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
      analysis[128] == 1, analysis[129] == 3,
      analysis[130] & ~allowedRisks == 0, analysis[131] == 0,
      analysis.subdata(in: 96..<128) == expectedCommitment
    else { return nil }
    var exactReview = Data(review.prefix(written))
    guard let json = String(data: exactReview, encoding: .utf8),
      let review = strictReview(
        exactReview,
        expectedCommitment: "0x" + expectedCommitment.map { String(format: "%02x", $0) }.joined(),
        nowSeconds: nowSeconds
      )
    else {
      exactReview.resetBytes(in: 0..<exactReview.count)
      return nil
    }
    let digest = analysis.subdata(in: 64..<96)
    let inputCommitment = analysis.subdata(in: 96..<128)
    return IOSEIP712V3Analysis(
      reviewJSON: json,
      reviewBytes: exactReview,
      analysisBytes: analysis,
      digest: digest,
      inputCommitment: inputCommitment,
      riskFlags: analysis[130],
      reviewObject: review.object,
      permit: review.permit
    )
  }

  /// Rust emits canonical JSON, but native UI still checks the whole ABI
  /// contract so a malformed/badly-versioned library result cannot be shown.
  static func strictReviewObject(_ json: Data, expectedCommitment: String) -> [String: Any]? {
    strictReview(json, expectedCommitment: expectedCommitment, nowSeconds: 0)?.object
  }

  static func strictReview(
    _ json: Data, expectedCommitment: String, nowSeconds: Int64
  ) -> IOSEIP712V3StrictReview? {
    guard IOSEIP712V3StrictJSONDuplicateKeyScanner.accepts(json),
      let root = try? JSONSerialization.jsonObject(with: json, options: []),
      let object = root as? [String: Any],
      nowSeconds >= 0,
      Set(object.keys) == Set([
        "version", "encoding", "inputCommitment", "primaryType", "types", "domain",
        "message", "omittedFields", "permit",
      ]),
      (object["version"]) == 1,
      object["encoding"] as? String == "V3",
      object["inputCommitment"] as? String == expectedCommitment,
      let primary = object["primaryType"] as? String, !primary.isEmpty,
      let types = object["types"] as? [String: Any], !types.isEmpty,
      let domain = object["domain"] as? [String: Any],
      let message = object["message"] as? [String: Any],
      types["EIP712Domain"] != nil, types[primary] != nil,
      (types), validateV3Value(domain), validateV3Value(message),
      let omitted = object["omittedFields"] as? [Any], omitted.count <= 128,
      validOmittedFields(omitted),
      let permitObject = object["permit"] as? [String: Any],
      Set(permitObject.keys) == Set(["recognized"]),
      (permitObject["recognized"]) == false
    else { return nil }
    return IOSEIP712V3StrictReview(object: object, permit: .unrecognized)
  }

  private static let permitFields: [(String, String)] = [
    ("owner", "address"), ("spender", "address"), ("value", "uint256"),
    ("nonce", "uint256"), ("deadline", "uint256"),
  ]
  private static let permitDomainFields: [(String, String)] = [
    ("name", "string"), ("version", "string"), ("chainId", "uint256"),
    ("verifyingContract", "address"),
  ]
  private static let maximumUInt256 =
    "115792089237316195423570985008687907853269984665640564039457584007913129639935"
  private static let zeroAddress = "0x0000000000000000000000000000000000000000"

  private static func parsePermit(
    _ candidate: Any?, primary: String, types: [String: Any],
    domain: [String: Any], message: [String: Any], nowSeconds: Int64
  ) -> IOSEIP712V3PermitReview? {
    guard let permit = candidate as? [String: Any],
      let recognized = IOSEIP712Validation.exactBoolean(permit["recognized"])
    else { return nil }

    let recognizedSchema = primary == "Permit" &&
      (types["Permit"], permitFields) &&
      IOSEIP712Validation.matchesFields(types["EIP712Domain"], permitDomainFields)
    if !recognized {
      guard Set(permit.keys) == Set(["recognized"]), !recognizedSchema else { return nil }
      return .unrecognized
    }

    let authorityKeys = Set([
      "kind", "version", "owner", "spender", "value", "nonce", "deadline",
      "verifyingContract", "domainChainId", "grantsAuthority", "maximumAmount",
      "structuralRisks",
    ])
    guard recognizedSchema,
      Set(types.keys) == Set(["EIP712Domain", "Permit"]),
      Set(permit.keys) == Set(["recognized", "authority"]),
      let authority = permit["authority"] as? [String: Any],
      Set(authority.keys) == authorityKeys,
      authority["kind"] as? String == "eip2612-permit",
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
    var expectedStructuralRisks = [IOSEIP712V3PermitRisk]()
    if expectedGrantsAuthority { expectedStructuralRisks.append(.tokenSpendAuthority) }
    if expectedMaximumAmount { expectedStructuralRisks.append(.maximumAmount) }
    if spender == zeroAddress { expectedStructuralRisks.append(.zeroSpender) }
    let structuralRisks = riskNames.compactMap { value -> IOSEIP712V3PermitRisk? in
      guard let name = value as? String else { return nil }
      return IOSEIP712V3PermitRisk(rawValue: name)
    }
    guard structuralRisks.count == riskNames.count,
      structuralRisks == expectedStructuralRisks,
      grantsAuthority == expectedGrantsAuthority,
      maximumAmount == expectedMaximumAmount
    else { return nil }

    let expired = (deadline, String(nowSeconds)) == .orderedAscending
    var risks = [IOSEIP712V3PermitRisk]()
    if expectedGrantsAuthority { risks.append(.tokenSpendAuthority) }
    if expectedMaximumAmount { risks.append(.maximumAmount) }
    if expired { risks.append(.expired) }
    if spender == zeroAddress { risks.append(.zeroSpender) }
    return .recognized(IOSEIP712V3PermitVerdict(
      authority: IOSEIP712V3PermitAuthority(
        owner: owner, spender: spender, value: value, nonce: nonce,
        deadline: deadline, verifyingContract: verifyingContract,
        domainChainId: domainChainId, grantsAuthority: grantsAuthority,
        maximumAmount: maximumAmount, structuralRisks: structuralRisks
      ),
      expired: expired, risks: risks
    ))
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
    guard let number = value as? String, !number.isEmpty, number.utf8.count <= 78,
      number.utf8.allSatisfy({ (48...57).contains($0) }),
      number == "0" || number.first != "0",
      IOSEIP712Validation.compareDecimal(number, maximumUInt256) != .orderedDescending
    else { return nil }
    return number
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

  private static func (_ value: Any, depth: Int = 0) -> Bool {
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

  private static func validateV3Value(_ value: Any, depth: Int = 0) -> Bool {
    guard depth <= 16 else { return false }
    if value is NSNull || value is String { return true }
    if let number = value as? NSNumber {
      return CFGetTypeID(number) == CFBooleanGetTypeID() || number.doubleValue.isFinite
    }
    if value is [Any] { return false }
    if let object = value as? [String: Any] {
      return object.count <= 64 && object.allSatisfy {
        !$0.key.isEmpty && validateV3Value($0.value, depth: depth + 1)
      }
    }
    return false
  }

  private static func validOmittedFields(_ values: [Any]) -> Bool {
    values.allSatisfy { value in
      guard let field = value as? String else { return false }
      return !field.isEmpty && field.utf8.count <= 256
    }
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
private struct IOSEIP712V3StrictJSONDuplicateKeyScanner {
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

enum IOSEIP712V3Terminal {
  case signed(
    identity: String,
    inputCommitment: String,
    digest: String,
    signature: String,
    signer: String
  )
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

final class IOSEIP712V3FlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private let identity: String
  private let vaultId: String
  private let address: String
  private let derivationPath: String?
  private let chainId: String
  private let expiresAt: Int64
  private let requesterLabel: String
  private let requesterURL: String?
  private let sourceCommitment: String
  private var typedData: Data
  private var expectedAddress: Data
  private var sourceCommitmentBytes: Data
  private var analysis: IOSEIP712V3Analysis
  private let admissionValidation: () -> Bool
  private let terminal: (IOSEIP712V3Terminal) -> Void
  private let monitor = NSLock()
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var observers = [NSObjectProtocol]()
  private var navigationController: UINavigationController?
  private var screen: IOSEIP712V3ViewController?
  private var privacyCover: UIView?

  init(coordinator: IOSVaultCoordinator, request: IOSEIP712V3Request, analysis: IOSEIP712V3Analysis,
       admissionValidation: @escaping () -> Bool,
       terminal: @escaping (IOSEIP712V3Terminal) -> Void) {
    self.coordinator = coordinator
    identity = request.identity; vaultId = request.vaultId; address = request.address
    derivationPath = request.derivationPath; chainId = request.chainId; expiresAt = request.expiresAt
    requesterLabel = request.requesterLabel; requesterURL = request.requesterURL
    sourceCommitment = request.sourceCommitment
    typedData = request.typedData; expectedAddress = request.expectedAddress
    sourceCommitmentBytes = request.sourceCommitmentBytes; self.analysis = analysis
    self.admissionValidation = admissionValidation
    self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: identity)); return }
    guard admissionValidation() else { finish(.interrupted(identity: identity)); return }
    guard let fresh = IOSEIP712V3Analyzer.analyze(
      typedData: typedData, chainId: chainId, expectedCommitment: sourceCommitmentBytes
    ), fresh.permit.admitsOwner(address) else {
      finish(.failed(code: "E_SIGNING_FLOW_FAILED")); return
    }
    var stale = analysis
    analysis = fresh
    stale.clearBuffers()
    let screen = IOSEIP712V3ViewController(flow: self)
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
                    sourceCommitment: self.sourceCommitment,
                    digest: self.hex(self.analysis.digest),
                    risks: self.analysis.riskFlags, expiresAt: self.expiresAt)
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
  func cancelForApplication(identity requestedIdentity: String) -> Bool {
    guard IOSEIP712V3CancellationPolicy.matches(
      activeIdentity: identity,
      requestedIdentity: requestedIdentity
    )
    else { return false }
    if Thread.isMainThread { finish(.interrupted(identity: identity)) }
    else { DispatchQueue.main.async { [weak self] in
      guard let self else { return }; self.finish(.interrupted(identity: self.identity))
    } }
    return true
  }

  func approve() {
    guard !isExpired else { finish(.expired(identity: identity)); return }
    guard admissionValidation() else { finish(.interrupted(identity: identity)); return }
    guard analysisStillMatchesExactBytes() else { screen?.announceAnalysisChanged(); return }
    guard screen?.approvalRequirementsSatisfied == true else { screen?.announceRequirements(); return }
    screen?.setWorking(true); setAuthenticationInFlight(true)
    let path = Data((derivationPath ?? "").utf8)
    let result = coordinator.eip712V3Sign(
      vaultId: vaultId,
      authenticationReason: analysis.permit.isRecognized
        ? "Authenticate to sign this token permit" : "Authenticate to sign this typed-data request",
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
      finish(.signed(
        identity: identity,
        inputCommitment: sourceCommitment,
        digest: hex(analysis.digest),
        signature: rpc,
        signer: address
      ))
    }
  }

  private func analysisStillMatchesExactBytes() -> Bool {
    guard admissionValidation(), signingSecurityBoundaryIsCurrent(),
      let fresh = IOSEIP712V3Analyzer.analyze(
        typedData: typedData, chainId: chainId, expectedCommitment: sourceCommitmentBytes
      )
    else { return false }
    var mutableFresh = fresh
    defer { mutableFresh.clearBuffers() }
    return admissionValidation() && signingSecurityBoundaryIsCurrent() && fresh.permit.admitsOwner(address) &&
      fresh == analysis && fresh.digest == analysis.digest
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

  private func finish(_ result: IOSEIP712V3Terminal) {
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
    sourceCommitmentBytes.resetBytes(in: 0..<sourceCommitmentBytes.count)
    sourceCommitmentBytes.removeAll(keepingCapacity: false)
    analysis.clearBuffers()
  }
  private var isExpired: Bool { Int64(Date().timeIntervalSince1970.rounded(.down)) >= expiresAt }
  private var isTerminal: Bool { withLock { terminalDelivered } }
  private var isAuthenticationInFlight: Bool { withLock { authenticationInFlight } }
  private func setAuthenticationInFlight(_ value: Bool) { withLock { authenticationInFlight = value } }
  private func hex(_ value: Data) -> String {
    "0x" + value.map { String(format: "%02x", $0) }.joined()
  }
  private func withLock<T>(_ work: () -> T) -> T { monitor.lock(); defer { monitor.unlock() }; return work() }
  deinit { observers.forEach(NotificationCenter.default.removeObserver); clearBuffers() }
}

struct IOSEIP712V3ApprovalRequirements {
  let rawDisclosed: Bool
  let allBranchesExpanded: Bool
  let requesterAcknowledged: Bool
  let v3OmissionAcknowledged: Bool
  let structuralAcknowledged: Bool
  let hiddenAcknowledged: Bool
  let requiresStructural: Bool
  let requiresHidden: Bool
  let requiresPermitDetails: Bool
  let permitDetailsAcknowledged: Bool
  let requiredPermitRisks: Set<IOSEIP712V3PermitRisk>
  let acknowledgedPermitRisks: Set<IOSEIP712V3PermitRisk>

  var satisfied: Bool {
    rawDisclosed && allBranchesExpanded && requesterAcknowledged && v3OmissionAcknowledged &&
      (!requiresStructural || structuralAcknowledged) &&
      (!requiresHidden || hiddenAcknowledged) &&
      (!requiresPermitDetails || permitDetailsAcknowledged) &&
      requiredPermitRisks.isSubset(of: acknowledgedPermitRisks)
  }
}

private final class IOSEIP712V3ViewController: UIViewController {
  private weak var flow: IOSEIP712V3FlowController?
  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private var approveButton: UIButton?
  private var rawButton: UIButton?
  private var rawLabel: UILabel?
  private var requesterCheck: UIButton?
  private var v3OmissionCheck: UIButton?
  private var structuralCheck: UIButton?
  private var hiddenCheck: UIButton?
  private var permitDetailsCheck: UIButton?
  private var permitRiskChecks = [IOSEIP712V3PermitRisk: UIButton]()
  private var expiryTimer: Timer?
  private var rawDisclosed = false
  private var requesterAcknowledged = false
  private var v3OmissionAcknowledged = false
  private var structuralAcknowledged = false
  private var hiddenAcknowledged = false
  private var requiresStructural = false
  private var requiresHidden = false
  private var requiresPermitDetails = false
  private var permitDetailsAcknowledged = false
  private var requiredPermitRisks = Set<IOSEIP712V3PermitRisk>()
  private var acknowledgedPermitRisks = Set<IOSEIP712V3PermitRisk>()
  private var requiredBranches = Set<String>()
  private var expandedBranches = Set<String>()
  private var renderInput: RenderInput?

  private struct RenderInput {
    let requesterLabel: String; let requesterURL: String?; let address: String; let chainId: String
    let review: [String: Any]; let permit: IOSEIP712V3PermitReview
    let rawSource: String; let sourceCommitment: String; let digest: String
    let risks: UInt8; let expiresAt: Int64
  }

  init(flow: IOSEIP712V3FlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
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
              review: [String: Any], permit: IOSEIP712V3PermitReview,
              rawSource: String, sourceCommitment: String, digest: String,
              risks: UInt8, expiresAt: Int64) {
    renderInput = RenderInput(requesterLabel: requesterLabel, requesterURL: requesterURL, address: address,
                              chainId: chainId, review: review, permit: permit,
                              rawSource: rawSource, sourceCommitment: sourceCommitment,
                              digest: digest, risks: risks, expiresAt: expiresAt)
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
    IOSEIP712V3ApprovalRequirements(rawDisclosed: rawDisclosed,
      allBranchesExpanded: requiredBranches.isSubset(of: expandedBranches),
      requesterAcknowledged: requesterAcknowledged,
      v3OmissionAcknowledged: v3OmissionAcknowledged,
      structuralAcknowledged: structuralAcknowledged,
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
    [requesterCheck, v3OmissionCheck, structuralCheck, hiddenCheck, permitDetailsCheck]
      .compactMap { $0 }
      .forEach { $0.isEnabled = !working }
    permitRiskChecks.values.forEach { $0.isEnabled = !working }
  }
  func clearRequestUI() {
    expiryTimer?.invalidate(); expiryTimer = nil; rawDisclosed = false; requesterAcknowledged = false
    v3OmissionAcknowledged = false
    structuralAcknowledged = false; hiddenAcknowledged = false; requiredBranches.removeAll(); expandedBranches.removeAll()
    permitDetailsAcknowledged = false; requiredPermitRisks.removeAll(); acknowledgedPermitRisks.removeAll()
    permitRiskChecks.removeAll()
    renderInput = nil; stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
  }

  private func rebuild(announceScreen: Bool = false) {
    guard let input = renderInput else { return }
    stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
    permitRiskChecks.removeAll(); permitDetailsCheck = nil
    title = "Review legacy typed data"
    addHeading("Review legacy typed data (V3)", .title1)
    addWarning("V3 is opaque legacy typed data. Missing fields may be omitted from the V3 signing digest. Signing creates only a signature; Wren does not broadcast or execute it.")
    addHeading("Unverified requester", .headline); addValue(input.requesterLabel); if let url = input.requesterURL { addValue(url) }
    addHeading("Account", .headline); addValue(input.address, mono: true)
    addHeading("Network", .headline); addValue(input.chainId, mono: true)
    addHeading("Domain", .headline); addTree(input.review["domain"]!, label: "domain", path: "domain", forceExpanded: true, into: stack)
    addHeading("Warnings", .headline); warningTexts(input.risks).forEach(addWarning)
    if case .recognized(let verdict) = input.permit { addPermit(verdict) }
    addHeading("Message", .headline)
    addValue("primaryType: \(input.review["primaryType"] as? String ?? "invalid")", mono: true)
    addTree(input.review["message"]!, label: "message", path: "message", into: stack)
    addHeading("Type schema", .headline)
    addTree(input.review["types"]!, label: "types", path: "types", into: stack)
    addHeading("Fields omitted by V3", .headline)
    addTree(
      input.review["omittedFields"]!, label: "omittedFields", path: "omittedFields",
      forceExpanded: true, into: stack
    )
    addHeading("Exact source commitment", .headline); addValue(input.sourceCommitment, mono: true)
    addHeading("V3 signing digest", .headline); addValue(input.digest, mono: true)
    addHeading("Raw data", .headline)
    rawButton = addButton("Reveal exact typed-data hex", .tinted(), #selector(revealRaw))
    rawButton?.isHidden = rawDisclosed
    let raw = makeValue(input.rawSource, mono: true); raw.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(for: .monospacedSystemFont(ofSize: 12, weight: .regular)); raw.isHidden = !rawDisclosed; stack.addArrangedSubview(raw); rawLabel = raw
    addHeading("Before signing", .headline)
    requesterCheck = addCheck("I understand the requester is unverified.", checked: requesterAcknowledged, #selector(toggleRequester))
    v3OmissionCheck = addCheck(
      "I understand legacy V3 omits missing struct fields from the signed digest, and I reviewed the omitted-fields list.",
      checked: v3OmissionAcknowledged,
      #selector(toggleV3Omission)
    )
    if requiresStructural { structuralCheck = addCheck("I reviewed every structural warning above.", checked: structuralAcknowledged, #selector(toggleStructural)) }
    if requiresHidden { hiddenCheck = addCheck("I understand hidden or non-printing characters were escaped above, and I inspected the raw data.", checked: hiddenAcknowledged, #selector(toggleHidden)) }
    if requiresPermitDetails {
      permitDetailsCheck = addCheck("I reviewed the exact token permit details above.", checked: permitDetailsAcknowledged, #selector(togglePermitDetails))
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
    approveButton = addButton("Sign legacy V3 data", .filled(), #selector(approve))
    updateApproval(); scheduleExpiry(input.expiresAt)
    if announceScreen { UIAccessibility.post(notification: .screenChanged, argument: stack.arrangedSubviews.first) }
  }

  private func addPermit(_ verdict: IOSEIP712V3PermitVerdict) {
    let authority = verdict.authority
    addHeading("Token permit", .headline)
    addValue("Claimed token contract: \(authority.verifyingContract)", mono: true)
    addValue("Owner: \(authority.owner)", mono: true)
    addValue("Spender: \(authority.spender)", mono: true)
    addValue("Allowance (base units): \(authority.value)", mono: true)
    addValue("Nonce: \(authority.nonce)", mono: true)
    addValue("Exact deadline: \(authority.deadline)", mono: true)
    if let utc = safeUTCDeadline(authority.deadline) { addValue("Deadline UTC: \(utc)") }
    addValue("Domain chain: \(authority.domainChainId)", mono: true)
    addValue(authority.grantsAuthority
      ? "Effect: Allows the spender to transfer up to the stated base-unit allowance."
      : "Effect: Sets the spender allowance to zero.")
    verdict.risks.forEach { addWarning(permitRiskWarning($0)) }
  }

  private func safeUTCDeadline(_ value: String) -> String? {
    guard let seconds = Int64(value), (0...253_402_300_799).contains(seconds) else { return nil }
    let formatter = ISO8601DateFormatter()
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.string(from: Date(timeIntervalSince1970: TimeInterval(seconds)))
  }

  private func permitRiskWarning(_ risk: IOSEIP712V3PermitRisk) -> String {
    switch risk {
    case .tokenSpendAuthority: return "Warning: This permit grants token-spend authority."
    case .maximumAmount: return "Warning: The allowance is the maximum uint256 amount."
    case .expired: return "Warning: The permit deadline has passed."
    case .zeroSpender: return "Warning: The spender is the zero address."
    }
  }

  private func permitRiskAcknowledgement(_ risk: IOSEIP712V3PermitRisk) -> String {
    switch risk {
    case .tokenSpendAuthority: return "I understand this grants token-spend authority."
    case .maximumAmount: return "I understand this uses the maximum allowance."
    case .expired: return "I understand this permit is already expired."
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
  @objc private func toggleV3Omission() {
    v3OmissionAcknowledged.toggle()
    updateCheck(
      v3OmissionCheck,
      text: "I understand legacy V3 omits missing struct fields from the signed digest, and I reviewed the omitted-fields list.",
      checked: v3OmissionAcknowledged
    )
    updateApproval()
    UIAccessibility.post(
      notification: .announcement,
      argument: v3OmissionAcknowledged ? "Checked" : "Not checked"
    )
  }
  @objc private func toggleStructural() { structuralAcknowledged.toggle(); updateCheck(structuralCheck, text: "I reviewed every structural warning above.", checked: structuralAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: structuralAcknowledged ? "Checked" : "Not checked") }
  @objc private func toggleHidden() { hiddenAcknowledged.toggle(); updateCheck(hiddenCheck, text: "I understand hidden or non-printing characters were escaped above, and I inspected the raw data.", checked: hiddenAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: hiddenAcknowledged ? "Checked" : "Not checked") }
  @objc private func togglePermitDetails() { permitDetailsAcknowledged.toggle(); updateCheck(permitDetailsCheck, text: "I reviewed the exact token permit details above.", checked: permitDetailsAcknowledged); updateApproval(); UIAccessibility.post(notification: .announcement, argument: permitDetailsAcknowledged ? "Checked" : "Not checked") }
  private func togglePermitRisk(_ risk: IOSEIP712V3PermitRisk) { if acknowledgedPermitRisks.contains(risk) { acknowledgedPermitRisks.remove(risk) } else { acknowledgedPermitRisks.insert(risk) }; updateCheck(permitRiskChecks[risk], text: permitRiskAcknowledgement(risk), checked: acknowledgedPermitRisks.contains(risk)); updateApproval(); UIAccessibility.post(notification: .announcement, argument: acknowledgedPermitRisks.contains(risk) ? "Checked" : "Not checked") }
  @objc private func reject() { flow?.rejectByUser() }
  @objc private func approve() { flow?.approve() }
}

private extension UnsafeRawBufferPointer { var eip712UInt8BaseAddress: UnsafePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
private extension UnsafeMutableRawBufferPointer { var eip712UInt8BaseAddress: UnsafeMutablePointer<UInt8>? { baseAddress?.assumingMemoryBound(to: UInt8.self) } }
