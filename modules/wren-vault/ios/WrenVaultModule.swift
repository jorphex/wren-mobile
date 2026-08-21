import ExpoModulesCore
import Foundation

private enum WrenVaultModuleError: Error {
  case unavailable
  case reconciliationFailed
  case invalidReconciliationInput
}

/// Monotonic publication authority for native reconciliation caches. Every
/// attempt owns one epoch; lifecycle and explicit-lock boundaries revoke all
/// earlier epochs before native storage is touched.
struct IOSReconciliationEpochState {
  private(set) var epoch: UInt64 = 0
  private(set) var isLifecycleActive = true
  private(set) var isExplicitLockInProgress = false

  mutating func beginAttempt() -> UInt64? {
    guard isLifecycleActive, !isExplicitLockInProgress else { return nil }
    advanceEpoch()
    return epoch
  }

  mutating func invalidate() {
    advanceEpoch()
  }

  mutating func enterBackground() {
    isLifecycleActive = false
    invalidate()
  }

  mutating func enterForeground() {
    isLifecycleActive = true
  }

  mutating func beginExplicitLock() {
    isExplicitLockInProgress = true
    invalidate()
  }

  mutating func finishExplicitLock() {
    isExplicitLockInProgress = false
  }

  func mayPublish(epoch candidate: UInt64) -> Bool {
    isLifecycleActive && !isExplicitLockInProgress && candidate == epoch
  }

  private mutating func advanceEpoch() {
    precondition(epoch < .max, "reconciliation epoch exhausted")
    epoch += 1
  }
}

struct IOSAdmittedVaultRecord: Hashable, Sendable {
  let vaultId: String
  let accountType: String
  let address: String
  let derivationPath: String?

  init?(record: [String: Any]) {
    guard Set(record.keys) == Set(["vaultId", "accountType", "address", "derivationPath"]),
      let vaultId = record["vaultId"] as? String,
      IOSVaultCryptography.isValidVaultId(vaultId),
      let accountType = record["accountType"] as? String,
      accountType == "seed" || accountType == "private-key",
      let address = record["address"] as? String,
      Self.isCanonicalAddress(address)
    else { return nil }

    let derivationPath: String?
    if accountType == "seed" {
      guard let path = record["derivationPath"] as? String,
        Self.isCanonicalDerivationPath(path)
      else { return nil }
      derivationPath = path
    } else {
      guard record["derivationPath"] is NSNull else { return nil }
      derivationPath = nil
    }
    self.vaultId = vaultId
    self.accountType = accountType
    self.address = address
    self.derivationPath = derivationPath
  }

  private static func isCanonicalAddress(_ value: String) -> Bool {
    guard value.utf8.count == 42, value.hasPrefix("0x") else { return false }
    return value.dropFirst(2).utf8.allSatisfy { byte in
      (48...57).contains(byte) || (97...102).contains(byte)
    }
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
}

struct IOSSelectedChainAuthority: Equatable, Sendable {
  let chainId: String
  let configFingerprint: String

  init?(_ candidate: Any?) {
    guard let value = candidate as? [String: Any],
      Set(value.keys) == Set(["chainId", "configFingerprint"]),
      let chainId = value["chainId"] as? String,
      (8...85).contains(chainId.utf8.count),
      chainId.range(of: "^eip155:[1-9][0-9]*$", options: .regularExpression) != nil,
      let fingerprint = value["configFingerprint"] as? String,
      fingerprint.utf8.count == 66,
      fingerprint.range(of: "^0x[0-9a-f]{64}$", options: .regularExpression) != nil
    else { return nil }
    self.chainId = chainId
    configFingerprint = fingerprint
  }
}

/// Complete public inventory for one SQLite-managed native vault. It binds
/// the vault kind and every admitted child tuple before any native authority
/// cache is published.
struct IOSManagedVaultInventory: Hashable, Sendable {
  let vaultId: String
  let accountType: String
  let deleting: Bool
  let admittedSigners: Set<IOSAdmittedVaultRecord>

  init?(record: [String: Any]) {
    guard Set(record.keys) == Set(["vaultId", "accountType", "deleting", "admittedSigners"]),
      let vaultId = record["vaultId"] as? String,
      IOSVaultCryptography.isValidVaultId(vaultId),
      let accountType = record["accountType"] as? String,
      accountType == "seed" || accountType == "private-key",
      let deleting = record["deleting"] as? Bool,
      let candidates = record["admittedSigners"] as? [[String: Any]]
    else { return nil }

    var admittedSigners = Set<IOSAdmittedVaultRecord>()
    for candidate in candidates {
      guard let signer = IOSAdmittedVaultRecord(record: candidate),
        signer.vaultId == vaultId,
        signer.accountType == accountType,
        admittedSigners.insert(signer).inserted,
        accountType != "seed" || Self.isSupportedSeedChildPath(signer.derivationPath)
      else { return nil }
    }
    guard accountType != "private-key" || admittedSigners.count == 1 else { return nil }
    self.vaultId = vaultId
    self.accountType = accountType
    self.deleting = deleting
    self.admittedSigners = admittedSigners
  }

  private static func isSupportedSeedChildPath(_ path: String?) -> Bool {
    guard let path,
      path.hasPrefix("m/44'/60'/0'/0/"),
      let index = Int(path.dropFirst("m/44'/60'/0'/0/".count)),
      String(index) == String(path.dropFirst("m/44'/60'/0'/0/".count))
    else { return false }
    return (0...99).contains(index)
  }
}

struct IOSAdmittedVaultSnapshot {
  let records: [IOSAdmittedVaultRecord]
  let signers: Set<IOSAdmittedVaultRecord>
  let selectedSigner: IOSAdmittedVaultRecord?
  /// Vault kinds for active managed vaults; deleting vaults have no authority.
  let vaultTypes: [String: String]
  let preservedVaultIds: Set<String>
  let deletingVaultIds: Set<String>
  let selectedChainAuthority: IOSSelectedChainAuthority

  static func parse(_ candidate: [String: Any]) -> IOSAdmittedVaultSnapshot? {
    guard Set(candidate.keys) == Set([
      "managedVaults",
      "operationalSigners",
      "selectedSigner",
      "preservedVaultIds",
      "deletingVaultIds",
      "selectedChainAuthority",
    ]),
      let managedCandidates = candidate["managedVaults"] as? [[String: Any]],
      let candidates = candidate["operationalSigners"] as? [[String: Any]],
      let preservedVaultIds = canonicalVaultIds(candidate["preservedVaultIds"]),
      let deletingVaultIds = canonicalVaultIds(candidate["deletingVaultIds"]),
      let selectedChainAuthority = IOSSelectedChainAuthority(candidate["selectedChainAuthority"]),
      deletingVaultIds.isSubset(of: preservedVaultIds)
    else { return nil }

    var managedVaults = [String: IOSManagedVaultInventory]()
    var managedVaultIds = [String]()
    for candidate in managedCandidates {
      guard let managed = IOSManagedVaultInventory(record: candidate),
        managedVaults[managed.vaultId] == nil
      else { return nil }
      managedVaults[managed.vaultId] = managed
      managedVaultIds.append(managed.vaultId)
    }
    guard managedVaultIds == managedVaultIds.sorted(),
      Set(managedVaultIds) == preservedVaultIds,
      Set(managedVaults.values.filter(\.deleting).map(\.vaultId)) == deletingVaultIds
    else { return nil }

    var signers = Set<IOSAdmittedVaultRecord>()
    var addresses = Set<String>()
    var paths = Set<String>()
    for candidate in candidates {
      guard let record = IOSAdmittedVaultRecord(record: candidate) else { return nil }
      guard signers.insert(record).inserted,
        addresses.insert("\(record.vaultId):\(record.address)").inserted
      else { return nil }
      if let path = record.derivationPath {
        guard paths.insert("\(record.vaultId):\(path)").inserted else { return nil }
      }
    }
    let expectedSigners = Set(
      managedVaults.values.filter { !$0.deleting }.flatMap(\.admittedSigners)
    )
    guard signers == expectedSigners,
      signers.allSatisfy { managedVaults[$0.vaultId]?.deleting == false }
    else { return nil }
    let selectedSigner: IOSAdmittedVaultRecord?
    if candidate["selectedSigner"] is NSNull {
      selectedSigner = nil
    } else {
      guard let selectedRecord = candidate["selectedSigner"] as? [String: Any],
        let parsedSelectedSigner = IOSAdmittedVaultRecord(record: selectedRecord),
        signers.contains(parsedSelectedSigner)
      else { return nil }
      selectedSigner = parsedSelectedSigner
    }
    let records = signers.sorted { left, right in
      if left.vaultId != right.vaultId { return left.vaultId < right.vaultId }
      let leftPath = left.derivationPath ?? ""
      let rightPath = right.derivationPath ?? ""
      if leftPath != rightPath { return leftPath < rightPath }
      return left.address < right.address
    }
    return IOSAdmittedVaultSnapshot(
      records: records,
      signers: signers,
      selectedSigner: selectedSigner,
      vaultTypes: Dictionary(
        uniqueKeysWithValues: managedVaults.values
          .filter { !$0.deleting }
          .map { ($0.vaultId, $0.accountType) }
      ),
      preservedVaultIds: preservedVaultIds,
      deletingVaultIds: deletingVaultIds,
      selectedChainAuthority: selectedChainAuthority
    )
  }

