package io.github.jorphex.wren.vault

import android.content.Context
import android.os.SystemClock
import android.util.Log
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.Cipher

internal sealed interface AndroidVaultCoordinatorFailure {
  data object Busy : AndroidVaultCoordinatorFailure

  data object InvalidOperation : AndroidVaultCoordinatorFailure

  data object Cancelled : AndroidVaultCoordinatorFailure

  data object CleanupFailed : AndroidVaultCoordinatorFailure

  data class Crypto(val reason: VaultCryptoFailure) : AndroidVaultCoordinatorFailure

  data class Core(val reason: AndroidNativeCoreFailure) : AndroidVaultCoordinatorFailure

  data class Storage(val reason: VaultStorageFailure) : AndroidVaultCoordinatorFailure
}

internal sealed interface AndroidVaultCreateStart {
  data class Authorize(val operation: AndroidVaultCreateAuthorization) : AndroidVaultCreateStart

  data class AuthenticateTimed(val operation: AndroidVaultTimedCreateAuthorization) :
    AndroidVaultCreateStart

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultCreateStart
}

internal sealed interface AndroidVaultOpenStart {
  data class Authorize(val operation: AndroidVaultOpenAuthorization) : AndroidVaultOpenStart

  data class AuthenticateTimed(val operation: AndroidVaultTimedOpenAuthorization) :
    AndroidVaultOpenStart

  data class Ready(val operation: AndroidVaultOpenAuthorization) : AndroidVaultOpenStart

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultOpenStart
}

internal sealed interface AndroidVaultCommitResult {
  data class Stored(val vaultId: String) : AndroidVaultCommitResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultCommitResult
}

/** The first account is derived before the new vault is durably committed. */
internal sealed interface AndroidVaultCreateWithAddressResult {
  data class Stored(val vaultId: String, val address: ByteBuffer) : AndroidVaultCreateWithAddressResult

  /** The public address was rejected before its encrypted vault envelope was committed. */
  data class Rejected(val admission: AndroidVaultAddressAdmissionState) : AndroidVaultCreateWithAddressResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultCreateWithAddressResult
}

internal sealed interface AndroidVaultDeleteResult {
  data object Deleted : AndroidVaultDeleteResult

  data object Missing : AndroidVaultDeleteResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultDeleteResult
}

internal sealed interface AndroidVaultReconciliationFailure {
  data object Busy : AndroidVaultReconciliationFailure

  data class InvalidAdmittedVaultId(val vaultId: String) : AndroidVaultReconciliationFailure

  data class Storage(val reason: VaultStorageFailure) : AndroidVaultReconciliationFailure

  data class Crypto(val reason: VaultCryptoFailure) : AndroidVaultReconciliationFailure

  data class KeyDeletion(val vaultId: String, val reason: VaultCryptoFailure) :
    AndroidVaultReconciliationFailure
}

/**
 * Internal-only reconciliation report. Artifact inventory includes .vault, .bak, and .new so
 * interrupted AtomicFile writes cannot cause a wrapping key to be removed. Artifact-backed IDs
 * can include incomplete `.new` writes; recoverable IDs are the narrower subset whose canonical
 * envelope can be opened after that inventory.
 */
internal data class AndroidVaultReconciliationReport(
  val admittedVaultIds: Set<String>,
  val envelopeArtifactVaultIds: Set<String>,
  val keyVaultIds: Set<String>,
  val deletedKeyOnlyVaultIds: Set<String>,
  val preservedArtifactBackedUnadmittedVaultIds: Set<String>,
  val recoverableCompleteUnadmittedVaultIds: Set<String>,
  val preservedEnvelopeOnlyVaultIds: Set<String>,
  val preservedAdmittedKeyOnlyVaultIds: Set<String>,
) {
  val admittedCount: Int get() = admittedVaultIds.size
  val envelopeArtifactCount: Int get() = envelopeArtifactVaultIds.size
  val keyCount: Int get() = keyVaultIds.size
  val deletedKeyOnlyCount: Int get() = deletedKeyOnlyVaultIds.size
}

internal sealed interface AndroidVaultReconciliationResult {
  data class Reconciled(val report: AndroidVaultReconciliationReport) : AndroidVaultReconciliationResult

  data class Failed(val reason: AndroidVaultReconciliationFailure) : AndroidVaultReconciliationResult
}

/** Testable fail-closed latch for cleanup that can outlive the operation which discovered it. */
internal class AndroidVaultMaintenanceState {
  private val required = AtomicBoolean(false)

  fun isRequired(): Boolean = required.get()

  fun blockAdmission() {
    required.set(true)
  }

  fun recordReconciliation(result: AndroidVaultReconciliationResult): AndroidVaultReconciliationResult =
    result.also {
      required.set(it !is AndroidVaultReconciliationResult.Reconciled)
    }

  fun recordDeletion(result: AndroidVaultDeleteResult): AndroidVaultDeleteResult = result.also {
    if (
      it is AndroidVaultDeleteResult.Failed &&
      it.reason is AndroidVaultCoordinatorFailure.Crypto
    ) {
      required.set(true)
    }
  }
}

internal sealed interface AndroidVaultOpenResult<out T> {
  data class Opened<T>(val value: T) : AndroidVaultOpenResult<T>

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultOpenResult<Nothing>
}

internal sealed interface AndroidVaultPersonalSignResult {
  data class Signed(val signature: String) : AndroidVaultPersonalSignResult

  data object Expired : AndroidVaultPersonalSignResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultPersonalSignResult
}

internal sealed interface AndroidVaultNativeTransferResult {
  data class Signed(val rawTransaction: ByteArray) : AndroidVaultNativeTransferResult

  data object Expired : AndroidVaultNativeTransferResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultNativeTransferResult
}

/** Dedicated type-2 replacement evidence. It carries no submit/broadcast authority. */
internal sealed interface AndroidVaultEip1559ReplacementResult {
  data class Signed(val rawTransaction: ByteArray) : AndroidVaultEip1559ReplacementResult

  data object Expired : AndroidVaultEip1559ReplacementResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultEip1559ReplacementResult
}

internal sealed interface AndroidVaultContractCallResult {
  data class Signed(val rawTransaction: ByteArray) : AndroidVaultContractCallResult

  data object Expired : AndroidVaultContractCallResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultContractCallResult
}

internal sealed interface AndroidVaultEip7702RevocationResult {
  data class Signed(val evidence: AndroidFinalizedEip7702Revocation) : AndroidVaultEip7702RevocationResult
  data object Expired : AndroidVaultEip7702RevocationResult
  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultEip7702RevocationResult
}

internal sealed interface AndroidVaultErc20TransferResult {
  data class Signed(val evidence: AndroidErc20TransferSignedEvidence) : AndroidVaultErc20TransferResult

  data object Expired : AndroidVaultErc20TransferResult

  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultErc20TransferResult
}

/** Public metadata recovered from a complete, previously unadmitted vault. */
internal data class AndroidVaultIdentifiedAccount(
  val accountType: String,
  val address: ByteBuffer,
  val derivationPath: String?,
)

internal class AndroidVaultCreateAuthorization internal constructor(
  val cipher: Cipher,
  internal val vaultId: String,
  internal val prepared: AndroidPreparedEncryption,
) {
  internal val cancelled = AtomicBoolean(false)
}

internal class AndroidVaultTimedCreateAuthorization internal constructor(
  internal val vaultId: String,
  internal val expiresAtElapsedRealtime: Long,
) {
  internal val cancelled = AtomicBoolean(false)
}

internal class AndroidVaultOpenAuthorization internal constructor(
  val cipher: Cipher,
  internal val prepared: AndroidPreparedDecryption,
) {
  internal val cancelled = AtomicBoolean(false)
}

internal class AndroidVaultTimedOpenAuthorization internal constructor(
  internal val vaultId: String,
  internal val envelope: ByteBuffer,
  internal val expiresAtElapsedRealtime: Long,
) {
  internal val cancelled = AtomicBoolean(false)
}

/**
 * Serializes native vault operations and commits ciphertext only after authenticated encryption.
 * The class is intentionally unreachable from the Expo module.
 */
internal class AndroidVaultCoordinator(private val context: Context) {
  private val store = AndroidVaultEnvelopeStore(context)
  private val monitor = Any()
  private val maintenance = AndroidVaultMaintenanceState()
  private var state: State = State.Idle

  fun maintenanceRequired(): Boolean = maintenance.isRequired()

  fun beginCreate(): AndroidVaultCreateStart =
    synchronized(monitor) {
      if (state !== State.Idle || maintenance.isRequired()) {
        return@synchronized AndroidVaultCreateStart.Failed(AndroidVaultCoordinatorFailure.Busy)
      }

      when (val creation = AndroidVaultCryptography.createKey(context)) {
        is VaultKeyCreation.Failed -> AndroidVaultCreateStart.Failed(
          AndroidVaultCoordinatorFailure.Crypto(creation.reason),
        )
        is VaultKeyCreation.Created -> AndroidVaultTimedCreateAuthorization(
          creation.vaultId,
          SystemClock.elapsedRealtime() + AUTHENTICATION_PROMPT_TIMEOUT_MILLIS,
        ).also { operation ->
          state = State.CreatingAwaitingAuthentication(operation)
        }.let(AndroidVaultCreateStart::AuthenticateTimed)
      }
    }

