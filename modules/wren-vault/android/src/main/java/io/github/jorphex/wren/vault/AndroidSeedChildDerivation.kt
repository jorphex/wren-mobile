package io.github.jorphex.wren.vault

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean

/** The bridge accepts a bounded zero-based child index. */
internal data class AndroidSeedChildDerivationRequest(
  val vaultId: String,
  val index: Int,
) {
  val derivationPath: String get() = "m/44'/60'/0'/0/$index"
}

internal object AndroidSeedChildDerivationRequestParser {
  fun parse(value: Map<String, Any?>): AndroidSeedChildDerivationRequest? {
    if (value.keys != setOf("vaultId", "index")) return null
    val vaultId = (value["vaultId"] as? String)?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?: return null
    val index = (value["index"] as? Number)?.let(::exactInt) ?: return null
    return index.takeIf { it in 0..MAX_INDEX }
      ?.let { AndroidSeedChildDerivationRequest(vaultId, it) }
  }

  private fun exactInt(value: Number): Int? {
    val number = value.toDouble()
    if (!number.isFinite() || number != number.toInt().toDouble()) return null
    return number.toInt()
  }

  private const val MAX_INDEX = 99
}

/** Public-only admission checks, repeated after the crypto-backed fresh authentication. */
internal object AndroidSeedChildDerivationPolicy {
  fun isAdmitted(snapshot: AndroidSeedChildDerivationAdmission, request: AndroidSeedChildDerivationRequest): Boolean =
    snapshot.vaultKinds[request.vaultId] == "seed" &&
      request.vaultId !in snapshot.deletingVaultIds &&
      snapshot.admittedPaths.none { vaultAndPath ->
        vaultAndPath.first == request.vaultId && vaultAndPath.second == request.derivationPath
      }
}

internal data class AndroidSeedChildDerivationAdmission(
  val vaultKinds: Map<String, String>,
  val deletingVaultIds: Set<String>,
  val admittedPaths: Set<Pair<String, String>>,
)

internal object AndroidSeedChildDerivationPublicAddress {
  fun checksummed(address: ByteBuffer): String {
    val raw = ByteArray(address.remaining())
    address.duplicate().get(raw)
    val lower = raw.joinToString("") { byte -> "%02x".format(Locale.ROOT, byte.toInt() and 0xff) }
    raw.fill(0)
    val hash = AndroidSiweReviewPolicy.keccak256(lower.toByteArray(Charsets.US_ASCII))
    return buildString(42) {
      append("0x")
      lower.forEachIndexed { index, character ->
        val nibble = if (index % 2 == 0) (hash[index / 2].toInt() ushr 4) and 0x0f
        else hash[index / 2].toInt() and 0x0f
        append(if (character in 'a'..'f' && nibble >= 8) character.uppercaseChar() else character)
      }
    }.also { hash.fill(0) }
  }
}

/**
 * A one-shot, crypto-backed authentication flow that has no secret input or native chooser.
 * The resulting address is public; the decrypted seed stays inside [AndroidVaultCoordinator].
 */
