import CoreFoundation
import Foundation
import UIKit

enum IOSPersonalSignRequestError: Error { case invalid }

enum IOSPersonalSignRisk: Equatable {
  case unverifiedRequester
  case opaqueMessage
  case nonPrintingCharacters
  case siweOriginUnverified
  case siweOriginMismatch
  case siweAddressMismatch
  case siweChainMismatch
  case siweExpired
  case siweNotYetValid
  case siweIssuedInFuture
  case siweMalformed
}

struct IOSPersonalSignRequest {
  let identity: String
  let vaultId: String
  let accountType: String
  let address: String
  let derivationPath: String?
  let chainId: String
  let expiresAt: Int64
  let requesterLabel: String
  let requesterURL: String?
  var message: Data
  var expectedAddress: Data
  let safeMessageText: String
  let messageHex: String
  let messageIsText: Bool
  let messageLooksLikeSIWE: Bool
  let siwe: IOSPersonalSignSIWE?
  let risks: [IOSPersonalSignRisk]

  init(record: [String: Any], nowSeconds: Int64 = IOSPersonalSignRequest.nowSeconds) throws {
    let expectedKeys = Set([
      "kind", "identity", "vaultId", "accountType", "address", "derivationPath",
      "chainId", "expiresAt", "requesterLabel", "requesterUrl", "messageHex",
    ])
    guard Set(record.keys) == expectedKeys,
      record["kind"] as? String == "personalSign",
      let identity = record["identity"] as? String,
      Self.isValidIdentity(identity),
      let vaultId = record["vaultId"] as? String,
      IOSVaultCryptography.isValidVaultId(vaultId),
      let accountType = record["accountType"] as? String,
      accountType == "seed" || accountType == "private-key",
      let address = record["address"] as? String,
      let expectedAddress = Self.decodeAddress(address),
      let chainId = record["chainId"] as? String,
      Self.isValidChainId(chainId),
      let expiresAt = Self.safeInteger(record["expiresAt"]),
      expiresAt > 0,
      expiresAt <= nowSeconds || expiresAt - nowSeconds <= Self.maxTTLSeconds,
      let requesterLabel = record["requesterLabel"] as? String,
      Self.isCanonicalRequesterLabel(requesterLabel),
      let messageHex = record["messageHex"] as? String,
      let message = Self.decodeMessage(messageHex)
    else {
      throw IOSPersonalSignRequestError.invalid
    }

    let derivationPath: String?
    if accountType == "seed" {
      guard let value = record["derivationPath"] as? String,
        Self.isCanonicalDerivationPath(value)
      else { throw IOSPersonalSignRequestError.invalid }
      derivationPath = value
    } else {
      guard record["derivationPath"] is NSNull else {
        throw IOSPersonalSignRequestError.invalid
      }
      derivationPath = nil
    }

    let requesterURL: String?
    if record["requesterUrl"] is NSNull {
      requesterURL = nil
    } else {
      guard let value = record["requesterUrl"] as? String,
        Self.isValidRequesterURL(value)
      else { throw IOSPersonalSignRequestError.invalid }
      requesterURL = value
    }

    let display = Self.recomputeMessageDisplay(message: message)
    let siweReview: IOSPersonalSignSIWEReview
    if let decoded = String(data: message, encoding: .utf8), message.count != 32 {
      siweReview = IOSPersonalSignSIWEPolicy.review(
        message: decoded,
        selectedAddress: address,
        selectedChainId: chainId,
        requesterURL: requesterURL,
        nowSeconds: nowSeconds
      )
    } else {
      siweReview = IOSPersonalSignSIWEReview(messageLooksLikeSIWE: false, siwe: nil, risks: [])
    }
    self.identity = identity
    self.vaultId = vaultId
    self.accountType = accountType
    self.address = address
    self.derivationPath = derivationPath
    self.chainId = chainId
    self.expiresAt = expiresAt
    self.requesterLabel = Self.safeText(requesterLabel).value
    self.requesterURL = requesterURL.map { Self.safeText($0).value }
    self.message = message
    self.expectedAddress = expectedAddress
    self.safeMessageText = display.value
    self.messageHex = Self.lowerHex(message)
    self.messageIsText = display.isText
    self.messageLooksLikeSIWE = siweReview.messageLooksLikeSIWE
    self.siwe = siweReview.siwe
    self.risks = [.unverifiedRequester] + display.risks + siweReview.risks
  }

  mutating func clearBuffers() {
    message.resetBytes(in: 0..<message.count)
    expectedAddress.resetBytes(in: 0..<expectedAddress.count)
    message.removeAll(keepingCapacity: false)
    expectedAddress.removeAll(keepingCapacity: false)
  }

  static func recomputeMessageDisplay(
    message: Data
  ) -> (value: String, isText: Bool, risks: [IOSPersonalSignRisk]) {
    if message.count == 32 {
      return (lowerHex(message), false, [.opaqueMessage])
    }
    guard let decoded = String(data: message, encoding: .utf8) else {
      return (lowerHex(message), false, [.opaqueMessage])
    }
    let safe = safeText(decoded)
    return (
      safe.value,
      true,
      safe.changed ? [.nonPrintingCharacters] : []
    )
  }

