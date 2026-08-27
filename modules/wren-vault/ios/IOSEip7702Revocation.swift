import Foundation
import LocalAuthentication
import UIKit

/// The type-4 bridge is intentionally separate from every generic transaction signer.
enum IOSEip7702RevocationCoreBridge {
  static let analysisLength = Int(WREN_EIP7702_REVOKE_ANALYSIS_LENGTH)

  static func analyze(template: Data, authority: Data) -> IOSEip7702RevocationAnalysis? {
    guard authority.count == 20, template.count <= Int(WREN_MAX_EIP7702_REVOKE_UNSIGNED_LENGTH) else { return nil }
    var output = Data(repeating: 0, count: analysisLength)
    let status = template.withUnsafeBytes { input in
      authority.withUnsafeBytes { owner in
        output.withUnsafeMutableBytes { result in
          wren_eip7702_revoke_analyze(
            input.bindMemory(to: UInt8.self).baseAddress, template.count,
            owner.bindMemory(to: UInt8.self).baseAddress, authority.count,
            result.bindMemory(to: UInt8.self).baseAddress, output.count
          )
        }
      }
    }
    guard status == 0 else { output.resetBytes(in: 0..<output.count); return nil }
    return IOSEip7702RevocationAnalysis.decode(output)
  }

  static func outerDigest(template: Data, authority: Data, authorization: Data) -> Data? {
    guard authority.count == 20, authorization.count == 65 else { return nil }
    var digest = Data(repeating: 0, count: 32)
    let status = template.withUnsafeBytes { input in
      authority.withUnsafeBytes { owner in
        authorization.withUnsafeBytes { auth in
          digest.withUnsafeMutableBytes { output in
            wren_eip7702_revoke_outer_digest(
              input.bindMemory(to: UInt8.self).baseAddress, template.count,
              owner.bindMemory(to: UInt8.self).baseAddress, authority.count,
              auth.bindMemory(to: UInt8.self).baseAddress, authorization.count,
              output.bindMemory(to: UInt8.self).baseAddress, digest.count
            )
          }
        }
      }
    }
    return status == 0 ? digest : nil
  }

  static func finalize(template: Data, authority: Data, authorization: Data, outer: IOSNativeSecret)
    -> (raw: Data, hash: Data, signer: Data, authorization: Data)? {
    guard authority.count == 20, authorization.count == 65 else { return nil }
    var raw = Data(repeating: 0, count: Int(WREN_MAX_EIP7702_REVOKE_SIGNED_LENGTH))
    var hash = Data(repeating: 0, count: 32)
    var signer = Data(repeating: 0, count: 20)
    var recoveredAuthorization = Data(repeating: 0, count: 20)
    var written = 0
    let status = outer.withUnsafeBytes { outerBytes in
      template.withUnsafeBytes { input in
        authority.withUnsafeBytes { owner in
          authorization.withUnsafeBytes { auth in
            raw.withUnsafeMutableBytes { rawBytes in
              hash.withUnsafeMutableBytes { hashBytes in
                signer.withUnsafeMutableBytes { signerBytes in
                  recoveredAuthorization.withUnsafeMutableBytes { authSignerBytes in
                    wren_eip7702_revoke_finalize(
                      input.bindMemory(to: UInt8.self).baseAddress, template.count,
                      owner.bindMemory(to: UInt8.self).baseAddress, authority.count,
                      auth.bindMemory(to: UInt8.self).baseAddress, authorization.count,
                      outerBytes.bindMemory(to: UInt8.self).baseAddress, outerBytes.count,
                      rawBytes.bindMemory(to: UInt8.self).baseAddress, raw.count, &written,
                      hashBytes.bindMemory(to: UInt8.self).baseAddress, hash.count,
                      signerBytes.bindMemory(to: UInt8.self).baseAddress, signer.count,
                      authSignerBytes.bindMemory(to: UInt8.self).baseAddress,
                      recoveredAuthorization.count
                    )
                  }
                }
              }
            }
          }
        }
      }
    }
    guard status == 0, (1...raw.count).contains(written) else {
      raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count)
      signer.resetBytes(in: 0..<signer.count); recoveredAuthorization.resetBytes(in: 0..<recoveredAuthorization.count)
      return nil
    }
    raw.removeSubrange(written..<raw.count)
    return (raw, hash, signer, recoveredAuthorization)
  }
}

