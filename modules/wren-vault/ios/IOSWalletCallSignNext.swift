import CoreFoundation
import Foundation
import UIKit

struct IOSWalletCallSignNextEnvelope {
  let sessionId: String
  let callIndex: Int
  let request: [String: Any]
}

enum IOSWalletCallSignNextParser {
  static func parse(_ value: [String: Any]) -> IOSWalletCallSignNextEnvelope? {
    guard Set(value.keys) == Set(["sessionId", "callIndex", "request"]),
      let sessionId = value["sessionId"] as? String,
      sessionId.range(of: "^wcs:[0-9a-f]{32}$", options: .regularExpression) != nil,
      let indexNumber = value["callIndex"] as? NSNumber,
      CFGetTypeID(indexNumber) != CFBooleanGetTypeID(),
      indexNumber.doubleValue.isFinite,
      indexNumber.doubleValue.rounded(.towardZero) == indexNumber.doubleValue,
      (0...3).contains(indexNumber.intValue),
      let request = value["request"] as? [String: Any]
    else { return nil }
    return IOSWalletCallSignNextEnvelope(
      sessionId: sessionId,
      callIndex: indexNumber.intValue,
      request: request
    )
  }
}

private enum IOSWalletCallPreparedRequest: Sendable {
  case native(IOSNativeTransferRequest, IOSNativeTransferAnalysis)
  case contractCall(IOSContractCallRequest, IOSContractCallAnalysis)

  var identity: String {
    switch self {
    case .native(let request, _): return request.operationId
    case .contractCall(let request, _): return request.operationId
    }
  }

  var expiresAtMs: Int64 {
    switch self {
    case .native(let request, _): return request.evidenceExpiresAtMs
    case .contractCall(let request, _): return request.evidenceExpiresAtMs
    }
  }

  var binding: IOSWalletCallPreparedBinding {
    switch self {
    case .native(let request, _):
      return IOSWalletCallPreparedBinding(
        signerId: request.signer.id,
        signerAddress: request.signer.address,
        chainId: request.chain.id,
        to: request.recipientAddress,
        value: request.value.walletCallHexQuantity,
        data: "0x",
        intentFingerprint: nil
      )
    case .contractCall(let request, _):
      return IOSWalletCallPreparedBinding(
        signerId: request.signer.id,
        signerAddress: request.signer.address,
        chainId: request.chain.id,
        to: request.targetAddress,
        value: request.value.walletCallHexQuantity,
        data: request.calldataHex,
        intentFingerprint: request.intentFingerprint
      )
    }
  }

  mutating func clearBuffers() {
    switch self {
    case .native(var request, var analysis):
      request.clearBuffers()
      analysis.clearBuffers()
      self = .native(request, analysis)
    case .contractCall(var request, var analysis):
      request.clearBuffers()
      analysis.clearBuffers()
      self = .contractCall(request, analysis)
    }
  }
}

private struct IOSWalletCallPreparedBinding: Sendable {
  let signerId: String
  let signerAddress: String
  let chainId: String
  let to: String
  let value: String
  let data: String
  let intentFingerprint: String?
}

enum IOSWalletCallSignNextTerminal {
  case signed(identity: String, rawTransaction: String)
  case expired(identity: String)
  case interrupted(identity: String)
  case failed(code: String)
}

private enum IOSWalletCallSignNextWorkerOutcome: Sendable {
  case signed(Data)
  case expired
  case interrupted
  case busy
  case storage
  case failed
}