  private static func decodeMessage(_ value: String) -> Data? {
    guard value.hasPrefix("0x"), value.utf8.count >= 2,
      (value.utf8.count - 2).isMultiple(of: 2),
      (value.utf8.count - 2) / 2 <= maxMessageBytes
    else { return nil }
    let digits = value.dropFirst(2)
    guard digits.utf8.allSatisfy({ byte in
      (48...57).contains(byte) || (97...102).contains(byte)
    }) else { return nil }
    var output = Data(capacity: digits.utf8.count / 2)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      output.append(byte)
      index = next
    }
    return output
  }

  private static func decodeAddress(_ value: String) -> Data? {
    guard value.utf8.count == 42, value.hasPrefix("0x") else { return nil }
    let digits = value.dropFirst(2)
    guard digits.utf8.allSatisfy({ byte in
      (48...57).contains(byte) || (97...102).contains(byte)
    }) else { return nil }
    var output = Data(capacity: 20)
    var index = digits.startIndex
    while index < digits.endIndex {
      let next = digits.index(index, offsetBy: 2)
      guard let byte = UInt8(digits[index..<next], radix: 16) else { return nil }
      output.append(byte)
      index = next
    }
    return output.count == 20 ? output : nil
  }

  private static func isValidIdentity(_ value: String) -> Bool {
    guard (1...maxIdentityLength).contains(value.utf8.count) else { return false }
    return value.utf8.enumerated().allSatisfy { index, byte in
      let alphanumeric = (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
      return alphanumeric || (index > 0 && (byte == 46 || byte == 58 || byte == 95 || byte == 45))
    }
  }

  private static func isValidChainId(_ value: String) -> Bool {
    guard value.hasPrefix("eip155:") else { return false }
    let digits = String(value.dropFirst(7))
    guard !digits.isEmpty, digits.first != "0", digits.utf8.allSatisfy({ (48...57).contains($0) }) else {
      return false
    }
    if digits.count != maxChainId.count { return digits.count < maxChainId.count }
    return digits <= maxChainId
  }

  private static func isValidRequesterURL(_ value: String) -> Bool {
    guard !value.isEmpty, value.utf16.count <= maxRequesterURLLength,
      value.utf8.allSatisfy({ $0 > 0x20 && $0 < 0x7f }),
      hasValidPercentEncoding(value),
      let components = URLComponents(string: value),
      components.scheme == "https" || components.scheme == "http",
      components.host?.isEmpty == false,
      components.user == nil,
      components.password == nil,
      components.string == value,
      components.url?.absoluteString == value,
      !components.percentEncodedPath.isEmpty,
      components.percentEncodedPath.hasPrefix("/"),
      !hasCanonicalDotSegment(in: components.percentEncodedPath),
      let authority = canonicalAuthority(in: value),
      authority == authority.lowercased(),
      hasCanonicalPort(authority: authority, components: components)
    else { return false }
    return true
  }

  private static func isCanonicalRequesterLabel(_ value: String) -> Bool {
    guard !value.isEmpty, value.utf16.count <= maxRequesterLabelLength else { return false }
    guard value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ") == value else {
      return false
    }
    return value.unicodeScalars.allSatisfy { scalar in
      let codePoint = scalar.value
      return codePoint > 0x1f &&
        !(0x7f...0x9f).contains(codePoint) &&
        scalar.properties.generalCategory != .format
    }
  }

  /// Accept a conservative subset of WHATWG-canonical HTTP(S) URLs emitted by
  /// JavaScript. This rejects strings JS would rewrite (host/scheme case,
  /// omitted root path, default or noncanonical ports, and dot segments).
  private static func canonicalAuthority(in value: String) -> String? {
    guard let schemeEnd = value.range(of: "://")?.upperBound,
      let pathStart = value[schemeEnd...].firstIndex(of: "/")
    else { return nil }
    let authority = value[schemeEnd..<pathStart]
    return authority.isEmpty ? nil : String(authority)
  }

  private static func hasCanonicalPort(
    authority: String,
    components: URLComponents
  ) -> Bool {
    let portText: Substring?
    if authority.hasPrefix("[") {
      guard let close = authority.firstIndex(of: "]") else { return false }
      let suffix = authority[authority.index(after: close)...]
      if suffix.isEmpty {
        portText = nil
      } else {
        guard suffix.first == ":" else { return false }
        portText = suffix.dropFirst()
      }
    } else if let separator = authority.lastIndex(of: ":") {
      portText = authority[authority.index(after: separator)...]
    } else {
      portText = nil
    }

    guard let port = components.port else { return portText == nil }
    guard let portText, !portText.isEmpty,
      portText.utf8.allSatisfy({ (48...57).contains($0) }),
      String(port) == String(portText)
    else { return false }
    if components.scheme == "https" && port == 443 { return false }
    if components.scheme == "http" && port == 80 { return false }
    return true
  }

  private static func hasCanonicalDotSegment(in path: String) -> Bool {
    path.split(separator: "/", omittingEmptySubsequences: false).contains { segment in
      let decodedDots = segment.replacingOccurrences(
        of: "%2e",
        with: ".",
        options: [.caseInsensitive]
      )
      return decodedDots == "." || decodedDots == ".."
    }
  }

  private static func hasValidPercentEncoding(_ value: String) -> Bool {
    let bytes = Array(value.utf8)
    var index = 0
    while index < bytes.count {
      if bytes[index] == 0x25 {
        guard index + 2 < bytes.count,
          isHexDigit(bytes[index + 1]),
          isHexDigit(bytes[index + 2])
        else { return false }
        index += 3
      } else {
        index += 1
      }
    }
    return true
  }

  private static func isHexDigit(_ byte: UInt8) -> Bool {
    (48...57).contains(byte) || (65...70).contains(byte) || (97...102).contains(byte)
  }

  private static func isCanonicalDerivationPath(_ value: String) -> Bool {
    guard value.utf8.count <= 128, value.hasPrefix("m/") else { return false }
    let segments = value.dropFirst(2).split(separator: "/", omittingEmptySubsequences: false)
    guard !segments.isEmpty else { return false }
    return segments.allSatisfy { segment in
      var digits = segment
      if digits.last == "'" { digits = digits.dropLast() }
      guard !digits.isEmpty,
        digits.utf8.allSatisfy({ (48...57).contains($0) }),
        digits == "0" || digits.first != "0",
        let index = UInt64(digits),
        index <= 0x7fff_ffff
      else { return false }
      return true
    }
  }

  private static func safeInteger(_ candidate: Any?) -> Int64? {
    guard let number = candidate as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let value = number.doubleValue
    guard value.isFinite, value.rounded(.towardZero) == value,
      abs(value) <= 9_007_199_254_740_991
    else { return nil }
    return Int64(value)
  }

  private static func safeText(_ value: String) -> (value: String, changed: Bool) {
    var output = ""
    var changed = false
    for scalar in value.unicodeScalars {
      let codePoint = scalar.value
      let unsafe =
        (codePoint <= 0x1f && codePoint != 0x0a && codePoint != 0x0d) ||
        (codePoint >= 0x7f && codePoint <= 0x9f) ||
        (codePoint >= 0x202a && codePoint <= 0x202e) ||
        (codePoint >= 0x2066 && codePoint <= 0x2069) ||
        scalar.properties.generalCategory == .format
      if unsafe {
        output += "\\u{\(String(codePoint, radix: 16, uppercase: true))}"
        changed = true
      } else {
        output.unicodeScalars.append(scalar)
      }
    }
    return (output, changed)
  }

  private static func lowerHex(_ data: Data) -> String {
    "0x" + data.map { String(format: "%02x", $0) }.joined()
  }

  static var nowSeconds: Int64 {
    Int64(Date().timeIntervalSince1970.rounded(.down))
  }

  private static let maxMessageBytes = 8_192
  private static let maxIdentityLength = 256
  private static let maxRequesterLabelLength = 80
  private static let maxRequesterURLLength = 2_048
  private static let maxTTLSeconds: Int64 = 15 * 60
  private static let maxChainId = "115792089237316195423570985008687907853269984665640564039457584007913129639935"
}

