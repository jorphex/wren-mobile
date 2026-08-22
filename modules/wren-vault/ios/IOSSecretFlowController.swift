import Foundation
import LocalAuthentication
import Security
import UIKit
import UniformTypeIdentifiers

/// The only request grammar accepted by the native secret-flow boundary.  In
/// particular, it has no phrase, private-key, ciphertext, or seed fields.
enum IOSSecretFlowRequest {
  case createSeed(wordCount: Int)
  case createPrivateKey
  case importMnemonic
  case importPrivateKey
  case importKeystore
  case revealMnemonic(vaultId: String)
  case revealPrivateKey(vaultId: String)
  case recoverInterrupted(vaultId: String)
  case verifySeedBackup(vaultId: String)
  /// Public identifier only; native owns deletion confirmation and auth.
  case deleteVault(vaultId: String)

  init(record: [String: Any]) throws {
    guard let kind = record["kind"] as? String else { throw IOSSecretFlowRequestError.invalid }
    switch kind {
    case "createSeed":
      guard record.keys.allSatisfy({ $0 == "kind" || $0 == "wordCount" }),
        let wordCount = record["wordCount"] as? Int,
        wordCount == 12 || wordCount == 24
      else { throw IOSSecretFlowRequestError.invalid }
      self = .createSeed(wordCount: wordCount)
    case "createPrivateKey":
      guard record.keys.allSatisfy({ $0 == "kind" }) else { throw IOSSecretFlowRequestError.invalid }
      self = .createPrivateKey
    case "importMnemonic":
      guard record.keys.allSatisfy({ $0 == "kind" }) else { throw IOSSecretFlowRequestError.invalid }
      self = .importMnemonic
    case "importPrivateKey":
      guard record.keys.allSatisfy({ $0 == "kind" }) else { throw IOSSecretFlowRequestError.invalid }
      self = .importPrivateKey
    case "importKeystore":
      guard record.keys.allSatisfy({ $0 == "kind" }) else { throw IOSSecretFlowRequestError.invalid }
      self = .importKeystore
    case "revealMnemonic", "revealPrivateKey", "recoverInterrupted", "verifySeedBackup", "deleteVault":
      guard record.keys.allSatisfy({ $0 == "kind" || $0 == "vaultId" }),
        let vaultId = record["vaultId"] as? String,
        IOSVaultCryptography.isValidVaultId(vaultId)
      else { throw IOSSecretFlowRequestError.invalid }
      switch kind {
      case "revealMnemonic":
        self = .revealMnemonic(vaultId: vaultId)
      case "revealPrivateKey":
        self = .revealPrivateKey(vaultId: vaultId)
      case "recoverInterrupted":
        self = .recoverInterrupted(vaultId: vaultId)
      case "verifySeedBackup":
        self = .verifySeedBackup(vaultId: vaultId)
      default:
        self = .deleteVault(vaultId: vaultId)
      }
    default:
      throw IOSSecretFlowRequestError.invalid
    }
  }
}

enum IOSSecretFlowRequestError: Error { case invalid }

enum IOSSecretFlowTerminal {
  case created(vaultId: String, accountType: String, address: String, derivationPath: String?)
  case completed
  case authorized(vaultId: String)
  case cancelled
  case rejected(code: String)
}

private enum IOSSeedBackupComparison {
  case matched
  case mismatch(position: Int)
  case invalid
  case authenticationFailed(IOSVaultOpenResult<IOSNativeSecret>)
}

private enum IOSKeystoreFileReadResult {
  case ready(IOSNativeSecret)
  case failed(resourceLimit: Bool)
}

/// UIKit owns every visual and mutable secret for this flow. UIKit text fields
/// necessarily make framework-owned display copies; they are cleared as soon
/// as the flow advances, backgrounds, or closes. This is best-effort memory
/// hygiene, not a screenshot-prevention claim.
final class IOSSecretFlowController: NSObject, UIDocumentPickerDelegate, @unchecked Sendable {
  private let coordinator: IOSVaultCoordinator
  private let backupMarkers: IOSVaultBackupMarkerStore?
  private let request: IOSSecretFlowRequest
  private let terminal: (IOSSecretFlowTerminal) -> Void
  private let keystoreAdmission: (String) -> IOSKeystoreImportAdmissionState
  private let monitor = NSLock()
  private var terminalDelivered = false
  private var authenticationInFlight = false
  private var observers: [NSObjectProtocol] = []
  private var navigationController: UINavigationController?
  private var screen: IOSSecretFlowViewController?
  private var privacyCover: UIView?
  private var pendingGeneratedPrivateKey: IOSNativeSecret?
  private var backupSampledPositions = [Int]()
  private var backupVerificationFailures = 0
  private var deleteAuthorizationInFlight = false
  private var deleteAuthorizationContext: LAContext?
  private var selectedKeystoreURL: URL?
  private var documentPicker: UIDocumentPickerViewController?
  private var keystoreDocumentPickerInFlight = false

  init(
    coordinator: IOSVaultCoordinator,
    backupMarkers: IOSVaultBackupMarkerStore?,
    request: IOSSecretFlowRequest,
    keystoreAdmission: @escaping (String) -> IOSKeystoreImportAdmissionState,
    terminal: @escaping (IOSSecretFlowTerminal) -> Void
  ) {
    self.coordinator = coordinator
    self.backupMarkers = backupMarkers
    self.request = request
    self.keystoreAdmission = keystoreAdmission
    self.terminal = terminal
  }

