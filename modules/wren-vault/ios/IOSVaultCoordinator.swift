import Foundation
import LocalAuthentication

enum IOSVaultCoordinatorFailure {
  case busy
  case cancelled
  case cleanupFailed
  case crypto(IOSVaultCryptoFailure)
  case core(IOSNativeCoreFailure)
  case storage(IOSVaultStorageFailure)
}

enum IOSVaultCreateResult {
  case stored(vaultId: String)
  case failed(IOSVaultCoordinatorFailure)
}

/// Public metadata produced as part of a successful, durable native admission.
/// It deliberately contains no mnemonic, private key, ciphertext, or keychain
/// material.
enum IOSVaultCreateAndDeriveResult {
  case stored(vaultId: String, address: Data)
  case failed(IOSVaultCoordinatorFailure)
}

enum IOSVaultDeleteResult {
  case deleted
  case missing
  case failed(IOSVaultCoordinatorFailure)
}

enum IOSVaultReconciliationFailure {
  case busy
  case invalidAdmittedVaultId
  case crypto(IOSVaultCryptoFailure)
  case storage(IOSVaultStorageFailure)
}

struct IOSVaultReconciliationReport {
  let admittedVaultIds: Set<String>
  /// Complete canonical finals only.
  let envelopeVaultIds: Set<String>
  /// Canonical finals and deterministic stage artifacts.
  let envelopeArtifactVaultIds: Set<String>
  let keyVaultIds: Set<String>
  /// Complete, unadmitted pairs remain intact for public metadata recovery.
  let recoverableVaultIds: Set<String>
  /// Keys removed only after both inventories completed and proved no owned
  /// envelope final or stage exists for the unadmitted vault ID.
  let removedKeyOnlyVaultIds: Set<String>
}

/// Public account metadata identified entirely inside one authenticated
/// decrypted-plaintext scope. No recovery material is returned.
struct IOSVaultIdentifiedAccount {
  let accountType: String
  let address: Data
  let derivationPath: String?
}

enum IOSVaultReconciliationResult {
  case reconciled(IOSVaultReconciliationReport)
  case failed(IOSVaultReconciliationFailure)
}

enum IOSVaultOpenResult<T> {
  case opened(T)
  case failed(IOSVaultCoordinatorFailure)
}

/// The seed-child derivation boundary distinguishes an admission change from
/// a core failure so callers can fail closed without deriving after authority
/// has been withdrawn.
enum IOSVaultSeedChildDerivationOperationResult {
  case derived(Data)
  case unavailable
  case failed(IOSNativeCoreFailure)
}

enum IOSVaultPersonalSignOperationResult {
  case signed(IOSNativeSecret)
  case expired
  case reviewRequired
  case accountMismatch
  case failed(IOSNativeCoreFailure)
}

enum IOSVaultNativeTransferOperationResult {
  case signed(raw: Data, hash: Data)
  case expired
  case reviewRequired
  case accountMismatch
  case failed(IOSNativeCoreFailure)
}

enum IOSVaultErc20TransferOperationResult {
  case signed(raw: Data, hash: Data, signer: Data)
  case expired
  case reviewRequired
  case accountMismatch
  case failed(IOSNativeCoreFailure)
}

enum IOSVaultContractCallOperationResult {
  case signed(Data)
  case expired
  case reviewRequired
  case accountMismatch
  case failed(IOSNativeCoreFailure)
}

enum IOSVaultEip7702RevocationOperationResult {
  case signed(raw: Data, hash: Data, signer: Data, authorization: Data)
  case expired
  case reviewRequired
  case accountMismatch
  case failed(IOSNativeCoreFailure)
}

/// Dedicated same-nonce type-2 replacement evidence. It deliberately has no
/// submit/broadcast field or coordinator authority beyond signing the exact
/// Rust-derived replacement digest.
enum IOSVaultEip1559ReplacementOperationResult {
  case signed(raw: Data, hash: Data, signer: Data)
  case expired
  case reviewRequired
  case accountMismatch
  case failed(IOSNativeCoreFailure)
}

private final class IOSVaultOperationToken {
  let authenticationContext: LAContext
  private let monitor = NSLock()
  private var cancelled = false

  init(authenticationContext: LAContext? = nil) {
    self.authenticationContext = authenticationContext ?? LAContext()
  }

  var isCancelled: Bool {
    monitor.lock()
    defer { monitor.unlock() }
    return cancelled
  }

  func markCancelled() {
    monitor.lock()
    cancelled = true
    monitor.unlock()
  }

  func invalidateAuthentication() {
    authenticationContext.invalidate()
  }
}

/**
 * Serializes native vault operations, scopes authentication, and commits only ciphertext.
 * This class is intentionally unreachable from the Expo module.
 */
final class IOSVaultCoordinator: @unchecked Sendable {
  private let cryptography = IOSVaultCryptography()
  private let store: IOSVaultEnvelopeStore
  private let monitor = NSLock()
  private var state = State.idle

  init(fileManager: FileManager = .default) throws {
    store = try IOSVaultEnvelopeStore(fileManager: fileManager)
  }

  func create(
    policy: IOSVaultAccessPolicy,
    plaintext: IOSNativeSecret,
    authenticationReason: String
  ) -> IOSVaultCreateResult {
    plaintext.consume { secret in
      create(
        policy: policy,
        plaintext: secret,
        authenticationReason: authenticationReason
      )
    }
  }