enum IOSPersonalSignTerminal {
  case signed(identity: String, signature: String)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

struct IOSPersonalSignApprovalRequirements {
  let messageExpanded: Bool
  let needsHexInspection: Bool
  let hasViewedHex: Bool
  let requiresSIWEAcknowledgements: Bool
  let understandsUnverifiedRequester: Bool
  let reviewedSIWEClaims: Bool

  var satisfied: Bool {
    messageExpanded &&
      (!needsHexInspection || hasViewedHex) &&
      (!requiresSIWEAcknowledgements ||
        (understandsUnverifiedRequester && reviewedSIWEClaims))
  }
}

final class IOSPersonalSignFlowController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private let identity: String
  private let vaultId: String
  private let address: String
  private let derivationPath: String?
  private let chainId: String
  private let expiresAt: Int64
  private let requesterLabel: String
  private let requesterURL: String?
  private let safeMessageText: String
  private let messageHex: String
  private let messageIsText: Bool
  private let messageLooksLikeSIWE: Bool
  private var siwe: IOSPersonalSignSIWE?
  private var risks: [IOSPersonalSignRisk]
  private var message: Data
  private var expectedAddress: Data
  private let admissionValidation: () -> Bool
  private let terminal: (IOSPersonalSignTerminal) -> Void
  private let monitor = NSLock()
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var observers = [NSObjectProtocol]()
  private var navigationController: UINavigationController?
  private var screen: IOSPersonalSignViewController?
  private var privacyCover: UIView?