struct IOSEip7702RevocationSigner: Equatable, Sendable {
  let id: String
  let type: String
  let address: String
  let vaultId: String
  let derivationPath: String?
  var addressBytes: Data
}

struct IOSEip7702RevocationRequest: Sendable {
  let operationId: String
  var signer: IOSEip7702RevocationSigner
  let chainId: String
  let nonce: IOSUInt256
  let authorizationNonce: IOSUInt256
  let expectedFinalNonce: IOSUInt256
  let gasLimit: IOSUInt256
  let maxFeePerGas: IOSUInt256
  let maxPriorityFeePerGas: IOSUInt256
  var template: Data
  let currentDelegate: String
  let delegateCodeHash: String
  let maximumNativeFee: IOSUInt256
  let nativeBalanceAfter: IOSUInt256
  let warnings: [String]
  let configFingerprint: String
  let preflightFingerprint: String
  let evidenceExpiresAtMs: Int64
  let createdAtMs: Int64

  var signerBytes: Data { signer.addressBytes }

  mutating func clearBuffers() {
    signer.addressBytes.resetBytes(in: 0..<signer.addressBytes.count)
    template.resetBytes(in: 0..<template.count)
    signer.addressBytes.removeAll(keepingCapacity: false)
    template.removeAll(keepingCapacity: false)
  }
}

struct IOSEip7702RevocationAnalysis: Equatable, Sendable {
  let chainId: IOSUInt256
  let nonce: IOSUInt256
  let authorizationNonce: IOSUInt256
  let expectedFinalNonce: IOSUInt256
  let priority: IOSUInt256
  let maxFee: IOSUInt256
  let gasLimit: IOSUInt256
  var authority: Data
  var templateDigest: Data
  var authorizationDigest: Data

  static func decode(_ bytes: Data) -> IOSEip7702RevocationAnalysis? {
    guard bytes.count == 312, bytes[308] == 1,
      bytes[309] == 0, bytes[310] == 0, bytes[311] == 0 else { return nil }
    return IOSEip7702RevocationAnalysis(
      chainId: IOSUInt256(bigEndian: bytes.subdata(in: 0..<32)),
      nonce: IOSUInt256(bigEndian: bytes.subdata(in: 32..<64)),
      authorizationNonce: IOSUInt256(bigEndian: bytes.subdata(in: 64..<96)),
      expectedFinalNonce: IOSUInt256(bigEndian: bytes.subdata(in: 96..<128)),
      priority: IOSUInt256(bigEndian: bytes.subdata(in: 128..<160)),
      maxFee: IOSUInt256(bigEndian: bytes.subdata(in: 160..<192)),
      gasLimit: IOSUInt256(bigEndian: bytes.subdata(in: 192..<224)),
      authority: bytes.subdata(in: 224..<244),
      templateDigest: bytes.subdata(in: 244..<276),
      authorizationDigest: bytes.subdata(in: 276..<308)
    )
  }

  func matches(_ request: IOSEip7702RevocationRequest) -> Bool {
    chainId == IOSUInt256(decimal: String(request.chainId.dropFirst(7)), maximumDigits: 78)
      && nonce == request.nonce
      && authorizationNonce == request.authorizationNonce
      && expectedFinalNonce == request.expectedFinalNonce
      && priority == request.maxPriorityFeePerGas
      && maxFee == request.maxFeePerGas
      && gasLimit == request.gasLimit
      && authority == request.signerBytes
  }

  mutating func clearBuffers() {
    authority.resetBytes(in: 0..<authority.count); templateDigest.resetBytes(in: 0..<templateDigest.count)
    authorizationDigest.resetBytes(in: 0..<authorizationDigest.count)
  }
}

