import CoreFoundation
import Foundation
import UIKit

struct IOSWalletCallBundleReviewRequest: Sendable {
  let identity: String
  let intentFingerprint: String
  let requesterLabel: String
  let requesterUrl: String?
  let signerId: String
  let signerAddress: String
  let chainId: String
  let chainName: String
  let currencySymbol: String
  let expiresAtMs: Int64
  let calls: [IOSApprovedWalletCall]
}

enum IOSWalletCallBundleReviewParser {
  private static let rootKeys: Set<String> = [
    "kind", "phase", "profile", "confirmable", "identity", "intentFingerprint", "atomic",
    "requesterLabel", "requesterUrl", "signer", "chain", "expiresAtMs", "calls",
  ]
  private static let signerKeys: Set<String> = ["id", "type", "address", "vaultId", "derivationPath"]
  private static let chainKeys: Set<String> = ["id", "name", "testnet", "currency"]
  private static let currencyKeys: Set<String> = ["symbol", "decimals"]
  private static let callKeys: Set<String> = ["to", "value", "data"]
  private static let maximumSafeInteger: Int64 = 9_007_199_254_740_991

  static func parse(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSWalletCallBundleReviewRequest? {
    guard Set(value.keys) == rootKeys,
      value["kind"] as? String == "walletCallBundle",
      value["phase"] as? String == "wallet-call-bundle-review-request",
      value["profile"] as? String == "eip5792-sequential-v1",
      exactBool(value["confirmable"]) == false,
      exactBool(value["atomic"]) == false,
      let identity = value["identity"] as? String,
      identity.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$", options: .regularExpression) != nil,
      let fingerprint = value["intentFingerprint"] as? String,
      fingerprint.range(of: "^0x[0-9a-f]{64}$", options: .regularExpression) != nil,
      let requesterLabel = value["requesterLabel"] as? String,
      !requesterLabel.isEmpty, requesterLabel.count <= 120,
      let requesterUrl = optionalString(value["requesterUrl"], maximum: 512),
      let signerRecord = record(value["signer"], keys: signerKeys),
      let signer = parseSigner(signerRecord),
      let chainRecord = record(value["chain"], keys: chainKeys),
      let chain = parseChain(chainRecord),
      let expiresAtMs = safeInteger(value["expiresAtMs"]),
      nowMs >= 0, nowMs < expiresAtMs, expiresAtMs - nowMs <= 15 * 60 * 1_000,
      let rawCalls = value["calls"] as? [[String: Any]],
      (1...4).contains(rawCalls.count)
    else { return nil }

    var aggregateDataBytes = 0
    var calls = [IOSApprovedWalletCall]()
    for rawCall in rawCalls {
      guard Set(rawCall.keys) == callKeys,
        let to = rawCall["to"] as? String,
        to.range(of: "^0x[0-9a-fA-F]{40}$", options: .regularExpression) != nil,
        to.dropFirst(2).contains(where: { $0 != "0" }),
        let quantity = rawCall["value"] as? String,
        quantity.range(of: "^0x(?:0|[1-9a-f][0-9a-f]*)$", options: .regularExpression) != nil,
        quantity.count <= 66,
        let data = rawCall["data"] as? String,
        data.range(of: "^0x(?:[0-9a-f]{2})*$", options: .regularExpression) != nil,
        data.count <= 2 + 768 * 2
      else { return nil }
      aggregateDataBytes += (data.count - 2) / 2
      guard aggregateDataBytes <= 3_072 else { return nil }
      calls.append(IOSApprovedWalletCall(to: to, value: quantity, data: data))
    }
    return IOSWalletCallBundleReviewRequest(
      identity: identity,
      intentFingerprint: fingerprint,
      requesterLabel: requesterLabel,
      requesterUrl: requesterUrl,
      signerId: signer.id,
      signerAddress: signer.address,
      chainId: chain.id,
      chainName: chain.name,
      currencySymbol: chain.symbol,
      expiresAtMs: expiresAtMs,
      calls: calls
    )
  }

  static var currentTimeMs: Int64 {
    Int64((Date().timeIntervalSince1970 * 1_000).rounded(.down))
  }

  private struct Signer { let id: String; let address: String }
  private static func parseSigner(_ value: [String: Any]) -> Signer? {
    guard let vaultId = value["vaultId"] as? String,
      vaultId.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil,
      let type = value["type"] as? String, type == "seed" || type == "private-key",
      let address = value["address"] as? String,
      IOSNativeTransferRequestParser.canonicalAddress(address),
      let id = value["id"] as? String,
      id == "local:\(vaultId):\(address.lowercased())"
    else { return nil }
    if type == "seed" {
      guard let path = value["derivationPath"] as? String, canonicalPath(path) else { return nil }
    } else if !(value["derivationPath"] is NSNull) { return nil }
    return Signer(id: id, address: address)
  }

  private struct Chain { let id: String; let name: String; let symbol: String }
  private static func parseChain(_ value: [String: Any]) -> Chain? {
    guard let id = value["id"] as? String,
      let name = value["name"] as? String,
      let testnet = exactBool(value["testnet"]),
      let currency = record(value["currency"], keys: currencyKeys),
      safeInteger(currency["decimals"]) == 18,
      let symbol = currency["symbol"] as? String
    else { return nil }
    if id == "eip155:1", name == "Mainnet", !testnet, symbol == "ETH" {
      return Chain(id: id, name: name, symbol: symbol)
    }
    if id == "eip155:11155111", name == "Sepolia", testnet, symbol == "sepETH" {
      return Chain(id: id, name: name, symbol: symbol)
    }
    return nil
  }

  private static func canonicalPath(_ value: String) -> Bool {
    value.range(of: "^m/44'/60'/0'/0/(?:0|[1-9][0-9]?)$", options: .regularExpression) != nil
  }

  private static func record(_ candidate: Any?, keys: Set<String>) -> [String: Any]? {
    guard let value = candidate as? [String: Any], Set(value.keys) == keys else { return nil }
    return value
  }

  private static func optionalString(_ candidate: Any?, maximum: Int) -> String?? {
    if candidate is NSNull { return .some(nil) }
    guard let value = candidate as? String, value.count <= maximum else { return nil }
    return .some(value)
  }

  private static func exactBool(_ candidate: Any?) -> Bool? {
    guard let number = candidate as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
    return number.boolValue
  }

  private static func safeInteger(_ candidate: Any?) -> Int64? {
    guard let number = candidate as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let value = number.doubleValue
    guard value.isFinite, value.rounded(.towardZero) == value, value >= 0,
      value <= Double(maximumSafeInteger)
    else { return nil }
    return Int64(value)
  }
}

enum IOSWalletCallBundleReviewTerminal {
  case approved(identity: String, sessionId: String)
  case rejected(identity: String)
  case expired(identity: String)
  case interrupted(identity: String)
}

/// Full-screen high-level bundle review. It grants only process-local ordered
/// consent; it never opens a vault, authenticates, preflights, or signs.
final class IOSWalletCallBundleReviewController: NSObject, @unchecked Sendable {
  private let request: IOSWalletCallBundleReviewRequest
  private let sessions: IOSWalletCallSessionRegistry
  private let admissionValidation: () -> Bool
  private let terminal: (IOSWalletCallBundleReviewTerminal) -> Void
  private let monitor = NSLock()
  private var terminalDelivered = false
  private var observers = [NSObjectProtocol]()
  private var navigation: UINavigationController?
  private var screen: IOSWalletCallBundleReviewViewController?
  private var privacyCover: UIView?