  /// Derives the initial public account from a short-lived duplicate, then
  /// encrypts the original plaintext. Derivation consumes and clears its copy;
  /// encryption consumes and clears the original. This avoids a second
  /// Keychain authentication and never routes a secret through JavaScript.
  func createAndDerive(
    policy: IOSVaultAccessPolicy,
    plaintext: IOSNativeSecret,
    authenticationReason: String,
    path: Data
  ) -> IOSVaultCreateAndDeriveResult {
    let derivationCopy = plaintext.duplicate()
    let derivation: IOSCorePublicBytesResult = derivationCopy.consume { copy in
      path.withUnsafeBytes { pathBytes in
        IOSVaultSecretOperations.deriveEvmAddress(plaintext: copy, path: pathBytes)
      }
    }
    let address: Data
    switch derivation {
    case .failed(let failure):
      plaintext.close()
      return .failed(.core(failure))
    case .ready(let derived):
      address = derived
    }

    switch create(
      policy: policy,
      plaintext: plaintext,
      authenticationReason: authenticationReason
    ) {
    case .stored(let vaultId):
      return .stored(vaultId: vaultId, address: address)
    case .failed(let failure):
      return .failed(failure)
    }
  }

  /** Imported plaintext is committed only if the exact reconciliation epoch remains current after auth. */
  func createImportedKeystore(
    plaintext: IOSNativeSecret,
    authenticationReason: String,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultCreateResult {
    plaintext.consume { secret in
      create(
        policy: .userPresence,
        plaintext: secret,
        authenticationReason: authenticationReason,
        finalValidation: finalValidation
      )
    }
  }

  private func create(
    policy: IOSVaultAccessPolicy,
    plaintext: UnsafeMutableRawBufferPointer,
    authenticationReason: String,
    finalValidation: (() -> Bool)? = nil
  ) -> IOSVaultCreateResult {
    guard let token = beginCreating() else {
      wipe(plaintext)
      return .failed(.busy)
    }
    defer { finish(token: token) }
    guard !token.isCancelled else {
      wipe(plaintext)
      return .failed(.cancelled)
    }

    switch cryptography.createKey(policy: policy) {
    case .failed(let failure):
      wipe(plaintext)
      return .failed(.crypto(failure))
    case .created(let vaultId):
      guard !token.isCancelled else {
        wipe(plaintext)
        return cleanup(vaultId: vaultId, original: .cancelled)
      }
      let encryption = cryptography.encrypt(
        vaultId: vaultId,
        plaintext: plaintext,
        authenticationReason: authenticationReason,
        authenticationContext: token.authenticationContext
      )
      switch encryption {
      case .failed(let failure):
        return cleanup(vaultId: vaultId, original: .crypto(failure))
      case .encrypted(let envelope):
        guard finalValidation?() != false else {
          return cleanup(vaultId: vaultId, original: .cancelled)
        }
        guard enterPersistence(token: token) else {
          return cleanup(vaultId: vaultId, original: .cancelled)
        }
        switch store.write(vaultId: vaultId, envelope: envelope) {
        case .stored:
          return .stored(vaultId: vaultId)
        case .failed(.existingEnvelope):
          // The final existed before this create attempt (or appeared before
          // rename), so never delete the pre-existing final or any possibly
          // pre-existing stage while cleaning up this new key.
          return cleanup(vaultId: vaultId, original: .storage(.existingEnvelope))
        case .failed(let failure):
          return cleanup(
            vaultId: vaultId,
            original: .storage(failure),
            removeEnvelope: true
          )
        }
      }
    }
  }

  func deriveEvmAddress(
    vaultId: String,
    authenticationReason: String,
    path: UnsafeRawBufferPointer
  ) -> IOSVaultOpenResult<Data> {
    flattenPublic(
      open(
        vaultId: vaultId,
        authenticationReason: authenticationReason,
        operation: { plaintext in
          IOSVaultSecretOperations.deriveEvmAddress(plaintext: plaintext, path: path)
        }
      )
    )
  }

  /// Derives one public seed child only after the caller's admission is still
  /// current both before the Keychain open and after device-owner
  /// authentication. The supplied context is the fresh native-only context
  /// that performed that authentication, so the Keychain open cannot silently
  /// use a separate or retained authorization.
  func deriveSeedChildEvmAddress(
    vaultId: String,
    authenticationReason: String,
    authenticationContext: LAContext,
    path: Data,
    preOpenValidation: @escaping () -> Bool,
    postAuthenticationValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultSeedChildDerivationOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      authenticationContext: authenticationContext,
      preOpenResult: {
        preOpenValidation() ? nil : .unavailable
      },
      operation: { plaintext in
        guard postAuthenticationValidation() else { return .unavailable }
        let core: IOSCorePublicBytesResult = path.withUnsafeBytes { pathBytes in
          IOSVaultSecretOperations.deriveEvmAddress(plaintext: plaintext, path: pathBytes)
        }
        switch core {
        case .ready(let address): return .derived(address)
        case .failed(let failure): return .failed(failure)
        }
      },
      discard: { result in
        if case .derived(var address) = result {
          address.resetBytes(in: 0..<address.count)
          address.removeAll(keepingCapacity: false)
        }
      }
    )
  }

  func signEvmDigest(
    vaultId: String,
    authenticationReason: String,
    path: UnsafeRawBufferPointer,
    digest: UnsafeRawBufferPointer
  ) -> IOSVaultOpenResult<Data> {
    flattenPublic(
      open(
        vaultId: vaultId,
        authenticationReason: authenticationReason,
        operation: { plaintext in
          IOSVaultSecretOperations.signEvmDigest(
            plaintext: plaintext,
            path: path,
            digest: digest
          )
        }
      )
    )
  }