  /// IDs cross the bridge in the sole canonical form: valid, unique, and
  /// lexical-order sorted. Rejecting alternative spellings avoids a native
  /// authority view that differs from the public reconciliation snapshot.
  private static func canonicalVaultIds(_ value: Any?) -> Set<String>? {
    guard let ids = value as? [String],
      ids.allSatisfy(IOSVaultCryptography.isValidVaultId),
      ids == ids.sorted(),
      Set(ids).count == ids.count
    else { return nil }
    return Set(ids)
  }

  func containsSigner(
    vaultId: String,
    accountType: String,
    address: String,
    derivationPath: String?
  ) -> Bool {
    signers.contains(
      IOSAdmittedVaultRecord(
        vaultId: vaultId,
        accountType: accountType,
        address: address,
        derivationPath: derivationPath
      )
    )
  }
}

private extension IOSAdmittedVaultRecord {
  init(vaultId: String, accountType: String, address: String, derivationPath: String?) {
    self.vaultId = vaultId
    self.accountType = accountType
    self.address = address
    self.derivationPath = derivationPath
  }
}

private struct IOSNativeTransferAdmissionToken: Sendable {
  let epoch: UInt64
  let signer: IOSAdmittedVaultRecord
  let pendingBackup: Bool
  let selectedChainAuthority: IOSSelectedChainAuthority
}

private struct IOSSigningAdmissionToken: Sendable {
  let epoch: UInt64
  let signer: IOSAdmittedVaultRecord
}

private struct IOSContractCallAdmissionToken: Sendable {
  let epoch: UInt64
  let signer: IOSAdmittedVaultRecord
  let pendingBackup: Bool
  let selectedChainAuthority: IOSSelectedChainAuthority
}

private struct IOSErc20TransferAdmissionToken: Sendable {
  let epoch: UInt64
  let signer: IOSAdmittedVaultRecord
  let pendingBackup: Bool
  let selectedChainAuthority: IOSSelectedChainAuthority
}

private struct IOSSeedChildDerivationAdmissionToken: Sendable {
  let epoch: UInt64
  let vaultId: String
}

public class WrenVaultModule: Module {
  /// Native flows remain unreachable until device qualification flips this
  /// gate and the public status capability in the same reviewed change.
  private static let secretFlowsEnabled = false
  /// Separate dormant capability. Keep literal false until the TypeScript
  /// boundary, lifecycle qualification, and native review are enabled together.
  private static let seedAccountDerivationEnabled = false
  private static let personalSigningEnabled = false
  private static let eip712V4SigningEnabled = false
  private static let eip7702RevocationSigningEnabled = false
  private static let nativeTransferSigningFlowsEnabled = false
  // Pre-enable blocker: configured-RPC observations remain advisory and are not
  // repeated by native code. Native independently derives the exact preflight
  // fingerprint, and reconciliation binds the selected chain/config authority.
  // Device qualification must also prove LocalAuthentication/passcode fallback does
  // not require a resign; if it always does, design a source-identifiable,
  // authentication-owned handshake before enablement. Do not exempt generic
  // lifecycle notifications. Keep this false until an end-to-end review.
  private static let contractCallSigningFlowsEnabled = false
  // Independent literal-false distribution gate. It remains separate from
  // generic contract-call signing and rejects before parsing, cache access,
  // Rust, UIKit, or LocalAuthentication. iOS has no qualification capability
  // yet, so the source-parity expression remains false here.
  private static let distributionEarnWorkflowSigningFlowsEnabled = false
  private static let qualificationEarnWorkflowSigningFlowsEnabled = false
  private static let earnWorkflowSigningFlowsEnabled =
    distributionEarnWorkflowSigningFlowsEnabled || qualificationEarnWorkflowSigningFlowsEnabled
  // Independent literal-false distribution gate. This must precede parsing,
  // native review, authentication, and any single-call finalizer.
  private static let walletCallSigningFlowsEnabled = false
  private static let deleteAuthorizationTTL: TimeInterval = 60
  private var coordinator: IOSVaultCoordinator?
  private var backupMarkers: IOSVaultBackupMarkerStore?
  private var secretFlow: IOSSecretFlowController?
  private var signingFlow: IOSPersonalSignFlowController?
  private var eip712SigningFlow: IOSEIP712V4FlowController?
  private var nativeTransferSigningFlow: IOSNativeTransferFlowController?
  private var erc20TransferSigningFlow: IOSErc20TransferFlowController?
  private var contractCallSigningFlow: IOSContractCallFlowController?
  private var eip7702RevocationSigningFlow: IOSEip7702RevocationFlowController?
  private var seedChildDerivation: IOSSeedChildDerivationController?
  private var walletCallReview: IOSWalletCallBundleReviewController?
  private var walletCallSigningFlow: IOSWalletCallSignNextController?
  private let walletCallSessions = IOSWalletCallSessionRegistry()
  private let recoverableVaultIdsMonitor = NSLock()
  private var reconciliationEpoch = IOSReconciliationEpochState()
  private var latestRecoverableVaultIds = Set<String>()
  private var latestAdmittedVaultTypes = [String: String]()
  private var latestAdmittedSigners = Set<IOSAdmittedVaultRecord>()
  private var latestSelectedSigner: IOSAdmittedVaultRecord?
  private var latestPendingBackupVaultIds = Set<String>()
  private var latestDeletingVaultIds = Set<String>()
  private var latestSelectedChainAuthority: IOSSelectedChainAuthority?
  private var pendingDeleteAuthorization: PendingDeleteAuthorization?
  private var deleteAuthorizationGeneration = 0