  func present(from controller: UIViewController) {
    dispatchPrecondition(condition: .onQueue(.main))
    guard hasDeviceLock else {
      finish(.rejected(code: "E_SECRET_FLOW_DEVICE_LOCK_REQUIRED"))
      return
    }
    let screen = IOSSecretFlowViewController(flow: self)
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
        self.renderInitialScreen()
      }
    }
  }

  func cancelByUser() {
    deleteAuthorizationContext?.invalidate()
    setDeleteAuthorizationInFlight(false)
    screen?.invalidateRecoveryTimer()
    finish(.cancelled)
  }

  /// The system document provider may make the host app inactive while no
  /// file or password bytes have entered Wren. The module uses this narrow
  /// state only to preserve the public reconciliation token across that
  /// provider transition; every later lifecycle transition interrupts.
  var allowsSystemDocumentPickerTransition: Bool {
    monitor.wrenWithLock { keystoreDocumentPickerInFlight }
  }

  /// Module lifecycle entry point; no secret data leaves the native flow.
  func interruptForSecurityFromModule() {
    DispatchQueue.main.async { [weak self] in
      self?.interruptForSecurity()
    }
  }

  func submitInput(_ text: String) {
    switch request {
    case .importMnemonic:
      let normalized = text
        .split(whereSeparator: { $0.isWhitespace })
        .joined(separator: " ")
      guard !normalized.isEmpty else {
        screen?.showInputError("That recovery phrase is invalid.")
        return
      }
      var utf8 = Array(normalized.utf8)
      let result = utf8.withUnsafeMutableBytes { input in
        IOSVaultSecretOperations.encodeMnemonic(phrase: input)
      }
      // The Rust boundary wipes `utf8`; clear its capacity as a second layer.
      utf8.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) }
      beginCreate(plaintextResult: result, accountType: "seed", derivationPath: Self.seedPath)
    case .importPrivateKey:
      let normalized = text
        .split(whereSeparator: { $0.isWhitespace })
        .joined()
      let withoutPrefix = normalized.hasPrefix("0x") || normalized.hasPrefix("0X")
        ? String(normalized.dropFirst(2))
        : normalized
      guard var keyBytes = Self.decodeHexPrivateKey(withoutPrefix) else {
        screen?.showInputError("That private key is invalid.")
        return
      }
      let result = keyBytes.withUnsafeMutableBytes { input in
        IOSVaultSecretOperations.encodePrivateKey(privateKey: input)
      }
      keyBytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) }
      beginCreate(plaintextResult: result, accountType: "private-key", derivationPath: Data())
    default:
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
    }
  }

  func chooseKeystoreDocument() {
    guard case .importKeystore = request, documentPicker == nil, selectedKeystoreURL == nil else {
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    let picker = UIDocumentPickerViewController(
      forOpeningContentTypes: [.json, .data],
      asCopy: false
    )
    picker.delegate = self
    picker.allowsMultipleSelection = false
    picker.modalPresentationStyle = .fullScreen
    documentPicker = picker
    monitor.wrenWithLock { keystoreDocumentPickerInFlight = true }
    navigationController?.present(picker, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    documentPicker = nil
    monitor.wrenWithLock { keystoreDocumentPickerInFlight = false }
    finish(.cancelled)
  }

  func documentPicker(
    _ controller: UIDocumentPickerViewController,
    didPickDocumentsAt urls: [URL]
  ) {
    documentPicker = nil
    monitor.wrenWithLock { keystoreDocumentPickerInFlight = false }
    guard !isTerminal, urls.count == 1, let url = urls.first else {
      finish(.rejected(code: "E_KEYSTORE_IMPORT_FILE"))
      return
    }
    // The security-scoped URL stays native-only and is never persisted. Each
    // password attempt opens and closes a fresh scope and descriptor.
    selectedKeystoreURL = url
    screen?.showKeystorePassword()
  }

  func submitKeystorePassword(_ password: inout [UInt8]) {
    guard case .importKeystore = request, let url = selectedKeystoreURL else {
      password.withUnsafeMutableBytes { Self.wipe($0) }
      password.removeAll(keepingCapacity: false)
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    guard !password.isEmpty, password.count <= Self.maxKeystorePasswordBytes else {
      password.withUnsafeMutableBytes { Self.wipe($0) }
      password.removeAll(keepingCapacity: false)
      screen?.showInputError("Enter the keystore password (up to 1,024 bytes).")
      return
    }
    let nativePassword = IOSNativeSecret(capacity: password.count, length: password.count)
    nativePassword.withMutableStorage { destination in
      password.withUnsafeBytes { source in
        destination.copyMemory(from: source)
      }
    }
    password.withUnsafeMutableBytes { Self.wipe($0) }
    password.removeAll(keepingCapacity: false)
    screen?.clearSecretInput()
    screen?.setWorking(true)
    DispatchQueue.global(qos: .userInitiated).async { [weak self, url, nativePassword] in
      let importResult: IOSWeb3KeystoreImportResult
      switch Self.readKeystoreDocument(url) {
      case .failed(let resourceLimit):
        nativePassword.close()
        DispatchQueue.main.async { [weak self] in
          self?.handleKeystoreFileFailure(resourceLimit: resourceLimit)
        }
        return
      case .ready(let keystore):
        importResult = IOSVaultSecretOperations.importWeb3Keystore(
          keystore: keystore,
          password: nativePassword
        )
      }
      DispatchQueue.main.async { [weak self] in
        self?.handleKeystoreImportResult(importResult)
      }
    }
  }

  func submitCreateSeed() {
    guard case .createSeed(let wordCount) = request else {
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    beginCreate(
      plaintextResult: IOSVaultSecretOperations.generateMnemonic(wordCount: wordCount),
      accountType: "seed",
      derivationPath: Self.seedPath
    )
  }

  func submitCreatePrivateKey() {
    guard case .createPrivateKey = request, pendingGeneratedPrivateKey == nil else {
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    switch IOSVaultSecretOperations.generatePrivateKey() {
    case .failed:
      finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
    case .ready(let privateKey):
      let addressResult = privateKey.duplicate().consume { privateKeyCopy in
        switch IOSVaultSecretOperations.encodePrivateKey(privateKey: privateKeyCopy) {
        case .failed(let failure):
          return IOSCorePublicBytesResult.failed(failure)
        case .ready(let plaintext):
          return plaintext.consume { plaintextBytes in
            Data().withUnsafeBytes { emptyPath in
              IOSVaultSecretOperations.deriveEvmAddress(
                plaintext: plaintextBytes,
                path: emptyPath
              )
            }
          }
        }
      }
      guard case .ready(let addressBytes) = addressResult,
        let address = IOSSeedChildDerivationController.checksummedAddress(addressBytes)
      else {
        privateKey.close()
        finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
        return
      }
      pendingGeneratedPrivateKey = privateKey
      screen?.showGeneratedPrivateKey(address: address)
    }
  }

  func revealGeneratedPrivateKey() {
    guard let generated = pendingGeneratedPrivateKey else {
      finish(.rejected(code: "E_SECRET_FLOW_INTERRUPTED"))
      return
    }
    let display = generated.withUnsafeBytes { bytes in
      "0x" + bytes.map { String(format: "%02x", $0) }.joined()
    }
    screen?.revealGeneratedPrivateKey(display)
  }

  func proceedToGeneratedPrivateKeyVerification() {
    guard pendingGeneratedPrivateKey != nil else {
      finish(.rejected(code: "E_SECRET_FLOW_INTERRUPTED"))
      return
    }
    screen?.hideGeneratedPrivateKey()
    screen?.showGeneratedPrivateKeyVerification()
  }

  func submitGeneratedPrivateKeyVerification(_ text: String) {
    guard let generated = pendingGeneratedPrivateKey else {
      finish(.rejected(code: "E_SECRET_FLOW_INTERRUPTED"))
      return
    }
    let normalized = text
      .split(whereSeparator: { $0.isWhitespace })
      .joined()
    let withoutPrefix = normalized.hasPrefix("0x") || normalized.hasPrefix("0X")
      ? String(normalized.dropFirst(2))
      : normalized
    guard var candidate = Self.decodeHexPrivateKey(withoutPrefix) else {
      screen?.showInputError("That private key is invalid.")
      return
    }
    let matches = generated.withUnsafeBytes { expected in
      candidate.withUnsafeBytes { actual -> Bool in
        guard expected.count == actual.count else { return false }
        let expectedBytes = expected.bindMemory(to: UInt8.self)
        let actualBytes = actual.bindMemory(to: UInt8.self)
        var difference: UInt8 = 0
        for index in 0..<expectedBytes.count {
          difference |= expectedBytes[index] ^ actualBytes[index]
        }
        return difference == 0
      }
    }
    candidate.withUnsafeMutableBytes {
      $0.initializeMemory(as: UInt8.self, repeating: 0)
    }
    guard matches else {
      screen?.showInputError("That key does not match your saved copy. Try again.")
      return
    }
    let plaintextResult = generated.duplicate().consume { privateKey in
      IOSVaultSecretOperations.encodePrivateKey(privateKey: privateKey)
    }
    beginCreate(
      plaintextResult: plaintextResult,
      accountType: "private-key",
      derivationPath: Data()
    )
  }

  func confirmReveal() {
    switch request {
    case .revealMnemonic(let vaultId):
      beginReveal(vaultId: vaultId, isMnemonic: true)
    case .revealPrivateKey(let vaultId):
      beginReveal(vaultId: vaultId, isMnemonic: false)
    default:
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
    }
  }

  func completeReveal() {
    screen?.invalidateRecoveryTimer()
    finish(.completed)
  }

  /// Phase one of vault deletion. The fresh `LAContext` is native-only; its
  /// success becomes an exact, one-use native authorization in the module,
  /// not a token supplied or retained by JavaScript.
  func authorizeVaultDeletion() {
    guard case .deleteVault(let vaultId) = request, !isTerminal else {
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    screen?.setWorking(true)
    setDeleteAuthorizationInFlight(true)
    let context = LAContext()
    deleteAuthorizationContext = context
    context.evaluatePolicy(
      .deviceOwnerAuthentication,
      localizedReason: "Authorize vault deletion"
    ) { [weak self] success, error in
      DispatchQueue.main.async {
        guard let self else { return }
        self.deleteAuthorizationContext = nil
        self.setDeleteAuthorizationInFlight(false)
        guard !self.isTerminal else { return }
        guard success else {
          self.screen?.setWorking(false)
          if Self.isAuthenticationCancellation(error) {
            self.screen?.showInputError("Authentication ended. Nothing changed. You can try again.")
            return
          }
          self.finish(.rejected(code: "E_SECRET_FLOW_AUTHENTICATION"))
          return
        }
        self.finish(.authorized(vaultId: vaultId))
      }
    }
  }

  func recoveryDisplayTimedOut() {
    screen?.invalidateRecoveryTimer()
    finish(.rejected(code: "E_SECRET_FLOW_INTERRUPTED"))
  }

  func dismissSeedBackupVerificationFailure() {
    screen?.clearSensitiveUI()
    finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
  }

  func beginSeedBackupReveal() {
    guard case .verifySeedBackup(let vaultId) = request else {
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    screen?.setWorking(true)
    setAuthenticationInFlight(true)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      let result = self.coordinator.exportMnemonic(
        vaultId: vaultId,
        authenticationReason: "Authorize recovery phrase access"
      )
      self.setAuthenticationInFlight(false)
      DispatchQueue.main.async { [weak self] in
        self?.handleSeedBackupReveal(result)
      }
    }
  }

  func proceedToSeedBackupVerification() {
    guard case .verifySeedBackup = request, !backupSampledPositions.isEmpty else {
      finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
      return
    }
    screen?.hideSeedBackupPhrase()
    screen?.showSeedBackupVerification(positions: backupSampledPositions)
  }

  func submitSeedBackupVerification(answers: [String]) {
    guard case .verifySeedBackup(let vaultId) = request,
      answers.count == backupSampledPositions.count,
      let backupMarkers
    else {
      finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
      return
    }
    screen?.setWorking(true)
    setAuthenticationInFlight(true)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      let result = self.coordinator.exportMnemonic(
        vaultId: vaultId,
        authenticationReason: "Authorize backup verification"
      )
      self.setAuthenticationInFlight(false)
      let comparison: IOSSeedBackupComparison
      switch result {
      case .failed:
        comparison = .authenticationFailed(result)
      case .opened(let secret):
        comparison = Self.compareSeedBackup(
          secret: secret,
          positions: self.backupSampledPositions,
          answers: answers
        )
      }
      DispatchQueue.main.async { [weak self] in
        self?.handleSeedBackupComparison(comparison, vaultId: vaultId, markerStore: backupMarkers)
      }
    }
  }

  func continueInterruptedSetup() {
    guard case .recoverInterrupted(let vaultId) = request else {
      finish(.rejected(code: "E_SECRET_FLOW_INVALID_REQUEST"))
      return
    }
    screen?.setWorking(true)
    setAuthenticationInFlight(true)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      let result = self.coordinator.identifyAndDerive(
        vaultId: vaultId,
        authenticationReason: "Authorize wallet setup"
      )
      self.setAuthenticationInFlight(false)
      DispatchQueue.main.async { [weak self] in
        self?.handleInterruptedSetupResult(result)
      }
    }
  }

  private func renderInitialScreen() {
    switch request {
    case .createSeed:
      screen?.showCreateIntro()
    case .createPrivateKey:
      screen?.showCreatePrivateKeyIntro()
    case .importMnemonic:
      screen?.showMnemonicImport()
    case .importPrivateKey:
      screen?.showPrivateKeyImport()
    case .importKeystore:
      screen?.showKeystoreImport()
    case .revealMnemonic, .revealPrivateKey:
      screen?.showRevealConfirmation(isMnemonic: isMnemonicReveal)
    case .recoverInterrupted:
      screen?.showInterruptedSetup()
    case .verifySeedBackup:
      screen?.showSeedBackupWarning()
    case .deleteVault:
      screen?.showVaultDeletionWarning()
    }
  }

  private func beginCreate(
    plaintextResult: IOSCorePlaintextResult,
    accountType: String,
    derivationPath: Data
  ) {
    guard hasDeviceLock else {
      if case .ready(let plaintext) = plaintextResult { plaintext.close() }
      finish(.rejected(code: "E_SECRET_FLOW_DEVICE_LOCK_REQUIRED"))
      return
    }
    guard case .ready(let plaintext) = plaintextResult else {
      if case .createSeed = request {
        finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
      } else {
        let message = accountType == "seed" ? "That recovery phrase is invalid." : "That private key is invalid."
        screen?.showInputError(message)
      }
      return
    }
    screen?.setWorking(true)
    setAuthenticationInFlight(true)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { plaintext.close(); return }
      let result = self.coordinator.createAndDerive(
        policy: .userPresence,
        plaintext: plaintext,
        authenticationReason: accountType == "seed" ? "Authorize wallet creation" : "Authorize wallet import",
        path: derivationPath
      )
      self.setAuthenticationInFlight(false)
      DispatchQueue.main.async { [weak self] in
        self?.handleCreateResult(result, accountType: accountType, derivationPath: derivationPath)
      }
    }
  }

  private func handleCreateResult(
    _ result: IOSVaultCreateAndDeriveResult,
    accountType: String,
    derivationPath: Data
  ) {
    guard !isTerminal else { return }
    switch result {
    case .stored(let vaultId, let address):
      finish(.created(
        vaultId: vaultId,
        accountType: accountType,
        address: Self.lowerHexAddress(address),
        derivationPath: derivationPath.isEmpty ? nil : Self.seedPathText
      ))
    case .failed(let failure):
      screen?.setWorking(false)
      handleCoordinatorFailure(failure)
    }
  }

  private func handleKeystoreFileFailure(resourceLimit: Bool) {
    guard !isTerminal else { return }
    screen?.setWorking(false)
    if resourceLimit {
      finish(.rejected(code: "E_KEYSTORE_IMPORT_RESOURCE_LIMIT"))
    } else {
      finish(.rejected(code: "E_KEYSTORE_IMPORT_FILE"))
    }
  }

  private func handleKeystoreImportResult(_ result: IOSWeb3KeystoreImportResult) {
    guard !isTerminal else {
      if case .ready(let plaintext, var address) = result {
        plaintext.close()
        address.resetBytes(in: 0..<address.count)
      }
      return
    }
    switch result {
    case .failed(.authenticationFailed):
      screen?.setWorking(false)
      screen?.showInputError("That password did not open this keystore. Try again.")
    case .failed(.malformed):
      finish(.rejected(code: "E_KEYSTORE_IMPORT_MALFORMED"))
    case .failed(.resourceLimit):
      finish(.rejected(code: "E_KEYSTORE_IMPORT_RESOURCE_LIMIT"))
    case .failed(.unsupported):
      finish(.rejected(code: "E_KEYSTORE_IMPORT_UNSUPPORTED"))
    case .failed(.native):
      finish(.rejected(code: "E_KEYSTORE_IMPORT_FAILED"))
    case .ready(let plaintext, var addressBytes):
      let address = Self.lowerHexAddress(addressBytes)
      addressBytes.resetBytes(in: 0..<addressBytes.count)
      addressBytes.removeAll(keepingCapacity: false)
      switch keystoreAdmission(address) {
      case .duplicate:
        plaintext.close()
        finish(.rejected(code: "E_KEYSTORE_IMPORT_DUPLICATE"))
      case .stale:
        plaintext.close()
        finish(.rejected(code: "E_KEYSTORE_IMPORT_INTERRUPTED"))
      case .available:
        setAuthenticationInFlight(true)
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
          guard let self else { plaintext.close(); return }
          let createResult = self.coordinator.createImportedKeystore(
            plaintext: plaintext,
            authenticationReason: "Authorize keystore import",
            finalValidation: { [weak self] in
              self?.keystoreAdmission(address) == .available
            }
          )
          self.setAuthenticationInFlight(false)
          DispatchQueue.main.async { [weak self] in
            self?.handleKeystoreCreateResult(createResult, address: address)
          }
        }
      }
    }
  }

  private func handleKeystoreCreateResult(_ result: IOSVaultCreateResult, address: String) {
    guard !isTerminal else { return }
    switch result {
    case .stored(let vaultId):
      finish(.created(
        vaultId: vaultId,
        accountType: "private-key",
        address: address,
        derivationPath: nil
      ))
    case .failed(.cancelled):
      screen?.setWorking(false)
      switch keystoreAdmission(address) {
      case .duplicate:
        finish(.rejected(code: "E_KEYSTORE_IMPORT_DUPLICATE"))
      case .stale:
        finish(.rejected(code: "E_KEYSTORE_IMPORT_INTERRUPTED"))
      case .available:
        screen?.showInputError("Authentication ended. Nothing changed. You can try again.")
      }
    case .failed(let failure):
      screen?.setWorking(false)
      handleCoordinatorFailure(failure)
    }
  }

  private func handleInterruptedSetupResult(
    _ result: IOSVaultOpenResult<IOSVaultIdentifiedAccount>
  ) {
    guard !isTerminal else { return }
    switch result {
    case .opened(let account):
      finish(.created(
        vaultId: currentRecoveryVaultId,
        accountType: account.accountType,
        address: Self.lowerHexAddress(account.address),
        derivationPath: account.derivationPath
      ))
    case .failed(let failure):
      screen?.setWorking(false)
      handleCoordinatorFailure(failure)
    }
  }

  private func handleSeedBackupReveal(_ result: IOSVaultOpenResult<IOSNativeSecret>) {
    guard !isTerminal else {
      if case .opened(let secret) = result { secret.close() }
      return
    }
    switch result {
    case .failed(let failure):
      screen?.setWorking(false)
      handleCoordinatorFailure(failure)
    case .opened(let secret):
      let phrase = secret.consume { buffer -> String in
        String(decoding: buffer.bindMemory(to: UInt8.self), as: UTF8.self)
      }
      let wordCount = phrase.split(separator: " ").count
      guard let positions = Self.sampleBackupPositions(wordCount: wordCount) else {
        screen?.clearSensitiveUI()
        finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
        return
      }
      backupSampledPositions = positions
      backupVerificationFailures = 0
      screen?.showSeedBackupPhrase(phrase)
    }
  }

  private func handleSeedBackupComparison(
    _ comparison: IOSSeedBackupComparison,
    vaultId: String,
    markerStore: IOSVaultBackupMarkerStore
  ) {
    guard !isTerminal else { return }
    switch comparison {
    case .authenticationFailed(let result):
      screen?.setWorking(false)
      if case .failed(let failure) = result,
        case .crypto(.authenticationRequired) = failure
      {
        screen?.showInputError("Authentication is required. Try again.")
      } else if case .failed(let failure) = result,
        case .crypto(.authenticationFailed) = failure
      {
        screen?.showInputError("Authentication did not complete. Try again.")
      } else if case .failed(let failure) = result {
        handleCoordinatorFailure(failure)
      }
    case .mismatch(let position):
      backupVerificationFailures += 1
      if backupVerificationFailures >= 3 {
        screen?.showBackupVerificationFailure()
        return
      }
      screen?.setWorking(false)
      screen?.showBackupMismatch(at: position)
    case .invalid:
      screen?.clearSensitiveUI()
      finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
    case .matched:
      guard markerStore.markVerified(vaultId: vaultId) else {
        screen?.clearSensitiveUI()
        finish(.rejected(code: "E_SECRET_FLOW_STORAGE"))
        return
      }
      screen?.clearSensitiveUI()
      finish(.completed)
    }
  }

  private func beginReveal(vaultId: String, isMnemonic: Bool) {
    screen?.setWorking(true)
    setAuthenticationInFlight(true)
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      let result = isMnemonic
        ? self.coordinator.exportMnemonic(vaultId: vaultId, authenticationReason: "Authorize recovery phrase access")
        : self.coordinator.exportPrivateKey(vaultId: vaultId, authenticationReason: "Authorize private key access")
      self.setAuthenticationInFlight(false)
      DispatchQueue.main.async { [weak self] in
        self?.handleRevealResult(result, isMnemonic: isMnemonic)
      }
    }
  }

  private func handleRevealResult(_ result: IOSVaultOpenResult<IOSNativeSecret>, isMnemonic: Bool) {
    guard !isTerminal else {
      if case .opened(let secret) = result { secret.close() }
      return
    }
    switch result {
    case .failed(let failure):
      screen?.setWorking(false)
      handleCoordinatorFailure(failure)
    case .opened(let secret):
      let display = secret.consume { buffer -> String in
        if isMnemonic {
          return String(decoding: buffer.bindMemory(to: UInt8.self), as: UTF8.self)
        }
        return "0x" + buffer.map { String(format: "%02x", $0) }.joined()
      }
      screen?.showRecovery(display, isMnemonic: isMnemonic)
    }
  }

  private func handleCoordinatorFailure(_ failure: IOSVaultCoordinatorFailure) {
    switch failure {
    case .cancelled:
      finish(.rejected(code: "E_SECRET_FLOW_INTERRUPTED"))
    case .crypto(.authenticationRequired), .crypto(.authenticationFailed):
      // Keychain reports an explicit biometric cancellation as an authentication
      // failure. Keep the native review or input screen intact for a retry.
      screen?.showInputError("Authentication ended. Nothing changed. You can try again.")
    case .busy:
      finish(.rejected(code: "E_SECRET_FLOW_BUSY"))
    case .storage, .cleanupFailed:
      finish(.rejected(code: "E_SECRET_FLOW_STORAGE"))
    case .crypto, .core:
      finish(.rejected(code: "E_SECRET_FLOW_FAILED"))
    }
  }

  private func installInterruptionObservers() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
        guard let self, !self.isAuthenticationInFlight,
          !self.allowsSystemDocumentPickerTransition
        else { return }
        self.interruptForSecurity()
      },
      center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
        guard self?.allowsSystemDocumentPickerTransition != true else { return }
        self?.interruptForSecurity()
      },
      center.addObserver(forName: UIScreen.capturedDidChangeNotification, object: UIScreen.main, queue: .main) { [weak self] _ in
        guard UIScreen.main.isCaptured else { return }
        self?.interruptForSecurity()
      },
      center.addObserver(forName: UIApplication.userDidTakeScreenshotNotification, object: nil, queue: .main) { [weak self] _ in
        // This notification is necessarily post-hoc: it cannot prevent the
        // screenshot that triggered it. It is warning-only before a secret is
        // visible; once one is visible, fail closed to limit repeat capture.
        self?.screen?.showScreenshotWarning()
        if self?.screen?.hasVisibleSecret == true {
          self?.interruptForSecurity()
        }
      },
    ]
  }

  private func interruptForSecurity() {
    deleteAuthorizationContext?.invalidate()
    deleteAuthorizationContext = nil
    setDeleteAuthorizationInFlight(false)
    showPrivacyCover()
    screen?.invalidateRecoveryTimer()
    screen?.clearSensitiveUI()
    coordinator.lock()
    finish(.rejected(code: "E_SECRET_FLOW_INTERRUPTED"))
  }

  private func showPrivacyCover() {
    guard privacyCover == nil, let view = navigationController?.view else { return }
    let cover = UIView(frame: view.bounds)
    cover.backgroundColor = UIColor(red: 9 / 255, green: 12 / 255, blue: 10 / 255, alpha: 1)
    cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    cover.isAccessibilityElement = true
    cover.accessibilityLabel = "Sensitive wallet information hidden"
    view.addSubview(cover)
    privacyCover = cover
  }

  private func finish(_ result: IOSSecretFlowTerminal) {
    let shouldDeliver = monitor.wrenWithLock { () -> Bool in
      guard !terminalDelivered else { return false }
      terminalDelivered = true
      return true
    }
    guard shouldDeliver else { return }
    coordinator.lock()
    pendingGeneratedPrivateKey?.close()
    pendingGeneratedPrivateKey = nil
    selectedKeystoreURL = nil
    documentPicker?.delegate = nil
    documentPicker = nil
    monitor.wrenWithLock { keystoreDocumentPickerInFlight = false }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.removeObservers()
      self.backupSampledPositions.removeAll(keepingCapacity: false)
      self.backupVerificationFailures = 0
      self.screen?.invalidateRecoveryTimer()
      self.screen?.clearSensitiveUI()
      if let navigationController = self.navigationController {
        navigationController.dismiss(animated: !UIAccessibility.isReduceMotionEnabled) {
          self.terminal(result)
        }
      } else {
        self.terminal(result)
      }
    }
  }

  private var isTerminal: Bool {
    monitor.wrenWithLock { terminalDelivered }
  }

  private var isAuthenticationInFlight: Bool {
    monitor.wrenWithLock { authenticationInFlight }
  }

  private func setAuthenticationInFlight(_ value: Bool) {
    monitor.wrenWithLock { authenticationInFlight = value }
  }

  private func setDeleteAuthorizationInFlight(_ value: Bool) {
    monitor.wrenWithLock { deleteAuthorizationInFlight = value }
  }

  private var hasDeviceLock: Bool {
    let context = LAContext()
    var error: NSError?
    return context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error)
  }

  private var isMnemonicReveal: Bool {
    if case .revealMnemonic = request { return true }
    return false
  }

  private var currentRecoveryVaultId: String {
    guard case .recoverInterrupted(let vaultId) = request else {
      preconditionFailure("interrupted setup must have a vault identifier")
    }
    return vaultId
  }

  private func removeObservers() {
    let center = NotificationCenter.default
    observers.forEach(center.removeObserver)
    observers.removeAll(keepingCapacity: false)
  }

  deinit {
    removeObservers()
    pendingGeneratedPrivateKey?.close()
    selectedKeystoreURL = nil
    documentPicker?.delegate = nil
  }

  private static func readKeystoreDocument(_ url: URL) -> IOSKeystoreFileReadResult {
    guard url.startAccessingSecurityScopedResource() else {
      return .failed(resourceLimit: false)
    }
    defer { url.stopAccessingSecurityScopedResource() }
    guard let stream = InputStream(url: url) else {
      return .failed(resourceLimit: false)
    }
    var staging = [UInt8](repeating: 0, count: maxKeystoreFileBytes + 1)
    defer { staging.withUnsafeMutableBytes { wipe($0) } }
    stream.open()
    defer { stream.close() }
    var length = 0
    while length < staging.count {
      let read = staging.withUnsafeMutableBytes { bytes -> Int in
        guard let base = bytes.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return -1 }
        return stream.read(base.advanced(by: length), maxLength: bytes.count - length)
      }
      if read < 0 { return .failed(resourceLimit: false) }
      if read == 0 { break }
      length += read
    }
    guard length > 0 else { return .failed(resourceLimit: false) }
    guard length <= maxKeystoreFileBytes else { return .failed(resourceLimit: true) }
    let secret = IOSNativeSecret(capacity: length, length: length)
    secret.withMutableStorage { destination in
      staging.withUnsafeBytes { source in
        destination.copyMemory(
          from: UnsafeRawBufferPointer(start: source.baseAddress, count: length)
        )
      }
    }
    return .ready(secret)
  }

  private static func wipe(_ bytes: UnsafeMutableRawBufferPointer) {
    guard let base = bytes.baseAddress else { return }
    let status = wren_core_wipe_secret_buffer(
      base.assumingMemoryBound(to: UInt8.self),
      bytes.count
    )
    if status != 0 {
      bytes.initializeMemory(as: UInt8.self, repeating: 0)
    }
  }

  private static func decodeHexPrivateKey(_ text: String) -> [UInt8]? {
    guard text.utf8.count == 64 else { return nil }
    var bytes = [UInt8]()
    bytes.reserveCapacity(32)
    var index = text.startIndex
    while index < text.endIndex {
      let next = text.index(index, offsetBy: 2)
      guard let value = UInt8(text[index..<next], radix: 16) else {
        bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) }
        return nil
      }
      bytes.append(value)
      index = next
    }
    return bytes
  }

  private static func isAuthenticationCancellation(_ error: Error?) -> Bool {
    guard let error else { return false }
    let nativeError = error as NSError
    guard nativeError.domain == LAError.errorDomain,
      let code = LAError.Code(rawValue: nativeError.code)
    else { return false }
    return code == .userCancel || code == .systemCancel || code == .appCancel
  }

  private static func sampleBackupPositions(wordCount: Int) -> [Int]? {
    if wordCount == 12 { return Array(1...12) }
    guard wordCount == 24 else { return nil }
    var candidates = Array(1...24)
    var selected = [Int]()
    selected.reserveCapacity(6)
    while selected.count < 6 {
      let unbiasedLimit = 256 - (256 % candidates.count)
      var randomByte: UInt8 = 0
      repeat {
        let status = withUnsafeMutableBytes(of: &randomByte) { bytes in
          SecRandomCopyBytes(kSecRandomDefault, 1, bytes.baseAddress!)
        }
        guard status == errSecSuccess else { return nil }
      } while Int(randomByte) >= unbiasedLimit
      selected.append(candidates.remove(at: Int(randomByte) % candidates.count))
    }
    return selected.sorted()
  }

  private static func compareSeedBackup(
    secret: IOSNativeSecret,
    positions: [Int],
    answers: [String]
  ) -> IOSSeedBackupComparison {
    guard positions.count == answers.count, !positions.isEmpty else {
      secret.close()
      return .invalid
    }
    var answerBytes = answers.map {
      Array($0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().utf8)
    }
    defer {
      for index in answerBytes.indices {
        answerBytes[index].withUnsafeMutableBytes {
          $0.initializeMemory(as: UInt8.self, repeating: 0)
        }
      }
    }
    return secret.consume { phrase in
      let bytes = phrase.bindMemory(to: UInt8.self)
      var requestedIndex = 0
      var wordIndex = 1
      var wordStart = 0
      for index in 0...bytes.count {
        guard index == bytes.count || bytes[index] == 0x20 else { continue }
        guard index > wordStart else { return .invalid }
        if requestedIndex < positions.count, wordIndex == positions[requestedIndex] {
          let submitted = answerBytes[requestedIndex]
          let expectedLength = index - wordStart
          guard submitted.count == expectedLength else {
            return .mismatch(position: wordIndex)
          }
          for byteIndex in 0..<expectedLength where submitted[byteIndex] != bytes[wordStart + byteIndex] {
            return .mismatch(position: wordIndex)
          }
          requestedIndex += 1
        }
        wordIndex += 1
        wordStart = index + 1
      }
      let wordCount = wordIndex - 1
      guard wordCount == 12 || wordCount == 24, requestedIndex == positions.count else {
        return .invalid
      }
      return .matched
    }
  }

  private static func lowerHexAddress(_ address: Data) -> String {
    "0x" + address.map { String(format: "%02x", $0) }.joined()
  }

  private static let seedPathText = "m/44'/60'/0'/0/0"
  private static let seedPath = Data(seedPathText.utf8)
  private static let maxKeystoreFileBytes = 65_536
  private static let maxKeystorePasswordBytes = 1_024
}