  /// Authenticates, revalidates the selected account, hashes the exact public
  /// message bytes, signs, and verifies recovery inside one plaintext scope.
  func personalSign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    message: Data,
    expectedAddress: Data,
    expiresAt: Int64,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultPersonalSignOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      operation: { plaintext in
        self.personalSign(
          plaintext: plaintext,
          path: path,
          message: message,
          expectedAddress: expectedAddress,
          expiresAt: expiresAt,
          finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(let signature) = result { signature.close() }
      }
    )
  }

  /// Signs a digest produced by the native EIP-712 V4 analyser.  The caller's
  /// final validation runs only after Keychain authentication has opened the
  /// vault and immediately before the consuming signing operation.
  func eip712V4Sign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    digest: Data,
    expectedAddress: Data,
    expiresAt: Int64,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultPersonalSignOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      operation: { plaintext in
        self.eip712V4Sign(
          plaintext: plaintext,
          path: path,
          digest: digest,
          expectedAddress: expectedAddress,
          expiresAt: expiresAt,
          finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(let signature) = result { signature.close() }
      }
    )
  }

  /// Dedicated legacy V3 digest path. Its validation closure reruns only the V3 analyzer.
  func eip712V3Sign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    digest: Data,
    expectedAddress: Data,
    expiresAt: Int64,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultPersonalSignOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      operation: { plaintext in
        self.eip712V3Sign(
          plaintext: plaintext,
          path: path,
          digest: digest,
          expectedAddress: expectedAddress,
          expiresAt: expiresAt,
          finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(let signature) = result { signature.close() }
      }
    )
  }

  /// Re-derives the exact signer, reruns Rust analysis over the retained
  /// unsigned envelope, signs only the Rust digest, and lets Rust attach and
  /// recover the signature inside one freshly authenticated plaintext scope.
  func nativeTransferSign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    request: IOSNativeTransferRequest,
    reviewedAnalysis: IOSNativeTransferAnalysis,
    preOpenValidation: @escaping () -> Bool,
    willAuthenticate: @escaping () -> Void,
    didAuthenticate: @escaping () -> Void,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultNativeTransferOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      preOpenResult: {
        let nowMs = Self.nowMilliseconds
        switch IOSNativeTransferOpenPolicy.decide(
          nowMs: nowMs,
          expiresAtMs: request.evidenceExpiresAtMs,
          boundaryIsCurrent: nowMs < request.evidenceExpiresAtMs && preOpenValidation()
        ) {
        case .proceed: return nil
        case .expired: return .expired
        case .reviewRequired: return .reviewRequired
        }
      },
      willAuthenticate: willAuthenticate,
      didAuthenticate: didAuthenticate,
      operation: { plaintext in
        self.nativeTransferSign(
          plaintext: plaintext,
          path: path,
          request: request,
          reviewedAnalysis: reviewedAnalysis,
          finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(var raw, var hash) = result {
          // Public transaction evidence in value-semantic Data: best-effort
          // overwrite only, not a deterministic wipe guarantee.
          raw.resetBytes(in: 0..<raw.count)
          raw.removeAll(keepingCapacity: false)
          hash.resetBytes(in: 0..<hash.count)
          hash.removeAll(keepingCapacity: false)
        }
      }
    )
  }

  func erc20TransferSign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    request: IOSErc20TransferReviewRequest,
    reviewedFacts: IOSErc20TransferReviewFacts,
    preOpenValidation: @escaping () -> Bool,
    willAuthenticate: @escaping () -> Void,
    didAuthenticate: @escaping () -> Void,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultErc20TransferOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      preOpenResult: {
        let nowMs = Self.nowMilliseconds
        if nowMs >= request.expiresAtMs { return .expired }
        return preOpenValidation() ? nil : .reviewRequired
      },
      willAuthenticate: willAuthenticate,
      didAuthenticate: didAuthenticate,
      operation: { plaintext in
        self.erc20TransferSign(
          plaintext: plaintext, path: path, request: request,
          reviewedFacts: reviewedFacts, finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(var raw, var hash, var signer) = result {
          raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count); signer.resetBytes(in: 0..<signer.count)
        }
      }
    )
  }

  /// Opens the vault only after the controller's admission token is current,
  /// then re-derives, reanalyzes, signs the Rust digest, and finalizes through
  /// the independent contract-call core profile.
  func contractCallSign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    request: IOSContractCallRequest,
    reviewedAnalysis: IOSContractCallAnalysis,
    preOpenValidation: @escaping () -> Bool,
    willAuthenticate: @escaping () -> Void,
    didAuthenticate: @escaping () -> Void,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultContractCallOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      preOpenResult: {
        let now = Self.nowMilliseconds
        switch IOSContractCallOpenPolicy.decide(
          nowMs: now, expiresAtMs: request.evidenceExpiresAtMs,
          boundaryIsCurrent: now < request.evidenceExpiresAtMs && preOpenValidation()
        ) {
        case .proceed: return nil
        case .expired: return .expired
        case .reviewRequired: return .reviewRequired
        }
      },
      willAuthenticate: willAuthenticate,
      didAuthenticate: didAuthenticate,
      operation: { plaintext in
        self.contractCallSign(
          plaintext: plaintext, path: path, request: request,
          reviewedAnalysis: reviewedAnalysis, finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(var raw) = result {
          raw.resetBytes(in: 0..<raw.count); raw.removeAll(keepingCapacity: false)
        }
      }
    )
  }

  /// Dedicated two-signature EIP-7702 revocation. The type-4 parser and
  /// finalizer remain the only code allowed to construct this transaction.
  func eip7702RevocationSign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    request: IOSEip7702RevocationRequest,
    reviewedAnalysis: IOSEip7702RevocationAnalysis,
    preOpenValidation: @escaping () -> Bool,
    willAuthenticate: @escaping () -> Void,
    didAuthenticate: @escaping () -> Void,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultEip7702RevocationOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      preOpenResult: {
        guard IOSEip7702RevocationRequestParser.currentTimeMs < request.evidenceExpiresAtMs,
          preOpenValidation() else { return .reviewRequired }
        return nil
      },
      willAuthenticate: willAuthenticate,
      didAuthenticate: didAuthenticate,
      operation: { plaintext in
        self.eip7702RevocationSign(
          plaintext: plaintext, path: path, request: request,
          reviewedAnalysis: reviewedAnalysis, finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(var raw, var hash, var signer, var authorization) = result {
          raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count)
          signer.resetBytes(in: 0..<signer.count); authorization.resetBytes(in: 0..<authorization.count)
        }
      }
    )
  }

  /// Re-runs the dedicated parent/replacement analyzer in the fresh
  /// authenticated plaintext scope, signs only its replacement digest, then
  /// lets the same core pair finalizer enforce the native review commitment.
  /// This method does not broadcast or return any submission authority.
  func eip1559ReplacementSign(
    vaultId: String,
    authenticationReason: String,
    path: Data,
    request: IOSEip1559ReplacementRequest,
    reviewedAnalysis: IOSEip1559ReplacementAnalysis,
    preOpenValidation: @escaping () -> Bool,
    willAuthenticate: @escaping () -> Void,
    didAuthenticate: @escaping () -> Void,
    finalValidation: @escaping () -> Bool
  ) -> IOSVaultOpenResult<IOSVaultEip1559ReplacementOperationResult> {
    open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      preOpenResult: {
        guard IOSEip1559ReplacementRequestParser.currentTimeMs < request.evidenceExpiresAtMs,
          preOpenValidation() else { return .reviewRequired }
        return nil
      },
      willAuthenticate: willAuthenticate,
      didAuthenticate: didAuthenticate,
      operation: { plaintext in
        self.eip1559ReplacementSign(
          plaintext: plaintext, path: path, request: request,
          reviewedAnalysis: reviewedAnalysis, finalValidation: finalValidation
        )
      },
      discard: { result in
        if case .signed(var raw, var hash, var signer) = result {
          raw.resetBytes(in: 0..<raw.count); hash.resetBytes(in: 0..<hash.count)
          signer.resetBytes(in: 0..<signer.count)
        }
      }
    )
  }

  private func eip7702RevocationSign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    request: IOSEip7702RevocationRequest,
    reviewedAnalysis: IOSEip7702RevocationAnalysis,
    finalValidation: () -> Bool
  ) -> IOSVaultEip7702RevocationOperationResult {
    guard IOSEip7702RevocationRequestParser.currentTimeMs < request.evidenceExpiresAtMs else { return .expired }
    guard case .ready(let derived) = deriveFromDuplicate(plaintext: plaintext, path: path),
      derived == request.signerBytes else { return .accountMismatch }
    guard let fresh = IOSEip7702RevocationCoreBridge.analyze(
      template: request.template, authority: request.signerBytes
    ), fresh == reviewedAnalysis, fresh.matches(request),
      finalValidation() else { return .reviewRequired }
    var authDigest = fresh.authorizationDigest
    let authorization: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      authDigest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(plaintext: plaintext, path: pathBytes, digest: digestBytes)
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): authorization = value
    }
    defer { authorization.close(); authDigest.resetBytes(in: 0..<authDigest.count) }
    let authBytes = authorization.withUnsafeBytes { bytes in Data(bytes: bytes.baseAddress!, count: bytes.count) }
    guard finalValidation(),
      let outerDigest = IOSEip7702RevocationCoreBridge.outerDigest(
        template: request.template, authority: request.signerBytes, authorization: authBytes
      ) else { return .reviewRequired }
    let outer: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      outerDigest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(plaintext: plaintext, path: pathBytes, digest: digestBytes)
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): outer = value
    }
    defer { outer.close() }
    guard finalValidation(), let finalized = IOSEip7702RevocationCoreBridge.finalize(
      template: request.template, authority: request.signerBytes,
      authorization: authBytes, outer: outer
    ), finalized.signer == request.signerBytes,
      finalized.authorization == request.signerBytes else { return .accountMismatch }
    return .signed(raw: finalized.raw, hash: finalized.hash,
      signer: finalized.signer, authorization: finalized.authorization)
  }

  private func eip1559ReplacementSign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    request: IOSEip1559ReplacementRequest,
    reviewedAnalysis: IOSEip1559ReplacementAnalysis,
    finalValidation: () -> Bool
  ) -> IOSVaultEip1559ReplacementOperationResult {
    guard IOSEip1559ReplacementRequestParser.currentTimeMs < request.evidenceExpiresAtMs else { return .expired }
    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure): return .failed(failure)
    case .ready(let address): derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == request.admission.signer else { return .accountMismatch }

    guard let fresh = IOSEip1559ReplacementCoreBridge.analyze(request),
      fresh == reviewedAnalysis,
      fresh.parentSigner == request.admission.signer,
      fresh.chainId == request.admission.chainId,
      IOSEip1559ReplacementRequestParser.currentTimeMs < request.evidenceExpiresAtMs,
      finalValidation()
    else { return .reviewRequired }
    var rerun = fresh
    defer { rerun.clearBuffers() }

    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      rerun.replacementDigest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext, path: pathBytes, digest: digestBytes
        )
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): signature = value
    }
    defer { signature.close() }

    guard IOSEip1559ReplacementRequestParser.currentTimeMs < request.evidenceExpiresAtMs,
      finalValidation(),
      var finalized = IOSEip1559ReplacementCoreBridge.finalize(
        request: request, analysis: rerun, signature: signature
      )
    else { return .reviewRequired }
    defer { finalized.clearBuffers() }
    guard finalized.signer == request.admission.signer, finalized.signer == derivedAddress,
      IOSEip1559ReplacementRequestParser.currentTimeMs < request.evidenceExpiresAtMs,
      finalValidation()
    else { return .accountMismatch }
    let raw = finalized.raw; let hash = finalized.hash; let signer = finalized.signer
    finalized.raw.removeAll(keepingCapacity: false); finalized.hash.removeAll(keepingCapacity: false)
    finalized.signer.removeAll(keepingCapacity: false)
    return .signed(raw: raw, hash: hash, signer: signer)
  }

  func exportMnemonic(
    vaultId: String,
    authenticationReason: String
  ) -> IOSVaultOpenResult<IOSNativeSecret> {
    flattenRecovery(
      open(
        vaultId: vaultId,
        authenticationReason: authenticationReason,
        operation: IOSVaultSecretOperations.exportMnemonic,
        discard: discardRecovery
      )
    )
  }

  func exportPrivateKey(
    vaultId: String,
    authenticationReason: String
  ) -> IOSVaultOpenResult<IOSNativeSecret> {
    flattenRecovery(
      open(
        vaultId: vaultId,
        authenticationReason: authenticationReason,
        operation: IOSVaultSecretOperations.exportPrivateKey,
        discard: discardRecovery
      )
    )
  }

  /// Deletes the ciphertext before its wrapping key so cleanup cannot strand recoverable data.
  func deleteVault(vaultId: String) -> IOSVaultDeleteResult {
    guard beginDeleting() else {
      return .failed(.busy)
    }
    defer { finishDeleting() }

    let recordExisted: Bool
    switch store.delete(vaultId: vaultId) {
    case .failed(let failure):
      return .failed(.storage(failure))
    case .deleted:
      recordExisted = true
    case .missing:
      recordExisted = false
    }

    switch cryptography.deleteKey(vaultId: vaultId) {
    case .failed(let failure):
      return .failed(.crypto(failure))
    case .deleted:
      return .deleted
    case .missing:
      return recordExisted ? .deleted : .missing
    }
  }

  /// Inventories canonical records and deterministic envelope stages before
  /// deleting only conclusively key-only, unadmitted wrapping keys.
  /// This operation is intentionally internal and is not exposed through Expo.
  func reconcile(admittedVaultIds: Set<String>) -> IOSVaultReconciliationResult {
    guard admittedVaultIds.allSatisfy(IOSVaultCryptography.isValidVaultId) else {
      return .failed(.invalidAdmittedVaultId)
    }
    guard beginReconciling() else {
      return .failed(.busy)
    }
    defer { finishReconciling() }

    let envelopeVaultIds: Set<String>
    let envelopeArtifactVaultIds: Set<String>
    switch store.listVaultIds() {
    case .failed(let failure):
      return .failed(.storage(failure))
    case .listed(let inventory):
      envelopeVaultIds = inventory.readableVaultIds
      envelopeArtifactVaultIds = inventory.artifactVaultIds
    }

    let keyVaultIds: Set<String>
    switch cryptography.listKeyVaultIds() {
    case .failed(let failure):
      return .failed(.crypto(failure))
    case .listed(let vaultIds):
      keyVaultIds = vaultIds
    }

    let recoverableVaultIds = envelopeVaultIds
      .intersection(keyVaultIds)
      .subtracting(admittedVaultIds)
    let keyOnlyVaultIds = keyVaultIds
      .subtracting(envelopeArtifactVaultIds)
      .subtracting(admittedVaultIds)
    var removedKeyOnlyVaultIds = Set<String>()
    for vaultId in keyOnlyVaultIds.sorted() {
      switch cryptography.deleteKey(vaultId: vaultId) {
      case .failed(let failure):
        return .failed(.crypto(failure))
      case .deleted:
        removedKeyOnlyVaultIds.insert(vaultId)
      case .missing:
        break
      }
    }
    return .reconciled(
      IOSVaultReconciliationReport(
        admittedVaultIds: admittedVaultIds,
        envelopeVaultIds: envelopeVaultIds,
        envelopeArtifactVaultIds: envelopeArtifactVaultIds,
        keyVaultIds: keyVaultIds,
        recoverableVaultIds: recoverableVaultIds,
        removedKeyOnlyVaultIds: removedKeyOnlyVaultIds
      )
    )
  }

  /// Identifies a complete unadmitted vault without exposing its recovery
  /// material. Each core derivation consumes a separately-wiped native copy;
  /// the decrypted original remains only inside `open` and is cleared there.
  func identifyAndDerive(
    vaultId: String,
    authenticationReason: String
  ) -> IOSVaultOpenResult<IOSVaultIdentifiedAccount> {
    let result = open(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      operation: { plaintext in
        self.identifyAndDerive(plaintext: plaintext)
      }
    )
    switch result {
    case .failed(let failure):
      return .failed(failure)
    case .opened(let identification):
      switch identification {
      case .identified(let account):
        return .opened(account)
      case .failed(let failure):
        return .failed(.core(failure))
      }
    }
  }

  private func open<T>(
    vaultId: String,
    authenticationReason: String,
    authenticationContext: LAContext? = nil,
    preOpenResult: (() -> T?)? = nil,
    willAuthenticate: (() -> Void)? = nil,
    didAuthenticate: (() -> Void)? = nil,
    operation: (UnsafeMutableRawBufferPointer) -> T,
    discard: (T) -> Void = { _ in }
  ) -> IOSVaultOpenResult<T> {
    guard let token = beginOpening(authenticationContext: authenticationContext) else {
      return .failed(.busy)
    }
    defer { finish(token: token) }
    guard !token.isCancelled else {
      return .failed(.cancelled)
    }
    if let early = preOpenResult?() {
      return token.isCancelled ? .failed(.cancelled) : .opened(early)
    }
    guard !token.isCancelled else {
      return .failed(.cancelled)
    }

    let envelope: Data
    switch store.read(vaultId: vaultId) {
    case .missing:
      return .failed(.crypto(.keyUnavailable))
    case .failed(let failure):
      return .failed(.storage(failure))
    case .found(let found):
      envelope = found
    }
    guard !token.isCancelled else {
      return .failed(.cancelled)
    }

    willAuthenticate?()
    guard !token.isCancelled else {
      return .failed(.cancelled)
    }
    let result = cryptography.withDecryptedPlaintext(
      envelope: envelope,
      authenticationReason: authenticationReason,
      authenticationContext: token.authenticationContext
    ) { plaintext in
      guard !token.isCancelled else { return OperationOutput<T>.cancelled }
      didAuthenticate?()
      guard !token.isCancelled else { return OperationOutput<T>.cancelled }
      let value = operation(plaintext)
      if token.isCancelled {
        discard(value)
        return .cancelled
      }
      return .value(value)
    }
    switch result {
    case .failed(let failure):
      return token.isCancelled ? .failed(.cancelled) : .failed(.crypto(failure))
    case .opened(let output):
      switch output {
      case .cancelled:
        return .failed(.cancelled)
      case .value(let value):
        return .opened(value)
      }
    }
  }

  /// Cancels pending Keychain authentication and rejects any not-yet-committed operation.
  func lock() {
    let token: IOSVaultOperationToken? = withLock {
      switch state {
      case .creating(let current), .opening(let current):
        current.markCancelled()
        return current
      case .persisting, .deleting, .reconciling, .idle:
        return nil
      }
    }
    token?.invalidateAuthentication()
  }

  /// Narrow cancellation used only after an exact replacement-flow identity
  /// match. Unlike `lock`, it cannot cancel a create operation or any later
  /// vault activity; it only invalidates the currently authenticated opening.
  func cancelCurrentOpening() {
    let token: IOSVaultOperationToken? = withLock {
      guard case .opening(let current) = state else { return nil }
      current.markCancelled()
      return current
    }
    token?.invalidateAuthentication()
  }

  private func beginCreating() -> IOSVaultOperationToken? {
    withLock {
      guard case .idle = state else { return nil }
      let token = IOSVaultOperationToken()
      state = .creating(token)
      return token
    }
  }

  private func beginOpening(authenticationContext: LAContext? = nil) -> IOSVaultOperationToken? {
    withLock {
      guard case .idle = state else { return nil }
      let token = IOSVaultOperationToken(authenticationContext: authenticationContext)
      state = .opening(token)
      return token
    }
  }

  private func beginDeleting() -> Bool {
    withLock {
      guard case .idle = state else { return false }
      state = .deleting
      return true
    }
  }

  private func beginReconciling() -> Bool {
    withLock {
      guard case .idle = state else { return false }
      state = .reconciling
      return true
    }
  }

  private func finishDeleting() {
    withLock {
      guard case .deleting = state else { return }
      state = .idle
    }
  }

  private func finishReconciling() {
    withLock {
      guard case .reconciling = state else { return }
      state = .idle
    }
  }

  private func enterPersistence(token: IOSVaultOperationToken) -> Bool {
    withLock {
      guard case .creating(let current) = state,
        current === token,
        !token.isCancelled
      else { return false }
      state = .persisting(token)
      return true
    }
  }

  private func finish(token: IOSVaultOperationToken) {
    withLock {
      switch state {
      case .creating(let current) where current === token:
        state = .idle
      case .opening(let current) where current === token:
        state = .idle
      case .persisting(let current) where current === token:
        state = .idle
      default:
        break
      }
    }
  }

  private func cleanup(
    vaultId: String,
    original: IOSVaultCoordinatorFailure,
    removeEnvelope: Bool = false
  ) -> IOSVaultCreateResult {
    if removeEnvelope,
      case .failed = store.delete(vaultId: vaultId)
    {
      return .failed(.cleanupFailed)
    }
    if case .failed = cryptography.deleteKey(vaultId: vaultId) {
      return .failed(.cleanupFailed)
    }
    return .failed(original)
  }

  private func flattenPublic(
    _ result: IOSVaultOpenResult<IOSCorePublicBytesResult>
  ) -> IOSVaultOpenResult<Data> {
    switch result {
    case .failed(let failure):
      return .failed(failure)
    case .opened(let core):
      switch core {
      case .failed(let failure):
        return .failed(.core(failure))
      case .ready(let bytes):
        return .opened(bytes)
      }
    }
  }

  private func identifyAndDerive(
    plaintext: UnsafeMutableRawBufferPointer
  ) -> IOSVaultIdentificationResult {
    let seedResult = deriveFromDuplicate(plaintext: plaintext, path: Self.seedPath)
    if case .ready(let address) = seedResult {
      return .identified(
        IOSVaultIdentifiedAccount(
          accountType: "seed",
          address: address,
          derivationPath: Self.seedPathText
        )
      )
    }

    let privateKeyResult = deriveFromDuplicate(plaintext: plaintext, path: Data())
    if case .ready(let address) = privateKeyResult {
      return .identified(
        IOSVaultIdentifiedAccount(
          accountType: "private-key",
          address: address,
          derivationPath: nil
        )
      )
    }
    if case .failed(let failure) = privateKeyResult {
      return .failed(failure)
    }
    // `IOSCorePublicBytesResult` is exhaustive, but preserve a non-secret
    // failure path if a future variant is added.
    return .failed(IOSNativeCoreFailure(status: 1))
  }

  private func deriveFromDuplicate(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data
  ) -> IOSCorePublicBytesResult {
    let duplicate = IOSNativeSecret.duplicate(
      from: UnsafeRawBufferPointer(start: plaintext.baseAddress, count: plaintext.count)
    )
    return duplicate.consume { copiedPlaintext in
      path.withUnsafeBytes { pathBytes in
        IOSVaultSecretOperations.deriveEvmAddress(
          plaintext: copiedPlaintext,
          path: pathBytes
        )
      }
    }
  }

  private func personalSign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    message: Data,
    expectedAddress: Data,
    expiresAt: Int64,
    finalValidation: () -> Bool
  ) -> IOSVaultPersonalSignOperationResult {
    guard Self.nowSeconds < expiresAt else { return .expired }

    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure):
      return .failed(failure)
    case .ready(let address):
      derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == expectedAddress else { return .accountMismatch }

    var digest: Data
    switch message.withUnsafeBytes({ IOSVaultSecretOperations.personalSignDigest(message: $0) }) {
    case .failed(let failure):
      return .failed(failure)
    case .ready(let value):
      digest = value
    }
    defer { digest.resetBytes(in: 0..<digest.count) }

    // Authentication and derivation are complete. Recheck request validity and
    // native review state immediately before the consuming signature operation.
    guard Self.nowSeconds < expiresAt else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      digest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext,
          path: pathBytes,
          digest: digestBytes
        )
      }
    }) {
    case .failed(let failure):
      return .failed(failure)
    case .ready(let value):
      signature = value
    }

    var recoveredAddress: Data
    switch digest.withUnsafeBytes({ digestBytes in
      signature.withUnsafeBytes { signatureBytes in
        IOSVaultSecretOperations.recoverEvmAddress(
          digest: digestBytes,
          signature: signatureBytes
        )
      }
    }) {
    case .failed(let failure):
      signature.close()
      return .failed(failure)
    case .ready(let value):
      recoveredAddress = value
    }
    defer { recoveredAddress.resetBytes(in: 0..<recoveredAddress.count) }
    guard recoveredAddress == expectedAddress else {
      signature.close()
      return .accountMismatch
    }
    return .signed(signature)
  }

  private func eip712V4Sign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    digest: Data,
    expectedAddress: Data,
    expiresAt: Int64,
    finalValidation: () -> Bool
  ) -> IOSVaultPersonalSignOperationResult {
    guard Self.nowSeconds < expiresAt, digest.count == 32 else { return .expired }

    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure): return .failed(failure)
    case .ready(let address): derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == expectedAddress else { return .accountMismatch }

    // This is intentionally inside the authenticated decrypted-plaintext
    // scope. It re-runs Rust over the exact retained bytes, not a JS digest.
    guard Self.nowSeconds < expiresAt else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    // The native analyzer may take measurable time for a bounded 32 KiB
    // payload. Do not let expiry cross during its final exact-byte rerun.
    guard Self.nowSeconds < expiresAt else { return .expired }
    // A lifecycle/capture notification can be deferred while authentication is
    // active. Recheck the controller-owned security boundary adjacent to the
    // consuming primitive, not only before analysis.
    guard finalValidation() else { return .reviewRequired }
    guard Self.nowSeconds < expiresAt else { return .expired }

    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      digest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext, path: pathBytes, digest: digestBytes
        )
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): signature = value
    }

    var recoveredAddress: Data
    switch digest.withUnsafeBytes({ digestBytes in
      signature.withUnsafeBytes { signatureBytes in
        IOSVaultSecretOperations.recoverEvmAddress(digest: digestBytes, signature: signatureBytes)
      }
    }) {
    case .failed(let failure):
      signature.close()
      return .failed(failure)
    case .ready(let value): recoveredAddress = value
    }
    defer { recoveredAddress.resetBytes(in: 0..<recoveredAddress.count) }
    guard recoveredAddress == expectedAddress else {
      signature.close()
      return .accountMismatch
    }
    return .signed(signature)
  }

  private func eip712V3Sign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    digest: Data,
    expectedAddress: Data,
    expiresAt: Int64,
    finalValidation: () -> Bool
  ) -> IOSVaultPersonalSignOperationResult {
    guard Self.nowSeconds < expiresAt, digest.count == 32 else { return .expired }

    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure): return .failed(failure)
    case .ready(let address): derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == expectedAddress else { return .accountMismatch }

    // This is intentionally inside the authenticated decrypted-plaintext
    // scope. It re-runs Rust over the exact retained bytes, not a JS digest.
    guard Self.nowSeconds < expiresAt else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    // The native analyzer may take measurable time for a bounded 32 KiB
    // payload. Do not let expiry cross during its final exact-byte rerun.
    guard Self.nowSeconds < expiresAt else { return .expired }
    // A lifecycle/capture notification can be deferred while authentication is
    // active. Recheck the controller-owned security boundary adjacent to the
    // consuming primitive, not only before analysis.
    guard finalValidation() else { return .reviewRequired }
    guard Self.nowSeconds < expiresAt else { return .expired }

    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      digest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext, path: pathBytes, digest: digestBytes
        )
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): signature = value
    }

    var recoveredAddress: Data
    switch digest.withUnsafeBytes({ digestBytes in
      signature.withUnsafeBytes { signatureBytes in
        IOSVaultSecretOperations.recoverEvmAddress(digest: digestBytes, signature: signatureBytes)
      }
    }) {
    case .failed(let failure):
      signature.close()
      return .failed(failure)
    case .ready(let value): recoveredAddress = value
    }
    defer { recoveredAddress.resetBytes(in: 0..<recoveredAddress.count) }
    guard recoveredAddress == expectedAddress else {
      signature.close()
      return .accountMismatch
    }
    return .signed(signature)
  }

  private func nativeTransferSign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    request: IOSNativeTransferRequest,
    reviewedAnalysis: IOSNativeTransferAnalysis,
    finalValidation: () -> Bool
  ) -> IOSVaultNativeTransferOperationResult {
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }

    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure): return .failed(failure)
    case .ready(let address): derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == request.signer.addressBytes else { return .accountMismatch }

    guard let fresh = IOSNativeTransferAnalyzer.analyze(request) else {
      return .failed(IOSNativeCoreFailure(status: 1))
    }
    var rerun = fresh
    defer { rerun.clearBuffers() }
    guard rerun == reviewedAnalysis else { return .reviewRequired }
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }

    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      rerun.digest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext, path: pathBytes, digest: digestBytes
        )
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): signature = value
    }
    defer { signature.close() }

    // Lifecycle/capture work can be deferred during authentication. Keep the
    // expiry and controller-owned security checks immediately adjacent to
    // finalization, and never release bytes after a late cancellation.
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    guard var finalized = IOSNativeTransferFinalizer.finalize(
      unsigned: request.unsignedTransaction,
      signature: signature
    ) else { return .failed(IOSNativeCoreFailure(status: 1)) }
    defer { finalized.clearBuffers() }
    guard finalized.recoveredSigner == request.signer.addressBytes,
      finalized.recoveredSigner == derivedAddress
    else { return .accountMismatch }
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    guard finalValidation() else { return .reviewRequired }

    let raw = finalized.rawTransaction
    let hash = finalized.transactionHash
    finalized.rawTransaction.removeAll(keepingCapacity: false)
    finalized.transactionHash.removeAll(keepingCapacity: false)
    return .signed(raw: raw, hash: hash)
  }

  private func erc20TransferSign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    request: IOSErc20TransferReviewRequest,
    reviewedFacts: IOSErc20TransferReviewFacts,
    finalValidation: () -> Bool
  ) -> IOSVaultErc20TransferOperationResult {
    guard Self.nowMilliseconds < request.expiresAtMs else { return .expired }
    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure): return .failed(failure)
    case .ready(let address): derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == request.signer else { return .accountMismatch }

    let verifier = IOSErc20TransferReviewController(request: request, admissionIsCurrent: finalValidation)
    guard var fresh = verifier.review(nowMs: Self.nowMilliseconds), fresh == reviewedFacts else {
      return .reviewRequired
    }
    defer { fresh.clear() }
    guard Self.nowMilliseconds < request.expiresAtMs, finalValidation() else { return .reviewRequired }
    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      fresh.digest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext, path: pathBytes, digest: digestBytes
        )
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): signature = value
    }
    defer { signature.close() }
    guard Self.nowMilliseconds < request.expiresAtMs, finalValidation(),
      let finalized = IOSErc20TransferCoreBridge.finalize(
        unsigned: request.unsigned, admission: request.admission,
        reviewedCommitment: fresh.commitment, signature: signature
      ), finalized.signer == request.signer, finalized.signer == derivedAddress,
      Self.nowMilliseconds < request.expiresAtMs, finalValidation()
    else { return .reviewRequired }
    return .signed(raw: finalized.rawTransaction, hash: finalized.hash, signer: finalized.signer)
  }

  private func contractCallSign(
    plaintext: UnsafeMutableRawBufferPointer,
    path: Data,
    request: IOSContractCallRequest,
    reviewedAnalysis: IOSContractCallAnalysis,
    finalValidation: () -> Bool
  ) -> IOSVaultContractCallOperationResult {
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    var derivedAddress: Data
    switch deriveFromDuplicate(plaintext: plaintext, path: path) {
    case .failed(let failure): return .failed(failure)
    case .ready(let address): derivedAddress = address
    }
    defer { derivedAddress.resetBytes(in: 0..<derivedAddress.count) }
    guard derivedAddress == request.signer.addressBytes else { return .accountMismatch }

    guard let fresh = IOSContractCallAnalyzer.analyze(request) else {
      return .failed(IOSNativeCoreFailure(status: 1))
    }
    var rerun = fresh
    defer { rerun.clearBuffers() }
    guard rerun == reviewedAnalysis else { return .reviewRequired }
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }

    let signature: IOSNativeSecret
    switch path.withUnsafeBytes({ pathBytes in
      rerun.digest.withUnsafeBytes { digestBytes in
        IOSVaultSecretOperations.signEvmDigestNative(
          plaintext: plaintext, path: pathBytes, digest: digestBytes
        )
      }
    }) {
    case .failed(let failure): return .failed(failure)
    case .ready(let value): signature = value
    }
    defer { signature.close() }

    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    guard var finalized = IOSContractCallFinalizer.finalize(
      request: request, commitment: rerun.reviewCommitment, signature: signature
    ) else { return .failed(IOSNativeCoreFailure(status: 1)) }
    defer { finalized.clearBuffers() }
    guard finalized.signer == request.signer.addressBytes,
      finalized.signer == derivedAddress else { return .accountMismatch }
    guard Self.nowMilliseconds < request.evidenceExpiresAtMs else { return .expired }
    guard finalValidation() else { return .reviewRequired }
    let raw = finalized.raw
    finalized.raw.removeAll(keepingCapacity: false)
    return .signed(raw)
  }

  private func flattenRecovery(
    _ result: IOSVaultOpenResult<IOSCoreRecoveryResult>
  ) -> IOSVaultOpenResult<IOSNativeSecret> {
    switch result {
    case .failed(let failure):
      return .failed(failure)
    case .opened(let core):
      switch core {
      case .failed(let failure):
        return .failed(.core(failure))
      case .ready(let secret):
        return .opened(secret)
      }
    }
  }

  private func discardRecovery(_ result: IOSCoreRecoveryResult) {
    if case .ready(let secret) = result { secret.close() }
  }

  private func wipe(_ plaintext: UnsafeMutableRawBufferPointer) {
    guard let address = plaintext.baseAddress, plaintext.count > 0 else { return }
    _ = wren_core_wipe_secret_buffer(
      address.assumingMemoryBound(to: UInt8.self),
      plaintext.count
    )
  }

  private func withLock<T>(_ operation: () -> T) -> T {
    monitor.lock()
    defer { monitor.unlock() }
    return operation()
  }

  private enum OperationOutput<T> {
    case value(T)
    case cancelled
  }

  private enum IOSVaultIdentificationResult {
    case identified(IOSVaultIdentifiedAccount)
    case failed(IOSNativeCoreFailure)
  }

  private enum State {
    case idle
    case creating(IOSVaultOperationToken)
    case opening(IOSVaultOperationToken)
    case persisting(IOSVaultOperationToken)
    case deleting
    case reconciling
  }

  private static let seedPathText = "m/44'/60'/0'/0/0"
  private static let seedPath = Data(seedPathText.utf8)
  private static var nowSeconds: Int64 {
    Int64(Date().timeIntervalSince1970.rounded(.down))
  }
  private static var nowMilliseconds: Int64 {
    Int64((Date().timeIntervalSince1970 * 1_000).rounded(.down))
  }
}