  public func definition() -> ModuleDefinition {
    Name("WrenVault")
    Constant("qualificationBuild") { false }

    OnCreate {
      clearReconciliationCaches()
      coordinator = try? IOSVaultCoordinator()
      backupMarkers = try? IOSVaultBackupMarkerStore()
    }

    OnAppEntersBackground {
      walletCallReview?.interruptForSecurityFromModule()
      walletCallSigningFlow?.interruptForSecurityFromModule()
      walletCallSessions.cancel()
      secretFlow?.interruptForSecurityFromModule()
      signingFlow?.interruptForSecurityFromModule()
      eip712SigningFlow?.interruptForSecurityFromModule()
      nativeTransferSigningFlow?.interruptForSecurityFromModule()
      erc20TransferSigningFlow?.interruptForSecurityFromModule()
      contractCallSigningFlow?.interruptForSecurityFromModule()
      eip7702RevocationSigningFlow?.interruptForSecurityFromModule()
      seedChildDerivation?.interruptForSecurityFromModule()
      enterBackgroundAndClearReconciliationCaches()
      clearDeleteAuthorizations()
      coordinator?.lock()
    }

    OnAppEntersForeground {
      markReconciliationLifecycleActive()
    }

    OnDestroy {
      walletCallReview?.interruptForSecurityFromModule()
      walletCallSigningFlow?.interruptForSecurityFromModule()
      walletCallSessions.cancel()
      secretFlow?.interruptForSecurityFromModule()
      signingFlow?.interruptForSecurityFromModule()
      eip712SigningFlow?.interruptForSecurityFromModule()
      nativeTransferSigningFlow?.interruptForSecurityFromModule()
      erc20TransferSigningFlow?.interruptForSecurityFromModule()
      contractCallSigningFlow?.interruptForSecurityFromModule()
      eip7702RevocationSigningFlow?.interruptForSecurityFromModule()
      seedChildDerivation?.interruptForSecurityFromModule()
      secretFlow = nil
      signingFlow = nil
      eip712SigningFlow = nil
      nativeTransferSigningFlow = nil
      erc20TransferSigningFlow = nil
      contractCallSigningFlow = nil
      eip7702RevocationSigningFlow = nil
      seedChildDerivation = nil
      walletCallReview = nil
      walletCallSigningFlow = nil
      enterBackgroundAndClearReconciliationCaches()
      clearDeleteAuthorizations()
      coordinator?.lock()
      coordinator = nil
      backupMarkers = nil
    }

    AsyncFunction("getStatusAsync") {
      return [
        "schemaVersion": 3,
        "implementation": "foundation-core-canary",
        "coreAbiVersion": Int(wren_core_abi_version()),
        "coreSelfTestPassed": wren_core_self_test() == 1,
        "locked": true,
        "walletCount": 0,
        "qualificationBuild": false,
        "canStoreSecrets": false,
        "canDeriveSeedAccounts": false,
        "canSignPersonalMessage": false,
        "canSignEip712V4": false,
        "canSignNativeTransfer": false,
        "canSignContractCall": false,
        "canTransferErc20": false,
        "canRevokeEip7702": Self.eip7702RevocationSigningEnabled,
        "canExecuteWalletCalls": Self.walletCallSigningFlowsEnabled,
        "canExecuteEarnWorkflow": Self.earnWorkflowSigningFlowsEnabled,
      ] as [String : Any]
    }

    AsyncFunction("lockAsync") {
      walletCallReview?.interruptForSecurityFromModule()
      walletCallSigningFlow?.interruptForSecurityFromModule()
      walletCallSessions.cancel()
      secretFlow?.interruptForSecurityFromModule()
      signingFlow?.interruptForSecurityFromModule()
      eip712SigningFlow?.interruptForSecurityFromModule()
      nativeTransferSigningFlow?.interruptForSecurityFromModule()
      erc20TransferSigningFlow?.interruptForSecurityFromModule()
      contractCallSigningFlow?.interruptForSecurityFromModule()
      eip7702RevocationSigningFlow?.interruptForSecurityFromModule()
      seedChildDerivation?.interruptForSecurityFromModule()
      beginExplicitLockAndClearReconciliationCaches()
      clearDeleteAuthorizations()
      coordinator?.lock()
      finishExplicitLock()
    }

    AsyncFunction("reconcileAsync") { (admittedSnapshot: [String: Any]) in
      walletCallReview?.interruptForSecurityFromModule()
      walletCallSigningFlow?.interruptForSecurityFromModule()
      walletCallSessions.cancel()
      // Reconciliation publishes a new signer/config epoch. Any Earn review
      // must terminate before that authority can be replaced.
      contractCallSigningFlow?.interruptForSecurityFromModule()
      guard let snapshot = IOSAdmittedVaultSnapshot.parse(admittedSnapshot) else {
        clearReconciliationCaches()
        throw WrenVaultModuleError.invalidReconciliationInput
      }
      guard let reconciliationEpoch = beginReconciliationAttempt(),
        let coordinator
      else {
        throw WrenVaultModuleError.unavailable
      }
      // The coordinator's legacy parameter name means “publicly admitted for
      // inventory”; pass every preserved ID, including deletion retries.
      switch coordinator.reconcile(admittedVaultIds: snapshot.preservedVaultIds) {
      case .reconciled(let report):
        let recoverableVaultIds = report.recoverableVaultIds.sorted()
        var pendingBackupVaultIds = [String]()
        for (vaultId, accountType) in snapshot.vaultTypes where accountType == "seed" {
          if !(backupMarkers?.isVerified(vaultId: vaultId) ?? false) {
            pendingBackupVaultIds.append(vaultId)
          }
        }
        pendingBackupVaultIds.sort()
        guard replaceReconciliationCaches(
          recoverableVaultIds: Set(recoverableVaultIds),
          admittedVaultTypes: snapshot.vaultTypes,
          admittedSigners: snapshot.signers,
          selectedSigner: snapshot.selectedSigner,
          pendingBackupVaultIds: Set(pendingBackupVaultIds),
          deletingVaultIds: snapshot.deletingVaultIds,
          selectedChainAuthority: snapshot.selectedChainAuthority,
          forEpoch: reconciliationEpoch
        ) else {
          throw WrenVaultModuleError.reconciliationFailed
        }
        return [
          "recoverableVaultIds": recoverableVaultIds,
          "pendingBackupVaultIds": pendingBackupVaultIds,
        ] as [String: Any]
      case .failed:
        throw WrenVaultModuleError.reconciliationFailed
      }
    }

    AsyncFunction("deriveSeedAccountAsync") { (request: [String: Any], promise: Promise) in
      // This literal-false capability gate must remain before request parsing,
      // reconciliation-cache reads, authentication, or native core work.
      guard Self.seedAccountDerivationEnabled else {
        promise.reject("E_SEED_DERIVATION_UNAVAILABLE", "Seed account derivation is not enabled in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_SEED_DERIVATION_UNAVAILABLE", "Seed account derivation is unavailable.")
        return
      }
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_SEED_DERIVATION_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard let parsedRequest = try? IOSSeedChildDerivationRequest(record: request) else {
        promise.reject("E_SEED_DERIVATION_INVALID_REQUEST", "The seed account request is invalid.")
        return
      }
      guard let admission = seedChildDerivationAdmission(
        vaultId: parsedRequest.vaultId, derivationPath: parsedRequest.derivationPath
      ) else {
        promise.reject("E_SEED_DERIVATION_UNAVAILABLE", "The seed vault is unavailable.")
        return
      }
      let flow = IOSSeedChildDerivationController(
        coordinator: coordinator,
        request: parsedRequest,
        admissionIsCurrent: { [weak self] in
          self?.seedChildDerivationAdmissionIsCurrent(
            admission, vaultId: parsedRequest.vaultId, derivationPath: parsedRequest.derivationPath
          ) == true
        }
      ) { [weak self] terminal in
        self?.seedChildDerivation = nil
        switch terminal {
        case .derived(let vaultId, let index, let derivationPath, let address):
          promise.resolve([
            "outcome": "derived", "vaultId": vaultId, "index": index,
            "derivationPath": derivationPath, "address": address,
          ])
        case .cancelled:
          promise.resolve(["outcome": "cancelled"])
        case .rejected(let code):
          promise.reject(code, "Seed account derivation did not complete.")
        }
      }
      seedChildDerivation = flow
      flow.begin()
    }.runOnQueue(.main)

    AsyncFunction("presentSecretFlowAsync") { (request: [String: Any], promise: Promise) in
      guard Self.secretFlowsEnabled else {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Native wallet flows are not enabled in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Native wallet storage is unavailable.")
        return
      }
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_SECRET_FLOW_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard let parsedRequest = try? IOSSecretFlowRequest(record: request) else {
        promise.reject("E_SECRET_FLOW_INVALID_REQUEST", "The wallet security request is invalid.")
        return
      }
      if case .recoverInterrupted(let vaultId) = parsedRequest,
        !isLatestRecoverableVaultId(vaultId)
      {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Interrupted wallet setup is unavailable.")
        return
      }
      if case .revealMnemonic(let vaultId) = parsedRequest,
        latestAdmittedVaultType(for: vaultId) != "seed"
      {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Recovery phrase access is unavailable.")
        return
      }
      if case .revealPrivateKey(let vaultId) = parsedRequest,
        latestAdmittedVaultType(for: vaultId) != "private-key"
      {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Private key access is unavailable.")
        return
      }
      if case .verifySeedBackup(let vaultId) = parsedRequest,
        latestAdmittedVaultType(for: vaultId) != "seed" || !isLatestPendingBackupVaultId(vaultId)
      {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Seed backup verification is unavailable.")
        return
      }
      if case .verifySeedBackup = parsedRequest, backupMarkers == nil {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Seed backup verification is unavailable.")
        return
      }
      if case .deleteVault(let vaultId) = parsedRequest,
        !isLatestAdmittedVaultId(vaultId) && !isLatestDeletingVaultId(vaultId)
      {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Vault deletion is unavailable.")
        return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "A native presentation context is unavailable.")
        return
      }

      let authorizationGeneration = currentDeleteAuthorizationGeneration()
      let flow = IOSSecretFlowController(
        coordinator: coordinator,
        backupMarkers: backupMarkers,
        request: parsedRequest
      ) { [weak self] terminal in
        self?.secretFlow = nil
        switch terminal {
        case .created(let vaultId, let accountType, let address, let derivationPath):
          promise.resolve([
            "outcome": "created",
            "vaultId": vaultId,
            "accountType": accountType,
            "address": address,
            "derivationPath": derivationPath ?? NSNull(),
          ])
        case .completed:
          promise.resolve(["outcome": "completed"])
        case .authorized(let vaultId):
          guard retainDeleteAuthorization(vaultId, generation: authorizationGeneration) else {
            promise.reject("E_SECRET_FLOW_INTERRUPTED", "Vault deletion authorization was interrupted.")
            return
          }
          promise.resolve(["outcome": "authorized"])
        case .cancelled:
          promise.resolve(["outcome": "cancelled"])
        case .rejected(let code):
          promise.reject(code, "The wallet security flow did not complete.")
        }
      }
      secretFlow = flow
      flow.present(from: viewController)
    }.runOnQueue(.main)

