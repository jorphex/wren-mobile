import Foundation
import LocalAuthentication

enum IOSSeedChildDerivationRequestError: Error { case invalid }

/// Public-only grammar for the future seed-account derivation bridge. The
/// derivation path is constructed natively; JavaScript cannot choose it.
struct IOSSeedChildDerivationRequest: Equatable {
  let vaultId: String
  let index: Int

  init(record: [String: Any]) throws {
    guard Set(record.keys) == Set(["vaultId", "index"]),
      let vaultId = record["vaultId"] as? String,
      IOSVaultCryptography.isValidVaultId(vaultId),
      let index = Self.exactInteger(record["index"]),
      (0...99).contains(index)
    else { throw IOSSeedChildDerivationRequestError.invalid }
    self.vaultId = vaultId
    self.index = index
  }

  /// The bridge carries BIP-44's zero-based child index directly.
  var derivationPath: String { "m/44'/60'/0'/0/\(index)" }

  private static func exactInteger(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID(),
      number.doubleValue.isFinite,
      number.doubleValue == Double(number.intValue)
    else { return nil }
    let integer = number.intValue
    return NSNumber(value: integer) == number ? integer : nil
  }
}

enum IOSSeedChildDerivationTerminal {
  case derived(vaultId: String, index: Int, derivationPath: String, address: String)
  case cancelled
  case rejected(code: String)
}

/// No UIKit or recovery material is involved. This controller owns one fresh
/// device-owner authentication and interrupts it on lock/lifecycle changes.
/// The coordinator owns the only decrypted-plaintext scope and native core
/// derivation; this layer returns public EIP-55 metadata only.
final class IOSSeedChildDerivationController: @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private let request: IOSSeedChildDerivationRequest
  private let admissionIsCurrent: () -> Bool
  private let terminal: (IOSSeedChildDerivationTerminal) -> Void
  private let monitor = NSLock()
  private let workQueue = DispatchQueue(
    label: "io.github.jorphex.wren.seed-child-derivation", qos: .userInitiated
  )
  private var authenticationContext: LAContext?
  private var terminalDelivered = false

  init(
    coordinator: IOSVaultCoordinator,
    request: IOSSeedChildDerivationRequest,
    admissionIsCurrent: @escaping () -> Bool,
    terminal: @escaping (IOSSeedChildDerivationTerminal) -> Void
  ) {
    self.coordinator = coordinator
    self.request = request
    self.admissionIsCurrent = admissionIsCurrent
    self.terminal = terminal
  }

  func begin() {
    guard !isTerminal, admissionIsCurrent() else {
      finish(.rejected(code: "E_SEED_DERIVATION_UNAVAILABLE"))
      return
    }
    let context = LAContext()
    monitor.lock()
    guard !terminalDelivered else {
      monitor.unlock()
      context.invalidate()
      return
    }
    authenticationContext = context
    monitor.unlock()
    context.evaluatePolicy(
      .deviceOwnerAuthentication,
      localizedReason: "Authorize seed account derivation"
    ) { [weak self] success, error in
      self?.workQueue.async { [weak self] in
        self?.completeAuthentication(context: context, success: success, error: error)
      }
    }
  }

  func interruptForSecurityFromModule() {
    let context: LAContext? = withLock {
      guard !terminalDelivered else { return nil }
      return authenticationContext
    }
    context?.invalidate()
    coordinator.lock()
    finish(.cancelled)
  }

  private func completeAuthentication(context: LAContext, success: Bool, error: Error?) {
    guard !isTerminal else { return }
    guard success else {
      finish(Self.isAuthenticationCancellation(error)
        ? .cancelled
        : .rejected(code: "E_SEED_DERIVATION_AUTHENTICATION"))
      return
    }
    guard admissionIsCurrent() else {
      finish(.rejected(code: "E_SEED_DERIVATION_UNAVAILABLE"))
      return
    }

    var path = Data(request.derivationPath.utf8)
    defer {
      path.resetBytes(in: 0..<path.count)
      path.removeAll(keepingCapacity: false)
    }
    let result = coordinator.deriveSeedChildEvmAddress(
      vaultId: request.vaultId,
      authenticationReason: "Authorize seed account derivation",
      authenticationContext: context,
      path: path,
      preOpenValidation: { [weak self] in self?.admissionIsCurrent() == true && self?.isTerminal == false },
      postAuthenticationValidation: { [weak self] in self?.admissionIsCurrent() == true && self?.isTerminal == false }
    )
    switch result {
    case .failed(.cancelled):
      finish(.cancelled)
    case .failed:
      finish(.rejected(code: "E_SEED_DERIVATION_FAILED"))
    case .opened(.unavailable):
      finish(isTerminal ? .cancelled : .rejected(code: "E_SEED_DERIVATION_UNAVAILABLE"))
    case .opened(.failed):
      finish(.rejected(code: "E_SEED_DERIVATION_FAILED"))
    case .opened(.derived(var address)):
      defer {
        address.resetBytes(in: 0..<address.count)
        address.removeAll(keepingCapacity: false)
      }
      guard admissionIsCurrent(), !isTerminal else {
        finish(.cancelled)
        return
      }
      guard let checksummedAddress = Self.checksummedAddress(address) else {
        finish(.rejected(code: "E_SEED_DERIVATION_FAILED"))
        return
      }
      finish(.derived(
        vaultId: request.vaultId,
        index: request.index,
        derivationPath: request.derivationPath,
        address: checksummedAddress
      ))
    }
  }

  private func finish(_ result: IOSSeedChildDerivationTerminal) {
    let delivery = withLock { () -> (Bool, LAContext?) in
      guard !terminalDelivered else { return (false, nil) }
      terminalDelivered = true
      let context = authenticationContext
      authenticationContext = nil
      return (true, context)
    }
    guard delivery.0 else { return }
    delivery.1?.invalidate()
    DispatchQueue.main.async { [terminal] in terminal(result) }
  }

  private var isTerminal: Bool { withLock { terminalDelivered } }

  private func withLock<T>(_ operation: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return operation()
  }

  private static func isAuthenticationCancellation(_ error: Error?) -> Bool {
    guard let error = error as? LAError else { return false }
    switch error.code {
    case .appCancel, .systemCancel, .userCancel:
      return true
    default:
      return false
    }
  }

  static func checksummedAddress(_ address: Data) -> String? {
    guard address.count == 20 else { return nil }
    let lower = address.map { String(format: "%02x", $0) }.joined()
    var digest = IOSKeccak256.hash(Data(lower.utf8))
    defer {
      digest.resetBytes(in: 0..<digest.count)
      digest.removeAll(keepingCapacity: false)
    }
    var result = "0x"
    result.reserveCapacity(42)
    for (index, character) in lower.enumerated() {
      guard character >= "a" && character <= "f" else {
        result.append(character)
        continue
      }
      let byte = digest[index / 2]
      let nibble = index.isMultiple(of: 2) ? byte >> 4 : byte & 0x0f
      result.append(nibble >= 8 ? Character(character.uppercased()) : character)
    }
    return result
  }
}