  fun authorizeTimedCreate(
    operation: AndroidVaultTimedCreateAuthorization,
  ): AndroidVaultCreateStart = synchronized(monitor) {
    val current = state
    if (
      current !is State.CreatingAwaitingAuthentication ||
      current.operation !== operation ||
      operation.cancelled.get()
    ) {
      return@synchronized AndroidVaultCreateStart.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }
    if (SystemClock.elapsedRealtime() >= operation.expiresAtElapsedRealtime) {
      operation.cancelled.set(true)
      state = State.Idle
      val cleanup = AndroidVaultCryptography.deleteKey(operation.vaultId)
      return@synchronized AndroidVaultCreateStart.Failed(
        if (cleanup is VaultKeyDeletion.Failed) {
          maintenance.blockAdmission()
          AndroidVaultCoordinatorFailure.CleanupFailed
        } else {
          AndroidVaultCoordinatorFailure.InvalidOperation
        },
      )
    }
    when (val preparation = AndroidVaultCryptography.prepareEncryption(operation.vaultId)) {
      is VaultEncryptionPreparation.Failed -> {
        state = State.Idle
        val cleanup = AndroidVaultCryptography.deleteKey(operation.vaultId)
        AndroidVaultCreateStart.Failed(
          if (cleanup is VaultKeyDeletion.Failed) {
            maintenance.blockAdmission()
            AndroidVaultCoordinatorFailure.CleanupFailed
          } else {
            AndroidVaultCoordinatorFailure.Crypto(preparation.reason)
          },
        )
      }
      is VaultEncryptionPreparation.Ready -> {
        val authorized = AndroidVaultCreateAuthorization(
          preparation.operation.cipher,
          operation.vaultId,
          preparation.operation,
        )
        state = State.Creating(authorized)
        AndroidVaultCreateStart.Authorize(authorized)
      }
    }
  }

  fun finishCreate(
    operation: AndroidVaultCreateAuthorization,
    plaintext: AndroidVaultPlaintext,
  ): AndroidVaultCommitResult =
    plaintext.consume { secret -> finishCreateBuffer(operation, secret) }

  /**
   * Derives the canonical first EVM address from a separately-wiped direct copy, then encrypts
   * the original plaintext. This keeps onboarding to a single authenticated encryption operation:
   * the Rust derivation ABI consumes its plaintext input, whereas AES-GCM still needs the original.
   */
  fun finishCreateWithDerivedAddress(
    operation: AndroidVaultCreateAuthorization,
    plaintext: AndroidVaultPlaintext,
    path: ByteBuffer,
    preCommitAdmission: ((ByteBuffer) -> AndroidVaultAddressAdmissionState)? = null,
  ): AndroidVaultCreateWithAddressResult = plaintext.consume { secret ->
    val accepted = claimCreateOperation(operation)
    if (!accepted) {
      wipeRejectedPlaintext(secret)
      return@consume AndroidVaultCreateWithAddressResult.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }

    try {
      if (operation.cancelled.get()) {
        return@consume AndroidVaultCreateWithAddressResult.Failed(
          failCreate(operation, AndroidVaultCoordinatorFailure.Cancelled).failureReason(),
        )
      }

      val derivationInput = ByteBuffer.allocateDirect(secret.capacity()).apply {
        val source = secret.duplicate().apply {
          position(0)
          limit(secret.capacity())
        }
        put(source)
        flip()
      }
      val address = try {
        when (val derivation = AndroidVaultSecretOperations.deriveEvmAddress(derivationInput, path)) {
          is AndroidVaultPublicBytesResult.Ready -> derivation.bytes
          is AndroidVaultPublicBytesResult.Failed -> {
            val failed = failCreate(operation, AndroidVaultCoordinatorFailure.Core(derivation.reason))
            return@consume AndroidVaultCreateWithAddressResult.Failed(
              failed.failureReason(),
            )
          }
        }
      } finally {
        wipeRejectedPlaintext(derivationInput)
      }

      val admission = preCommitAdmission?.invoke(address) ?: AndroidVaultAddressAdmissionState.AVAILABLE
      if (admission != AndroidVaultAddressAdmissionState.AVAILABLE) {
        wipeRejectedPlaintext(address)
        val cleanup = failCreate(operation, AndroidVaultCoordinatorFailure.InvalidOperation)
        return@consume if (
          cleanup is AndroidVaultCommitResult.Failed &&
          cleanup.reason == AndroidVaultCoordinatorFailure.CleanupFailed
        ) {
          AndroidVaultCreateWithAddressResult.Failed(cleanup.reason)
        } else {
          AndroidVaultCreateWithAddressResult.Rejected(admission)
        }
      }

      when (val commit = finishClaimedCreateBuffer(operation, secret)) {
        is AndroidVaultCommitResult.Stored -> AndroidVaultCreateWithAddressResult.Stored(
          commit.vaultId,
          address,
        )
        is AndroidVaultCommitResult.Failed -> {
          wipeRejectedPlaintext(address)
          AndroidVaultCreateWithAddressResult.Failed(commit.reason)
        }
      }
    } finally {
      synchronized(monitor) {
        val current = state
        if (
          (current is State.Committing && current.operation === operation) ||
          (current is State.Persisting && current.operation === operation)
        ) {
          state = State.Idle
        }
      }
    }
  }

  private fun finishCreateBuffer(
    operation: AndroidVaultCreateAuthorization,
    plaintext: ByteBuffer,
  ): AndroidVaultCommitResult {
    if (!claimCreateOperation(operation)) {
      wipeRejectedPlaintext(plaintext)
      return AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }

    try {
      return finishClaimedCreateBuffer(operation, plaintext)
    } finally {
      synchronized(monitor) {
        val current = state
        if (
          (current is State.Committing && current.operation === operation) ||
          (current is State.Persisting && current.operation === operation)
        ) {
          state = State.Idle
        }
      }
    }
  }

  private fun finishClaimedCreateBuffer(
    operation: AndroidVaultCreateAuthorization,
    plaintext: ByteBuffer,
  ): AndroidVaultCommitResult {
    if (operation.cancelled.get()) {
      wipeRejectedPlaintext(plaintext)
      return failCreate(operation, AndroidVaultCoordinatorFailure.Cancelled)
    }
    return when (val encryption = AndroidVaultCryptography.finishEncryption(operation.prepared, plaintext)) {
        is VaultEncryptionResult.Failed -> failCreate(
          operation,
          AndroidVaultCoordinatorFailure.Crypto(encryption.reason),
        )
        is VaultEncryptionResult.Encrypted -> {
          if (!enterPersistence(operation)) {
            failCreate(operation, AndroidVaultCoordinatorFailure.Cancelled)
          } else {
            when (val write = store.write(operation.vaultId, encryption.envelope)) {
              is VaultEnvelopeWrite.Failed -> failCreate(
                operation,
                AndroidVaultCoordinatorFailure.Storage(write.reason),
                removeEnvelope = true,
              )
              VaultEnvelopeWrite.Stored -> AndroidVaultCommitResult.Stored(operation.vaultId)
            }
          }
        }
      }
  }

  private fun claimCreateOperation(operation: AndroidVaultCreateAuthorization): Boolean =
    synchronized(monitor) {
      val current = state
      if (current is State.Creating && current.operation === operation) {
        state = State.Committing(operation)
        true
      } else {
        false
      }
    }

  fun beginOpen(vaultId: String): AndroidVaultOpenStart =
    synchronized(monitor) {
      if (state !== State.Idle) {
        return@synchronized AndroidVaultOpenStart.Failed(AndroidVaultCoordinatorFailure.Busy)
      }
      when (val read = store.read(vaultId)) {
        is VaultEnvelopeRead.Failed -> AndroidVaultOpenStart.Failed(
          AndroidVaultCoordinatorFailure.Storage(read.reason),
        )
        VaultEnvelopeRead.Missing -> AndroidVaultOpenStart.Failed(
          AndroidVaultCoordinatorFailure.Crypto(VaultCryptoFailure.KEY_UNAVAILABLE),
        )
        is VaultEnvelopeRead.Found -> when (
          val authentication = AndroidVaultCryptography.authenticationMode(vaultId)
        ) {
          is VaultKeyAuthenticationLookup.Failed -> AndroidVaultOpenStart.Failed(
            AndroidVaultCoordinatorFailure.Crypto(authentication.reason),
          )
          is VaultKeyAuthenticationLookup.Found -> if (
            authentication.mode == VaultKeyAuthenticationMode.TIMED_PROMPT
          ) {
            AndroidVaultTimedOpenAuthorization(
              vaultId,
              read.envelope,
              SystemClock.elapsedRealtime() + AUTHENTICATION_PROMPT_TIMEOUT_MILLIS,
            ).also { operation ->
              state = State.OpeningAwaitingAuthentication(operation)
            }.let(AndroidVaultOpenStart::AuthenticateTimed)
          } else when (val preparation = AndroidVaultCryptography.prepareDecryption(read.envelope)) {
            is VaultDecryptionPreparation.Failed -> AndroidVaultOpenStart.Failed(
              AndroidVaultCoordinatorFailure.Crypto(preparation.reason),
            )
            is VaultDecryptionPreparation.Ready -> {
              val operation = AndroidVaultOpenAuthorization(
                preparation.operation.cipher,
                preparation.operation,
              )
              state = State.Opening(operation)
              AndroidVaultOpenStart.Authorize(operation)
            }
          }
        }
      }
    }

  fun authorizeTimedOpen(
    operation: AndroidVaultTimedOpenAuthorization,
  ): AndroidVaultOpenStart = synchronized(monitor) {
    val current = state
    if (
      current !is State.OpeningAwaitingAuthentication ||
      current.operation !== operation ||
      operation.cancelled.get()
    ) {
      return@synchronized AndroidVaultOpenStart.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }
    if (SystemClock.elapsedRealtime() >= operation.expiresAtElapsedRealtime) {
      operation.cancelled.set(true)
      state = State.Idle
      return@synchronized AndroidVaultOpenStart.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }
    when (val preparation = AndroidVaultCryptography.prepareDecryption(operation.envelope)) {
      is VaultDecryptionPreparation.Failed -> {
        state = State.Idle
        AndroidVaultOpenStart.Failed(AndroidVaultCoordinatorFailure.Crypto(preparation.reason))
      }
      is VaultDecryptionPreparation.Ready -> {
        val authorized = AndroidVaultOpenAuthorization(
          preparation.operation.cipher,
          preparation.operation,
        )
        state = State.Opening(authorized)
        AndroidVaultOpenStart.Ready(authorized)
      }
    }
  }

  fun finishDeriveEvmAddress(
    operation: AndroidVaultOpenAuthorization,
    path: ByteBuffer,
  ): AndroidVaultOpenResult<ByteBuffer> =
    flattenPublic(
      finishOpen(
        operation,
        consume = { plaintext ->
          AndroidVaultSecretOperations.deriveEvmAddress(plaintext, path)
        },
      ),
    )