private extension NSLock {
  func wrenWithLock<T>(_ operation: () -> T) -> T {
    lock()
    defer { unlock() }
    return operation()
  }
}

/// A compact UIKit surface intentionally kept outside React Native so secret
/// fields and recovery text never cross the JS bridge.
private final class IOSSecretMnemonicTextView: UITextView {
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    switch action {
    case #selector(UIResponderStandardEditActions.copy(_:)),
      #selector(UIResponderStandardEditActions.cut(_:)),
      #selector(UIResponderStandardEditActions.select(_:)),
      #selector(UIResponderStandardEditActions.selectAll(_:)):
      return false
    default:
      // Preserve paste, keyboard entry, dictation, and VoiceOver editing.
      return super.canPerformAction(action, withSender: sender)
    }
  }
}

private final class IOSSecretTextField: UITextField {
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    switch action {
    case #selector(UIResponderStandardEditActions.copy(_:)),
      #selector(UIResponderStandardEditActions.cut(_:)),
      #selector(UIResponderStandardEditActions.select(_:)),
      #selector(UIResponderStandardEditActions.selectAll(_:)):
      return false
    default:
      return super.canPerformAction(action, withSender: sender)
    }
  }
}

private final class IOSSecretFlowViewController: UIViewController {
  private weak var flow: IOSSecretFlowController?
  private let scrollView = UIScrollView()
  private let stack = UIStackView()
  private let errorLabel = UILabel()
  private let screenshotWarning = UILabel()
  private var secretTextView: UITextView?
  private var secretTextField: UITextField?
  private var primaryButton: UIButton?
  private var recoveryTextView: UITextView?
  private var recoveryWordLabels: [UILabel] = []
  private var generatedPrivateKeyLabel: UILabel?
  private var generatedPrivateKeyToggleButton: UIButton?
  private var generatedPrivateKeyVisible = false
  private var backupAcknowledgement: UIButton?
  private var vaultDeletionAcknowledgement: UIButton?
  private var backupVerificationFields: [(position: Int, field: UITextField)] = []
  private var recoveryTimer: Timer?
  private var recoveryWarningTimer: Timer?
  private var recoveryDismissalTimer: Timer?
  private var keyboardObservers: [NSObjectProtocol] = []
  private weak var screenFocusTarget: UIView?