  init(
    coordinator: IOSVaultCoordinator,
    request: IOSPersonalSignRequest,
    admissionValidation: @escaping () -> Bool,
    terminal: @escaping (IOSPersonalSignTerminal) -> Void
  ) {
    self.coordinator = coordinator
    identity = request.identity
    vaultId = request.vaultId
    address = request.address
    derivationPath = request.derivationPath
    chainId = request.chainId
    expiresAt = request.expiresAt
    requesterLabel = request.requesterLabel
    requesterURL = request.requesterURL
    safeMessageText = request.safeMessageText
    messageHex = request.messageHex
    messageIsText = request.messageIsText
    messageLooksLikeSIWE = request.messageLooksLikeSIWE
    siwe = request.siwe
    risks = request.risks
    message = request.message
    expectedAddress = request.expectedAddress
    self.admissionValidation = admissionValidation
    self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else {
      finish(.expired(identity: identity))
      return
    }
    guard admissionValidation() else {
      finish(.interrupted(identity: identity))
      return
    }
    let screen = IOSPersonalSignViewController(flow: self)
    self.screen = screen
    let navigation = UINavigationController(rootViewController: screen)
    navigation.modalPresentationStyle = .fullScreen
    navigation.isModalInPresentation = true
    navigationController = navigation
    installInterruptionObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self else { return }
      if UIScreen.main.isCaptured {
        self.interruptForSecurity()
      } else {
        screen.render(
          requesterLabel: self.requesterLabel,
          requesterURL: self.requesterURL,
          address: self.address,
          chainId: self.chainId,
          safeMessageText: self.safeMessageText,
          messageHex: self.messageHex,
          messageIsText: self.messageIsText,
          byteCount: self.message.count,
          messageLooksLikeSIWE: self.messageLooksLikeSIWE,
          siwe: self.siwe,
          risks: self.risks,
          expiresAt: self.expiresAt
        )
        if !self.refreshSIWEReviewIfChanged() { self.scheduleNextSIWETransition() }
      }
    }
  }

  func rejectByUser() { finish(.rejected(identity: identity)) }

  func approve() {
    guard !isExpired else {
      finish(.expired(identity: identity))
      return
    }
    guard admissionValidation() else {
      finish(.interrupted(identity: identity))
      return
    }
    if refreshSIWEReviewIfChanged() { return }
    guard screen?.approvalRequirementsSatisfied == true else {
      screen?.announceExpansionRequired()
      return
    }
    screen?.setWorking(true)
    setAuthenticationInFlight(true)
    let path = Data((derivationPath ?? "").utf8)
    let result = coordinator.personalSign(
      vaultId: vaultId,
      authenticationReason: "Authorize message signature",
      path: path,
      message: message,
      expectedAddress: expectedAddress,
      expiresAt: expiresAt,
      finalValidation: { [weak self] in
        self?.admissionValidation() == true && self?.siweReviewMatchesCurrent() == true
      }
    )
    setAuthenticationInFlight(false)
    guard !isTerminal else { return }
    guard admissionValidation() else {
      finish(.interrupted(identity: identity))
      return
    }
    switch result {
    case .failed(.cancelled),
      .failed(.crypto(.authenticationRequired)),
      .failed(.crypto(.authenticationFailed)):
      finish(.interrupted(identity: identity))
    case .failed(.busy):
      finish(.failed(code: "E_SIGNING_FLOW_BUSY"))
    case .failed(.storage):
      finish(.failed(code: "E_SIGNING_FLOW_STORAGE"))
    case .failed:
      finish(.failed(code: "E_SIGNING_FLOW_FAILED"))
    case .opened(.expired):
      finish(.expired(identity: identity))
    case .opened(.reviewRequired):
      let changed = refreshSIWEReviewIfChanged()
      screen?.setWorking(false)
      if !changed { screen?.announceSIWEReviewChanged() }
    case .opened(.accountMismatch), .opened(.failed):
      finish(.failed(code: "E_SIGNING_FLOW_FAILED"))
    case .opened(.signed(let signature)):
      let rpc: String? = signature.consume { bytes in
        guard bytes.count == 65, let base = bytes.baseAddress else { return nil }
        let values = base.assumingMemoryBound(to: UInt8.self)
        guard values[64] == 0 || values[64] == 1 else { return nil }
        var output = "0x"
        output.reserveCapacity(132)
        for index in 0..<64 {
          output += String(format: "%02x", values[index])
        }
        output += values[64] == 0 ? "1b" : "1c"
        return output
      }
      guard let rpc else {
        finish(.failed(code: "E_SIGNING_FLOW_FAILED"))
        return
      }
      finish(.signed(identity: identity, signature: rpc))
    }
  }

  func expiredWhileVisible() { finish(.expired(identity: identity)) }

  func siweTimeBoundaryReached() {
    if !refreshSIWEReviewIfChanged() { scheduleNextSIWETransition() }
  }

  func interruptForSecurityFromModule() {
    if Thread.isMainThread {
      interruptForSecurity()
    } else {
      DispatchQueue.main.async { [self] in interruptForSecurity() }
    }
  }

  private func installInterruptionObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isAuthenticationInFlight else { return }
        self.interruptForSecurity()
      },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.interruptForSecurity()
      },
      center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in
        guard UIScreen.main.isCaptured else { return }
        self?.interruptForSecurity()
      },
      center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in
        // This notification is post-hoc and cannot prevent the triggering
        // image. Covering, wiping, and dismissing limits subsequent capture.
        self?.interruptForSecurity()
      },
    ]
  }

  private func interruptForSecurity() {
    showPrivacyCover()
    coordinator.lock()
    finish(.interrupted(identity: identity))
  }

  private func showPrivacyCover() {
    guard privacyCover == nil, let view = navigationController?.view else { return }
    let cover = UIView(frame: view.bounds)
    cover.backgroundColor = .systemBackground
    cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    cover.isAccessibilityElement = true
    cover.accessibilityLabel = "Signing request hidden"
    view.addSubview(cover)
    privacyCover = cover
  }

  private func finish(_ result: IOSPersonalSignTerminal) {
    let shouldDeliver: Bool = withLock {
      guard !terminalDelivered else { return false }
      terminalDelivered = true
      return true
    }
    guard shouldDeliver else { return }
    coordinator.lock()
    clearBuffers()
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.removeObservers()
      self.screen?.invalidateExpiryTimer()
      self.screen?.invalidateSIWETransitionTimer()
      self.screen?.clearRequestUI()
      if let navigationController = self.navigationController {
        navigationController.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) {
          self.terminal(result)
        }
      } else {
        self.terminal(result)
      }
    }
  }

  private func clearBuffers() {
    message.resetBytes(in: 0..<message.count)
    expectedAddress.resetBytes(in: 0..<expectedAddress.count)
    message.removeAll(keepingCapacity: false)
    expectedAddress.removeAll(keepingCapacity: false)
  }

  private var isExpired: Bool {
    Int64(Date().timeIntervalSince1970.rounded(.down)) >= expiresAt
  }

  private func recomputeSIWEReview(at now: Date) -> (
    review: IOSPersonalSignSIWEReview,
    risks: [IOSPersonalSignRisk]
  )? {
    guard messageLooksLikeSIWE, message.count != 32,
      let decoded = String(data: message, encoding: .utf8)
    else { return nil }
    let review = IOSPersonalSignSIWEPolicy.review(
      message: decoded,
      selectedAddress: address,
      selectedChainId: chainId,
      requesterURL: requesterURL,
      now: now
    )
    let displayRisks = IOSPersonalSignRequest.recomputeMessageDisplay(message: message).risks
    return (review, [.unverifiedRequester] + displayRisks + review.risks)
  }

  private func siweReviewMatchesCurrent(at now: Date = Date()) -> Bool {
    guard let updated = recomputeSIWEReview(at: now) else { return !messageLooksLikeSIWE }
    return updated.review.siwe == siwe && updated.risks == risks
  }

  @discardableResult
  private func refreshSIWEReviewIfChanged(at now: Date = Date()) -> Bool {
    guard let updated = recomputeSIWEReview(at: now),
      updated.review.siwe != siwe || updated.risks != risks
    else { return false }
    siwe = updated.review.siwe
    risks = updated.risks
    screen?.applyUpdatedSIWEReview(risks: risks)
    scheduleNextSIWETransition(after: now)
    return true
  }

  private func scheduleNextSIWETransition(after now: Date = Date()) {
    screen?.scheduleSIWETransitionTimer(
      at: IOSPersonalSignSIWEPolicy.nextTimeRiskTransition(siwe: siwe, after: now)
    )
  }

  private var isTerminal: Bool { withLock { terminalDelivered } }
  private var isAuthenticationInFlight: Bool { withLock { authenticationInFlight } }
  private func setAuthenticationInFlight(_ value: Bool) { withLock { authenticationInFlight = value } }

  private func removeObservers() {
    let center = NotificationCenter.default
    observers.forEach(center.removeObserver)
    observers.removeAll(keepingCapacity: false)
  }

  private func withLock<T>(_ operation: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return operation()
  }

  deinit {
    removeObservers()
    clearBuffers()
  }
}