internal class AndroidSeedChildDerivationController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidSeedChildDerivationRequest,
  private val admissionAtStart: () -> Boolean,
  private val admissionAfterAuthentication: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) {
  private val settled = AtomicBoolean(false)
  private var authorization: AndroidVaultOpenAuthorization? = null
  private var timedAuthorization: AndroidVaultTimedOpenAuthorization? = null
  private var biometricPrompt: BiometricPrompt? = null

  fun present() {
    if (!admissionAtStart()) {
      interrupted()
      return
    }
    when (val started = coordinator.beginOpen(request.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(started.reason)
      is AndroidVaultOpenStart.Authorize -> {
        authorization = started.operation
        authenticate(started.operation)
      }
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedAuthorization = started.operation
        authenticateTimed(started.operation)
      }
      is AndroidVaultOpenStart.Ready -> {
        coordinator.cancel(started.operation)
        reject(AndroidVaultCoordinatorFailure.InvalidOperation)
      }
    }
  }

  fun interruptForLifecycle() {
    biometricPrompt?.cancelAuthentication()
    biometricPrompt = null
    authorization?.let(coordinator::cancel)
    authorization = null
    timedAuthorization?.let(coordinator::cancel)
    timedAuthorization = null
    cancelled()
  }

  private fun authenticate(operation: AndroidVaultOpenAuthorization) {
    val cipher = operation.cipher
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authorize account derivation")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
    biometricPrompt = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometricPrompt = null
          if (settled.get()) return
          if (!AndroidKeystoreAuthentication.acceptsCrypto(cipher, result)) {
            authorization?.let(coordinator::cancel)
            authorization = null
            reject(AndroidVaultCoordinatorFailure.InvalidOperation)
            return
          }
          finishAuthenticated(operation)
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometricPrompt = null
          if (settled.get()) return
          authorization?.let(coordinator::cancel)
          authorization = null
          if (isUserCancellation(errorCode)) cancelled() else reject(AndroidVaultCoordinatorFailure.Cancelled)
        }
      },
    ).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  private fun authenticateTimed(ticket: AndroidVaultTimedOpenAuthorization) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authorize account derivation")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
    biometricPrompt = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometricPrompt = null
          if (settled.get() || timedAuthorization !== ticket) return
          if (!AndroidKeystoreAuthentication.acceptsPrompt(result) || !admissionAfterAuthentication()) {
            coordinator.cancel(ticket)
            timedAuthorization = null
            if (!admissionAfterAuthentication()) interrupted()
            else reject(AndroidVaultCoordinatorFailure.InvalidOperation)
            return
          }
          when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
            is AndroidVaultOpenStart.Ready -> {
              timedAuthorization = null
              authorization = authorized.operation
              finishAuthenticated(authorized.operation)
            }
            is AndroidVaultOpenStart.Failed -> {
              coordinator.cancel(ticket)
              timedAuthorization = null
              reject(authorized.reason)
            }
            is AndroidVaultOpenStart.Authorize -> {
              coordinator.cancel(authorized.operation)
              timedAuthorization = null
              reject(AndroidVaultCoordinatorFailure.InvalidOperation)
            }
            is AndroidVaultOpenStart.AuthenticateTimed -> {
              coordinator.cancel(authorized.operation)
              timedAuthorization = null
              reject(AndroidVaultCoordinatorFailure.InvalidOperation)
            }
          }
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometricPrompt = null
          if (settled.get() || timedAuthorization !== ticket) return
          coordinator.cancel(ticket)
          timedAuthorization = null
          if (isUserCancellation(errorCode)) cancelled()
          else reject(AndroidVaultCoordinatorFailure.Cancelled)
        }
      },
    ).also { it.authenticate(info) }
  }

  private fun finishAuthenticated(operation: AndroidVaultOpenAuthorization) {
    // A re-publication, deletion transition, or child admission during auth must begin a fresh
    // request. Cancel before decryption so no plaintext is opened for stale authority.
    if (!admissionAfterAuthentication()) {
      coordinator.cancel(operation)
      authorization = null
      interrupted()
      return
    }
    val path = directPublic(request.derivationPath)
    val derived = try {
      coordinator.finishDeriveEvmAddress(operation, path)
    } finally {
      wipePublicBuffer(path)
    }
    authorization = null
    when (derived) {
      is AndroidVaultOpenResult.Failed -> {
        if (!admissionAfterAuthentication()) interrupted() else reject(derived.reason)
      }
      is AndroidVaultOpenResult.Opened -> {
        try {
          if (!admissionAfterAuthentication()) {
            cancelled()
          } else {
            resolve(
              mapOf(
                "outcome" to "derived",
                "vaultId" to request.vaultId,
                "index" to request.index,
                "derivationPath" to request.derivationPath,
                "address" to AndroidSeedChildDerivationPublicAddress.checksummed(derived.value),
              ),
            )
          }
        } finally {
          wipePublicBuffer(derived.value)
        }
      }
    }
  }

  private fun resolve(value: Map<String, Any?>) {
    if (settled.compareAndSet(false, true)) {
      onSettled()
      promise.resolve(value)
    }
  }

  private fun cancelled() = resolve(mapOf("outcome" to "cancelled"))

  private fun interrupted() = cancelled()

  private fun reject(reason: AndroidVaultCoordinatorFailure) {
    if (settled.compareAndSet(false, true)) {
      onSettled()
      promise.reject("E_SEED_CHILD_DERIVATION_FAILED", "Account derivation failed.", null)
    }
  }

  private fun isUserCancellation(errorCode: Int): Boolean = errorCode == BiometricPrompt.ERROR_CANCELED ||
    errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
    errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON

  private fun directPublic(value: String): ByteBuffer = ByteBuffer.allocateDirect(value.length).apply {
    put(value.toByteArray(Charsets.US_ASCII))
    flip()
  }

  private fun wipePublicBuffer(buffer: ByteBuffer) {
    if (!buffer.isReadOnly) for (index in 0 until buffer.capacity()) buffer.put(index, 0)
  }
}