/// Signs exactly one freshly preflighted call from a previously approved
/// bundle. IOSVaultCoordinator creates a new LAContext for every invocation;
/// this controller never retains that context or decrypted plaintext.
final class IOSWalletCallSignNextController: NSObject, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private let sessions: IOSWalletCallSessionRegistry
  let sessionId: String
  private let callIndex: Int
  private var prepared: IOSWalletCallPreparedRequest
  private let preparedIdentity: String
  private let preparedExpiresAtMs: Int64
  private let preparedBinding: IOSWalletCallPreparedBinding
  private let admissionValidation: (IOSWalletCallPreparedRequest) -> Bool
  private let terminal: (IOSWalletCallSignNextTerminal) -> Void
  private let monitor = NSLock()
  private let queue = DispatchQueue(label: "io.github.jorphex.wren.wallet-call", qos: .userInitiated)
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var observers = [NSObjectProtocol]()

  init(
    coordinator: IOSVaultCoordinator,
    sessions: IOSWalletCallSessionRegistry,
    sessionId: String,
    callIndex: Int,
    request: IOSNativeTransferRequest,
    analysis: IOSNativeTransferAnalysis,
    admissionValidation: @escaping (IOSNativeTransferRequest) -> Bool,
    terminal: @escaping (IOSWalletCallSignNextTerminal) -> Void
  ) {
    self.coordinator = coordinator
    self.sessions = sessions
    self.sessionId = sessionId
    self.callIndex = callIndex
    let prepared = IOSWalletCallPreparedRequest.native(request, analysis)
    self.prepared = prepared
    preparedIdentity = prepared.identity
    preparedExpiresAtMs = prepared.expiresAtMs
    preparedBinding = prepared.binding
    self.admissionValidation = { candidate in
      guard case .native(let request, _) = candidate else { return false }
      return admissionValidation(request)
    }
    self.terminal = terminal
  }

  init(
    coordinator: IOSVaultCoordinator,
    sessions: IOSWalletCallSessionRegistry,
    sessionId: String,
    callIndex: Int,
    request: IOSContractCallRequest,
    analysis: IOSContractCallAnalysis,
    admissionValidation: @escaping (IOSContractCallRequest) -> Bool,
    terminal: @escaping (IOSWalletCallSignNextTerminal) -> Void
  ) {
    self.coordinator = coordinator
    self.sessions = sessions
    self.sessionId = sessionId
    self.callIndex = callIndex
    let prepared = IOSWalletCallPreparedRequest.contractCall(request, analysis)
    self.prepared = prepared
    preparedIdentity = prepared.identity
    preparedExpiresAtMs = prepared.expiresAtMs
    preparedBinding = prepared.binding
    self.admissionValidation = { candidate in
      guard case .contractCall(let request, _) = candidate else { return false }
      return admissionValidation(request)
    }
    self.terminal = terminal
  }

  func start() {
    dispatchPrecondition(condition: .onQueue(.main))
    guard currentSession() != nil, mainSecurityBoundaryIsCurrent() else {
      finish(.interrupted(identity: preparedIdentity))
      return
    }
    installObservers()
    let operation = prepared
    let identity = operation.identity
    let callCount = currentSession()?.calls.count ?? 0
    guard callCount > 0 else { finish(.interrupted(identity: identity)); return }
    let reason = "Confirm call \(callIndex + 1) of \(callCount). Requested by \(currentSession()?.requesterLabel ?? "the connected app")."
    queue.async { [self] in
      let result: IOSWalletCallSignNextWorkerOutcome
      switch operation {
      case .native(let request, let analysis):
        result = nativeOutcome(
          coordinator.nativeTransferSign(
            vaultId: request.signer.vaultId,
            authenticationReason: reason,
            path: Data((request.signer.derivationPath ?? "").utf8),
            request: request,
            reviewedAnalysis: analysis,
            preOpenValidation: { [weak self] in self?.operationBoundaryIsCurrent() == true },
            willAuthenticate: { [weak self] in self?.setAuthenticationInFlight(true) },
            didAuthenticate: { [weak self] in self?.setAuthenticationInFlight(false) },
            finalValidation: { [weak self] in self?.operationBoundaryIsCurrent() == true }
          )
        )
      case .contractCall(let request, let analysis):
        result = contractOutcome(
          coordinator.contractCallSign(
            vaultId: request.signer.vaultId,
            authenticationReason: reason,
            path: Data((request.signer.derivationPath ?? "").utf8),
            request: request,
            reviewedAnalysis: analysis,
            preOpenValidation: { [weak self] in self?.operationBoundaryIsCurrent() == true },
            willAuthenticate: { [weak self] in self?.setAuthenticationInFlight(true) },
            didAuthenticate: { [weak self] in self?.setAuthenticationInFlight(false) },
            finalValidation: { [weak self] in self?.operationBoundaryIsCurrent() == true }
          )
        )
      }
      setAuthenticationInFlight(false)
      DispatchQueue.main.async { [weak self] in self?.handle(result, identity: identity) }
    }
  }

  func interruptForSecurityFromModule() {
    if Thread.isMainThread { interruptForSecurity() }
    else { DispatchQueue.main.async { [weak self] in self?.interruptForSecurity() } }
  }

  func cancelExplicitly(sessionId candidate: String) {
    guard candidate == sessionId else { return }
    interruptForSecurityFromModule()
  }

  private func handle(_ outcome: IOSWalletCallSignNextWorkerOutcome, identity: String) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard !isTerminal else { discard(outcome); return }
    switch outcome {
    case .signed(var raw):
      guard mainSecurityBoundaryIsCurrent(), currentSession() != nil,
        sessions.advanceSigned(
          sessionId: sessionId,
          callIndex: callIndex,
          nowMs: IOSWalletCallBundleReviewParser.currentTimeMs
        )
      else {
        raw.resetBytes(in: 0..<raw.count)
        raw.removeAll(keepingCapacity: false)
        interruptForSecurity()
        return
      }
      let hex = "0x" + raw.map { String(format: "%02x", $0) }.joined()
      raw.resetBytes(in: 0..<raw.count)
      raw.removeAll(keepingCapacity: false)
      finish(.signed(identity: identity, rawTransaction: hex))
    case .expired:
      sessions.cancel(sessionId)
      finish(.expired(identity: identity))
    case .interrupted:
      sessions.cancel(sessionId)
      finish(.interrupted(identity: identity))
    case .busy:
      sessions.cancel(sessionId)
      finish(.failed(code: "E_WALLET_CALL_BUSY"))
    case .storage:
      sessions.cancel(sessionId)
      finish(.failed(code: "E_WALLET_CALL_STORAGE"))
    case .failed:
      sessions.cancel(sessionId)
      finish(.failed(code: "E_WALLET_CALL_FAILED"))
    }
  }

  private func currentSession() -> IOSWalletCallSessionSnapshot? {
    return sessions.matching(
      sessionId: sessionId,
      callIndex: callIndex,
      signerId: preparedBinding.signerId,
      signerAddress: preparedBinding.signerAddress,
      chainId: preparedBinding.chainId,
      to: preparedBinding.to,
      value: preparedBinding.value,
      data: preparedBinding.data,
      intentFingerprint: preparedBinding.intentFingerprint,
      nowMs: IOSWalletCallBundleReviewParser.currentTimeMs
    )
  }

  private func operationBoundaryIsCurrent() -> Bool {
    let validOnMain: Bool
    if Thread.isMainThread { validOnMain = mainSecurityBoundaryIsCurrent() }
    else { validOnMain = DispatchQueue.main.sync { self.mainSecurityBoundaryIsCurrent() } }
    return validOnMain && IOSWalletCallBundleReviewParser.currentTimeMs < preparedExpiresAtMs && currentSession() != nil
  }

  private func mainSecurityBoundaryIsCurrent() -> Bool {
    dispatchPrecondition(condition: .onQueue(.main))
    guard UIApplication.shared.applicationState == .active, !UIScreen.main.isCaptured,
      !isTerminal
    else { return false }
    return admissionValidation(prepared)
  }

  private func installObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isAuthenticationInFlight else { return }
        self.interruptForSecurity()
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
    sessions.cancel(sessionId)
    coordinator.lock()
    finish(.interrupted(identity: preparedIdentity))
  }

  private func finish(_ result: IOSWalletCallSignNextTerminal) {
    dispatchPrecondition(condition: .onQueue(.main))
    let shouldDeliver = locked {
      guard !terminalDelivered else { return false }
      terminalDelivered = true
      authenticationInFlight = false
      return true
    }
    guard shouldDeliver else { return }
    coordinator.lock()
    prepared.clearBuffers()
    observers.forEach(NotificationCenter.default.removeObserver)
    observers.removeAll()
    terminal(result)
  }

  private func setAuthenticationInFlight(_ value: Bool) {
    locked { authenticationInFlight = value }
  }

  private var isAuthenticationInFlight: Bool { locked { authenticationInFlight } }
  private var isTerminal: Bool { locked { terminalDelivered } }

  private func nativeOutcome(
    _ result: IOSVaultOpenResult<IOSVaultNativeTransferOperationResult>
  ) -> IOSWalletCallSignNextWorkerOutcome {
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

  private func contractOutcome(
    _ result: IOSVaultOpenResult<IOSVaultContractCallOperationResult>
  ) -> IOSWalletCallSignNextWorkerOutcome {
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
    case .opened(.signed(let raw)): return .signed(raw)
    }
  }

  private func discard(_ outcome: IOSWalletCallSignNextWorkerOutcome) {
    if case .signed(var raw) = outcome {
      raw.resetBytes(in: 0..<raw.count)
      raw.removeAll(keepingCapacity: false)
    }
  }

  private func locked<T>(_ body: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return body()
  }

  deinit {
    observers.forEach(NotificationCenter.default.removeObserver)
    prepared.clearBuffers()
  }
}