enum IOSEip7702RevocationRequestParser {
  static var currentTimeMs: Int64 { Int64((Date().timeIntervalSince1970 * 1_000).rounded(.down)) }
  private static let root: Set<String> = ["kind", "phase", "profile", "confirmable", "operationId", "signer", "chain", "transaction", "reviewEvidence", "configFingerprint", "preflightFingerprint", "evidenceExpiresAtMs", "createdAtMs"]
  private static let signerKeys: Set<String> = ["id", "type", "address", "vaultId", "derivationPath"]
  private static let chainKeys: Set<String> = ["id", "name", "testnet", "currency"]
  private static let currencyKeys: Set<String> = ["symbol", "decimals"]
  private static let transactionKeys: Set<String> = ["chainId", "nonce", "authorizationNonce", "expectedFinalNonce", "to", "value", "data", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "authorizationAddress", "templateSerialized"]
  private static let evidenceKeys: Set<String> = ["currentDelegate", "delegateCodeHash", "maximumNativeFee", "nativeBalanceAfter", "simulationSucceeded", "warnings"]

  static func parse(_ value: [String: Any], nowMs: Int64 = currentTimeMs) -> IOSEip7702RevocationRequest? {
    guard Set(value.keys) == root, value["kind"] as? String == "eip7702Revocation",
      value["phase"] as? String == "eip7702-revocation-signing-request",
      value["profile"] as? String == "eip7702-self-revocation-type4-v1",
      (value["confirmable"] as? Bool) == false,
      let operationId = value["operationId"] as? String, operationId.range(of: "^txop:[0-9a-f]{32}$", options: .regularExpression) != nil,
      let signerRecord = record(value["signer"], keys: signerKeys), let signer = parseSigner(signerRecord),
      let chain = record(value["chain"], keys: chainKeys), let chainId = chain["id"] as? String,
      chainId == "eip155:1" || chainId == "eip155:11155111",
      let chainName = chain["name"] as? String, (1...96).contains(chainName.utf8.count),
      let testnet = chain["testnet"] as? Bool,
      let currency = record(chain["currency"], keys: currencyKeys),
      let symbol = currency["symbol"] as? String, (1...16).contains(symbol.utf8.count),
      let decimals = integer(currency["decimals"]), (0...36).contains(decimals),
      let transaction = record(value["transaction"], keys: transactionKeys),
      transaction["chainId"] as? String == String(chainId.dropFirst(7)),
      let nonce = quantity(transaction["nonce"], maxDigits: 16),
      let authNonce = quantity(transaction["authorizationNonce"], maxDigits: 16), authNonce == nonce.adding(IOSUInt256(limbs: [1, 0, 0, 0]))!,
      let finalNonce = quantity(transaction["expectedFinalNonce"], maxDigits: 16), finalNonce == nonce.adding(IOSUInt256(limbs: [2, 0, 0, 0]))!,
      let to = transaction["to"] as? String, IOSNativeTransferRequestParser.canonicalAddress(to), to == signer.address,
      transaction["value"] as? String == "0", transaction["data"] as? String == "0x", transaction["authorizationAddress"] as? String == "0x0000000000000000000000000000000000000000",
      let gas = quantity(transaction["gasLimit"], maxDigits: 16), gas.exactUInt64.map({ $0 >= 46_000 && $0 <= 12_500_000 }) == true,
      let maxFee = quantity(transaction["maxFeePerGas"], maxDigits: 78), maxFee > .zero,
      let priority = quantity(transaction["maxPriorityFeePerGas"], maxDigits: 78), priority <= maxFee,
      let templateHex = transaction["templateSerialized"] as? String, let template = lowerHex(templateHex, maximum: 2_048), template.first == 4,
      let evidence = record(value["reviewEvidence"], keys: evidenceKeys), let delegate = evidence["currentDelegate"] as? String, IOSNativeTransferRequestParser.canonicalAddress(delegate),
      let codeHash = evidence["delegateCodeHash"] as? String, codeHash.range(of: "^0x[0-9a-f]{64}$", options: .regularExpression) != nil,
      let maximumNativeFee = quantity(evidence["maximumNativeFee"], maxDigits: 78), let balanceAfter = quantity(evidence["nativeBalanceAfter"], maxDigits: 78),
      let gasValue = gas.exactUInt64, maxFee.multiplied(by: gasValue) == maximumNativeFee,
      (evidence["simulationSucceeded"] as? Bool) == true, let warnings = evidence["warnings"] as? [String],
      warnings == (testnet ? ["testnet", "delegated-account"] : ["delegated-account"]),
      let config = hash(value["configFingerprint"]), let preflight = hash(value["preflightFingerprint"]), let created = integer(value["createdAtMs"]), let expires = integer(value["evidenceExpiresAtMs"]),
      nowMs >= 0, created >= 0, created <= nowMs, expires > created, expires - created <= 60_000 else { return nil }
    return IOSEip7702RevocationRequest(operationId: operationId, signer: signer, chainId: chainId, nonce: nonce, authorizationNonce: authNonce, expectedFinalNonce: finalNonce, gasLimit: gas, maxFeePerGas: maxFee, maxPriorityFeePerGas: priority, template: template, currentDelegate: delegate, delegateCodeHash: codeHash, maximumNativeFee: maximumNativeFee, nativeBalanceAfter: balanceAfter, warnings: warnings, configFingerprint: config, preflightFingerprint: preflight, evidenceExpiresAtMs: expires, createdAtMs: created)
  }