  fun finishSignEvmDigest(
    operation: AndroidVaultOpenAuthorization,
    path: ByteBuffer,
    digest: ByteBuffer,
  ): AndroidVaultOpenResult<ByteBuffer> =
    flattenPublic(
      finishOpen(
        operation,
        consume = { plaintext ->
          AndroidVaultSecretOperations.signEvmDigest(plaintext, path, digest)
        },
      ),
    )

  /**
   * Revalidates the reviewed account, signs the exact message bytes, and recovers the signer
   * before returning the canonical RPC signature. Every step remains inside one authenticated
   * plaintext scope; no digest, raw signature, or address buffer crosses the coordinator.
   */
  fun finishPersonalSign(
    operation: AndroidVaultOpenAuthorization,
    accountType: String,
    derivationPath: String?,
    expectedAddress: ByteArray,
    message: ByteArray,
    expiresAt: Long,
    finalValidation: () -> Boolean,
  ): AndroidVaultPersonalSignResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executePersonalSign(
            plaintext,
            accountType,
            derivationPath,
            expectedAddress,
            message,
            expiresAt,
            finalValidation,
          )
        },
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultPersonalSignResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
        AndroidVaultPersonalSignExecution.Expired -> AndroidVaultPersonalSignResult.Expired
        is AndroidVaultPersonalSignExecution.Failed -> AndroidVaultPersonalSignResult.Failed(result.reason)
        is AndroidVaultPersonalSignExecution.Signed -> AndroidVaultPersonalSignResult.Signed(result.signature)
      }
    }

  /**
   * Signs only a native-derived EIP-712 digest after the caller has repeated its analyzer pass
   * following fresh authentication.  The account is derived and the signature recovered in this
   * same authenticated plaintext scope, so a stale admission or supplied digest cannot cross it.
   */
  fun finishEip712V4Sign(
    operation: AndroidVaultOpenAuthorization,
    accountType: String,
    derivationPath: String?,
    expectedAddress: ByteArray,
    digestBytes: ByteArray,
    expiresAt: Long,
    finalValidation: () -> Boolean,
  ): AndroidVaultPersonalSignResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executeEip712V4Sign(
            operation, plaintext, accountType, derivationPath, expectedAddress, digestBytes,
            expiresAt, finalValidation,
          )
        },
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultPersonalSignResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
        AndroidVaultPersonalSignExecution.Expired -> AndroidVaultPersonalSignResult.Expired
        is AndroidVaultPersonalSignExecution.Failed -> AndroidVaultPersonalSignResult.Failed(result.reason)
        is AndroidVaultPersonalSignExecution.Signed -> AndroidVaultPersonalSignResult.Signed(result.signature)
      }
    }

  /** Dedicated legacy V3 digest path; its final validation reruns only the V3 analyzer. */
  fun finishEip712V3Sign(
    operation: AndroidVaultOpenAuthorization,
    accountType: String,
    derivationPath: String?,
    expectedAddress: ByteArray,
    digestBytes: ByteArray,
    expiresAt: Long,
    finalValidation: () -> Boolean,
  ): AndroidVaultPersonalSignResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executeEip712V3Sign(
            operation, plaintext, accountType, derivationPath, expectedAddress, digestBytes,
            expiresAt, finalValidation,
          )
        },
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultPersonalSignResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
        AndroidVaultPersonalSignExecution.Expired -> AndroidVaultPersonalSignResult.Expired
        is AndroidVaultPersonalSignExecution.Failed -> AndroidVaultPersonalSignResult.Failed(result.reason)
        is AndroidVaultPersonalSignExecution.Signed -> AndroidVaultPersonalSignResult.Signed(result.signature)
      }
    }

  /**
   * Repeats the native transaction analysis and performs derivation, signing, canonical
   * finalization, and signer recovery inside one freshly-authenticated plaintext scope.
   */
  fun finishNativeTransferSign(
    operation: AndroidVaultOpenAuthorization,
    request: AndroidNativeTransferRequest,
    reviewedAnalysis: AndroidNativeTransferAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidVaultNativeTransferResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executeNativeTransferSign(
            operation,
            plaintext,
            request,
            reviewedAnalysis,
            finalValidation,
          )
        },
        discard = ::discardNativeTransferExecution,
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultNativeTransferResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
        AndroidVaultNativeTransferExecution.Expired -> AndroidVaultNativeTransferResult.Expired
        is AndroidVaultNativeTransferExecution.Failed -> AndroidVaultNativeTransferResult.Failed(
          result.reason,
        )
        is AndroidVaultNativeTransferExecution.Signed -> {
          result.transactionHash.fill(0)
          AndroidVaultNativeTransferResult.Signed(result.rawTransaction)
        }
      }
    }

  /** Same exact native-transfer analyzer/finalizer, retaining hash evidence for one Sweep call. */
  fun finishSweepNativeTransferSign(
    operation: AndroidVaultOpenAuthorization,
    request: AndroidNativeTransferRequest,
    reviewedAnalysis: AndroidNativeTransferAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidSweepNativeSignResult = when (
    val opened = finishOpen(
      operation,
      consume = { plaintext ->
        executeNativeTransferSign(operation, plaintext, request, reviewedAnalysis, finalValidation)
      },
      discard = ::discardNativeTransferExecution,
    )
  ) {
    is AndroidVaultOpenResult.Failed -> AndroidSweepNativeSignResult.Failed(opened.reason)
    is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
      AndroidVaultNativeTransferExecution.Expired -> AndroidSweepNativeSignResult.Expired
      is AndroidVaultNativeTransferExecution.Failed -> AndroidSweepNativeSignResult.Failed(result.reason)
      is AndroidVaultNativeTransferExecution.Signed -> AndroidSweepNativeSignResult.Signed(
        result.rawTransaction,
        result.transactionHash,
      )
    }
  }

  /**
   * Signs only a digest recomputed by the dedicated parent/replacement controller after device
   * authentication. The controller reruns exact pair analysis again during finalization; this
   * method cannot receive an app-supplied digest or turn the result into submit authority.
   */
  fun finishEip1559ReplacementSign(
    operation: AndroidVaultOpenAuthorization,
    request: AndroidEip1559ReplacementRequest,
    reviewedFacts: AndroidEip1559ReplacementReviewFacts,
    reviewController: AndroidEip1559ReplacementReviewController,
    finalValidation: () -> Boolean,
  ): AndroidVaultEip1559ReplacementResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executeEip1559ReplacementSign(
            operation,
            plaintext,
            request,
            reviewedFacts,
            reviewController,
            finalValidation,
          )
        },
        discard = ::discardEip1559ReplacementExecution,
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultEip1559ReplacementResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
        AndroidVaultEip1559ReplacementExecution.Expired -> AndroidVaultEip1559ReplacementResult.Expired
        is AndroidVaultEip1559ReplacementExecution.Failed -> AndroidVaultEip1559ReplacementResult.Failed(result.reason)
        is AndroidVaultEip1559ReplacementExecution.Signed -> AndroidVaultEip1559ReplacementResult.Signed(result.rawTransaction)
      }
    }

  fun finishContractCallSign(
    operation: AndroidVaultOpenAuthorization,
    request: AndroidContractCallRequest,
    reviewedAnalysis: AndroidContractCallAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidVaultContractCallResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executeContractCallSign(operation, plaintext, request, reviewedAnalysis, finalValidation)
        },
        discard = ::discardContractCallExecution,
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultContractCallResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
        AndroidVaultContractCallExecution.Expired -> AndroidVaultContractCallResult.Expired
        is AndroidVaultContractCallExecution.Failed -> AndroidVaultContractCallResult.Failed(result.reason)
        is AndroidVaultContractCallExecution.Signed -> AndroidVaultContractCallResult.Signed(result.rawTransaction)
      }
    }

  /**
   * Derives the admitted signer and signs only the digest produced by the Rust ERC-20 analyzer.
   * The review controller repeats core analysis and finalization after authentication.
   */
  fun finishErc20TransferSign(
    operation: AndroidVaultOpenAuthorization,
    request: AndroidErc20TransferReviewRequest,
    reviewedFacts: AndroidErc20TransferReviewFacts,
    reviewController: AndroidErc20TransferReviewController,
    finalValidation: () -> Boolean,
  ): AndroidVaultErc20TransferResult =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext ->
          executeErc20TransferSign(
            operation, plaintext, request, reviewedFacts, reviewController, finalValidation,
          )
        },
        discard = ::discardErc20TransferExecution,
      )
    ) {
      is AndroidVaultOpenResult.Failed -> AndroidVaultErc20TransferResult.Failed(opened.reason)
      is AndroidVaultOpenResult.Opened -> opened.value
    }

  fun finishExportMnemonic(
    operation: AndroidVaultOpenAuthorization,
  ): AndroidVaultOpenResult<AndroidNativeSecret> =
    flattenRecovery(
      finishOpen(
        operation,
        AndroidVaultSecretOperations::exportMnemonic,
        ::discardRecovery,
      ),
    )

  fun finishExportPrivateKey(
    operation: AndroidVaultOpenAuthorization,
  ): AndroidVaultOpenResult<AndroidNativeSecret> =
    flattenRecovery(
      finishOpen(
        operation,
        AndroidVaultSecretOperations::exportPrivateKey,
        ::discardRecovery,
      ),
    )

  /**
   * Identifies a vault without exporting it. The ABI consumes plaintext on every derivation, so
   * each attempt receives a separate direct copy; the decrypted source remains scoped to
   * [finishOpen] and is wiped when this returns. A valid seed uses the canonical path, while a
   * private-key vault accepts only the empty path.
   */
  fun finishIdentifyAndDerive(
    operation: AndroidVaultOpenAuthorization,
  ): AndroidVaultOpenResult<AndroidVaultIdentifiedAccount> =
    when (
      val opened = finishOpen(
        operation,
        consume = { plaintext -> identifyAndDerive(plaintext) },
      )
    ) {
      is AndroidVaultOpenResult.Failed -> opened
      is AndroidVaultOpenResult.Opened -> when (val identified = opened.value) {
        is AndroidVaultIdentifiedAccountResult.Failed -> AndroidVaultOpenResult.Failed(
          AndroidVaultCoordinatorFailure.Core(identified.reason),
        )
        is AndroidVaultIdentifiedAccountResult.Identified -> AndroidVaultOpenResult.Opened(
          identified.account,
        )
      }
    }

  /**
   * Removes only unadmitted key-only records after both inventories have completed successfully.
   * This operation owns the coordinator state until it returns; [lock] intentionally leaves it
   * alone because partially completed reconciliation is safer than interruption.
   */
  fun reconcileInventory(admittedVaultIds: Set<String>): AndroidVaultReconciliationResult {
    val operation = Any()
    val accepted = synchronized(monitor) {
      if (state !== State.Idle) {
        false
      } else {
        state = State.Reconciling(operation)
        true
      }
    }
    if (!accepted) return AndroidVaultReconciliationResult.Failed(AndroidVaultReconciliationFailure.Busy)

    return try {
      // The policy retains this coordinator-owned ordering: val keyOnlyIds = keyIds - artifactIds;
      // val keyOnlyToDelete = keyOnlyIds - admitted; for (vaultId in keyOnlyToDelete.sorted()).
      AndroidVaultMaintenancePolicy.reconcile(
        admittedVaultIds,
        AndroidVaultCryptography::isValidVaultId,
        store::inventory,
        AndroidVaultCryptography::inventoryKeys,
        store::read,
        AndroidVaultCryptography::deleteKey,
      ).let(maintenance::recordReconciliation)
    } finally {
      synchronized(monitor) {
        val current = state
        if (current is State.Reconciling && current.operation === operation) {
          state = State.Idle
        }
      }
    }
  }

  /** Dedicated two-signature EIP-7702 revocation; never routes through generic transaction signing. */
  fun finishEip7702RevocationSign(
    operation: AndroidVaultOpenAuthorization,
    request: AndroidEip7702RevocationRequest,
    reviewedAnalysis: AndroidEip7702RevocationAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidVaultEip7702RevocationResult = when (
    val opened = finishOpen(
      operation,
      consume = { plaintext -> executeEip7702RevocationSign(operation, plaintext, request, reviewedAnalysis, finalValidation) },
      discard = { result -> if (result is AndroidEip7702RevocationExecution.Signed) AndroidEip7702RevocationFinalizer.clear(result.evidence) },
    )
  ) {
    is AndroidVaultOpenResult.Failed -> AndroidVaultEip7702RevocationResult.Failed(opened.reason)
    is AndroidVaultOpenResult.Opened -> when (val result = opened.value) {
      AndroidEip7702RevocationExecution.Expired -> AndroidVaultEip7702RevocationResult.Expired
      is AndroidEip7702RevocationExecution.Failed -> AndroidVaultEip7702RevocationResult.Failed(result.reason)
      is AndroidEip7702RevocationExecution.Signed -> AndroidVaultEip7702RevocationResult.Signed(result.evidence)
    }
  }

  /** Deletes the ciphertext before its wrapping key so cleanup cannot strand recoverable data. */
  fun deleteVault(vaultId: String): AndroidVaultDeleteResult {
    val operation = Any()
    val accepted = synchronized(monitor) {
      if (state !== State.Idle) {
        false
      } else {
        state = State.Deleting(operation)
        true
      }
    }
    if (!accepted) {
      return AndroidVaultDeleteResult.Failed(AndroidVaultCoordinatorFailure.Busy)
    }

    try {
      // The policy invokes store.delete(vaultId) before AndroidVaultCryptography.deleteKey(vaultId).
      return AndroidVaultMaintenancePolicy.deleteVault(
        vaultId,
        store::delete,
        AndroidVaultCryptography::deleteKey,
      ).let(maintenance::recordDeletion)
    } finally {
      synchronized(monitor) {
        val current = state
        if (current is State.Deleting && current.operation === operation) {
          state = State.Idle
        }
      }
    }
  }

  private fun <T> finishOpen(
    operation: AndroidVaultOpenAuthorization,
    consume: (ByteBuffer) -> T,
    discard: (T) -> Unit = {},
  ): AndroidVaultOpenResult<T> {
    val accepted = synchronized(monitor) {
      val current = state
      if (current is State.Opening && current.operation === operation) {
        state = State.Executing(operation)
        true
      } else {
        false
      }
    }
    if (!accepted) {
      return AndroidVaultOpenResult.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }

    try {
      if (operation.cancelled.get()) {
        return AndroidVaultOpenResult.Failed(AndroidVaultCoordinatorFailure.Cancelled)
      }
      return when (val decryption = AndroidVaultCryptography.finishDecryption(operation.prepared)) {
        is VaultDecryptionResult.Failed -> AndroidVaultOpenResult.Failed(
          AndroidVaultCoordinatorFailure.Crypto(decryption.reason),
        )
        is VaultDecryptionResult.Opened -> {
          if (operation.cancelled.get()) {
            decryption.plaintext.close()
            AndroidVaultOpenResult.Failed(AndroidVaultCoordinatorFailure.Cancelled)
          } else {
            val value = decryption.plaintext.consume(consume)
            if (operation.cancelled.get()) {
              discard(value)
              AndroidVaultOpenResult.Failed(AndroidVaultCoordinatorFailure.Cancelled)
            } else {
              AndroidVaultOpenResult.Opened(value)
            }
          }
        }
      }
    } finally {
      synchronized(monitor) {
        val current = state
        if (current is State.Executing && current.operation === operation) {
          state = State.Idle
        }
      }
    }
  }

  private fun discardRecovery(result: AndroidVaultRecoveryResult) {
    if (result is AndroidVaultRecoveryResult.Ready) result.secret.close()
  }

  private fun identifyAndDerive(plaintext: ByteBuffer): AndroidVaultIdentifiedAccountResult {
    when (val seed = deriveFromPlaintextCopy(plaintext, CANONICAL_EVM_PATH)) {
      is AndroidVaultPublicBytesResult.Ready -> return AndroidVaultIdentifiedAccountResult.Identified(
        AndroidVaultIdentifiedAccount("seed", seed.bytes, CANONICAL_EVM_PATH),
      )
      is AndroidVaultPublicBytesResult.Failed -> Unit
    }
    return when (val privateKey = deriveFromPlaintextCopy(plaintext, "")) {
      is AndroidVaultPublicBytesResult.Ready -> AndroidVaultIdentifiedAccountResult.Identified(
        AndroidVaultIdentifiedAccount("private-key", privateKey.bytes, null),
      )
      is AndroidVaultPublicBytesResult.Failed -> AndroidVaultIdentifiedAccountResult.Failed(
        privateKey.reason,
      )
    }
  }

  private fun executePersonalSign(
    plaintext: ByteBuffer,
    accountType: String,
    derivationPath: String?,
    expectedAddress: ByteArray,
    message: ByteArray,
    expiresAt: Long,
    finalValidation: () -> Boolean,
  ): AndroidVaultPersonalSignExecution {
    val path = when {
      accountType == "seed" && derivationPath != null && isCanonicalDerivationPath(derivationPath) ->
        derivationPath
      accountType == "private-key" && derivationPath == null -> ""
      else -> return AndroidVaultPersonalSignExecution.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }
    if (expectedAddress.size != EVM_ADDRESS_LENGTH || message.size > MAX_PERSONAL_SIGN_MESSAGE_LENGTH) {
      return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (expiresAt <= System.currentTimeMillis() / 1_000L) {
      return AndroidVaultPersonalSignExecution.Expired
    }

    val pathBuffer = directPublic(path)
    var derivedAddress: ByteBuffer? = null
    var messageBuffer: ByteBuffer? = null
    var digest: ByteBuffer? = null
    var signature: ByteBuffer? = null
    var recoveredAddress: ByteBuffer? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(derived.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, expectedAddress)) {
        return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }

      messageBuffer = ByteBuffer.allocateDirect(message.size.coerceAtLeast(1)).apply {
        put(message)
        flip()
      }
      when (val hashed = AndroidVaultSecretOperations.personalSignDigest(messageBuffer!!, message.size)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(hashed.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> digest = hashed.bytes
      }

      // This is the last branch before invoking the signing primitive, after authentication,
      // account derivation, and exact-byte digest construction.
      if (expiresAt <= System.currentTimeMillis() / 1_000L) {
        return AndroidVaultPersonalSignExecution.Expired
      }
      if (expiresAt <= System.currentTimeMillis() / 1_000L) {
        return AndroidVaultPersonalSignExecution.Expired
      }
      if (!runCatching(finalValidation).getOrDefault(false)) {
        return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
      }

      val signingCopy = copyPlaintext(plaintext)
      try {
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest!!)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(
            AndroidVaultCoordinatorFailure.Core(signed.reason),
          )
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally {
        wipeRejectedPlaintext(signingCopy)
      }

      if (!runCatching(finalValidation).getOrDefault(false)) {
        return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
      }

      when (val recovered = AndroidVaultSecretOperations.recoverEvmAddress(digest!!, signature!!)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(recovered.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> recoveredAddress = recovered.bytes
      }
      if (!matchesAddress(recoveredAddress!!, expectedAddress)) {
        return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
      if (expiresAt <= System.currentTimeMillis() / 1_000L) {
        return AndroidVaultPersonalSignExecution.Expired
      }
      if (!runCatching(finalValidation).getOrDefault(false)) {
        return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
      }
      val rpcSignature = AndroidPersonalSignSignaturePolicy.toRpc(signature!!)
        ?: return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      AndroidVaultPersonalSignExecution.Signed(rpcSignature)
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      derivedAddress?.let(::wipeRejectedPlaintext)
      messageBuffer?.let(::wipeRejectedPlaintext)
      digest?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
      recoveredAddress?.let(::wipeRejectedPlaintext)
    }
  }

  private fun executeEip712V4Sign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    accountType: String,
    derivationPath: String?,
    expectedAddress: ByteArray,
    digestBytes: ByteArray,
    expiresAt: Long,
    finalValidation: () -> Boolean,
  ): AndroidVaultPersonalSignExecution {
    val path = when {
      accountType == "seed" && derivationPath != null && isCanonicalDerivationPath(derivationPath) -> derivationPath
      accountType == "private-key" && derivationPath == null -> ""
      else -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (expectedAddress.size != EVM_ADDRESS_LENGTH || digestBytes.size != EVM_DIGEST_LENGTH || expiresAt <= System.currentTimeMillis() / 1_000L) {
      return if (expiresAt <= System.currentTimeMillis() / 1_000L) AndroidVaultPersonalSignExecution.Expired
      else AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    val pathBuffer = directPublic(path)
    val digest = ByteBuffer.allocateDirect(EVM_DIGEST_LENGTH).apply { put(digestBytes); flip() }
    var derivedAddress: ByteBuffer? = null
    var signature: ByteBuffer? = null
    var recoveredAddress: ByteBuffer? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.Core(derived.reason))
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, expectedAddress)) return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      val signingCopy = copyPlaintext(plaintext)
      try {
        // This gate is intentionally inside the authenticated plaintext scope and immediately
        // beside the primitive. The caller reruns native analysis and checks UI security here.
        when (
          AndroidEip712FinalValidationPolicy.evaluate(
            operation.cancelled.get(),
            expiresAt,
            System.currentTimeMillis() / 1_000L,
            finalValidation,
          )
        ) {
          AndroidEip712FinalValidationVerdict.EXPIRED -> return AndroidVaultPersonalSignExecution.Expired
          AndroidEip712FinalValidationVerdict.REJECTED -> return AndroidVaultPersonalSignExecution.Failed(
            AndroidVaultCoordinatorFailure.InvalidOperation,
          )
          AndroidEip712FinalValidationVerdict.ALLOWED -> Unit
        }
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.Core(signed.reason))
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally { wipeRejectedPlaintext(signingCopy) }
      when (
        AndroidEip712FinalValidationPolicy.evaluate(
          operation.cancelled.get(),
          expiresAt,
          System.currentTimeMillis() / 1_000L,
          finalValidation,
        )
      ) {
        AndroidEip712FinalValidationVerdict.EXPIRED -> return AndroidVaultPersonalSignExecution.Expired
        AndroidEip712FinalValidationVerdict.REJECTED -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
        AndroidEip712FinalValidationVerdict.ALLOWED -> Unit
      }
      when (val recovered = AndroidVaultSecretOperations.recoverEvmAddress(digest, signature!!)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.Core(recovered.reason))
        is AndroidVaultPublicBytesResult.Ready -> recoveredAddress = recovered.bytes
      }
      if (!matchesAddress(recoveredAddress!!, expectedAddress)) return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      when (
        AndroidEip712FinalValidationPolicy.evaluate(
          operation.cancelled.get(),
          expiresAt,
          System.currentTimeMillis() / 1_000L,
          finalValidation,
        )
      ) {
        AndroidEip712FinalValidationVerdict.EXPIRED -> return AndroidVaultPersonalSignExecution.Expired
        AndroidEip712FinalValidationVerdict.REJECTED -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
        AndroidEip712FinalValidationVerdict.ALLOWED -> Unit
      }
      val rpc = AndroidPersonalSignSignaturePolicy.toRpc(signature!!)
        ?: return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      AndroidVaultPersonalSignExecution.Signed(rpc)
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      wipeRejectedPlaintext(digest)
      derivedAddress?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
      recoveredAddress?.let(::wipeRejectedPlaintext)
    }
  }

  private fun executeEip712V3Sign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    accountType: String,
    derivationPath: String?,
    expectedAddress: ByteArray,
    digestBytes: ByteArray,
    expiresAt: Long,
    finalValidation: () -> Boolean,
  ): AndroidVaultPersonalSignExecution {
    val path = when {
      accountType == "seed" && derivationPath != null && isCanonicalDerivationPath(derivationPath) -> derivationPath
      accountType == "private-key" && derivationPath == null -> ""
      else -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (expectedAddress.size != EVM_ADDRESS_LENGTH || digestBytes.size != EVM_DIGEST_LENGTH || expiresAt <= System.currentTimeMillis() / 1_000L) {
      return if (expiresAt <= System.currentTimeMillis() / 1_000L) AndroidVaultPersonalSignExecution.Expired
      else AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    val pathBuffer = directPublic(path)
    val digest = ByteBuffer.allocateDirect(EVM_DIGEST_LENGTH).apply { put(digestBytes); flip() }
    var derivedAddress: ByteBuffer? = null
    var signature: ByteBuffer? = null
    var recoveredAddress: ByteBuffer? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.Core(derived.reason))
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, expectedAddress)) return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      val signingCopy = copyPlaintext(plaintext)
      try {
        // This gate is intentionally inside the authenticated plaintext scope and immediately
        // beside the primitive. The caller reruns native analysis and checks UI security here.
        when (
          AndroidEip712FinalValidationPolicy.evaluate(
            operation.cancelled.get(),
            expiresAt,
            System.currentTimeMillis() / 1_000L,
            finalValidation,
          )
        ) {
          AndroidEip712FinalValidationVerdict.EXPIRED -> return AndroidVaultPersonalSignExecution.Expired
          AndroidEip712FinalValidationVerdict.REJECTED -> return AndroidVaultPersonalSignExecution.Failed(
            AndroidVaultCoordinatorFailure.InvalidOperation,
          )
          AndroidEip712FinalValidationVerdict.ALLOWED -> Unit
        }
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.Core(signed.reason))
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally { wipeRejectedPlaintext(signingCopy) }
      when (
        AndroidEip712FinalValidationPolicy.evaluate(
          operation.cancelled.get(),
          expiresAt,
          System.currentTimeMillis() / 1_000L,
          finalValidation,
        )
      ) {
        AndroidEip712FinalValidationVerdict.EXPIRED -> return AndroidVaultPersonalSignExecution.Expired
        AndroidEip712FinalValidationVerdict.REJECTED -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
        AndroidEip712FinalValidationVerdict.ALLOWED -> Unit
      }
      when (val recovered = AndroidVaultSecretOperations.recoverEvmAddress(digest, signature!!)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.Core(recovered.reason))
        is AndroidVaultPublicBytesResult.Ready -> recoveredAddress = recovered.bytes
      }
      if (!matchesAddress(recoveredAddress!!, expectedAddress)) return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      when (
        AndroidEip712FinalValidationPolicy.evaluate(
          operation.cancelled.get(),
          expiresAt,
          System.currentTimeMillis() / 1_000L,
          finalValidation,
        )
      ) {
        AndroidEip712FinalValidationVerdict.EXPIRED -> return AndroidVaultPersonalSignExecution.Expired
        AndroidEip712FinalValidationVerdict.REJECTED -> return AndroidVaultPersonalSignExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
        AndroidEip712FinalValidationVerdict.ALLOWED -> Unit
      }
      val rpc = AndroidPersonalSignSignaturePolicy.toRpc(signature!!)
        ?: return AndroidVaultPersonalSignExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      AndroidVaultPersonalSignExecution.Signed(rpc)
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      wipeRejectedPlaintext(digest)
      derivedAddress?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
      recoveredAddress?.let(::wipeRejectedPlaintext)
    }
  }

  private fun executeNativeTransferSign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    request: AndroidNativeTransferRequest,
    reviewedAnalysis: AndroidNativeTransferAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidVaultNativeTransferExecution {
    val path = when {
      request.signer.accountType == "seed" && request.signer.derivationPath != null &&
        isCanonicalDerivationPath(request.signer.derivationPath) -> request.signer.derivationPath
      request.signer.accountType == "private-key" && request.signer.derivationPath == null -> ""
      else -> return AndroidVaultNativeTransferExecution.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }
    if (request.signer.addressBytes.size != EVM_ADDRESS_LENGTH) {
      return AndroidVaultNativeTransferExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
      return AndroidVaultNativeTransferExecution.Expired
    }

    val pathBuffer = directPublic(path)
    var derivedAddress: ByteBuffer? = null
    var rerun: AndroidNativeTransferAnalysis? = null
    var digest: ByteBuffer? = null
    var signature: ByteBuffer? = null
    var finalized: AndroidFinalizedNativeTransfer? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultNativeTransferExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(derived.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, request.signer.addressBytes) || operation.cancelled.get()) {
        return AndroidVaultNativeTransferExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }

      when (val analyzed = AndroidNativeTransferAnalyzer.analyze(request)) {
        is AndroidNativeTransferAnalysisResult.Failed -> return AndroidVaultNativeTransferExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(analyzed.reason),
        )
        is AndroidNativeTransferAnalysisResult.Ready -> rerun = analyzed.analysis
      }
      if (!AndroidNativeTransferAnalyzer.same(reviewedAnalysis, rerun!!) ||
        !AndroidNativeTransferAnalyzer.validatesFeeEditSource(request, rerun!!) ||
        AndroidNativeTransferReviewPolicy.review(request, rerun!!, pendingBackup = false) == null ||
        operation.cancelled.get() || !finalValidation()
      ) {
        return AndroidVaultNativeTransferExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
      if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
        return AndroidVaultNativeTransferExecution.Expired
      }

      digest = ByteBuffer.allocateDirect(EVM_DIGEST_LENGTH).apply {
        put(rerun!!.digest)
        flip()
      }
      val signingCopy = copyPlaintext(plaintext)
      try {
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest!!)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultNativeTransferExecution.Failed(
            AndroidVaultCoordinatorFailure.Core(signed.reason),
          )
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally {
        wipeRejectedPlaintext(signingCopy)
      }
      if (operation.cancelled.get() || request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
        return if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
          AndroidVaultNativeTransferExecution.Expired
        } else {
          AndroidVaultNativeTransferExecution.Failed(AndroidVaultCoordinatorFailure.Cancelled)
        }
      }

      when (val result = AndroidNativeTransferFinalizer.finalize(request.unsignedTransaction, signature!!)) {
        is AndroidNativeTransferFinalizationResult.Failed -> return AndroidVaultNativeTransferExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(result.reason),
        )
        is AndroidNativeTransferFinalizationResult.Ready -> finalized = result.finalized
      }
      val completed = finalized!!
      if (!completed.recoveredSigner.contentEquals(request.signer.addressBytes) ||
        !matchesAddress(derivedAddress!!, completed.recoveredSigner) || operation.cancelled.get() ||
        !finalValidation()
      ) {
        return AndroidVaultNativeTransferExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
      if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
        return AndroidVaultNativeTransferExecution.Expired
      }
      val raw = completed.rawTransaction
      val transactionHash = completed.transactionHash
      completed.recoveredSigner.fill(0)
      finalized = null
      AndroidVaultNativeTransferExecution.Signed(raw, transactionHash)
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      derivedAddress?.let(::wipeRejectedPlaintext)
      rerun?.let(AndroidNativeTransferAnalyzer::clear)
      digest?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
      finalized?.let(AndroidNativeTransferFinalizer::clear)
    }
  }

  private fun executeEip1559ReplacementSign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    request: AndroidEip1559ReplacementRequest,
    reviewedFacts: AndroidEip1559ReplacementReviewFacts,
    reviewController: AndroidEip1559ReplacementReviewController,
    finalValidation: () -> Boolean,
  ): AndroidVaultEip1559ReplacementExecution {
    val path = when {
      request.signer.accountType == "seed" && request.signer.derivationPath != null &&
        isCanonicalDerivationPath(request.signer.derivationPath) -> request.signer.derivationPath
      request.signer.accountType == "private-key" && request.signer.derivationPath == null -> ""
      else -> return AndroidVaultEip1559ReplacementExecution.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
    }
    if (request.admission.signer.size != EVM_ADDRESS_LENGTH ||
      request.expiresAtMs <= System.currentTimeMillis()
    ) {
      return if (request.expiresAtMs <= System.currentTimeMillis()) {
        AndroidVaultEip1559ReplacementExecution.Expired
      } else {
        AndroidVaultEip1559ReplacementExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
    }
    val pathBuffer = directPublic(path)
    var derivedAddress: ByteBuffer? = null
    var rerun: AndroidEip1559ReplacementReviewFacts? = null
    var digest: ByteBuffer? = null
    var signature: ByteBuffer? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultEip1559ReplacementExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(derived.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, request.admission.signer) || operation.cancelled.get()) {
        return AndroidVaultEip1559ReplacementExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
      rerun = reviewController.review(System.currentTimeMillis()) ?: return AndroidVaultEip1559ReplacementExecution.Failed(
        AndroidVaultCoordinatorFailure.InvalidOperation,
      )
      if (!reviewedFacts.sameAs(rerun!!) || operation.cancelled.get() || !finalValidation()) {
        return AndroidVaultEip1559ReplacementExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
      if (request.expiresAtMs <= System.currentTimeMillis()) return AndroidVaultEip1559ReplacementExecution.Expired

      digest = directPublicBytes(rerun!!.replacementDigest)
      val signingCopy = copyPlaintext(plaintext)
      try {
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest!!)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultEip1559ReplacementExecution.Failed(
            AndroidVaultCoordinatorFailure.Core(signed.reason),
          )
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally {
        wipeRejectedPlaintext(signingCopy)
      }
      if (operation.cancelled.get() || !finalValidation()) {
        return AndroidVaultEip1559ReplacementExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
      val signatureBytes = bytes(signature!!)
      val finalized = try {
        reviewController.finalize(System.currentTimeMillis(), signatureBytes)
      } finally {
        signatureBytes.fill(0)
      }
      when (finalized) {
        AndroidEip1559ReplacementTerminal.Expired -> AndroidVaultEip1559ReplacementExecution.Expired
        is AndroidEip1559ReplacementTerminal.Signed -> {
          if (finalized.broadcastable || !finalized.signer.contentEquals(request.admission.signer) ||
            !matchesAddress(derivedAddress!!, finalized.signer) || operation.cancelled.get() ||
            !finalValidation() || request.expiresAtMs <= System.currentTimeMillis()
          ) {
            finalized.rawTransaction.fill(0); finalized.hash.fill(0); finalized.signer.fill(0)
            return if (request.expiresAtMs <= System.currentTimeMillis()) {
              AndroidVaultEip1559ReplacementExecution.Expired
            } else {
              AndroidVaultEip1559ReplacementExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
            }
          }
          finalized.hash.fill(0); finalized.signer.fill(0)
          AndroidVaultEip1559ReplacementExecution.Signed(finalized.rawTransaction)
        }
        else -> AndroidVaultEip1559ReplacementExecution.Failed(
          AndroidVaultCoordinatorFailure.InvalidOperation,
        )
      }
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      derivedAddress?.let(::wipeRejectedPlaintext)
      rerun?.clear()
      digest?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
    }
  }

  private fun executeEip7702RevocationSign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    request: AndroidEip7702RevocationRequest,
    reviewedAnalysis: AndroidEip7702RevocationAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidEip7702RevocationExecution {
    val path = when {
      request.signer.accountType == "seed" && request.signer.derivationPath != null && isCanonicalDerivationPath(request.signer.derivationPath) -> request.signer.derivationPath
      request.signer.accountType == "private-key" && request.signer.derivationPath == null -> ""
      else -> return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) return AndroidEip7702RevocationExecution.Expired
    val pathBuffer = directPublic(path)
    var derived: ByteBuffer? = null
    var rerun: AndroidEip7702RevocationAnalysis? = null
    var authSignature: ByteArray? = null
    var outerSignature: ByteArray? = null
    var finalized: AndroidFinalizedEip7702Revocation? = null
    return try {
      when (val result = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.Core(result.reason))
        is AndroidVaultPublicBytesResult.Ready -> derived = result.bytes
      }
      if (!matchesAddress(derived!!, request.signer.addressBytes) || operation.cancelled.get() || !finalValidation()) return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      when (val result = AndroidEip7702RevocationAnalyzer.analyze(request)) {
        is AndroidEip7702RevocationAnalysisResult.Failed -> return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.Core(result.reason))
        is AndroidEip7702RevocationAnalysisResult.Ready -> rerun = result.analysis
      }
      if (!AndroidEip7702RevocationAnalyzer.same(rerun!!, reviewedAnalysis) || !AndroidEip7702RevocationAnalyzer.matches(request, rerun!!) || operation.cancelled.get() || !finalValidation()) return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      val authDigest = directPublicBytes(rerun!!.authorizationDigest)
      try {
        val signingCopy = copyPlaintext(plaintext)
        try {
          when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, authDigest)) {
            is AndroidVaultPublicBytesResult.Failed -> return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.Core(signed.reason))
            is AndroidVaultPublicBytesResult.Ready -> authSignature = bytes(signed.bytes)
          }
        } finally { wipeRejectedPlaintext(signingCopy) }
      } finally { wipeRejectedPlaintext(authDigest) }
      val outerDigest = AndroidEip7702RevocationFinalizer.outerDigest(request, authSignature!!) ?: return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      val outerDigestBuffer = directPublicBytes(outerDigest)
      try {
        val signingCopy = copyPlaintext(plaintext)
        try {
          when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, outerDigestBuffer)) {
            is AndroidVaultPublicBytesResult.Failed -> return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.Core(signed.reason))
            is AndroidVaultPublicBytesResult.Ready -> outerSignature = bytes(signed.bytes)
          }
        } finally { wipeRejectedPlaintext(signingCopy) }
      } finally { wipeRejectedPlaintext(outerDigestBuffer); outerDigest.fill(0) }
      if (operation.cancelled.get() || !finalValidation()) return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      when (val result = AndroidEip7702RevocationFinalizer.finalize(request, authSignature!!, outerSignature!!)) {
        is AndroidEip7702RevocationFinalizationResult.Failed -> return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.Core(result.reason))
        is AndroidEip7702RevocationFinalizationResult.Ready -> finalized = result.signed
      }
      val signed = finalized!!
      if (!signed.recoveredSigner.contentEquals(request.signer.addressBytes) || !signed.recoveredAuthorization.contentEquals(request.signer.addressBytes) || operation.cancelled.get() || !finalValidation()) return AndroidEip7702RevocationExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) return AndroidEip7702RevocationExecution.Expired
      finalized = null
      AndroidEip7702RevocationExecution.Signed(signed)
    } finally {
      wipeRejectedPlaintext(pathBuffer); derived?.let(::wipeRejectedPlaintext); rerun?.let { AndroidEip7702RevocationAnalyzer.clear(it) }; authSignature?.fill(0); outerSignature?.fill(0); finalized?.let(AndroidEip7702RevocationFinalizer::clear)
    }
  }

  private fun directPublicBytes(value: ByteArray) = ByteBuffer.allocateDirect(value.size).apply { put(value); flip() }
  private fun bytes(value: ByteBuffer) = ByteArray(value.remaining()).also { value.duplicate().get(it) }

  private fun discardNativeTransferExecution(result: AndroidVaultNativeTransferExecution) {
    if (result is AndroidVaultNativeTransferExecution.Signed) {
      result.rawTransaction.fill(0)
      result.transactionHash.fill(0)
    }
  }

  private fun discardEip1559ReplacementExecution(result: AndroidVaultEip1559ReplacementExecution) {
    if (result is AndroidVaultEip1559ReplacementExecution.Signed) result.rawTransaction.fill(0)
  }

  private fun executeContractCallSign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    request: AndroidContractCallRequest,
    reviewedAnalysis: AndroidContractCallAnalysis,
    finalValidation: () -> Boolean,
  ): AndroidVaultContractCallExecution {
    val path = when {
      request.signer.accountType == "seed" && request.signer.derivationPath != null &&
        isCanonicalDerivationPath(request.signer.derivationPath) -> request.signer.derivationPath
      request.signer.accountType == "private-key" && request.signer.derivationPath == null -> ""
      else -> return AndroidVaultContractCallExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (request.signer.addressBytes.size != EVM_ADDRESS_LENGTH) {
      return AndroidVaultContractCallExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) return AndroidVaultContractCallExecution.Expired

    val pathBuffer = directPublic(path)
    var derivedAddress: ByteBuffer? = null
    var rerun: AndroidContractCallAnalysis? = null
    var digest: ByteBuffer? = null
    var signature: ByteBuffer? = null
    var finalized: AndroidFinalizedContractCall? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultContractCallExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(derived.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, request.signer.addressBytes) || operation.cancelled.get()) {
        return AndroidVaultContractCallExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      }

      // Keep the exact core rerun immediately adjacent to policy/expiry validation and signing.
      when (val analyzed = AndroidContractCallAnalyzer.analyze(request)) {
        is AndroidContractCallAnalysisResult.Failed -> return AndroidVaultContractCallExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(analyzed.reason),
        )
        is AndroidContractCallAnalysisResult.Ready -> rerun = analyzed.analysis
      }
      if (!AndroidContractCallAnalyzer.same(reviewedAnalysis, rerun!!) ||
        !AndroidContractCallAnalyzer.validatesFeeEditSource(request, rerun!!) ||
        AndroidContractCallReviewPolicy.review(request, rerun!!, pendingBackup = false) == null ||
        operation.cancelled.get() ||
        !finalValidation()
      ) return AndroidVaultContractCallExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) return AndroidVaultContractCallExecution.Expired

      digest = ByteBuffer.allocateDirect(EVM_DIGEST_LENGTH).apply { put(rerun!!.digest); flip() }
      val signingCopy = copyPlaintext(plaintext)
      try {
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest!!)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultContractCallExecution.Failed(
            AndroidVaultCoordinatorFailure.Core(signed.reason),
          )
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally {
        wipeRejectedPlaintext(signingCopy)
      }
      if (operation.cancelled.get() || request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
        return if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) {
          AndroidVaultContractCallExecution.Expired
        } else AndroidVaultContractCallExecution.Failed(AndroidVaultCoordinatorFailure.Cancelled)
      }

      when (val result = AndroidContractCallFinalizer.finalize(request, rerun!!.reviewCommitment, signature!!)) {
        is AndroidContractCallFinalizationResult.Failed -> return AndroidVaultContractCallExecution.Failed(
          AndroidVaultCoordinatorFailure.Core(result.reason),
        )
        is AndroidContractCallFinalizationResult.Ready -> finalized = result.finalized
      }
      val completed = finalized!!
      if (!completed.recoveredSigner.contentEquals(request.signer.addressBytes) ||
        !matchesAddress(derivedAddress!!, completed.recoveredSigner) || operation.cancelled.get() ||
        !finalValidation()
      ) return AndroidVaultContractCallExecution.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
      if (request.evidenceExpiresAtMs <= System.currentTimeMillis()) return AndroidVaultContractCallExecution.Expired
      val raw = completed.rawTransaction
      completed.transactionHash.fill(0); completed.recoveredSigner.fill(0)
      finalized = null
      AndroidVaultContractCallExecution.Signed(raw)
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      derivedAddress?.let(::wipeRejectedPlaintext)
      rerun?.let(AndroidContractCallAnalyzer::clear)
      digest?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
      finalized?.let(AndroidContractCallFinalizer::clear)
    }
  }

  private fun discardContractCallExecution(result: AndroidVaultContractCallExecution) {
    if (result is AndroidVaultContractCallExecution.Signed) result.rawTransaction.fill(0)
  }

  private fun executeErc20TransferSign(
    operation: AndroidVaultOpenAuthorization,
    plaintext: ByteBuffer,
    request: AndroidErc20TransferReviewRequest,
    reviewedFacts: AndroidErc20TransferReviewFacts,
    reviewController: AndroidErc20TransferReviewController,
    finalValidation: () -> Boolean,
  ): AndroidVaultErc20TransferResult {
    val path = when {
      request.signer.accountType == "seed" && request.signer.derivationPath != null &&
        isCanonicalDerivationPath(request.signer.derivationPath) -> request.signer.derivationPath
      request.signer.accountType == "private-key" && request.signer.derivationPath == null -> ""
      else -> return erc20Failure("signer profile", AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (request.signer.addressBytes.size != EVM_ADDRESS_LENGTH || reviewedFacts.digest.size != EVM_DIGEST_LENGTH) {
      return erc20Failure("input lengths", AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    if (request.expiresAtMs <= System.currentTimeMillis()) return AndroidVaultErc20TransferResult.Expired
    val expectedSigner = request.signer.addressBytes.copyOf()
    val pathBuffer = directPublic(path)
    var derivedAddress: ByteBuffer? = null
    var rerun: AndroidErc20TransferReviewFacts? = null
    var digest: ByteBuffer? = null
    var signature: ByteBuffer? = null
    return try {
      when (val derived = deriveFromPlaintextCopy(plaintext, path)) {
        is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultErc20TransferResult.Failed(
          AndroidVaultCoordinatorFailure.Core(derived.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> derivedAddress = derived.bytes
      }
      if (!matchesAddress(derivedAddress!!, request.signer.addressBytes) || operation.cancelled.get() ||
        !finalValidation()
      ) return erc20Failure("derived signer or authority", AndroidVaultCoordinatorFailure.InvalidOperation)
      if (request.expiresAtMs <= System.currentTimeMillis()) return AndroidVaultErc20TransferResult.Expired
      rerun = reviewController.revalidate(System.currentTimeMillis())
        ?: return erc20Failure("post-auth review", AndroidVaultCoordinatorFailure.InvalidOperation)
      if (operation.cancelled.get() || !finalValidation()) {
        return erc20Failure("pre-sign authority", AndroidVaultCoordinatorFailure.Cancelled)
      }
      digest = ByteBuffer.allocateDirect(EVM_DIGEST_LENGTH).apply { put(rerun!!.digest); flip() }
      val signingCopy = copyPlaintext(plaintext)
      try {
        when (val signed = AndroidVaultSecretOperations.signEvmDigest(signingCopy, pathBuffer, digest!!)) {
          is AndroidVaultPublicBytesResult.Failed -> return AndroidVaultErc20TransferResult.Failed(
            AndroidVaultCoordinatorFailure.Core(signed.reason),
          )
          is AndroidVaultPublicBytesResult.Ready -> signature = signed.bytes
        }
      } finally {
        wipeRejectedPlaintext(signingCopy)
      }
      if (operation.cancelled.get() || !finalValidation()) {
        return erc20Failure("post-sign authority", AndroidVaultCoordinatorFailure.Cancelled)
      }
      if (request.expiresAtMs <= System.currentTimeMillis()) return AndroidVaultErc20TransferResult.Expired
      val signatureBytes = ByteArray(signature!!.remaining()).also { signature!!.duplicate().get(it) }
      when (val terminal = reviewController.finalize(System.currentTimeMillis(), signatureBytes)) {
        is AndroidErc20TransferTerminal.Signed -> {
          if (operation.cancelled.get() || !finalValidation() ||
            !terminal.evidence.recoveredSigner.contentEquals(expectedSigner)
          ) {
            terminal.evidence.rawTransaction.fill(0)
            terminal.evidence.transactionHash.fill(0)
            terminal.evidence.recoveredSigner.fill(0)
            erc20Failure("final signer or authority", AndroidVaultCoordinatorFailure.InvalidOperation)
          } else AndroidVaultErc20TransferResult.Signed(terminal.evidence)
        }
        AndroidErc20TransferTerminal.Expired -> AndroidVaultErc20TransferResult.Expired
        else -> erc20Failure("transaction finalization: ${terminal.javaClass.simpleName}", AndroidVaultCoordinatorFailure.InvalidOperation)
      }
    } finally {
      wipeRejectedPlaintext(pathBuffer)
      derivedAddress?.let(::wipeRejectedPlaintext)
      digest?.let(::wipeRejectedPlaintext)
      signature?.let(::wipeRejectedPlaintext)
      rerun?.let(reviewController::clearRevalidation)
      expectedSigner.fill(0)
    }
  }

  private fun erc20Failure(
    stage: String,
    reason: AndroidVaultCoordinatorFailure,
  ): AndroidVaultErc20TransferResult.Failed {
    if (BuildConfig.WREN_QUALIFICATION_BUILD) {
      val detail = when (reason) {
        is AndroidVaultCoordinatorFailure.Core -> "Core(${reason.reason.status})"
        is AndroidVaultCoordinatorFailure.Crypto -> "Crypto(${reason.reason})"
        is AndroidVaultCoordinatorFailure.Storage -> "Storage(${reason.reason})"
        else -> reason.javaClass.simpleName
      }
      Log.w("WrenErc20Auth", "signing failed at $stage: $detail")
    }
    return AndroidVaultErc20TransferResult.Failed(reason)
  }

  private fun discardErc20TransferExecution(result: AndroidVaultErc20TransferResult) {
    if (result is AndroidVaultErc20TransferResult.Signed) {
      result.evidence.rawTransaction.fill(0)
      result.evidence.transactionHash.fill(0)
      result.evidence.recoveredSigner.fill(0)
    }
  }

  private fun copyPlaintext(plaintext: ByteBuffer): ByteBuffer =
    ByteBuffer.allocateDirect(plaintext.capacity()).apply {
      put(plaintext.duplicate().apply {
        position(0)
        limit(plaintext.capacity())
      })
      flip()
    }

  private fun directPublic(value: String): ByteBuffer =
    ByteBuffer.allocateDirect(value.length).apply {
      put(value.toByteArray(Charsets.UTF_8))
      flip()
    }

  private fun matchesAddress(address: ByteBuffer, expected: ByteArray): Boolean {
    if (address.remaining() != expected.size) return false
    val source = address.duplicate()
    var difference = 0
    for (byte in expected) difference = difference or ((source.get().toInt() and 0xff) xor (byte.toInt() and 0xff))
    return difference == 0
  }

  private fun isCanonicalDerivationPath(path: String): Boolean {
    if (path.length !in 3..MAX_DERIVATION_PATH_LENGTH || !path.startsWith("m/")) return false
    val segments = path.substring(2).split('/')
    if (segments.isEmpty()) return false
    return segments.all { segment ->
      val match = DERIVATION_SEGMENT.matchEntire(segment) ?: return@all false
      val index = match.groupValues[1].toLongOrNull() ?: return@all false
      index <= MAX_DERIVATION_INDEX
    }
  }

  private fun deriveFromPlaintextCopy(
    plaintext: ByteBuffer,
    path: String,
  ): AndroidVaultPublicBytesResult {
    val copy = ByteBuffer.allocateDirect(plaintext.capacity()).apply {
      val source = plaintext.duplicate().apply {
        position(0)
        limit(plaintext.capacity())
      }
      put(source)
      flip()
    }
    val pathBuffer = ByteBuffer.allocateDirect(path.length).apply {
      put(path.toByteArray(Charsets.UTF_8))
      flip()
    }
    return try {
      AndroidVaultSecretOperations.deriveEvmAddress(copy, pathBuffer)
    } finally {
      wipeRejectedPlaintext(copy)
      wipeRejectedPlaintext(pathBuffer)
    }
  }

  fun cancel(operation: AndroidVaultCreateAuthorization): AndroidVaultCommitResult {
    operation.cancelled.set(true)
    val cancelState = synchronized(monitor) {
      val current = state
      when {
        current is State.Creating && current.operation === operation -> {
          state = State.Idle
          CancelState.CLEAN_NOW
        }
        current is State.Committing && current.operation === operation -> CancelState.DEFER_CLEANUP
        else -> CancelState.NOT_OWNED
      }
    }
    if (cancelState == CancelState.NOT_OWNED) {
      return AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    return if (
      cancelState == CancelState.CLEAN_NOW &&
      AndroidVaultCryptography.deleteKey(operation.vaultId) is VaultKeyDeletion.Failed
    ) {
      maintenance.blockAdmission()
      AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.CleanupFailed)
    } else {
      AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.Cancelled)
    }
  }

  fun cancel(operation: AndroidVaultTimedCreateAuthorization): AndroidVaultCommitResult {
    operation.cancelled.set(true)
    val owned = synchronized(monitor) {
      val current = state
      if (
        current is State.CreatingAwaitingAuthentication &&
        current.operation === operation
      ) {
        state = State.Idle
        true
      } else {
        false
      }
    }
    if (!owned) {
      return AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
    return if (AndroidVaultCryptography.deleteKey(operation.vaultId) is VaultKeyDeletion.Failed) {
      maintenance.blockAdmission()
      AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.CleanupFailed)
    } else {
      AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.Cancelled)
    }
  }

  fun cancel(operation: AndroidVaultOpenAuthorization): AndroidVaultOpenResult<Nothing> {
    operation.cancelled.set(true)
    val owned = synchronized(monitor) {
      val current = state
      val matches = when (current) {
        is State.Opening -> {
          if (current.operation === operation) state = State.Idle
          current.operation === operation
        }
        is State.Executing -> current.operation === operation
        else -> false
      }
      matches
    }
    return if (owned) {
      AndroidVaultOpenResult.Failed(AndroidVaultCoordinatorFailure.Cancelled)
    } else {
      AndroidVaultOpenResult.Failed(AndroidVaultCoordinatorFailure.InvalidOperation)
    }
  }

  fun cancel(operation: AndroidVaultTimedOpenAuthorization): AndroidVaultOpenResult<Nothing> {
    operation.cancelled.set(true)
    val owned = synchronized(monitor) {
      val current = state
      if (
        current is State.OpeningAwaitingAuthentication &&
        current.operation === operation
      ) {
        state = State.Idle
        true
      } else {
        false
      }
    }
    return AndroidVaultOpenResult.Failed(
      if (owned) AndroidVaultCoordinatorFailure.Cancelled
      else AndroidVaultCoordinatorFailure.InvalidOperation,
    )
  }

  fun lock() {
    val createToClean = synchronized(monitor) {
      when (val current = state) {
        is State.CreatingAwaitingAuthentication -> {
          current.operation.cancelled.set(true)
          state = State.Idle
          current.operation.vaultId
        }
        is State.Creating -> {
          current.operation.cancelled.set(true)
          state = State.Idle
          current.operation.vaultId
        }
        is State.Committing -> {
          current.operation.cancelled.set(true)
          null
        }
        is State.Persisting -> {
          // The durable commit point has been crossed. Keep the key/record pair intact.
          null
        }
        is State.Deleting -> {
          // Deletion has already started; finish file-before-key ordering without interruption.
          null
        }
        is State.Reconciling -> {
          // Inventory and key deletion are intentionally non-interruptible once started.
          null
        }
        is State.Opening -> {
          current.operation.cancelled.set(true)
          state = State.Idle
          null
        }
        is State.OpeningAwaitingAuthentication -> {
          current.operation.cancelled.set(true)
          state = State.Idle
          null
        }
        is State.Executing -> {
          current.operation.cancelled.set(true)
          null
        }
        State.Idle -> null
      }
    }
    createToClean?.let { vaultId ->
      if (AndroidVaultCryptography.deleteKey(vaultId) is VaultKeyDeletion.Failed) {
        maintenance.blockAdmission()
      }
    }
  }

  private fun failCreate(
    operation: AndroidVaultCreateAuthorization,
    reason: AndroidVaultCoordinatorFailure,
    removeEnvelope: Boolean = false,
  ): AndroidVaultCommitResult =
    if (
      removeEnvelope &&
      store.delete(operation.vaultId) is VaultEnvelopeDeletion.Failed
    ) {
      maintenance.blockAdmission()
      AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.CleanupFailed)
    } else if (
      AndroidVaultCryptography.deleteKey(operation.vaultId) is VaultKeyDeletion.Failed
    ) {
      maintenance.blockAdmission()
      AndroidVaultCommitResult.Failed(AndroidVaultCoordinatorFailure.CleanupFailed)
    } else {
      AndroidVaultCommitResult.Failed(reason)
    }

  private fun enterPersistence(operation: AndroidVaultCreateAuthorization): Boolean =
    synchronized(monitor) {
      val current = state
      if (
        current is State.Committing &&
        current.operation === operation &&
        !operation.cancelled.get()
      ) {
        state = State.Persisting(operation)
        true
      } else {
        false
      }
    }

  private fun flattenPublic(
    result: AndroidVaultOpenResult<AndroidVaultPublicBytesResult>,
  ): AndroidVaultOpenResult<ByteBuffer> =
    when (result) {
      is AndroidVaultOpenResult.Failed -> result
      is AndroidVaultOpenResult.Opened -> when (val core = result.value) {
        is AndroidVaultPublicBytesResult.Failed -> AndroidVaultOpenResult.Failed(
          AndroidVaultCoordinatorFailure.Core(core.reason),
        )
        is AndroidVaultPublicBytesResult.Ready -> AndroidVaultOpenResult.Opened(core.bytes)
      }
    }

  private fun flattenRecovery(
    result: AndroidVaultOpenResult<AndroidVaultRecoveryResult>,
  ): AndroidVaultOpenResult<AndroidNativeSecret> =
    when (result) {
      is AndroidVaultOpenResult.Failed -> result
      is AndroidVaultOpenResult.Opened -> when (val core = result.value) {
        is AndroidVaultRecoveryResult.Failed -> AndroidVaultOpenResult.Failed(
          AndroidVaultCoordinatorFailure.Core(core.reason),
        )
        is AndroidVaultRecoveryResult.Ready -> AndroidVaultOpenResult.Opened(core.secret)
      }
    }

  private fun wipeRejectedPlaintext(plaintext: ByteBuffer) {
    if (plaintext.isDirect && plaintext.capacity() in 1..4096) {
      if (WrenCoreNative.wipeSecret(plaintext) == 0) return
    }
    if (!plaintext.isReadOnly) {
      for (index in 0 until plaintext.capacity()) {
        plaintext.put(index, 0.toByte())
      }
    }
  }

  private fun AndroidVaultCommitResult.failureReason(): AndroidVaultCoordinatorFailure =
    (this as? AndroidVaultCommitResult.Failed)?.reason
      ?: AndroidVaultCoordinatorFailure.CleanupFailed

  private enum class CancelState {
    NOT_OWNED,
    CLEAN_NOW,
    DEFER_CLEANUP,
  }

  private sealed interface AndroidVaultIdentifiedAccountResult {
    data class Identified(val account: AndroidVaultIdentifiedAccount) :
      AndroidVaultIdentifiedAccountResult

    data class Failed(val reason: AndroidNativeCoreFailure) : AndroidVaultIdentifiedAccountResult
  }

  private sealed interface AndroidVaultPersonalSignExecution {
    data class Signed(val signature: String) : AndroidVaultPersonalSignExecution

    data object Expired : AndroidVaultPersonalSignExecution

    data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultPersonalSignExecution
  }

  private sealed interface AndroidVaultNativeTransferExecution {
    data class Signed(
      val rawTransaction: ByteArray,
      val transactionHash: ByteArray,
    ) : AndroidVaultNativeTransferExecution

    data object Expired : AndroidVaultNativeTransferExecution

    data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultNativeTransferExecution
  }

  private sealed interface AndroidVaultEip1559ReplacementExecution {
    data class Signed(val rawTransaction: ByteArray) : AndroidVaultEip1559ReplacementExecution

    data object Expired : AndroidVaultEip1559ReplacementExecution

    data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultEip1559ReplacementExecution
  }

  private sealed interface AndroidVaultContractCallExecution {
    data class Signed(val rawTransaction: ByteArray) : AndroidVaultContractCallExecution

    data object Expired : AndroidVaultContractCallExecution

    data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidVaultContractCallExecution
  }

  private sealed interface AndroidEip7702RevocationExecution {
    data class Signed(val evidence: AndroidFinalizedEip7702Revocation) : AndroidEip7702RevocationExecution
    data object Expired : AndroidEip7702RevocationExecution
    data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidEip7702RevocationExecution
  }

  private sealed interface State {
    data object Idle : State

    data class CreatingAwaitingAuthentication(
      val operation: AndroidVaultTimedCreateAuthorization,
    ) : State

    data class Creating(val operation: AndroidVaultCreateAuthorization) : State

    data class Committing(val operation: AndroidVaultCreateAuthorization) : State

    data class Persisting(val operation: AndroidVaultCreateAuthorization) : State

    data class OpeningAwaitingAuthentication(
      val operation: AndroidVaultTimedOpenAuthorization,
    ) : State

    data class Opening(val operation: AndroidVaultOpenAuthorization) : State

    data class Executing(val operation: AndroidVaultOpenAuthorization) : State

    data class Deleting(val operation: Any) : State

    data class Reconciling(val operation: Any) : State
  }

  private companion object {
    const val AUTHENTICATION_PROMPT_TIMEOUT_MILLIS = 60_000L
    const val CANONICAL_EVM_PATH = "m/44'/60'/0'/0/0"
    const val EVM_ADDRESS_LENGTH = 20
    const val EVM_DIGEST_LENGTH = 32
    const val MAX_PERSONAL_SIGN_MESSAGE_LENGTH = 8 * 1024
    const val MAX_DERIVATION_PATH_LENGTH = 128
    const val MAX_DERIVATION_INDEX = 0x7fff_ffffL
    val DERIVATION_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  }
}