    AsyncFunction("deleteAuthorizedVaultAsync") { (vaultId: String, promise: Promise) in
      // This stays behind the same disabled capability gate as every other
      // secret-flow entry point. It is public-only: the bridge receives an ID,
      // never a secret or an authentication token.
      guard Self.secretFlowsEnabled else {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Native wallet flows are not enabled in this build.")
        return
      }
      // A busy rejection must not consume the one-shot authorization. All
      // native secret/signing work is mutually exclusive with deletion.
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_SECRET_FLOW_BUSY", "A wallet security flow is already in progress.")
        return
      }
      let authorizedVaultId = consumeDeleteAuthorization()
      guard IOSVaultCryptography.isValidVaultId(vaultId),
        authorizedVaultId == vaultId,
        isLatestDeletingVaultId(vaultId),
        let coordinator
      else {
        promise.reject("E_SECRET_FLOW_UNAVAILABLE", "Vault deletion is unavailable.")
        return
      }
      // From this point deletion is synchronous, coordinator-serialized, and
      // intentionally noninterruptible so envelope-before-key cleanup finishes.
      switch coordinator.deleteVault(vaultId: vaultId) {
      case .deleted, .missing:
        backupMarkers?.delete(vaultId: vaultId) // Non-authoritative best effort.
        promise.resolve(["outcome": "completed"])
      case .failed(let failure):
        switch failure {
        case .busy:
          promise.reject("E_SECRET_FLOW_BUSY", "Vault deletion is busy.")
        case .storage, .cleanupFailed:
          promise.reject("E_SECRET_FLOW_STORAGE", "Vault deletion could not complete.")
        case .cancelled, .crypto, .core:
          promise.reject("E_SECRET_FLOW_FAILED", "Vault deletion could not complete.")
        }
      }
    }.runOnQueue(.main)