  private static func parseSigner(_ value: [String: Any]) -> IOSEip7702RevocationSigner? {
    guard let id = value["id"] as? String, (1...256).contains(id.utf8.count), let type = value["type"] as? String, type == "seed" || type == "private-key", let address = value["address"] as? String, IOSNativeTransferRequestParser.canonicalAddress(address), let vaultId = value["vaultId"] as? String, IOSVaultCryptography.isValidVaultId(vaultId) else { return nil }
    let path = value["derivationPath"]
    if type == "seed" && !(path is String) { return nil }
    if type == "private-key" && !(path is NSNull) { return nil }
    guard let addressBytes = addressHex(address) else { return nil }
    return IOSEip7702RevocationSigner(id: id, type: type, address: address, vaultId: vaultId, derivationPath: path as? String, addressBytes: addressBytes)
  }

  private static func record(_ value: Any?, keys: Set<String>) -> [String: Any]? {
    guard let result = value as? [String: Any], Set(result.keys) == keys else { return nil }; return result
  }
  private static func quantity(_ value: Any?, maxDigits: Int) -> IOSUInt256? { guard let text = value as? String else { return nil }; return IOSUInt256(decimal: text, maximumDigits: maxDigits) }
  private static func integer(_ value: Any?) -> Int64? { guard let number = value as? NSNumber else { return nil }; let result = number.int64Value; return result >= 0 && abs(result) <= 8_640_000_000_000_000 ? result : nil }
  private static func hash(_ value: Any?) -> String? { guard let text = value as? String, text.range(of: "^0x[0-9a-f]{64}$", options: .regularExpression) != nil else { return nil }; return text }
  private static func lowerHex(_ value: String, maximum: Int) -> Data? { guard value.range(of: "^0x[0-9a-f]*$", options: .regularExpression) != nil, value.count % 2 == 0, value.count <= maximum * 2 + 2 else { return nil }; var output = Data(); output.reserveCapacity((value.count - 2) / 2); var chars = Array(value.dropFirst(2)); while !chars.isEmpty { output.append(UInt8(String(chars.removeFirst(2)), radix: 16)!) }; return output }
  private static func addressHex(_ value: String) -> Data? {
    guard value.range(of: "^0x[0-9A-Fa-f]{40}$", options: .regularExpression) != nil else { return nil }
    var output = Data(); output.reserveCapacity(20); var chars = Array(value.dropFirst(2))
    while !chars.isEmpty {
      guard let byte = UInt8(String(chars.removeFirst(2)), radix: 16) else { return nil }
      output.append(byte)
    }
    return output
  }
}