private final class IOSPersonalSignViewController: UIViewController {
  private weak var flow: IOSPersonalSignFlowController?
  private let scrollView = UIScrollView()
  private let stack = UIStackView()
  private let messageLabel = UILabel()
  private let messageFormatLabel = UILabel()
  private var titleLabel: UILabel?
  private var approveButton: UIButton?
  private var expandButton: UIButton?
  private var formatButton: UIButton?
  private var copyHexButton: UIButton?
  private var requesterAcknowledgementButton: UIButton?
  private var claimsAcknowledgementButton: UIButton?
  private var expiryTimer: Timer?
  private var siweTransitionTimer: Timer?
  private var siweWarningContainer: UIStackView?
  private var safeMessageText = ""
  private var messageHex = ""
  private var byteCount = 0
  private var showingHex = false
  private var expanded = false
  private var hasViewedHex = false
  private var needsHexInspection = false
  private var requiresSIWEAcknowledgements = false
  private var understandsUnverifiedRequester = false
  private var reviewedSIWEClaims = false
  private let previewLength = 640

  init(flow: IOSPersonalSignFlowController) {
    self.flow = flow
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    scrollView.translatesAutoresizingMaskIntoConstraints = false
    scrollView.alwaysBounceVertical = true
    scrollView.showsHorizontalScrollIndicator = false
    view.addSubview(scrollView)
    stack.axis = .vertical
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.isLayoutMarginsRelativeArrangement = true
    stack.layoutMargins = UIEdgeInsets(top: 24, left: 20, bottom: 24, right: 20)
    scrollView.addSubview(stack)
    NSLayoutConstraint.activate([
      scrollView.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scrollView.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scrollView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
      stack.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor),
    ])
  }

  func render(
    requesterLabel: String,
    requesterURL: String?,
    address: String,
    chainId: String,
    safeMessageText: String,
    messageHex: String,
    messageIsText: Bool,
    byteCount: Int,
    messageLooksLikeSIWE: Bool,
    siwe: IOSPersonalSignSIWE?,
    risks: [IOSPersonalSignRisk],
    expiresAt: Int64
  ) {
    title = "Sign message"
    self.safeMessageText = safeMessageText
    self.messageHex = messageHex
    self.byteCount = byteCount
    showingHex = !messageIsText
    hasViewedHex = !messageIsText
    needsHexInspection = risks.contains(.nonPrintingCharacters) || risks.contains(.siweMalformed)
    requiresSIWEAcknowledgements = messageLooksLikeSIWE
    understandsUnverifiedRequester = false
    reviewedSIWEClaims = false

    titleLabel = addHeading("Sign message", style: .title1)
    addHeading("Unverified requester", style: .headline)
    addValue(requesterLabel)
    if let requesterURL { addValue(requesterURL) }
    addWarning("Wren cannot verify this app or website.")

    if messageLooksLikeSIWE {
      addHeading("Warnings", style: .headline)
      let warningContainer = UIStackView()
      warningContainer.axis = .vertical
      warningContainer.spacing = 8
      siweWarningContainer = warningContainer
      stack.addArrangedSubview(warningContainer)
      renderSIWEWarnings(risks)
    }

    if messageLooksLikeSIWE {
      addHeading("Sign-In with Ethereum claims", style: .headline)
      addClaim("Selected account", value: address, monospaced: true)
      addClaim("Selected network", value: chainId, monospaced: true)
      if let siwe {
        addSIWEClaims(siwe)
      } else {
        addWarning("Claims could not be parsed safely. Review the full message and raw hex.")
      }
    } else {
      addHeading("Account", style: .headline)
      addValue(address, monospaced: true, accessibilityLabel: "Account \(address)")
      addHeading("Network", style: .headline)
      addValue(chainId, monospaced: true, accessibilityLabel: "Network \(chainId)")
    }

    addHeading(messageLooksLikeSIWE ? "Raw signed message" : "Message", style: .headline)
    messageFormatLabel.text = messageIsText ? "Text" : "Raw hex"
    messageFormatLabel.font = .preferredFont(forTextStyle: .subheadline)
    messageFormatLabel.adjustsFontForContentSizeCategory = true
    messageFormatLabel.numberOfLines = 0
    stack.addArrangedSubview(messageFormatLabel)
    messageLabel.font = .preferredFont(forTextStyle: .body)
    messageLabel.adjustsFontForContentSizeCategory = true
    messageLabel.numberOfLines = 0
    messageLabel.lineBreakMode = .byCharWrapping
    messageLabel.isAccessibilityElement = true
    stack.addArrangedSubview(messageLabel)
    updateMessageDisplay(forceCollapsed: true)

    if messageIsText {
      formatButton = addButton("Show as hex", style: .tinted(), action: #selector(toggleFormat))
    }
    copyHexButton = addButton("Copy hex", style: .tinted(), action: #selector(copyHex))
    copyHexButton?.isHidden = !showingHex
    expandButton = addButton("Show full message", style: .tinted(), action: #selector(expandMessage))
    updateMessageDisplay(forceCollapsed: true)

    if !messageLooksLikeSIWE {
      addHeading("Risks", style: .headline)
      risks.forEach { addWarning(warningText(for: $0)) }
    }

    addHeading("Signing request expires", style: .headline)
    let expiryDate = Date(timeIntervalSince1970: TimeInterval(expiresAt))
    let formatter = DateFormatter()
    formatter.dateStyle = .medium
    formatter.timeStyle = .medium
    addValue(formatter.string(from: expiryDate))

    if messageLooksLikeSIWE {
      addHeading("Before signing", style: .headline)
      requesterAcknowledgementButton = addAcknowledgementButton(
        "I understand the requester is unverified.",
        action: #selector(toggleRequesterAcknowledgement)
      )
      claimsAcknowledgementButton = addAcknowledgementButton(
        siwe == nil
          ? "I reviewed the malformed SIWE warning and full message."
          : "I reviewed the SIWE warnings and claims.",
        action: #selector(toggleClaimsAcknowledgement)
      )
      updateAcknowledgementButtons()
    }

    _ = addButton("Reject", style: .tinted(), action: #selector(reject))
    approveButton = addButton("Sign message", style: .filled(), action: #selector(approve))
    updateApprovalState()
    scheduleExpiryTimer(expiresAt: expiresAt)
    UIAccessibility.post(notification: .screenChanged, argument: titleLabel)
  }

  var approvalRequirementsSatisfied: Bool {
    IOSPersonalSignApprovalRequirements(
      messageExpanded: expanded,
      needsHexInspection: needsHexInspection,
      hasViewedHex: hasViewedHex,
      requiresSIWEAcknowledgements: requiresSIWEAcknowledgements,
      understandsUnverifiedRequester: understandsUnverifiedRequester,
      reviewedSIWEClaims: reviewedSIWEClaims
    ).satisfied
  }

  func announceExpansionRequired() {
    let message: String
    if !expanded {
      message = "Show the full message before signing."
    } else if needsHexInspection && !hasViewedHex {
      message = "Show and inspect the raw hex before signing."
    } else {
      message = "Check both acknowledgments before signing."
    }
    UIAccessibility.post(
      notification: .announcement,
      argument: message
    )
  }

  func setWorking(_ working: Bool) {
    approveButton?.isEnabled = !working && approvalRequirementsSatisfied
    expandButton?.isEnabled = !working
    formatButton?.isEnabled = !working
    copyHexButton?.isEnabled = !working
    requesterAcknowledgementButton?.isEnabled = !working
    claimsAcknowledgementButton?.isEnabled = !working
    if var configuration = approveButton?.configuration {
      configuration.showsActivityIndicator = working
      approveButton?.configuration = configuration
    }
  }

  func clearRequestUI() {
    messageLabel.text = nil
    messageLabel.accessibilityValue = nil
    messageFormatLabel.text = nil
    safeMessageText = ""
    messageHex = ""
    understandsUnverifiedRequester = false
    reviewedSIWEClaims = false
    siweWarningContainer?.arrangedSubviews.forEach { $0.removeFromSuperview() }
  }

  func invalidateExpiryTimer() {
    expiryTimer?.invalidate()
    expiryTimer = nil
  }

  func invalidateSIWETransitionTimer() {
    siweTransitionTimer?.invalidate()
    siweTransitionTimer = nil
  }

  func scheduleSIWETransitionTimer(at transition: Date?) {
    invalidateSIWETransitionTimer()
    guard let transition else { return }
    let timer = Timer(timeInterval: max(0.001, transition.timeIntervalSinceNow), repeats: false) {
      [weak self] _ in
      self?.flow?.siweTimeBoundaryReached()
    }
    siweTransitionTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  func applyUpdatedSIWEReview(risks: [IOSPersonalSignRisk]) {
    renderSIWEWarnings(risks)
    understandsUnverifiedRequester = false
    reviewedSIWEClaims = false
    updateAcknowledgementButtons()
    setWorking(false)
    announceSIWEReviewChanged()
  }

  func announceSIWEReviewChanged() {
    UIAccessibility.post(
      notification: .announcement,
      argument: "Sign-In with Ethereum warnings changed. Review them before signing again."
    )
  }

  private func updateMessageDisplay(forceCollapsed: Bool = false) {
    let value = showingHex ? messageHex : safeMessageText
    if forceCollapsed { expanded = value.count <= previewLength }
    let visible: String
    if expanded {
      visible = value.isEmpty ? "Empty message" : value
    } else {
      visible = String(value.prefix(previewLength)) + "…"
    }
    messageLabel.text = visible
    messageFormatLabel.text = showingHex ? "Raw hex" : "Text"
    messageLabel.accessibilityLabel = showingHex ? "Raw hex message" : "Text message"
    messageLabel.accessibilityValue = visible
    let needsExpansion = !expanded
    expandButton?.isHidden = !needsExpansion
    expandButton?.setTitle(showingHex ? "Show all \(byteCount) bytes" : "Show full message", for: .normal)
    copyHexButton?.isHidden = !showingHex
    updateApprovalState()
  }

  private func updateApprovalState() {
    approveButton?.isEnabled = approvalRequirementsSatisfied
    approveButton?.accessibilityHint = approvalRequirementsSatisfied
      ? "Signs the exact message shown"
      : "Show the full message and complete required acknowledgments before signing"
  }

  private func addSIWEClaims(_ siwe: IOSPersonalSignSIWE) {
    let claimedOrigin = siwe.scheme.map { "\($0)://\(siwe.domain)" } ?? siwe.domain
    addClaim("Claimed origin", value: claimedOrigin)
    addClaim("Claimed account", value: siwe.address, monospaced: true)
    addClaim("Claimed URI", value: siwe.uri)
    addClaim("Claimed chain ID", value: siwe.chainId, monospaced: true)
    addClaim("Nonce", value: siwe.nonce, monospaced: true)
    addClaim("Issued at", value: siwe.issuedAt)
    if let statement = siwe.statement {
      addClaim("Statement", value: statement.isEmpty ? "Empty" : statement)
    }
    if let expirationTime = siwe.expirationTime {
      addClaim("SIWE expiration", value: expirationTime)
    }
    if let notBefore = siwe.notBefore { addClaim("Valid from", value: notBefore) }
    if let requestId = siwe.requestId {
      addClaim("Request ID", value: requestId.isEmpty ? "Empty" : requestId)
    }
    for (index, resource) in siwe.resources.prefix(maxDisplayedResources).enumerated() {
      addClaim("Resource \(index + 1)", value: resource)
    }
    if siwe.resources.count > maxDisplayedResources {
      addWarning(
        "\(siwe.resources.count - maxDisplayedResources) more resources are shown in the full message."
      )
    }
  }

  private func addClaim(_ label: String, value: String, monospaced: Bool = false) {
    addHeading(label, style: .subheadline)
    addValue(value, monospaced: monospaced, accessibilityLabel: "\(label) \(value)")
  }

  private func warningText(for risk: IOSPersonalSignRisk) -> String {
    switch risk {
    case .unverifiedRequester:
      return "Warning: the requester is unverified. Wren cannot verify this app or website."
    case .opaqueMessage:
      return "Warning: the message is not readable text. Review the raw hex carefully."
    case .nonPrintingCharacters:
      return "Warning: the message contains hidden or non-printing characters. Review the raw hex carefully."
    case .siweOriginUnverified:
      return "Warning: the Sign-In with Ethereum origin is a claim, not verified proof."
    case .siweOriginMismatch:
      return "Warning: the requester URL does not match the claimed sign-in origin."
    case .siweAddressMismatch:
      return "Warning: the claimed sign-in account does not match the selected account."
    case .siweChainMismatch:
      return "Warning: the claimed sign-in network does not match the selected network."
    case .siweExpired:
      return "Warning: the Sign-In with Ethereum claim is expired."
    case .siweNotYetValid:
      return "Warning: the Sign-In with Ethereum claim is not valid yet."
    case .siweIssuedInFuture:
      return "Warning: the Sign-In with Ethereum claim was issued in the future."
    case .siweMalformed:
      return "Warning: this looks like Sign-In with Ethereum but is malformed. Do not sign unless you fully understand the raw message."
    }
  }

  private func renderSIWEWarnings(_ risks: [IOSPersonalSignRisk]) {
    guard let container = siweWarningContainer else { return }
    container.arrangedSubviews.forEach { $0.removeFromSuperview() }
    risks.filter { $0 != .unverifiedRequester }.forEach {
      addWarning(warningText(for: $0), to: container)
    }
  }

  private func addHeading(_ text: String, style: UIFont.TextStyle) -> UILabel {
    let label = UILabel()
    label.text = text
    label.font = .preferredFont(forTextStyle: style)
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.accessibilityTraits = .header
    stack.addArrangedSubview(label)
    return label
  }

  private func addValue(
    _ text: String,
    monospaced: Bool = false,
    accessibilityLabel: String? = nil
  ) {
    let label = UILabel()
    label.text = text
    if monospaced {
      let base = UIFont.monospacedSystemFont(ofSize: 17, weight: .regular)
      label.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: base)
    } else {
      label.font = .preferredFont(forTextStyle: .body)
    }
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.lineBreakMode = .byCharWrapping
    label.accessibilityLabel = accessibilityLabel
    stack.addArrangedSubview(label)
  }

  private func addWarning(_ text: String, to container: UIStackView? = nil) {
    let label = UILabel()
    label.text = text
    label.font = .preferredFont(forTextStyle: .body)
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.textColor = .label
    (container ?? stack).addArrangedSubview(label)
  }

  private func addButton(
    _ title: String,
    style: UIButton.Configuration,
    action: Selector
  ) -> UIButton {
    var configuration = style
    configuration.title = title
    let button = UIButton(configuration: configuration, primaryAction: nil)
    button.addTarget(self, action: action, for: .touchUpInside)
    button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    stack.addArrangedSubview(button)
    return button
  }

  private func addAcknowledgementButton(_ title: String, action: Selector) -> UIButton {
    let button = addButton("☐ \(title)", style: .tinted(), action: action)
    button.contentHorizontalAlignment = .leading
    button.titleLabel?.numberOfLines = 0
    button.titleLabel?.lineBreakMode = .byWordWrapping
    button.accessibilityLabel = title
    button.accessibilityValue = "Not checked"
    return button
  }

  private func updateAcknowledgementButtons() {
    updateAcknowledgementButton(
      requesterAcknowledgementButton,
      title: "I understand the requester is unverified.",
      checked: understandsUnverifiedRequester
    )
    updateAcknowledgementButton(
      claimsAcknowledgementButton,
      title: claimsAcknowledgementButton?.accessibilityLabel ?? "I reviewed the SIWE warnings and claims.",
      checked: reviewedSIWEClaims
    )
    updateApprovalState()
  }

  private func updateAcknowledgementButton(
    _ button: UIButton?,
    title: String,
    checked: Bool
  ) {
    guard let button else { return }
    if var configuration = button.configuration {
      configuration.title = "\(checked ? "☑︎" : "☐") \(title)"
      configuration.titleLineBreakMode = .byWordWrapping
      button.configuration = configuration
    }
    button.accessibilityValue = checked ? "Checked" : "Not checked"
    if checked {
      button.accessibilityTraits.insert(.selected)
    } else {
      button.accessibilityTraits.remove(.selected)
    }
  }

  private func scheduleExpiryTimer(expiresAt: Int64) {
    invalidateExpiryTimer()
    let delay = max(0, TimeInterval(expiresAt) - Date().timeIntervalSince1970)
    let timer = Timer(timeInterval: delay, repeats: false) { [weak self] _ in
      guard let self else { return }
      UIAccessibility.post(notification: .announcement, argument: "This signing request expired.")
      self.flow?.expiredWhileVisible()
    }
    expiryTimer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  @objc private func expandMessage() {
    expanded = true
    updateMessageDisplay()
    UIAccessibility.post(notification: .layoutChanged, argument: messageLabel)
  }

  @objc private func toggleFormat() {
    showingHex.toggle()
    if showingHex { hasViewedHex = true }
    expanded = false
    formatButton?.setTitle(showingHex ? "Show as text" : "Show as hex", for: .normal)
    updateMessageDisplay(forceCollapsed: true)
    UIAccessibility.post(
      notification: .announcement,
      argument: showingHex ? "Raw hex shown" : "Text shown"
    )
  }

  @objc private func copyHex() {
    UIPasteboard.general.string = messageHex
    UIAccessibility.post(notification: .announcement, argument: "Message hex copied")
  }

  @objc private func toggleRequesterAcknowledgement() {
    understandsUnverifiedRequester.toggle()
    updateAcknowledgementButtons()
    UIAccessibility.post(
      notification: .announcement,
      argument: understandsUnverifiedRequester
        ? "Requester acknowledgment checked"
        : "Requester acknowledgment unchecked"
    )
  }

  @objc private func toggleClaimsAcknowledgement() {
    reviewedSIWEClaims.toggle()
    updateAcknowledgementButtons()
    UIAccessibility.post(
      notification: .announcement,
      argument: reviewedSIWEClaims
        ? "SIWE review acknowledgment checked"
        : "SIWE review acknowledgment unchecked"
    )
  }

  @objc private func reject() { flow?.rejectByUser() }
  @objc private func approve() { flow?.approve() }

  private let maxDisplayedResources = 5

  deinit {
    invalidateExpiryTimer()
    invalidateSIWETransitionTimer()
  }
}