  init(flow: IOSSecretFlowController) {
    self.flow = flow
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = Self.wrenCanvas
    scrollView.backgroundColor = Self.wrenCanvas
    let navigationAppearance = UINavigationBarAppearance()
    navigationAppearance.configureWithOpaqueBackground()
    navigationAppearance.backgroundColor = Self.wrenCanvas
    navigationAppearance.titleTextAttributes = [.foregroundColor: Self.wrenTextPrimary]
    navigationController?.navigationBar.standardAppearance = navigationAppearance
    navigationController?.navigationBar.scrollEdgeAppearance = navigationAppearance
    navigationController?.navigationBar.tintColor = Self.wrenGold
    navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
    scrollView.translatesAutoresizingMaskIntoConstraints = false
    scrollView.alwaysBounceVertical = true
    scrollView.keyboardDismissMode = .interactive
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
    installKeyboardObservers()
  }

  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || navigationController?.isBeingDismissed == true {
      removeKeyboardObservers()
    }
  }

  func showCreateIntro() {
    title = "Create your wallet"
    reset()
    addTitle("Create your wallet")
    addBody("You control the keys. Wren cannot recover them.")
    addWarning("Write down your recovery phrase and store it safely. Anyone with it can access your funds.")
    addPrimary("Create wallet", action: #selector(createSeed))
    announce("Create your wallet")
  }

  func showCreatePrivateKeyIntro() {
    title = "Create private key"
    reset()
    addTitle("Create private key")
    addBody("Create one standalone EVM account on this device.")
    addWarning("You must write down and verify the complete key before Wren stores it.")
    addPrimary("Generate private key", action: #selector(createPrivateKey))
    announce("Create private key")
  }

  func showGeneratedPrivateKey(address: String) {
    title = "Back up your private key"
    reset()
    addTitle("Back up your private key")
    addWarning("Write this key down exactly and store it somewhere private. Anyone who sees it can access this account.")
    addBody("Your key is concealed until you choose Show. Once visible, this screen closes automatically after \(Int(recoveryTimeoutDuration)) seconds.")

    let evidence = UIStackView()
    evidence.axis = .vertical
    evidence.spacing = 8
    evidence.isLayoutMarginsRelativeArrangement = true
    evidence.layoutMargins = UIEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
    evidence.backgroundColor = Self.wrenPanel
    evidence.layer.borderWidth = 1
    evidence.layer.borderColor = Self.wrenBorder.cgColor
    evidence.layer.cornerRadius = 5

    let addressLabel = evidenceHeading("ACCOUNT ADDRESS")
    evidence.addArrangedSubview(addressLabel)
    let addressValue = UILabel()
    addressValue.text = address
    addressValue.font = .monospacedSystemFont(
      ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize,
      weight: .regular
    )
    addressValue.adjustsFontForContentSizeCategory = true
    addressValue.textColor = Self.wrenTextPrimary
    addressValue.numberOfLines = 0
    addressValue.lineBreakMode = .byCharWrapping
    addressValue.accessibilityLabel = "Account address"
    addressValue.accessibilityValue = address
    evidence.addArrangedSubview(addressValue)
    evidence.setCustomSpacing(18, after: addressValue)

    evidence.addArrangedSubview(evidenceHeading("PRIVATE KEY"))
    let keyValue = UILabel()
    keyValue.text = Self.concealedPrivateKey
    keyValue.font = .monospacedSystemFont(
      ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize,
      weight: .regular
    )
    keyValue.adjustsFontForContentSizeCategory = true
    keyValue.textColor = Self.wrenTextPrimary
    keyValue.numberOfLines = 0
    keyValue.lineBreakMode = .byCharWrapping
    keyValue.accessibilityLabel = "Private key"
    keyValue.accessibilityValue = "Hidden"
    generatedPrivateKeyLabel = keyValue
    evidence.addArrangedSubview(keyValue)
    stack.addArrangedSubview(evidence)

    generatedPrivateKeyToggleButton = addSecondary(
      "Show private key",
      action: #selector(toggleGeneratedPrivateKey)
    )
    addPrimary("I've written it down", action: #selector(proceedToGeneratedPrivateKeyVerification))
    primaryButton?.isEnabled = false
    announce("Private key backup")
  }

  func revealGeneratedPrivateKey(_ privateKey: String) {
    generatedPrivateKeyLabel?.text = privateKey
    generatedPrivateKeyLabel?.accessibilityValue = privateKey
    generatedPrivateKeyVisible = true
    setButtonTitle(generatedPrivateKeyToggleButton, "Hide private key")
    primaryButton?.isEnabled = true
    scheduleRecoveryTimer()
    UIAccessibility.post(
      notification: .announcement,
      argument: "Private key shown. Keep this screen private."
    )
  }

  func hideGeneratedPrivateKey() {
    invalidateRecoveryTimer()
    recoveryTextView?.text = ""
    recoveryTextView?.accessibilityValue = nil
    generatedPrivateKeyLabel?.text = Self.concealedPrivateKey
    generatedPrivateKeyLabel?.accessibilityValue = "Hidden"
    generatedPrivateKeyVisible = false
    setButtonTitle(generatedPrivateKeyToggleButton, "Show private key")
  }

  func showGeneratedPrivateKeyVerification() {
    title = "Verify your private key"
    reset()
    addTitle("Verify your private key")
    addBody("The key is now hidden. Enter the complete key from your written copy before Wren creates the account.")
    let input = IOSSecretTextField()
    input.font = .monospacedSystemFont(
      ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize,
      weight: .regular
    )
    input.adjustsFontForContentSizeCategory = true
    configureSecretTraits(input)
    input.isSecureTextEntry = true
    input.placeholder = "Private key"
    input.accessibilityLabel = "Private key"
    input.borderStyle = .none
    input.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    secretTextField = input
    stack.addArrangedSubview(input)
    addPrimary("Verify and create account", action: #selector(verifyGeneratedPrivateKey))
    announce("Verify your private key")
  }

  func showMnemonicImport() {
    title = "Import recovery phrase"
    reset()
    addTitle("Import recovery phrase")
    addWarning("Never share your phrase. Wren cannot recover it if lost.")
    if #available(iOS 17.0, *) {
      let input = IOSSecretMnemonicTextView()
      input.font = .preferredFont(forTextStyle: .body)
      input.adjustsFontForContentSizeCategory = true
      configureSecretTraits(input)
      input.isSecureTextEntry = true
      input.accessibilityLabel = "Recovery phrase"
      input.accessibilityHint = "Paste or type your recovery phrase. Copying and selecting are unavailable for security."
      input.layer.borderWidth = 1
      input.layer.borderColor = Self.wrenBorder.cgColor
      input.layer.cornerRadius = 5
      input.heightAnchor.constraint(greaterThanOrEqualToConstant: 132).isActive = true
      secretTextView = input
      stack.addArrangedSubview(input)
    } else {
      // UITextView did not support secure entry before iOS 17. Keep the
      // deployment-target fallback in the established secure text-field path.
      let input = IOSSecretTextField()
      input.font = .preferredFont(forTextStyle: .body)
      input.adjustsFontForContentSizeCategory = true
      configureSecretTraits(input)
      input.isSecureTextEntry = true
      input.placeholder = "Recovery phrase"
      input.accessibilityLabel = "Recovery phrase"
      input.accessibilityHint = "Paste or type your recovery phrase."
      input.borderStyle = .none
      input.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
      secretTextField = input
      stack.addArrangedSubview(input)
    }
    addPrimary("Import wallet", action: #selector(submitText))
    announce("Import recovery phrase")
  }

  private func configureSecretTraits(_ input: UITextInputTraits) {
    input.autocorrectionType = .no
    input.autocapitalizationType = .none
    input.spellCheckingType = .no
    input.smartDashesType = .no
    input.smartQuotesType = .no
    input.smartInsertDeleteType = .no
    input.textContentType = nil
    input.keyboardType = .asciiCapable
    if let view = input as? UIView {
      view.backgroundColor = Self.wrenInset
      view.tintColor = Self.wrenGold
      view.layer.borderWidth = 1
      view.layer.borderColor = Self.wrenBorder.cgColor
      view.layer.cornerRadius = 5
    }
    if let field = input as? UITextField {
      field.textColor = Self.wrenTextPrimary
      field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
      field.leftViewMode = .always
      field.rightView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
      field.rightViewMode = .always
    }
    if let textView = input as? UITextView {
      textView.textColor = Self.wrenTextPrimary
      textView.textContainerInset = UIEdgeInsets(top: 14, left: 10, bottom: 14, right: 10)
    }
  }

  func showPrivateKeyImport() {
    title = "Import private key"
    reset()
    addTitle("Import private key")
    addWarning("Never share your key. Wren cannot recover it if lost.")
    let input = IOSSecretTextField()
    input.font = .preferredFont(forTextStyle: .body)
    input.adjustsFontForContentSizeCategory = true
    configureSecretTraits(input)
    input.isSecureTextEntry = true
    input.placeholder = "Private key"
    input.accessibilityLabel = "Private key"
    input.borderStyle = .none
    input.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    secretTextField = input
    stack.addArrangedSubview(input)
    addPrimary("Import wallet", action: #selector(submitText))
    announce("Import private key")
  }

  func showKeystoreImport() {
    title = "Import keystore"
    reset()
    addTitle("Import encrypted keystore")
    addBody("Choose a Web3 Secret Storage V3 JSON file. The file and password stay inside this native security flow.")
    addWarning("Only PBKDF2-HMAC-SHA256 with AES-128-CTR is supported. V1 and scrypt keystores are not supported.")
    addPrimary("Choose keystore file", action: #selector(chooseKeystore))
    announce("Import encrypted keystore")
  }

  func showKeystorePassword() {
    title = "Unlock keystore"
    reset()
    addTitle("Unlock keystore")
    addBody("Enter the password for the selected keystore. Wren reads the file only for this attempt and does not save the file or password.")
    let input = IOSSecretTextField()
    input.font = .preferredFont(forTextStyle: .body)
    input.adjustsFontForContentSizeCategory = true
    configureSecretTraits(input)
    input.isSecureTextEntry = true
    input.placeholder = "Keystore password"
    input.accessibilityLabel = "Keystore password"
    input.borderStyle = .none
    input.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    secretTextField = input
    stack.addArrangedSubview(input)
    addPrimary("Import account", action: #selector(submitKeystorePassword))
    announce("Unlock keystore")
  }

  func showRevealConfirmation(isMnemonic: Bool) {
    title = "Reveal recovery"
    reset()
    addTitle(isMnemonic ? "Reveal recovery phrase?" : "Reveal private key?")
    addWarning("Anyone who sees it can access your wallet. Keep it private.")
    addBody("Authentication is required. Recovery text cannot be copied or shared from Wren.")
    addPrimary("Reveal", action: #selector(reveal))
    announce(isMnemonic ? "Reveal recovery phrase" : "Reveal private key")
  }

  func showInterruptedSetup() {
    title = "Finish wallet setup"
    reset()
    addTitle("Finish wallet setup")
    addBody("Your wallet is stored securely. Setup was interrupted. Continue setup.")
    addPrimary("Continue setup", action: #selector(continueInterruptedSetup))
    addSecondary("Cancel", action: #selector(cancel))
    announce("Finish wallet setup")
  }

  func showSeedBackupWarning() {
    title = "Back up your recovery phrase"
    reset()
    addTitle("Back up your recovery phrase")
    addWarning("Your recovery phrase controls your funds. Anyone who sees it can take them. Wren never sees it and cannot recover it.")
    var configuration = UIButton.Configuration.plain()
    configuration.title = "I understand that anyone who sees my phrase can take my funds."
    configuration.image = UIImage(systemName: "square")
    configuration.imagePadding = 10
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0)
    let acknowledgement = UIButton(configuration: configuration, primaryAction: nil)
    acknowledgement.contentHorizontalAlignment = .leading
    acknowledgement.titleLabel?.font = .preferredFont(forTextStyle: .body)
    acknowledgement.titleLabel?.adjustsFontForContentSizeCategory = true
    acknowledgement.titleLabel?.numberOfLines = 0
    acknowledgement.tintColor = Self.wrenGold
    acknowledgement.accessibilityValue = "Unchecked"
    acknowledgement.accessibilityTraits = .button
    acknowledgement.addTarget(self, action: #selector(backupAcknowledgementChanged), for: .touchUpInside)
    backupAcknowledgement = acknowledgement
    stack.addArrangedSubview(acknowledgement)
    addPrimary("Show my phrase", action: #selector(showSeedBackupPhrase))
    primaryButton?.isEnabled = false
    announce("Back up your recovery phrase")
  }

  func showVaultDeletionWarning() {
    title = "Permanently delete vault?"
    reset()
    addTitle("Permanently delete vault?")
    addWarning("This permanently deletes this vault and all accounts in it on this device.")
    addBody("This does not delete blockchain funds or activity.")
    addWarning("Wren cannot recover the deleted secret.")

    var configuration = UIButton.Configuration.plain()
    configuration.title = "I understand this permanently deletes the vault and cannot be undone."
    configuration.image = UIImage(systemName: "square")
    configuration.imagePadding = 10
    configuration.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0)
    let acknowledgement = UIButton(configuration: configuration, primaryAction: nil)
    acknowledgement.contentHorizontalAlignment = .leading
    acknowledgement.titleLabel?.font = .preferredFont(forTextStyle: .body)
    acknowledgement.titleLabel?.adjustsFontForContentSizeCategory = true
    acknowledgement.accessibilityLabel = "I understand this permanently deletes the vault and cannot be undone."
    acknowledgement.accessibilityValue = "Unchecked"
    acknowledgement.accessibilityHint = "Double tap to acknowledge permanent vault deletion."
    acknowledgement.accessibilityTraits = [.button]
    acknowledgement.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    acknowledgement.addTarget(self, action: #selector(vaultDeletionAcknowledgementChanged), for: .touchUpInside)
    vaultDeletionAcknowledgement = acknowledgement
    stack.addArrangedSubview(acknowledgement)

    addSecondary("Keep vault", action: #selector(cancel))
    // The irreversible action remains last in visual, reading, and focus order.
    addDestructive("Delete vault permanently", action: #selector(authorizeVaultDeletion))
    primaryButton?.isEnabled = false
    announce("Delete vault permanently")
  }

  func showSeedBackupPhrase(_ phrase: String) {
    title = "Back up your recovery phrase"
    reset()
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .cancel,
      target: self,
      action: #selector(cancel)
    )
    addTitle("Back up your recovery phrase")
    addWarning("Your recovery phrase controls your funds. Anyone who sees it can take them.")
    stack.addArrangedSubview(mnemonicGrid(phrase))
    addBody("Write these words down in order and store them somewhere private and secure. Do not copy or share them.")
    addBody(recoveryTimeoutCopy())
    addPrimary("I've written it down", action: #selector(proceedToSeedBackupVerification))
    scheduleRecoveryTimer()
    announce("Recovery phrase shown")
  }

  func hideSeedBackupPhrase() {
    invalidateRecoveryTimer()
    recoveryTextView?.text = ""
    recoveryTextView?.accessibilityValue = nil
    recoveryWordLabels.forEach {
      $0.text = ""
      $0.accessibilityLabel = nil
      $0.accessibilityValue = nil
    }
    recoveryWordLabels.removeAll(keepingCapacity: false)
  }

  func showSeedBackupVerification(positions: [Int]) {
    title = "Verify backup"
    reset()
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      barButtonSystemItem: .cancel,
      target: self,
      action: #selector(cancel)
    )
    addTitle("Verify backup")
    addBody("The phrase is now hidden. Enter the requested words from your written copy.")
    backupVerificationFields = positions.map { position in
      let label = UILabel()
      label.text = "Word \(position)"
      label.font = .preferredFont(forTextStyle: .headline)
      label.adjustsFontForContentSizeCategory = true
      label.textColor = Self.wrenTextPrimary
      label.accessibilityTraits = .header
      stack.addArrangedSubview(label)
      let field = IOSSecretTextField()
      field.font = .preferredFont(forTextStyle: .body)
      field.adjustsFontForContentSizeCategory = true
      configureSecretTraits(field)
      field.isSecureTextEntry = true
      field.accessibilityLabel = "Word \(position)"
      field.borderStyle = .none
      field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      field.addTarget(self, action: #selector(backupVerificationTextChanged), for: .editingChanged)
      stack.addArrangedSubview(field)
      return (position, field)
    }
    addPrimary("Verify backup", action: #selector(submitSeedBackupVerification))
    primaryButton?.isEnabled = false
    announce("Verify backup")
  }

  func showBackupMismatch(at position: Int) {
    showInputError("Word \(position) does not match. Try again.")
    guard let field = backupVerificationFields.first(where: { $0.position == position })?.field else { return }
    field.accessibilityHint = "Incorrect word. Try again."
    field.becomeFirstResponder()
    UIAccessibility.post(notification: .layoutChanged, argument: field)
  }

  func showBackupVerificationFailure() {
    title = "Backup could not be verified"
    reset()
    navigationItem.leftBarButtonItem = nil
    addTitle("Backup could not be verified")
    addBody("Your wallet is unchanged.")
    addPrimary("Dismiss", action: #selector(dismissSeedBackupVerificationFailure))
    announce("Backup could not be verified")
  }

  func showRecovery(_ recovery: String, isMnemonic: Bool) {
    title = isMnemonic ? "Recovery phrase" : "Private key"
    reset()
    navigationItem.leftBarButtonItem = nil
    addTitle(isMnemonic ? "Recovery phrase" : "Private key")
    addWarning("Keep this private. Anyone who sees it can access your wallet.")
    if isMnemonic {
      stack.addArrangedSubview(mnemonicGrid(recovery))
    } else {
      let recoveryView = UITextView()
      recoveryView.text = recovery
      recoveryView.font = .monospacedSystemFont(
        ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize,
        weight: .regular
      )
      recoveryView.adjustsFontForContentSizeCategory = true
      recoveryView.isEditable = false
      recoveryView.isSelectable = false
      recoveryView.isScrollEnabled = true
      recoveryView.accessibilityLabel = "Private key shown"
      // When VoiceOver is enabled, the platform accessibility service must receive the private
      // key the user explicitly asked to reveal. Clear it with the view on every terminal path.
      recoveryView.accessibilityValue = recovery
      recoveryView.layer.borderWidth = 1
      recoveryView.backgroundColor = Self.wrenPanel
      recoveryView.textColor = Self.wrenTextPrimary
      recoveryView.layer.borderColor = Self.wrenBorder.cgColor
      recoveryView.layer.cornerRadius = 5
      recoveryView.heightAnchor.constraint(greaterThanOrEqualToConstant: 132).isActive = true
      recoveryTextView = recoveryView
      stack.addArrangedSubview(recoveryView)
    }
    addBody(recoveryTimeoutCopy())
    addPrimary("Done", action: #selector(done))
    scheduleRecoveryTimer()
    announce("Sensitive recovery information is visible")
  }

  private func mnemonicGrid(_ phrase: String) -> UIStackView {
    recoveryWordLabels.forEach {
      $0.text = ""
      $0.accessibilityLabel = nil
      $0.accessibilityValue = nil
    }
    recoveryWordLabels.removeAll(keepingCapacity: false)
    let words = phrase.split(whereSeparator: { $0.isWhitespace })
    let grid = UIStackView()
    grid.axis = .vertical
    grid.spacing = 8
    for rowStart in stride(from: 0, to: words.count, by: 2) {
      let row = UIStackView()
      row.axis = .horizontal
      row.spacing = 8
      row.distribution = .fillEqually
      for position in rowStart..<min(rowStart + 2, words.count) {
        let cell = UIStackView()
        cell.axis = .vertical
        cell.isLayoutMarginsRelativeArrangement = true
        cell.layoutMargins = UIEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)
        cell.backgroundColor = Self.wrenPanel
        cell.layer.borderWidth = 1
        cell.layer.borderColor = Self.wrenBorder.cgColor
        cell.layer.cornerRadius = 5
        let word = String(words[position])
        let label = UILabel()
        let indexText = "\(position + 1).  "
        let display = NSMutableAttributedString(
          string: indexText,
          attributes: [
            .font: UIFont.preferredFont(forTextStyle: .caption1),
            .foregroundColor: Self.wrenTextMuted,
          ]
        )
        display.append(NSAttributedString(
          string: word,
          attributes: [
            .font: UIFont.monospacedSystemFont(
              ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize,
              weight: .medium
            ),
            .foregroundColor: Self.wrenTextPrimary,
          ]
        ))
        label.attributedText = display
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0
        label.lineBreakMode = .byWordWrapping
        label.accessibilityLabel = "Word \(position + 1)"
        label.accessibilityValue = word
        recoveryWordLabels.append(label)
        cell.addArrangedSubview(label)
        row.addArrangedSubview(cell)
      }
      if row.arrangedSubviews.count == 1 {
        row.addArrangedSubview(UIView())
      }
      grid.addArrangedSubview(row)
    }
    return grid
  }

  func showInputError(_ message: String) {
    prepareStatusLabel(errorLabel)
    errorLabel.text = message
    errorLabel.isHidden = false
    UIAccessibility.post(notification: .announcement, argument: message)
  }

  func showScreenshotWarning() {
    prepareStatusLabel(screenshotWarning)
    screenshotWarning.text = "A screenshot was detected. Treat any captured recovery information as exposed."
    screenshotWarning.isHidden = false
    UIAccessibility.post(notification: .announcement, argument: screenshotWarning.text)
  }

  func setWorking(_ working: Bool) {
    primaryButton?.isEnabled = !working
    if var configuration = primaryButton?.configuration {
      configuration.showsActivityIndicator = working
      primaryButton?.configuration = configuration
    }
    navigationItem.leftBarButtonItem?.isEnabled = !working
  }

  func clearSecretInput() {
    secretTextView?.text = ""
    secretTextField?.text = ""
  }

  var hasVisibleSecret: Bool {
    !(recoveryTextView?.text ?? "").isEmpty ||
      recoveryWordLabels.contains { !($0.text ?? "").isEmpty } ||
      (generatedPrivateKeyVisible && !(generatedPrivateKeyLabel?.text ?? "").isEmpty) ||
      !(secretTextView?.text ?? "").isEmpty ||
      !(secretTextField?.text ?? "").isEmpty ||
      backupVerificationFields.contains { !($0.field.text ?? "").isEmpty }
  }

  func clearSensitiveUI() {
    clearSecretInput()
    recoveryTextView?.text = ""
    recoveryTextView?.accessibilityValue = nil
    recoveryWordLabels.forEach {
      $0.text = ""
      $0.accessibilityLabel = nil
      $0.accessibilityValue = nil
    }
    generatedPrivateKeyLabel?.text = ""
    generatedPrivateKeyLabel?.accessibilityValue = nil
    backupVerificationFields.forEach { $0.field.text = "" }
  }

  func invalidateRecoveryTimer() {
    recoveryTimer?.invalidate()
    recoveryTimer = nil
    recoveryWarningTimer?.invalidate()
    recoveryWarningTimer = nil
    recoveryDismissalTimer?.invalidate()
    recoveryDismissalTimer = nil
  }

  private func reset() {
    invalidateRecoveryTimer()
    clearSensitiveUI()
    stack.layer.removeAllAnimations()
    stack.alpha = 1
    stack.arrangedSubviews.forEach {
      stack.removeArrangedSubview($0)
      $0.removeFromSuperview()
    }
    secretTextView = nil
    secretTextField = nil
    primaryButton = nil
    recoveryTextView = nil
    recoveryWordLabels = []
    generatedPrivateKeyLabel = nil
    generatedPrivateKeyToggleButton = nil
    generatedPrivateKeyVisible = false
    backupAcknowledgement = nil
    vaultDeletionAcknowledgement = nil
    backupVerificationFields = []
    screenFocusTarget = nil
    errorLabel.text = nil
    screenshotWarning.text = nil
    let eyebrow = UILabel()
    eyebrow.text = "WREN  ·  WALLET SECURITY"
    eyebrow.font = .preferredFont(forTextStyle: .caption1)
    eyebrow.adjustsFontForContentSizeCategory = true
    eyebrow.textColor = Self.wrenGold
    eyebrow.numberOfLines = 0
    eyebrow.isAccessibilityElement = false
    stack.addArrangedSubview(eyebrow)
    stack.setCustomSpacing(24, after: eyebrow)
  }

  private func addTitle(_ value: String) {
    let label = UILabel()
    label.text = value
    label.font = .preferredFont(forTextStyle: .title2)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = Self.wrenTextPrimary
    label.numberOfLines = 0
    label.accessibilityTraits = .header
    stack.addArrangedSubview(label)
    if screenFocusTarget == nil {
      screenFocusTarget = label
    }
  }

  private func addBody(_ value: String) {
    let label = UILabel()
    label.text = value
    label.font = .preferredFont(forTextStyle: .body)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = Self.wrenTextSecondary
    label.numberOfLines = 0
    stack.addArrangedSubview(label)
  }

  private func addWarning(_ value: String) {
    let label = UILabel()
    label.text = value
    label.font = .preferredFont(forTextStyle: .body)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = Self.wrenTextPrimary // Meaning is in the words, never color alone.
    label.numberOfLines = 0
    label.accessibilityTraits = .staticText
    stack.addArrangedSubview(label)
  }

  private func addPrimary(_ title: String, action: Selector) {
    var configuration = UIButton.Configuration.filled()
    configuration.title = title
    configuration.cornerStyle = .fixed
    configuration.baseBackgroundColor = Self.wrenGold
    configuration.baseForegroundColor = Self.wrenCanvas
    let button = UIButton(configuration: configuration, primaryAction: nil)
    button.addTarget(self, action: action, for: .touchUpInside)
    button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.layer.cornerRadius = 5
    button.clipsToBounds = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    primaryButton = button
    stack.addArrangedSubview(button)
  }

  @discardableResult
  private func addSecondary(_ title: String, action: Selector) -> UIButton {
    var configuration = UIButton.Configuration.filled()
    configuration.title = title
    configuration.cornerStyle = .fixed
    configuration.baseBackgroundColor = Self.wrenPanel
    configuration.baseForegroundColor = Self.wrenTextPrimary
    let button = UIButton(configuration: configuration, primaryAction: nil)
    button.addTarget(self, action: action, for: .touchUpInside)
    button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.layer.borderWidth = 1
    button.layer.borderColor = Self.wrenBorder.cgColor
    button.layer.cornerRadius = 5
    button.clipsToBounds = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    stack.addArrangedSubview(button)
    return button
  }

  private func evidenceHeading(_ value: String) -> UILabel {
    let label = UILabel()
    label.text = value
    label.font = .preferredFont(forTextStyle: .caption1)
    label.adjustsFontForContentSizeCategory = true
    label.textColor = Self.wrenGold
    label.numberOfLines = 0
    return label
  }

  private func setButtonTitle(_ button: UIButton?, _ title: String) {
    guard let button, var configuration = button.configuration else { return }
    configuration.title = title
    button.configuration = configuration
  }

  private func addDestructive(_ title: String, action: Selector) {
    var configuration = UIButton.Configuration.filled()
    configuration.title = title
    configuration.baseBackgroundColor = .systemRed
    configuration.baseForegroundColor = .white
    configuration.cornerStyle = .medium
    let button = UIButton(configuration: configuration, primaryAction: nil)
    button.addTarget(self, action: action, for: .touchUpInside)
    button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    button.titleLabel?.adjustsFontForContentSizeCategory = true
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    primaryButton = button
    stack.addArrangedSubview(button)
  }

  private func prepareStatusLabel(_ label: UILabel) {
    if label.superview == nil {
      label.font = .preferredFont(forTextStyle: .body)
      label.adjustsFontForContentSizeCategory = true
      label.textColor = Self.wrenTextPrimary
      label.numberOfLines = 0
      stack.addArrangedSubview(label)
    }
  }

  private func announce(_ value: String) {
    if UIAccessibility.isReduceMotionEnabled {
      stack.alpha = 1
    } else {
      stack.alpha = 0
      UIView.animate(
        withDuration: Self.wrenStateMotionDuration,
        delay: 0,
        options: [.beginFromCurrentState, .allowUserInteraction]
      ) {
        self.stack.alpha = 1
      }
    }
    guard let target = screenFocusTarget ?? stack.arrangedSubviews.first else {
      UIAccessibility.post(notification: .screenChanged, argument: value)
      return
    }
    UIAccessibility.post(notification: .screenChanged, argument: target)
  }

  private func installKeyboardObservers() {
    let center = NotificationCenter.default
    keyboardObservers = [
      center.addObserver(
        forName: UIResponder.keyboardWillChangeFrameNotification,
        object: nil,
        queue: .main
      ) { [weak self] notification in
        self?.updateKeyboardInsets(notification)
      },
      center.addObserver(
        forName: UIResponder.keyboardWillHideNotification,
        object: nil,
        queue: .main
      ) { [weak self] notification in
        self?.updateKeyboardInsets(notification)
      },
    ]
  }

  private func updateKeyboardInsets(_ notification: Notification) {
    guard let userInfo = notification.userInfo,
      let frameValue = userInfo[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue
    else { return }
    let keyboardFrame = view.convert(frameValue.cgRectValue, from: nil)
    let overlap = scrollView.frame.intersection(keyboardFrame).height
    let duration = (userInfo[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
    let curve = (userInfo[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue
      ?? UInt(UIView.AnimationCurve.easeInOut.rawValue)
    var options: UIView.AnimationOptions = [.beginFromCurrentState]
    options.formUnion(UIView.AnimationOptions(rawValue: curve << 16))
    let applyInsets = { [weak self] in
      self?.scrollView.contentInset.bottom = overlap
      self?.scrollView.verticalScrollIndicatorInsets.bottom = overlap
    }
    if UIAccessibility.isReduceMotionEnabled {
      applyInsets()
    } else {
      UIView.animate(withDuration: duration, delay: 0, options: options, animations: applyInsets)
    }
  }

  private func removeKeyboardObservers() {
    let center = NotificationCenter.default
    keyboardObservers.forEach(center.removeObserver)
    keyboardObservers.removeAll(keepingCapacity: false)
  }

  deinit {
    invalidateRecoveryTimer()
    removeKeyboardObservers()
  }

  private func scheduleRecoveryTimer() {
    invalidateRecoveryTimer()
    let duration = recoveryTimeoutDuration
    let warning = Timer(timeInterval: duration - Self.recoveryWarningLead, repeats: false) { [weak self] _ in
      guard let self else { return }
      self.recoveryWarningTimer = nil
      guard self.hasVisibleRecovery else { return }
      UIAccessibility.post(
        notification: .announcement,
        argument: "This screen will close in 30 seconds."
      )
    }
    let timer = Timer(timeInterval: duration, repeats: false) { [weak self] _ in
      guard let self else { return }
      self.recoveryTimer = nil
      guard self.hasVisibleRecovery else { return }
      UIAccessibility.post(
        notification: .announcement,
        argument: "For your security, this screen is closing."
      )
      let dismissal = Timer(timeInterval: Self.accessibilityAnnouncementDelay, repeats: false) { [weak self] _ in
        guard let self else { return }
        self.recoveryDismissalTimer = nil
        guard self.hasVisibleRecovery else { return }
        self.flow?.recoveryDisplayTimedOut()
      }
      self.recoveryDismissalTimer = dismissal
      RunLoop.main.add(dismissal, forMode: .common)
    }
    recoveryWarningTimer = warning
    recoveryTimer = timer
    RunLoop.main.add(warning, forMode: .common)
    RunLoop.main.add(timer, forMode: .common)
  }

  private var recoveryTimeoutDuration: TimeInterval {
    UIAccessibility.isVoiceOverRunning
      ? Self.accessibleRecoveryDisplayDuration
      : Self.defaultRecoveryDisplayDuration
  }

  private func recoveryTimeoutCopy() -> String {
    "This screen closes automatically after \(Int(recoveryTimeoutDuration)) seconds."
  }

  @objc private func cancel() { flow?.cancelByUser() }
  @objc private func createSeed() { flow?.submitCreateSeed() }
  @objc private func createPrivateKey() { flow?.submitCreatePrivateKey() }
  @objc private func chooseKeystore() { flow?.chooseKeystoreDocument() }
  @objc private func toggleGeneratedPrivateKey() {
    if generatedPrivateKeyVisible {
      hideGeneratedPrivateKey()
      UIAccessibility.post(notification: .announcement, argument: "Private key hidden")
    } else {
      flow?.revealGeneratedPrivateKey()
    }
  }
  @objc private func submitText() {
    flow?.submitInput(secretTextView?.text ?? secretTextField?.text ?? "")
  }
  @objc private func submitKeystorePassword() {
    var password = Array((secretTextField?.text ?? "").utf8)
    secretTextField?.text = ""
    flow?.submitKeystorePassword(&password)
    password.withUnsafeMutableBytes {
      $0.initializeMemory(as: UInt8.self, repeating: 0)
    }
    password.removeAll(keepingCapacity: false)
  }
  @objc private func reveal() { flow?.confirmReveal() }
  @objc private func continueInterruptedSetup() { flow?.continueInterruptedSetup() }
  @objc private func backupAcknowledgementChanged() {
    guard let acknowledgement = backupAcknowledgement else { return }
    acknowledgement.isSelected.toggle()
    var configuration = acknowledgement.configuration ?? UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: acknowledgement.isSelected ? "checkmark.square.fill" : "square")
    acknowledgement.configuration = configuration
    acknowledgement.accessibilityValue = acknowledgement.isSelected ? "Checked" : "Unchecked"
    acknowledgement.accessibilityTraits = acknowledgement.isSelected ? [.button, .selected] : [.button]
    primaryButton?.isEnabled = acknowledgement.isSelected
  }
  @objc private func vaultDeletionAcknowledgementChanged() {
    guard let acknowledgement = vaultDeletionAcknowledgement else { return }
    acknowledgement.isSelected.toggle()
    var configuration = acknowledgement.configuration ?? UIButton.Configuration.plain()
    configuration.image = UIImage(systemName: acknowledgement.isSelected ? "checkmark.square.fill" : "square")
    acknowledgement.configuration = configuration
    acknowledgement.accessibilityValue = acknowledgement.isSelected ? "Checked" : "Unchecked"
    acknowledgement.accessibilityTraits = acknowledgement.isSelected ? [.button, .selected] : [.button]
    primaryButton?.isEnabled = acknowledgement.isSelected
  }
  @objc private func showSeedBackupPhrase() { flow?.beginSeedBackupReveal() }
  @objc private func proceedToGeneratedPrivateKeyVerification() {
    flow?.proceedToGeneratedPrivateKeyVerification()
  }
  @objc private func verifyGeneratedPrivateKey() {
    flow?.submitGeneratedPrivateKeyVerification(secretTextField?.text ?? "")
  }
  @objc private func proceedToSeedBackupVerification() { flow?.proceedToSeedBackupVerification() }
  @objc private func backupVerificationTextChanged() {
    primaryButton?.isEnabled = backupVerificationFields.allSatisfy {
      !($0.field.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
  }
  @objc private func submitSeedBackupVerification() {
    flow?.submitSeedBackupVerification(answers: backupVerificationFields.map { $0.field.text ?? "" })
  }
  @objc private func dismissSeedBackupVerificationFailure() {
    flow?.dismissSeedBackupVerificationFailure()
  }
  @objc private func authorizeVaultDeletion() { flow?.authorizeVaultDeletion() }
  @objc private func done() { flow?.completeReveal() }

  private static let defaultRecoveryDisplayDuration: TimeInterval = 60
  private static let accessibleRecoveryDisplayDuration: TimeInterval = 120
  private static let recoveryWarningLead: TimeInterval = 30
  private static let accessibilityAnnouncementDelay: TimeInterval = 1
  private static let wrenStateMotionDuration: TimeInterval = 0.12
  private static let concealedPrivateKey = "•••• •••• •••• ••••"
  private static let wrenCanvas = UIColor(red: 9 / 255, green: 12 / 255, blue: 10 / 255, alpha: 1)
  private static let wrenInset = UIColor(red: 14 / 255, green: 18 / 255, blue: 16 / 255, alpha: 1)
  private static let wrenPanel = UIColor(red: 23 / 255, green: 29 / 255, blue: 25 / 255, alpha: 1)
  private static let wrenBorder = UIColor(red: 52 / 255, green: 59 / 255, blue: 53 / 255, alpha: 1)
  private static let wrenTextPrimary = UIColor(red: 242 / 255, green: 244 / 255, blue: 239 / 255, alpha: 1)
  private static let wrenTextSecondary = UIColor(red: 208 / 255, green: 214 / 255, blue: 206 / 255, alpha: 1)
  private static let wrenTextMuted = UIColor(red: 137 / 255, green: 149 / 255, blue: 139 / 255, alpha: 1)
  private static let wrenGold = UIColor(red: 166 / 255, green: 138 / 255, blue: 97 / 255, alpha: 1)

  private var hasVisibleRecovery: Bool {
    if generatedPrivateKeyVisible {
      return !(generatedPrivateKeyLabel?.text ?? "").isEmpty
    }
    return !(recoveryTextView?.text ?? "").isEmpty ||
      recoveryWordLabels.contains { !($0.text ?? "").isEmpty }
  }
}