    AsyncFunction("presentSigningFlowAsync") { (request: [String: Any], promise: Promise) in
      // Inspecting only the public discriminant chooses one independent literal
      // gate. Disabled methods never reach parsing, storage, analysis, or UIKit.
      let signingEnabled: Bool
      switch request["kind"] as? String {
      case "personalSign": signingEnabled = Self.personalSigningEnabled
      case "eip712V4": signingEnabled = Self.eip712V4SigningEnabled
      default: signingEnabled = false
      }
      guard signingEnabled else {
        promise.reject("E_SIGNING_FLOW_UNAVAILABLE", "Native signing flows are not enabled in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_SIGNING_FLOW_UNAVAILABLE", "Native signing is unavailable.")
        return
      }
      guard signingFlow == nil, eip712SigningFlow == nil, nativeTransferSigningFlow == nil,
        erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        secretFlow == nil, seedChildDerivation == nil,
        walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_SIGNING_FLOW_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard let kind = request["kind"] as? String else {
        promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "Request is invalid.")
        return
      }
      if kind == "eip712V4" {
        guard var parsedRequest = try? IOSEIP712V4Request(record: request),
          let analysis = IOSEIP712V4Analyzer.analyze(typedData: parsedRequest.typedData, chainId: parsedRequest.chainId)
        else {
          promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "Request is invalid.")
          return
        }
        guard let admission = signingAdmission(
          vaultId: parsedRequest.vaultId, accountType: parsedRequest.accountType,
          address: parsedRequest.address, derivationPath: parsedRequest.derivationPath
        ) else {
          parsedRequest.clearBuffers()
          var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
          promise.reject("E_SIGNING_FLOW_UNAVAILABLE", "The selected signing account is unavailable.")
          return
        }
        guard let viewController = appContext?.utilities?.currentViewController() else {
          parsedRequest.clearBuffers()
          var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
          promise.reject("E_SIGNING_FLOW_UNAVAILABLE", "A native presentation context is unavailable.")
          return
        }
        let flow = IOSEIP712V4FlowController(
          coordinator: coordinator, request: parsedRequest, analysis: analysis,
          admissionValidation: { [weak self] in
            self?.signingAdmissionIsCurrent(admission) == true
          }
        ) { [weak self] terminal in
          self?.eip712SigningFlow = nil
          switch terminal {
          case .signed(let identity, let signature): promise.resolve(["outcome": "signed", "identity": identity, "signature": signature])
          case .rejected(let identity): promise.resolve(["outcome": "rejected", "identity": identity])
          case .expired(let identity): promise.resolve(["outcome": "expired", "identity": identity])
          case .interrupted(let identity): promise.resolve(["outcome": "interrupted", "identity": identity])
          case .failed(let code): promise.reject(code, "The signing flow did not complete.")
          }
        }
        parsedRequest.clearBuffers()
        var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
        eip712SigningFlow = flow
        flow.present(from: viewController)
        return
      }
      guard kind == "personalSign", var parsedRequest = try? IOSPersonalSignRequest(record: request) else {
        promise.reject("E_SIGNING_FLOW_INVALID_REQUEST", "The signing request is invalid.")
        return
      }
      guard let admission = signingAdmission(
        vaultId: parsedRequest.vaultId, accountType: parsedRequest.accountType,
        address: parsedRequest.address, derivationPath: parsedRequest.derivationPath
      ) else {
        parsedRequest.clearBuffers(); promise.reject("E_SIGNING_FLOW_UNAVAILABLE", "The selected signing account is unavailable."); return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        parsedRequest.clearBuffers(); promise.reject("E_SIGNING_FLOW_UNAVAILABLE", "A native presentation context is unavailable."); return
      }
      let flow = IOSPersonalSignFlowController(
        coordinator: coordinator, request: parsedRequest,
        admissionValidation: { [weak self] in
          self?.signingAdmissionIsCurrent(admission) == true
        }
      ) { [weak self] terminal in
        self?.signingFlow = nil
        switch terminal {
        case .signed(let identity, let signature): promise.resolve(["outcome": "signed", "identity": identity, "signature": signature])
        case .rejected(let identity): promise.resolve(["outcome": "rejected", "identity": identity])
        case .expired(let identity): promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity): promise.resolve(["outcome": "interrupted", "identity": identity])
        case .failed(let code): promise.reject(code, "The signing flow did not complete.")
        }
      }
      parsedRequest.clearBuffers(); signingFlow = flow; flow.present(from: viewController)
    }.runOnQueue(.main)

    AsyncFunction("presentNativeTransferSigningFlowAsync") { (request: [String: Any], promise: Promise) in
      // A distinct dormant capability gate precedes parsing, reconciliation
      // cache access, Rust, authentication, and UIKit.
      guard Self.nativeTransferSigningFlowsEnabled else {
        promise.reject("E_NATIVE_TRANSFER_FLOW_UNAVAILABLE", "Native transfer signing is not enabled in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_NATIVE_TRANSFER_FLOW_UNAVAILABLE", "Native transfer signing is unavailable.")
        return
      }
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_NATIVE_TRANSFER_FLOW_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard var parsed = IOSNativeTransferRequestParser.parse(request) else {
        promise.reject("E_NATIVE_TRANSFER_FLOW_INVALID_REQUEST", "The transfer request is invalid.")
        return
      }
      guard let admission = nativeTransferAdmission(for: parsed) else {
        parsed.clearBuffers()
        promise.reject("E_NATIVE_TRANSFER_FLOW_UNAVAILABLE", "The selected signing account is unavailable.")
        return
      }
      guard let analysis = IOSNativeTransferAnalyzer.analyze(parsed),
        let review = IOSNativeTransferReviewPolicy.review(
          request: parsed, analysis: analysis, pendingBackup: admission.pendingBackup
        )
      else {
        parsed.clearBuffers()
        promise.reject("E_NATIVE_TRANSFER_FLOW_INVALID_REQUEST", "The transfer request is invalid.")
        return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        parsed.clearBuffers()
        var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
        promise.reject("E_NATIVE_TRANSFER_FLOW_UNAVAILABLE", "A native presentation context is unavailable.")
        return
      }
      let flow = IOSNativeTransferFlowController(
        coordinator: coordinator, request: parsed, analysis: analysis, review: review,
        admissionValidation: { [weak self] candidate in
          self?.nativeTransferAdmissionIsCurrent(admission, for: candidate) == true
        }
      ) { [weak self] terminal in
        self?.nativeTransferSigningFlow = nil
        switch terminal {
        case .signed(let identity, let rawTransaction):
          promise.resolve(["outcome": "signed", "identity": identity, "rawTransaction": rawTransaction])
        case .rejected(let identity): promise.resolve(["outcome": "rejected", "identity": identity])
        case .expired(let identity): promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity): promise.resolve(["outcome": "interrupted", "identity": identity])
        case .failed(let code): promise.reject(code, "The native transfer signing flow did not complete.")
        }
      }
      parsed.clearBuffers()
      var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
      nativeTransferSigningFlow = flow
      flow.present(from: viewController)
    }.runOnQueue(.main)

    AsyncFunction("presentEip7702RevocationSigningFlowAsync") { (request: [String: Any], promise: Promise) in
      guard Self.eip7702RevocationSigningEnabled else {
        promise.reject("E_EIP7702_REVOCATION_UNAVAILABLE", "EIP-7702 revocation signing is unavailable in this build.")
        return
      }
      guard let coordinator else { promise.reject("E_EIP7702_REVOCATION_UNAVAILABLE", "EIP-7702 revocation signing is unavailable."); return }
      guard eip7702RevocationSigningFlow == nil, secretFlow == nil, signingFlow == nil,
        eip712SigningFlow == nil, nativeTransferSigningFlow == nil,
        erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil else {
        promise.reject("E_EIP7702_REVOCATION_BUSY", "A wallet security flow is already in progress."); return
      }
      guard var parsed = IOSEip7702RevocationRequestParser.parse(request) else {
        promise.reject("E_EIP7702_REVOCATION_INVALID_REQUEST", "The revocation request is invalid."); return
      }
      guard let admission = signingAdmission(vaultId: parsed.signer.vaultId, accountType: parsed.signer.type, address: parsed.signer.address, derivationPath: parsed.signer.derivationPath),
        let selectedAuthority = IOSSelectedChainAuthority(["chainId": parsed.chainId, "configFingerprint": parsed.configFingerprint]),
        selectedAuthority == latestSelectedChainAuthority,
        let analysis = IOSEip7702RevocationCoreBridge.analyze(template: parsed.template, authority: parsed.signer.addressBytes),
        analysis.matches(parsed) else {
        parsed.clearBuffers(); promise.reject("E_EIP7702_REVOCATION_UNAVAILABLE", "The selected signing account or network is unavailable."); return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        parsed.clearBuffers(); var mutable = analysis; mutable.clearBuffers(); promise.reject("E_EIP7702_REVOCATION_UNAVAILABLE", "A native presentation context is unavailable."); return
      }
      let resultPreflightFingerprint = parsed.preflightFingerprint
      let resultExpiresAtMs = parsed.evidenceExpiresAtMs
      let flow = IOSEip7702RevocationFlowController(coordinator: coordinator, request: parsed, analysis: analysis, admissionValidation: { [weak self] candidate in
        self?.signingAdmissionIsCurrent(admission) == true && self?.latestSelectedChainAuthority == selectedAuthority && candidate.signer.address.lowercased() == admission.signer.address
      }) { [weak self] result in
        self?.eip7702RevocationSigningFlow = nil
        switch result {
        case .signed(let identity, let raw, let hash, let signer): promise.resolve(["outcome": "signed", "phase": "signed-eip7702-revocation-evidence", "profile": "eip7702-self-revocation-type4-v1", "broadcastable": false, "operationId": identity, "identity": identity, "rawTransaction": raw, "transactionHash": hash, "preflightFingerprint": resultPreflightFingerprint, "recoveredSigner": signer, "evidenceExpiresAtMs": resultExpiresAtMs])
        case .rejected(let identity): promise.resolve(["outcome": "rejected", "identity": identity])
        case .expired(let identity): promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity): promise.resolve(["outcome": "interrupted", "identity": identity])
        case .failed(let code): promise.reject(code, "The EIP-7702 revocation signing flow did not complete.")
        }
      }
      parsed.clearBuffers(); var mutable = analysis; mutable.clearBuffers(); eip7702RevocationSigningFlow = flow; flow.present(from: viewController)
    }.runOnQueue(.main)

    AsyncFunction("presentContractCallSigningFlowAsync") { (request: [String: Any], promise: Promise) in
      // Separate dormant capability: no parsing, reconciliation-cache read,
      // Rust call, authentication, or UIKit work is reachable before this gate.
      guard Self.contractCallSigningFlowsEnabled else {
        promise.reject("E_CONTRACT_CALL_FLOW_UNAVAILABLE", "Contract-call signing is not enabled in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_CONTRACT_CALL_FLOW_UNAVAILABLE", "Contract-call signing is unavailable.")
        return
      }
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_CONTRACT_CALL_FLOW_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard var parsed = IOSContractCallRequestParser.parse(request) else {
        promise.reject("E_CONTRACT_CALL_FLOW_INVALID_REQUEST", "The contract-call request is invalid.")
        return
      }
      if IOSContractCallRequestParser.currentTimeMs >= parsed.evidenceExpiresAtMs {
        let identity = parsed.operationId
        parsed.clearBuffers()
        promise.resolve(["outcome": "expired", "identity": identity])
        return
      }
      guard let admission = contractCallAdmission(for: parsed) else {
        parsed.clearBuffers()
        promise.reject("E_CONTRACT_CALL_FLOW_UNAVAILABLE", "The selected signing account is unavailable.")
        return
      }
      guard let analysis = IOSContractCallAnalyzer.analyze(parsed),
        let review = IOSContractCallReviewPolicy.review(
          request: parsed, analysis: analysis, pendingBackup: admission.pendingBackup
        )
      else {
        parsed.clearBuffers()
        promise.reject("E_CONTRACT_CALL_FLOW_INVALID_REQUEST", "The contract-call request is invalid.")
        return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        parsed.clearBuffers(); var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
        promise.reject("E_CONTRACT_CALL_FLOW_UNAVAILABLE", "A native presentation context is unavailable.")
        return
      }
      let flow = IOSContractCallFlowController(
        coordinator: coordinator, request: parsed, analysis: analysis, review: review,
        admissionValidation: { [weak self] candidate in
          self?.contractCallAdmissionIsCurrent(admission, for: candidate) == true
        }
      ) { [weak self] terminal in
        self?.contractCallSigningFlow = nil
        switch terminal {
        case .signed(let identity, let rawTransaction):
          promise.resolve(["outcome": "signed", "identity": identity, "rawTransaction": rawTransaction])
        case .rejected(let identity): promise.resolve(["outcome": "rejected", "identity": identity])
        case .expired(let identity): promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity): promise.resolve(["outcome": "interrupted", "identity": identity])
        case .failed(let code): promise.reject(code, "The contract-call signing flow did not complete.")
        }
      }
      parsed.clearBuffers(); var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
      contractCallSigningFlow = flow; flow.present(from: viewController)
    }.runOnQueue(.main)

    AsyncFunction("earnWorkflow") { (request: [String: Any], promise: Promise) in
      // This independent literal-false gate is intentionally first. Do not
      // move parsing, reconciliation reads, review construction, Rust calls,
      // authentication, or presentation above it.
      guard Self.earnWorkflowSigningFlowsEnabled else {
        promise.reject("E_EARN_WORKFLOW_UNAVAILABLE", "Earn workflow signing is not enabled in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_EARN_WORKFLOW_UNAVAILABLE", "Earn workflow signing is unavailable.")
        return
      }
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil, contractCallSigningFlow == nil,
        eip7702RevocationSigningFlow == nil, seedChildDerivation == nil,
        walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_EARN_WORKFLOW_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard var parsed = IOSEarnWorkflowRequestParser.parse(request) else {
        promise.reject("E_EARN_WORKFLOW_INVALID_REQUEST", "The Earn workflow request is invalid.")
        return
      }
      let workflowId = parsed.workflowId
      let stepIndex = parsed.stepIndex
      let contractCall = parsed.contractCall
      if IOSContractCallRequestParser.currentTimeMs >= contractCall.evidenceExpiresAtMs {
        parsed.clearBuffers()
        promise.resolve([
          "workflowId": workflowId,
          "stepIndex": stepIndex,
          "contractCall": ["outcome": "expired", "identity": contractCall.operationId],
        ])
        return
      }
      guard let admission = contractCallAdmission(for: contractCall) else {
        parsed.clearBuffers()
        promise.reject("E_EARN_WORKFLOW_UNAVAILABLE", "The selected signing account or network is unavailable.")
        return
      }
      guard let analysis = IOSContractCallAnalyzer.analyze(contractCall),
        let review = IOSContractCallReviewPolicy.review(
          request: contractCall, analysis: analysis, pendingBackup: admission.pendingBackup
        )
      else {
        parsed.clearBuffers()
        promise.reject("E_EARN_WORKFLOW_INVALID_REQUEST", "The Earn workflow request is invalid.")
        return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        parsed.clearBuffers(); var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
        promise.reject("E_EARN_WORKFLOW_UNAVAILABLE", "A native presentation context is unavailable.")
        return
      }
      let presentation = IOSEarnWorkflowReviewPresentation.make(for: parsed)
      let flow = IOSContractCallFlowController(
        coordinator: coordinator, request: contractCall, analysis: analysis, review: review,
        admissionValidation: { [weak self] candidate in
          self?.contractCallAdmissionIsCurrent(admission, for: candidate) == true
        },
        presentation: presentation
      ) { [weak self] terminal in
        self?.contractCallSigningFlow = nil
        let result: [String: Any]
        switch terminal {
        case .signed(let identity, let rawTransaction):
          result = ["outcome": "signed", "identity": identity, "rawTransaction": rawTransaction]
        case .rejected(let identity): result = ["outcome": "rejected", "identity": identity]
        case .expired(let identity): result = ["outcome": "expired", "identity": identity]
        case .interrupted(let identity): result = ["outcome": "interrupted", "identity": identity]
        case .failed(let code):
          promise.reject(code, "The Earn workflow signing flow did not complete.")
          return
        }
        promise.resolve(["workflowId": workflowId, "stepIndex": stepIndex, "contractCall": result])
      }
      parsed.clearBuffers(); var mutableAnalysis = analysis; mutableAnalysis.clearBuffers()
      contractCallSigningFlow = flow
      flow.present(from: viewController)
    }.runOnQueue(.main)

    AsyncFunction("presentWalletCallBundleReviewAsync") { (request: [String: Any], promise: Promise) in
      // Independent literal-false distribution gate. This occurs before
      // parsing, reconciliation-cache access, review, authentication, or any
      // contract-call analyzer/finalizer. The complete qualification source
      // path below remains unreachable in a distribution build.
      guard Self.walletCallSigningFlowsEnabled else {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is not enabled in this build.")
        return
      }
      guard let parsed = IOSWalletCallBundleReviewParser.parse(request),
        walletCallReviewAdmissionIsCurrent(parsed),
        let viewController = appContext?.utilities?.currentViewController(),
        secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil,
        contractCallSigningFlow == nil, eip7702RevocationSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call review is unavailable.")
        return
      }
      let flow = IOSWalletCallBundleReviewController(
        request: parsed,
        sessions: walletCallSessions,
        admissionValidation: { [weak self] in
          self?.walletCallReviewAdmissionIsCurrent(parsed) == true
        }
      ) { [weak self] result in
        self?.walletCallReview = nil
        switch result {
        case .approved(let identity, let sessionId):
          promise.resolve(["outcome": "approved", "identity": identity, "sessionId": sessionId])
        case .rejected(let identity):
          promise.resolve(["outcome": "rejected", "identity": identity])
        case .expired(let identity):
          promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity):
          promise.resolve(["outcome": "interrupted", "identity": identity])
        }
      }
      walletCallReview = flow
      flow.present(from: viewController)
    }.runOnQueue(.main)
    AsyncFunction("signNextWalletCallAsync") { (request: [String: Any], promise: Promise) in
      // Independent gate before the opaque session id or fresh preflight is
      // inspected. This preserves the release no-parse/no-sign boundary.
      guard Self.walletCallSigningFlowsEnabled else {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is not enabled in this build.")
        return
      }
      guard let envelope = IOSWalletCallSignNextParser.parse(request),
        let coordinator,
        secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil,
        contractCallSigningFlow == nil, eip7702RevocationSigningFlow == nil,
        seedChildDerivation == nil, walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.")
        return
      }
      let deliver: (IOSWalletCallSignNextTerminal) -> Void = { [weak self] result in
        self?.walletCallSigningFlow = nil
        switch result {
        case .signed(let identity, let rawTransaction):
          promise.resolve(["outcome": "signed", "identity": identity, "rawTransaction": rawTransaction])
        case .expired(let identity):
          promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity):
          promise.resolve(["outcome": "interrupted", "identity": identity])
        case .failed(let code):
          promise.reject(code, "Wallet-call signing did not complete.")
        }
      }
      switch envelope.request["kind"] as? String {
      case "nativeTransfer":
        guard var parsed = IOSNativeTransferRequestParser.parse(envelope.request) else {
          promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.")
          return
        }
        guard let admission = nativeTransferAdmission(for: parsed),
          let analysis = IOSNativeTransferAnalyzer.analyze(parsed)
        else {
          parsed.clearBuffers()
          promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.")
          return
        }
        let flow = IOSWalletCallSignNextController(
          coordinator: coordinator,
          sessions: walletCallSessions,
          sessionId: envelope.sessionId,
          callIndex: envelope.callIndex,
          request: parsed,
          analysis: analysis,
          admissionValidation: { [weak self] candidate in
            self?.nativeTransferAdmissionIsCurrent(admission, for: candidate) == true
          },
          terminal: deliver
        )
        parsed.clearBuffers()
        var mutableAnalysis = analysis
        mutableAnalysis.clearBuffers()
        walletCallSigningFlow = flow
        flow.start()
      case "contractCall":
        guard var parsed = IOSContractCallRequestParser.parse(envelope.request) else {
          promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.")
          return
        }
        guard let admission = contractCallAdmission(for: parsed),
          let analysis = IOSContractCallAnalyzer.analyze(parsed)
        else {
          parsed.clearBuffers()
          promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.")
          return
        }
        let flow = IOSWalletCallSignNextController(
          coordinator: coordinator,
          sessions: walletCallSessions,
          sessionId: envelope.sessionId,
          callIndex: envelope.callIndex,
          request: parsed,
          analysis: analysis,
          admissionValidation: { [weak self] candidate in
            self?.contractCallAdmissionIsCurrent(admission, for: candidate) == true
          },
          terminal: deliver
        )
        parsed.clearBuffers()
        var mutableAnalysis = analysis
        mutableAnalysis.clearBuffers()
        walletCallSigningFlow = flow
        flow.start()
      default:
        promise.reject("E_WALLET_CALL_UNAVAILABLE", "Wallet-call signing is unavailable.")
      }
    }.runOnQueue(.main)
    AsyncFunction("cancelWalletCallSessionAsync") { (sessionId: String, promise: Promise) in
      walletCallSigningFlow?.cancelExplicitly(sessionId: sessionId)
      walletCallSessions.cancel(sessionId)
      // Idempotent cancellation is non-authorizing in every build.
      promise.resolve(nil)
    }.runOnQueue(.main)

    AsyncFunction("presentErc20TransferSigningFlowAsync") { (request: [String: Any], promise: Promise) in
      // Independent literal-false distribution gate precedes parsing, cache reads, Rust,
      // authentication, and UIKit. The complete source path below remains unreachable.
      guard !IOSErc20TransferLaunchGate.rejectsBeforeParse else {
        promise.reject("E_ERC20_TRANSFER_UNAVAILABLE", "Token transfer signing is unavailable in this build.")
        return
      }
      guard let coordinator else {
        promise.reject("E_ERC20_TRANSFER_UNAVAILABLE", "Token transfer signing is unavailable.")
        return
      }
      guard secretFlow == nil, signingFlow == nil, eip712SigningFlow == nil,
        nativeTransferSigningFlow == nil, erc20TransferSigningFlow == nil,
        contractCallSigningFlow == nil, seedChildDerivation == nil,
        walletCallReview == nil, walletCallSigningFlow == nil
      else {
        promise.reject("E_ERC20_TRANSFER_BUSY", "A wallet security flow is already in progress.")
        return
      }
      guard var parsed = IOSErc20TransferRequestParser.parse(request) else {
        promise.reject("E_ERC20_TRANSFER_INVALID_REQUEST", "The token transfer request is invalid.")
        return
      }
      guard let admission = erc20TransferAdmission(for: parsed) else {
        parsed.clear(); promise.reject("E_ERC20_TRANSFER_UNAVAILABLE", "The selected signing account is unavailable.")
        return
      }
      let reviewCandidate = parsed
      let reviewController = IOSErc20TransferReviewController(
        request: reviewCandidate,
        admissionIsCurrent: { [weak self] in self?.erc20TransferAdmissionIsCurrent(admission, for: reviewCandidate) == true }
      )
      guard let facts = reviewController.review(nowMs: IOSErc20TransferRequestParser.currentTimeMs) else {
        parsed.clear(); promise.reject("E_ERC20_TRANSFER_INVALID_REQUEST", "The token transfer request is invalid.")
        return
      }
      guard let viewController = appContext?.utilities?.currentViewController() else {
        parsed.clear(); var mutableFacts = facts; mutableFacts.clear()
        promise.reject("E_ERC20_TRANSFER_UNAVAILABLE", "A native presentation context is unavailable.")
        return
      }
      let flow = IOSErc20TransferFlowController(
        coordinator: coordinator, request: parsed, facts: facts,
        pendingBackup: admission.pendingBackup,
        admissionValidation: { [weak self] candidate in
          self?.erc20TransferAdmissionIsCurrent(admission, for: candidate) == true
        }
      ) { [weak self] terminal in
        self?.erc20TransferSigningFlow = nil
        switch terminal {
        case .signed(let identity, let rawTransaction): promise.resolve(["outcome": "signed", "identity": identity, "rawTransaction": rawTransaction])
        case .rejected(let identity): promise.resolve(["outcome": "rejected", "identity": identity])
        case .expired(let identity): promise.resolve(["outcome": "expired", "identity": identity])
        case .interrupted(let identity): promise.resolve(["outcome": "interrupted", "identity": identity])
        case .failed(let code): promise.reject(code, "The token transfer signing flow did not complete.")
        }
      }
      parsed.clear(); var mutableFacts = facts; mutableFacts.clear()
      erc20TransferSigningFlow = flow; flow.present(from: viewController)
    }.runOnQueue(.main)
  }

  @discardableResult
  private func replaceReconciliationCaches(
    recoverableVaultIds: Set<String>,
    admittedVaultTypes: [String: String],
    admittedSigners: Set<IOSAdmittedVaultRecord>,
    selectedSigner: IOSAdmittedVaultRecord?,
    pendingBackupVaultIds: Set<String>,
    deletingVaultIds: Set<String>,
    selectedChainAuthority: IOSSelectedChainAuthority,
    forEpoch epoch: UInt64
  ) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    guard reconciliationEpoch.mayPublish(epoch: epoch) else { return false }
    latestRecoverableVaultIds = recoverableVaultIds
    latestAdmittedVaultTypes = admittedVaultTypes
    latestAdmittedSigners = admittedSigners
    latestSelectedSigner = selectedSigner
    latestPendingBackupVaultIds = pendingBackupVaultIds
    latestDeletingVaultIds = deletingVaultIds
    latestSelectedChainAuthority = selectedChainAuthority
    return true
  }

  private func clearReconciliationCaches() {
    recoverableVaultIdsMonitor.lock()
    reconciliationEpoch.invalidate()
    clearReconciliationCachesLocked()
    recoverableVaultIdsMonitor.unlock()
  }

  private func beginReconciliationAttempt() -> UInt64? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    guard let epoch = reconciliationEpoch.beginAttempt() else { return nil }
    // Clear signer authority while native inventory is changing, but retain a
    // fresh phase-one delete authorization for the active -> deleting snapshot.
    clearReconciliationCachesLocked()
    return epoch
  }

  private func enterBackgroundAndClearReconciliationCaches() {
    recoverableVaultIdsMonitor.lock()
    reconciliationEpoch.enterBackground()
    clearReconciliationCachesLocked()
    recoverableVaultIdsMonitor.unlock()
  }

  private func markReconciliationLifecycleActive() {
    recoverableVaultIdsMonitor.lock()
    reconciliationEpoch.enterForeground()
    recoverableVaultIdsMonitor.unlock()
  }

  private func beginExplicitLockAndClearReconciliationCaches() {
    recoverableVaultIdsMonitor.lock()
    reconciliationEpoch.beginExplicitLock()
    clearReconciliationCachesLocked()
    recoverableVaultIdsMonitor.unlock()
  }

  private func finishExplicitLock() {
    recoverableVaultIdsMonitor.lock()
    reconciliationEpoch.finishExplicitLock()
    recoverableVaultIdsMonitor.unlock()
  }

  private func clearReconciliationCachesLocked() {
    latestRecoverableVaultIds = []
    latestAdmittedVaultTypes = [:]
    latestAdmittedSigners = []
    latestSelectedSigner = nil
    latestPendingBackupVaultIds = []
    latestDeletingVaultIds = []
    latestSelectedChainAuthority = nil
  }

  private func isLatestRecoverableVaultId(_ vaultId: String) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return latestRecoverableVaultIds.contains(vaultId)
  }

  private func latestAdmittedVaultType(for vaultId: String) -> String? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return latestAdmittedVaultTypes[vaultId]
  }

  private func isLatestAdmittedVaultId(_ vaultId: String) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return latestAdmittedVaultTypes[vaultId] != nil
  }

  private func isLatestDeletingVaultId(_ vaultId: String) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return latestDeletingVaultIds.contains(vaultId)
  }

  /// A child may be derived only for an actively reconciled seed vault. A
  /// preserved-but-deleting vault has deliberately no operational authority.
  private func seedChildDerivationAdmission(
    vaultId: String,
    derivationPath: String
  ) -> IOSSeedChildDerivationAdmissionToken? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    guard reconciliationEpoch.mayPublish(epoch: reconciliationEpoch.epoch),
      latestAdmittedVaultTypes[vaultId] == "seed",
      !latestDeletingVaultIds.contains(vaultId),
      !latestAdmittedSigners.contains(where: {
        $0.vaultId == vaultId && $0.derivationPath == derivationPath
      })
    else { return nil }
    return IOSSeedChildDerivationAdmissionToken(
      epoch: reconciliationEpoch.epoch, vaultId: vaultId
    )
  }

  /// Re-check directly after device-owner/Keychain authentication so a
  /// reconciliation, lock, background event, kind transition, or deletion
  /// between prompt presentation and derivation cannot retain authority.
  private func seedChildDerivationAdmissionIsCurrent(
    _ token: IOSSeedChildDerivationAdmissionToken,
    vaultId: String,
    derivationPath: String
  ) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return token.vaultId == vaultId &&
      reconciliationEpoch.mayPublish(epoch: token.epoch) &&
      latestAdmittedVaultTypes[vaultId] == "seed" &&
      !latestDeletingVaultIds.contains(vaultId) &&
      !latestAdmittedSigners.contains(where: {
        $0.vaultId == vaultId && $0.derivationPath == derivationPath
      })
  }

  private func currentDeleteAuthorizationGeneration() -> Int {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return deleteAuthorizationGeneration
  }

  private func retainDeleteAuthorization(_ vaultId: String, generation: Int) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    guard generation == deleteAuthorizationGeneration else { return false }
    pendingDeleteAuthorization = PendingDeleteAuthorization(
      vaultId: vaultId,
      authorizedAt: Date()
    )
    return true
  }

  /// A device-owner authentication is native-only, exact-vault, one-use, and
  /// wiped on lifecycle/lock. It is never represented by a JavaScript token.
  private func consumeDeleteAuthorization() -> String? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let authorization = pendingDeleteAuthorization
    pendingDeleteAuthorization = nil
    guard let authorization,
      Date().timeIntervalSince(authorization.authorizedAt) >= 0,
      Date().timeIntervalSince(authorization.authorizedAt) <= Self.deleteAuthorizationTTL
    else { return nil }
    return authorization.vaultId
  }

  private func clearDeleteAuthorizations() {
    recoverableVaultIdsMonitor.lock()
    deleteAuthorizationGeneration &+= 1
    pendingDeleteAuthorization = nil
    recoverableVaultIdsMonitor.unlock()
  }

  private struct PendingDeleteAuthorization {
    let vaultId: String
    let authorizedAt: Date
  }

  private func signingAdmission(
    vaultId: String,
    accountType: String,
    address: String,
    derivationPath: String?
  ) -> IOSSigningAdmissionToken? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let signer = IOSAdmittedVaultRecord(
      vaultId: vaultId, accountType: accountType,
      address: address.lowercased(), derivationPath: derivationPath
    )
    guard latestSelectedSigner == signer else { return nil }
    return IOSSigningAdmissionToken(epoch: reconciliationEpoch.epoch, signer: signer)
  }

  private func signingAdmissionIsCurrent(_ token: IOSSigningAdmissionToken) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return reconciliationEpoch.mayPublish(epoch: token.epoch) &&
      latestSelectedSigner == token.signer
  }

  private func isLatestPendingBackupVaultId(_ vaultId: String) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    return latestPendingBackupVaultIds.contains(vaultId)
  }

  /// Returns the pending-backup warning state from the same lock acquisition
  /// that admits the exact signer tuple, so UI cannot combine two cache epochs.
  private func nativeTransferAdmission(
    for request: IOSNativeTransferRequest
  ) -> IOSNativeTransferAdmissionToken? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let signer = IOSAdmittedVaultRecord(
      vaultId: request.signer.vaultId,
      accountType: request.signer.accountType,
      address: request.signer.address.lowercased(),
      derivationPath: request.signer.derivationPath
    )
    let requestedAuthority = IOSSelectedChainAuthority([
      "chainId": request.chain.id,
      "configFingerprint": request.configFingerprint,
    ])
    guard latestSelectedSigner == signer,
      let requestedAuthority,
      requestedAuthority == latestSelectedChainAuthority
    else { return nil }
    return IOSNativeTransferAdmissionToken(
      epoch: reconciliationEpoch.epoch,
      signer: signer,
      pendingBackup: latestPendingBackupVaultIds.contains(request.signer.vaultId),
      selectedChainAuthority: requestedAuthority
    )
  }

  private func walletCallReviewAdmissionIsCurrent(
    _ request: IOSWalletCallBundleReviewRequest
  ) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    guard reconciliationEpoch.mayPublish(epoch: reconciliationEpoch.epoch),
      let selected = latestSelectedSigner,
      request.signerId == "local:\(selected.vaultId):\(selected.address)",
      request.signerAddress.lowercased() == selected.address,
      latestSelectedChainAuthority?.chainId == request.chainId
    else { return false }
    return true
  }

  private func nativeTransferAdmissionIsCurrent(
    _ token: IOSNativeTransferAdmissionToken,
    for request: IOSNativeTransferRequest
  ) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let candidate = IOSAdmittedVaultRecord(
      vaultId: request.signer.vaultId,
      accountType: request.signer.accountType,
      address: request.signer.address.lowercased(),
      derivationPath: request.signer.derivationPath
    )
    return candidate == token.signer &&
      reconciliationEpoch.mayPublish(epoch: token.epoch) &&
      request.chain.id == token.selectedChainAuthority.chainId &&
      request.configFingerprint == token.selectedChainAuthority.configFingerprint &&
      latestSelectedSigner == token.signer &&
      latestSelectedChainAuthority == token.selectedChainAuthority &&
      latestPendingBackupVaultIds.contains(request.signer.vaultId) == token.pendingBackup
  }

  private func erc20TransferAdmission(
    for request: IOSErc20TransferReviewRequest
  ) -> IOSErc20TransferAdmissionToken? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let signer = IOSAdmittedVaultRecord(
      vaultId: request.signerRecord.vaultId,
      accountType: request.signerRecord.accountType,
      address: request.signerRecord.address.lowercased(),
      derivationPath: request.signerRecord.derivationPath
    )
    let authority = IOSSelectedChainAuthority([
      "chainId": request.chain.id,
      "configFingerprint": request.configFingerprint,
    ])
    guard latestSelectedSigner == signer, let authority,
      authority == latestSelectedChainAuthority
    else { return nil }
    return IOSErc20TransferAdmissionToken(
      epoch: reconciliationEpoch.epoch,
      signer: signer,
      pendingBackup: latestPendingBackupVaultIds.contains(request.signerRecord.vaultId),
      selectedChainAuthority: authority
    )
  }

  private func erc20TransferAdmissionIsCurrent(
    _ token: IOSErc20TransferAdmissionToken,
    for request: IOSErc20TransferReviewRequest
  ) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let signer = IOSAdmittedVaultRecord(
      vaultId: request.signerRecord.vaultId,
      accountType: request.signerRecord.accountType,
      address: request.signerRecord.address.lowercased(),
      derivationPath: request.signerRecord.derivationPath
    )
    return reconciliationEpoch.mayPublish(epoch: token.epoch) && signer == token.signer &&
      request.chain.id == token.selectedChainAuthority.chainId &&
      request.configFingerprint == token.selectedChainAuthority.configFingerprint &&
      latestSelectedSigner == token.signer &&
      latestSelectedChainAuthority == token.selectedChainAuthority &&
      latestPendingBackupVaultIds.contains(request.signerRecord.vaultId) == token.pendingBackup
  }

  private func contractCallAdmission(
    for request: IOSContractCallRequest
  ) -> IOSContractCallAdmissionToken? {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let signer = IOSAdmittedVaultRecord(
      vaultId: request.signer.vaultId, accountType: request.signer.accountType,
      address: request.signer.address.lowercased(), derivationPath: request.signer.derivationPath
    )
    let requestedAuthority = IOSSelectedChainAuthority([
      "chainId": request.chain.id,
      "configFingerprint": request.configFingerprint,
    ])
    guard latestSelectedSigner == signer,
      let requestedAuthority,
      requestedAuthority == latestSelectedChainAuthority
    else { return nil }
    return IOSContractCallAdmissionToken(
      epoch: reconciliationEpoch.epoch, signer: signer,
      pendingBackup: latestPendingBackupVaultIds.contains(request.signer.vaultId),
      selectedChainAuthority: requestedAuthority
    )
  }

  private func contractCallAdmissionIsCurrent(
    _ token: IOSContractCallAdmissionToken,
    for request: IOSContractCallRequest
  ) -> Bool {
    recoverableVaultIdsMonitor.lock()
    defer { recoverableVaultIdsMonitor.unlock() }
    let candidate = IOSAdmittedVaultRecord(
      vaultId: request.signer.vaultId, accountType: request.signer.accountType,
      address: request.signer.address.lowercased(), derivationPath: request.signer.derivationPath
    )
    return candidate == token.signer && reconciliationEpoch.mayPublish(epoch: token.epoch) &&
      request.chain.id == token.selectedChainAuthority.chainId &&
      request.configFingerprint == token.selectedChainAuthority.configFingerprint &&
      latestSelectedSigner == token.signer &&
      latestSelectedChainAuthority == token.selectedChainAuthority &&
      latestPendingBackupVaultIds.contains(request.signer.vaultId) == token.pendingBackup
  }
}