  init(
    request: IOSWalletCallBundleReviewRequest,
    sessions: IOSWalletCallSessionRegistry,
    admissionValidation: @escaping () -> Bool,
    terminal: @escaping (IOSWalletCallBundleReviewTerminal) -> Void
  ) {
    self.request = request
    self.sessions = sessions
    self.admissionValidation = admissionValidation
    self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: request.identity)); return }
    guard admissionValidation() else { finish(.interrupted(identity: request.identity)); return }
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else {
      finish(.interrupted(identity: request.identity))
      return
    }
    let screen = IOSWalletCallBundleReviewViewController(flow: self)
    self.screen = screen
    let navigation = UINavigationController(rootViewController: screen)
    navigation.modalPresentationStyle = .fullScreen
    navigation.isModalInPresentation = true
    self.navigation = navigation
    installObservers()
    controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self, UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else {
        self?.interruptForSecurity()
        return
      }
      screen.render(request: self.request)
    }
  }

  func rejectByUser() { finish(.rejected(identity: request.identity)) }
  func expiredWhileVisible() { finish(.expired(identity: request.identity)) }

  func approve() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isExpired else { finish(.expired(identity: request.identity)); return }
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured,
      screen?.nonAtomicRiskAcknowledged == true, screen?.broadAccessAcknowledged == true, admissionValidation()
    else {
      screen?.announceAcknowledgementRequired()
      return
    }
    guard let session = sessions.create(
      identity: request.identity,
      intentFingerprint: request.intentFingerprint,
      requesterLabel: request.requesterLabel,
      requesterUrl: request.requesterUrl,
      signerId: request.signerId,
      signerAddress: request.signerAddress,
      chainId: request.chainId,
      expiresAtMs: request.expiresAtMs,
      calls: request.calls,
      nowMs: IOSWalletCallBundleReviewParser.currentTimeMs
    ) else {
      finish(.interrupted(identity: request.identity))
      return
    }
    finish(.approved(identity: request.identity, sessionId: session.id))
  }

  func interruptForSecurityFromModule() {
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [weak self] in self?.interruptForSecurity() } }
  }

  private func installObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
      center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in
        if UIScreen.main.isCaptured { self?.interruptForSecurity() }
      },
      center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurity() },
    ]
  }

  private func interruptForSecurity() {
    dispatchPrecondition(condition: .onQueue(.main))
    installPrivacyCover()
    sessions.cancel()
    finish(.interrupted(identity: request.identity))
  }

  private func installPrivacyCover() {
    guard privacyCover == nil, let view = navigation?.view else { return }
    let cover = UIView(frame: view.bounds)
    cover.backgroundColor = .systemBackground
    cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    cover.isAccessibilityElement = true
    cover.accessibilityLabel = "Wallet request hidden"
    view.addSubview(cover)
    privacyCover = cover
  }

  private func finish(_ result: IOSWalletCallBundleReviewTerminal) {
    dispatchPrecondition(condition: .onQueue(.main))
    let shouldDeliver = locked {
      guard !terminalDelivered else { return false }
      terminalDelivered = true
      return true
    }
    guard shouldDeliver else { return }
    observers.forEach(NotificationCenter.default.removeObserver)
    observers.removeAll()
    screen?.clearRequestUI()
    if let navigation {
      navigation.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { [terminal] in terminal(result) }
    } else {
      terminal(result)
    }
  }

  private var isExpired: Bool {
    IOSWalletCallBundleReviewParser.currentTimeMs >= request.expiresAtMs
  }

  private func locked<T>(_ body: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return body()
  }

  deinit { observers.forEach(NotificationCenter.default.removeObserver) }
}