enum IOSEip7702RevocationTerminal { case signed(identity: String, raw: String, hash: String, signer: String); case rejected(String); case expired(String); case interrupted(String); case failed(String) }

/// Small native review controller. It never broadcasts and invalidates on any lifecycle or capture boundary.
final class IOSEip7702RevocationFlowController: NSObject {
  private let coordinator: IOSVaultCoordinator
  var request: IOSEip7702RevocationRequest
  private var analysis: IOSEip7702RevocationAnalysis
  private let admissionValidation: (IOSEip7702RevocationRequest) -> Bool
  private let terminal: (IOSEip7702RevocationTerminal) -> Void
  private var navigation: UINavigationController?
  private var observers = [NSObjectProtocol](); private var settled = false

  init(coordinator: IOSVaultCoordinator, request: IOSEip7702RevocationRequest, analysis: IOSEip7702RevocationAnalysis, admissionValidation: @escaping (IOSEip7702RevocationRequest) -> Bool, terminal: @escaping (IOSEip7702RevocationTerminal) -> Void) {
    self.coordinator = coordinator; self.request = request; self.analysis = analysis; self.admissionValidation = admissionValidation; self.terminal = terminal
  }
  func present(from controller: UIViewController) {
    guard !expired, admissionValidation(request), UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured else { finish(.interrupted(request.operationId)); return }
    let screen = IOSEip7702RevocationViewController(flow: self); let navigation = UINavigationController(rootViewController: screen); navigation.setNavigationBarHidden(true, animated: false); navigation.modalPresentationStyle = .fullScreen; navigation.isModalInPresentation = true; self.navigation = navigation; installObservers(); controller.present(navigation, animated: !UIAccessibility.isReduceMotionEnabled)
  }
  func approve() {
    guard !expired, admissionValidation(request), !settled else { finish(.interrupted(request.operationId)); return }
    let currentRequest = request; let reviewed = analysis
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      let result = coordinator.eip7702RevocationSign(vaultId: currentRequest.signer.vaultId, authenticationReason: "Authenticate to clear this delegation", path: Data((currentRequest.signer.derivationPath ?? "").utf8), request: currentRequest, reviewedAnalysis: reviewed, preOpenValidation: { [weak self] in self?.admissionValidation(currentRequest) == true }, willAuthenticate: {}, didAuthenticate: {}, finalValidation: { [weak self] in self?.admissionValidation(currentRequest) == true && !currentRequestExpired(currentRequest) })
      DispatchQueue.main.async { [weak self] in self?.handle(result, identity: currentRequest.operationId) }
    }
  }
  func reject() { finish(.rejected(request.operationId)) }
  func interruptForSecurityFromModule() { DispatchQueue.main.async { [weak self] in self?.finish(.interrupted(self?.request.operationId ?? "")) } }
  private func handle(_ result: IOSVaultOpenResult<IOSVaultEip7702RevocationOperationResult>, identity: String) {
    guard !settled else { return }; guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured, admissionValidation(request) else { finish(.interrupted(identity)); return }
    switch result { case .failed: finish(.failed("E_EIP7702_REVOCATION_FAILED")); case .opened(.expired): finish(.expired(identity)); case .opened(.reviewRequired), .opened(.accountMismatch), .opened(.failed): finish(.interrupted(identity)); case .opened(.signed(let raw, let hash, let signer, _)): guard let canonicalSigner = IOSSeedChildDerivationController.checksummedAddress(signer) else { finish(.failed("E_EIP7702_REVOCATION_FAILED")); return }; finish(.signed(identity: identity, raw: hex(raw), hash: hex(hash), signer: canonicalSigner)) }
  }
  private func finish(_ result: IOSEip7702RevocationTerminal) { guard !settled else { return }; settled = true; observers.forEach(NotificationCenter.default.removeObserver); observers.removeAll(); var copy = request; copy.clearBuffers(); analysis.clearBuffers(); coordinator.lock(); navigation?.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) { self.terminal(result) } }
  private var expired: Bool { IOSEip7702RevocationRequestParser.currentTimeMs >= request.evidenceExpiresAtMs }
  private func installObservers() { let center = NotificationCenter.default; observers = [center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurityFromModule() }, center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in self?.interruptForSecurityFromModule() }, center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in if UIScreen.main.isCaptured { self?.interruptForSecurityFromModule() } }] }
  deinit { observers.forEach(NotificationCenter.default.removeObserver); request.clearBuffers(); analysis.clearBuffers() }
}