private final class IOSWalletCallBundleReviewViewController: UIViewController {
  private weak var flow: IOSWalletCallBundleReviewController?
  private let scroll = UIScrollView()
  private let stack = UIStackView()
  private let footer = UIStackView()
  private var continueButton: UIButton?
  private var acknowledgementButton: UIButton?
  private var timer: Timer?
  private(set) var nonAtomicRiskAcknowledged = false
  private var broadAcknowledgments = [Bool]()
  var broadAccessAcknowledged: Bool { broadAcknowledgments.allSatisfy { $0 } }

  init(flow: IOSWalletCallBundleReviewController) {
    self.flow = flow
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(red: 7.0 / 255.0, green: 9.0 / 255.0, blue: 7.0 / 255.0, alpha: 1)
    scroll.translatesAutoresizingMaskIntoConstraints = false
    stack.translatesAutoresizingMaskIntoConstraints = false
    footer.translatesAutoresizingMaskIntoConstraints = false
    stack.axis = .vertical
    stack.spacing = 14
    stack.isLayoutMarginsRelativeArrangement = true
    stack.layoutMargins = UIEdgeInsets(top: 24, left: 20, bottom: 24, right: 20)
    footer.axis = .vertical
    footer.spacing = 8
    footer.isLayoutMarginsRelativeArrangement = true
    footer.layoutMargins = UIEdgeInsets(top: 8, left: 20, bottom: 12, right: 20)
    view.addSubview(scroll)
    view.addSubview(footer)
    scroll.addSubview(stack)
    NSLayoutConstraint.activate([
      scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: footer.topAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
      footer.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
      footer.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
      footer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
    ])
  }