private func currentRequestExpired(_ request: IOSEip7702RevocationRequest) -> Bool { IOSEip7702RevocationRequestParser.currentTimeMs >= request.evidenceExpiresAtMs }
private func hex(_ data: Data) -> String { "0x" + data.map { String(format: "%02x", $0) }.joined() }

private final class IOSEip7702RevocationViewController: UIViewController {
  weak var flow: IOSEip7702RevocationFlowController?
  init(flow: IOSEip7702RevocationFlowController) { self.flow = flow; super.init(nibName: nil, bundle: nil) }
  required init?(coder: NSCoder) { nil }
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(red: 7.0 / 255.0, green: 9.0 / 255.0, blue: 7.0 / 255.0, alpha: 1)
    let stack = UIStackView(); stack.axis = .vertical; stack.spacing = 12; stack.translatesAutoresizingMaskIntoConstraints = false
    let heading = UILabel(); heading.font = .preferredFont(forTextStyle: .title1); heading.textColor = .white; heading.text = "Clear delegation"
    let summary = UILabel(); summary.font = .preferredFont(forTextStyle: .body); summary.textColor = UIColor(white: 0.74, alpha: 1); summary.numberOfLines = 0; summary.text = "Remove the current delegated authority from this account."
    let accountLabel = UILabel(); accountLabel.font = .preferredFont(forTextStyle: .caption1); accountLabel.textColor = UIColor(white: 0.58, alpha: 1); accountLabel.text = "ACCOUNT"
    let account = UILabel(); account.font = .monospacedSystemFont(ofSize: 14, weight: .regular); account.textColor = .white; account.numberOfLines = 0; account.text = flow?.request.signer.address ?? "Unavailable"
    let note = UILabel(); note.font = .preferredFont(forTextStyle: .footnote); note.textColor = UIColor(white: 0.58, alpha: 1); note.numberOfLines = 0; note.text = "Signs a type-4 transaction. Wren will not broadcast it."
    let spacer = UIView(); spacer.setContentHuggingPriority(.defaultLow, for: .vertical)
    let reject = UIButton(type: .system); style(reject, title: "Cancel", primary: false); reject.addTarget(self, action: #selector(rejectTapped), for: .touchUpInside)
    let approve = UIButton(type: .system); style(approve, title: "Authenticate and sign", primary: true); approve.addTarget(self, action: #selector(approveTapped), for: .touchUpInside)
    [heading, summary, accountLabel, account, note, spacer, reject, approve].forEach(stack.addArrangedSubview)
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 20),
      stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -20),
      stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
      stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -20),
      approve.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
      reject.heightAnchor.constraint(greaterThanOrEqualToConstant: 48),
    ])
  }
  private func style(_ button: UIButton, title: String, primary: Bool) {
    var configuration = UIButton.Configuration.filled(); configuration.title = title
    configuration.baseForegroundColor = primary ? UIColor(red: 17.0 / 255.0, green: 19.0 / 255.0, blue: 15.0 / 255.0, alpha: 1) : .white
    configuration.background.backgroundColor = primary ? UIColor(red: 166.0 / 255.0, green: 138.0 / 255.0, blue: 97.0 / 255.0, alpha: 1) : UIColor(red: 17.0 / 255.0, green: 23.0 / 255.0, blue: 19.0 / 255.0, alpha: 1)
    configuration.background.cornerRadius = 10; button.configuration = configuration
  }
  @objc private func approveTapped() { UIImpactFeedbackGenerator(style: .medium).impactOccurred(); flow?.approve() }
  @objc private func rejectTapped() { flow?.reject() }
}