  func render(request: IOSWalletCallBundleReviewRequest) {
    title = "Review request"
    let firstHeading = heading("Review request", .title1)
    field("Requested by", "\(request.requesterLabel) (unverified)")
    if let url = request.requesterUrl, !url.isEmpty { label(url, mono: true) }
    field("Account", request.signerAddress, mono: true)
    field("Network", "\(request.chainName) · \(request.chainId)")
    let formatter = DateFormatter()
    formatter.dateStyle = .medium
    formatter.timeStyle = .medium
    field("Review expires", formatter.string(from: Date(timeIntervalSince1970: TimeInterval(request.expiresAtMs) / 1_000)))
    for (index, call) in request.calls.enumerated() {
      heading("Call \(index + 1) of \(request.calls.count)", .headline)
      field("To", call.to, mono: true)
      if let authorization = IOSTokenAuthorization.parse(call.data), let acknowledgment = authorization.acknowledgement {
        field("Action", authorization.title(chainId: request.chainId, token: call.to))
        field(authorization.isOperator ? "Operator" : "Spender", authorization.spender, mono: true)
        let check = button("☐ Call \(index + 1): \(acknowledgment)", filled: false)
        check.tag = broadAcknowledgments.count; broadAcknowledgments.append(false)
        check.accessibilityLabel = "Call \(index + 1): \(acknowledgment)"; check.accessibilityValue = "Not checked"
        check.addTarget(self, action: #selector(toggleBroadAcknowledgment(_:)), for: .touchUpInside)
        stack.addArrangedSubview(check)
      }
      let amount = IOSUInt256(walletCallHexQuantity: call.value).map {
        IOSNativeTransferReviewPolicy.format($0, decimals: 18, symbol: request.currencySymbol)
      } ?? call.value
      field("Amount", "\(amount)\nExact value \(call.value)", mono: true)
      let byteCount = (call.data.count - 2) / 2
      let selector = call.data.count >= 10 ? String(call.data.prefix(10)) : "none"
      field("Data", "\(byteCount) bytes · selector \(selector)", mono: true)
      if call.data != "0x" {
        let disclosure = button("Show exact data", filled: false)
        disclosure.accessibilityHint = "Shows the complete call data"
        stack.addArrangedSubview(disclosure)
        let exactData = label(call.data, mono: true)
        exactData.isHidden = true
        disclosure.addAction(UIAction { [weak disclosure, weak exactData] _ in
          guard let disclosure, let exactData else { return }
          exactData.isHidden.toggle()
          disclosure.configuration?.title = exactData.isHidden ? "Show exact data" : "Hide exact data"
          disclosure.accessibilityHint = exactData.isHidden ? "Shows the complete call data" : "Hides the complete call data"
        }, for: .touchUpInside)
      }
    }
    label("These calls are sent one at a time. An earlier call may complete even if a later call fails. Completed calls cannot be undone.")
    label("Each call gets a separate device-lock confirmation.")
    let acknowledgement = button("☐ I understand that some calls may complete while others fail.", filled: false)
    acknowledgement.accessibilityLabel = "I understand that some calls may complete while others fail."
    acknowledgement.accessibilityValue = "Not checked"
    acknowledgement.addTarget(self, action: #selector(toggleAcknowledgement), for: .touchUpInside)
    stack.addArrangedSubview(acknowledgement)
    acknowledgementButton = acknowledgement
    let reject = button("Reject", filled: false)
    reject.addTarget(self, action: #selector(reject), for: .touchUpInside)
    footer.addArrangedSubview(reject)
    let proceed = button("Continue", filled: true)
    proceed.isEnabled = false
    proceed.accessibilityHint = "Acknowledge the partial-completion risk before continuing"
    proceed.addTarget(self, action: #selector(approve), for: .touchUpInside)
    footer.addArrangedSubview(proceed)
    continueButton = proceed
    schedule(request.expiresAtMs)
    UIAccessibility.post(notification: .screenChanged, argument: firstHeading)
  }

  func announceAcknowledgementRequired() {
    UIAccessibility.post(notification: .announcement, argument: "Acknowledge the call risks before continuing.")
  }

  func clearRequestUI() {
    broadAcknowledgments.removeAll()
    timer?.invalidate()
    timer = nil
    nonAtomicRiskAcknowledged = false
    acknowledgementButton = nil
    continueButton = nil
    stack.arrangedSubviews.forEach { stack.removeArrangedSubview($0); $0.removeFromSuperview() }
    footer.arrangedSubviews.forEach { footer.removeArrangedSubview($0); $0.removeFromSuperview() }
  }

  @discardableResult
  private func heading(_ text: String, _ style: UIFont.TextStyle) -> UILabel {
    let view = label(text)
    let preferred = UIFont.preferredFont(forTextStyle: style).pointSize
    let base = UIFont(name: "Recursive-SansLinearStatic", size: preferred) ?? .preferredFont(forTextStyle: style)
    view.font = UIFontMetrics(forTextStyle: style).scaledFont(for: base)
    view.accessibilityTraits = .header
    return view
  }

  private func field(_ name: String, _ value: String, mono: Bool = false) {
    heading(name, .caption1)
    label(value, mono: mono)
  }

  @discardableResult
  private func label(_ text: String, mono: Bool = false) -> UILabel {
    let view = UILabel()
    view.text = text
    view.numberOfLines = 0
    view.lineBreakMode = .byCharWrapping
    view.textColor = UIColor(red: 242.0 / 255.0, green: 244.0 / 255.0, blue: 239.0 / 255.0, alpha: 1)
    view.adjustsFontForContentSizeCategory = true
    let fallback = UIFont.monospacedSystemFont(ofSize: 14, weight: .regular)
    let base = mono
      ? (UIFont(name: "FiraCode-Regular", size: 14) ?? fallback)
      : (UIFont(name: "Recursive-SansLinearStatic", size: 16) ?? .preferredFont(forTextStyle: .body))
    view.font = UIFontMetrics(forTextStyle: mono ? .callout : .body).scaledFont(for: base)
    stack.addArrangedSubview(view)
    return view
  }

  private func button(_ title: String, filled: Bool) -> UIButton {
    var configuration = filled ? UIButton.Configuration.filled() : .plain()
    configuration.title = title
    configuration.baseForegroundColor = filled ? UIColor(red: 17.0 / 255.0, green: 19.0 / 255.0, blue: 15.0 / 255.0, alpha: 1) : .white
    configuration.background.backgroundColor = filled
      ? UIColor(red: 166.0 / 255.0, green: 138.0 / 255.0, blue: 97.0 / 255.0, alpha: 1)
      : UIColor(red: 17.0 / 255.0, green: 23.0 / 255.0, blue: 19.0 / 255.0, alpha: 1)
    configuration.background.cornerRadius = 10
    let view = UIButton(configuration: configuration)
    view.titleLabel?.adjustsFontForContentSizeCategory = true
    view.titleLabel?.numberOfLines = 0
    view.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
    return view
  }

  private func schedule(_ milliseconds: Int64) {
    let interval = max(0, TimeInterval(milliseconds) / 1_000 - Date().timeIntervalSince1970)
    let timer = Timer(timeInterval: interval, repeats: false) { [weak self] _ in self?.flow?.expiredWhileVisible() }
    self.timer = timer
    RunLoop.main.add(timer, forMode: .common)
  }

  @objc private func toggleAcknowledgement() {
    nonAtomicRiskAcknowledged.toggle()
    acknowledgementButton?.configuration?.title = "\(nonAtomicRiskAcknowledged ? "☑︎" : "☐") I understand that some calls may complete while others fail."
    acknowledgementButton?.accessibilityValue = nonAtomicRiskAcknowledged ? "Checked" : "Not checked"
    if nonAtomicRiskAcknowledged { acknowledgementButton?.accessibilityTraits.insert(.selected) }
    else { acknowledgementButton?.accessibilityTraits.remove(.selected) }
    updateContinue()
    UIAccessibility.post(notification: .announcement, argument: nonAtomicRiskAcknowledged ? "Checked" : "Not checked")
  }

  @objc private func toggleBroadAcknowledgment(_ sender: UIButton) {
    guard broadAcknowledgments.indices.contains(sender.tag) else { return }
    broadAcknowledgments[sender.tag].toggle()
    let checked = broadAcknowledgments[sender.tag]
    sender.configuration?.title = "\(checked ? "☑︎" : "☐") \(sender.accessibilityLabel ?? "Broad access")"
    sender.accessibilityValue = checked ? "Checked" : "Not checked"
    if checked { sender.accessibilityTraits.insert(.selected) } else { sender.accessibilityTraits.remove(.selected) }
    updateContinue()
    UIAccessibility.post(notification: .announcement, argument: checked ? "Checked" : "Not checked")
  }

  private func updateContinue() {
    let ready = nonAtomicRiskAcknowledged && broadAccessAcknowledged
    continueButton?.isEnabled = ready
    continueButton?.accessibilityHint = ready ? "Creates approval for the calls shown" : "Acknowledge the call risks before continuing"
    if ready { UIAccessibility.post(notification: .announcement, argument: "Continue is available.") }
  }

  @objc private func reject() { flow?.rejectByUser() }
  @objc private func approve() { flow?.approve() }
}
