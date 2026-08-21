package io.github.jorphex.wren.vault

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import java.util.concurrent.atomic.AtomicBoolean

internal interface AndroidWalletCallSignNextLifecycle : AndroidSigningFlowLifecycle {
  /** Session cancellation is exact and never expands into a vault-wide lock. */
  fun cancelForSession(sessionId: String): Boolean
}

/** Fresh-auth finalizer for one previously approved high-level contract call. */
internal class AndroidWalletCallSignNextController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val sessions: AndroidWalletCallSessionRegistry,
  private val sessionId: String,
  private val callIndex: Int,
  private val request: AndroidContractCallRequest,
  private val analysis: AndroidContractCallAnalysis,
  private val admitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidWalletCallSignNextLifecycle {
  private val identity = request.operationId
  private val settled = AtomicBoolean(false)
  private var openAuthorization: AndroidVaultOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null

  fun start() {
    val session = sessions.current(sessionId, callIndex, System.currentTimeMillis())
    if (
      session == null ||
      !sessions.matches(
        session,
        request.signer.id,
        request.signer.address,
        request.chain.id,
        request.destinationAddress,
        "0x${request.value.toString(16)}",
        request.calldataHex,
      ) ||
      !admitted()
    ) {
      interrupted()
      return
    }
    val opened = try {
      coordinator.beginOpen(request.signer.vaultId)
    } catch (_: RuntimeException) {
      interrupted()
      return
    }
    when (opened) {
      is AndroidVaultOpenStart.Failed -> interrupted()
      is AndroidVaultOpenStart.Authorize -> authenticate(opened.operation, session)
    }
  }

  override fun interruptForLifecycle() {
    interrupted()
  }

  override fun cancelForSession(sessionId: String): Boolean {
    if (this.sessionId != sessionId) return false
    interrupted()
    return true
  }

  private fun authenticate(
    open: AndroidVaultOpenAuthorization,
    session: AndroidWalletCallApprovalSession,
  ) {
    openAuthorization = open
    try {
      val prompt = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            biometric = null
            if (settled.get()) return
            if (result.cryptoObject?.cipher !== open.cipher || !admitted()) {
              interrupted()
              return
            }
            val signed = try {
              coordinator.finishContractCallSign(open, request, analysis) {
                admitted() &&
                  sessions.current(sessionId, callIndex, System.currentTimeMillis()) != null
              }
            } catch (_: RuntimeException) {
              interrupted()
              return
            }
            openAuthorization = null
            when (signed) {
              is AndroidVaultContractCallResult.Signed -> completeSigned(signed.rawTransaction)
              AndroidVaultContractCallResult.Expired -> finish("expired")
              is AndroidVaultContractCallResult.Failed -> interrupted()
            }
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            biometric = null
            interrupted()
          }
        },
      )
      biometric = prompt
      val info = BiometricPrompt.PromptInfo.Builder()
        .setTitle("Confirm call ${callIndex + 1} of ${session.calls.size}")
        .setDescription("Requested by ${session.requesterLabel}")
        .setAllowedAuthenticators(
          BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL,
        )
        .build()
      prompt.authenticate(info, BiometricPrompt.CryptoObject(open.cipher))
    } catch (_: RuntimeException) {
      interrupted()
    }
  }

  private fun completeSigned(rawTransaction: ByteArray) {
    try {
      if (!sessions.advanceSigned(sessionId, callIndex)) {
        interrupted()
        return
      }
      finish(
        outcome = "signed",
        rawTransaction = rawTransaction.joinToString(prefix = "0x", separator = "") {
          "%02x".format(it)
        },
      )
    } finally {
      rawTransaction.fill(0)
    }
  }

  private fun interrupted() {
    finish("interrupted")
  }

  private fun finish(outcome: String, rawTransaction: String? = null) {
    if (!settled.compareAndSet(false, true)) return
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    openAuthorization?.let { runCatching { coordinator.cancel(it) } }
    openAuthorization = null
    request.clear()
    AndroidContractCallAnalyzer.clear(analysis)
    runCatching(onSettled)
    val response = mutableMapOf<String, Any>("outcome" to outcome, "identity" to identity)
    rawTransaction?.let { response["rawTransaction"] = it }
    promise.resolve(response)
  }
}

/** Native-transfer equivalent; no second transaction-review screen is shown. */
internal class AndroidWalletCallNativeTransferSignNextController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val sessions: AndroidWalletCallSessionRegistry,
  private val sessionId: String,
  private val callIndex: Int,
  private val request: AndroidNativeTransferRequest,
  private val analysis: AndroidNativeTransferAnalysis,
  private val admitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidWalletCallSignNextLifecycle {
  private val identity = request.operationId
  private val settled = AtomicBoolean(false)
  private var openAuthorization: AndroidVaultOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null

  fun start() {
    val session = sessions.current(sessionId, callIndex, System.currentTimeMillis())
    if (
      session == null ||
      !sessions.matches(
        session,
        request.signer.id,
        request.signer.address,
        request.chain.id,
        request.recipientAddress,
        "0x${request.value.toString(16)}",
        "0x",
      ) ||
      !admitted()
    ) {
      interrupted()
      return
    }
    val opened = try {
      coordinator.beginOpen(request.signer.vaultId)
    } catch (_: RuntimeException) {
      interrupted()
      return
    }
    when (opened) {
      is AndroidVaultOpenStart.Failed -> interrupted()
      is AndroidVaultOpenStart.Authorize -> authenticate(opened.operation, session)
    }
  }

  override fun interruptForLifecycle() {
    interrupted()
  }

  override fun cancelForSession(sessionId: String): Boolean {
    if (this.sessionId != sessionId) return false
    interrupted()
    return true
  }

  private fun authenticate(
    open: AndroidVaultOpenAuthorization,
    session: AndroidWalletCallApprovalSession,
  ) {
    openAuthorization = open
    try {
      val prompt = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            biometric = null
            if (settled.get()) return
            if (result.cryptoObject?.cipher !== open.cipher || !admitted()) {
              interrupted()
              return
            }
            val signed = try {
              coordinator.finishNativeTransferSign(open, request, analysis) {
                admitted() &&
                  sessions.current(sessionId, callIndex, System.currentTimeMillis()) != null
              }
            } catch (_: RuntimeException) {
              interrupted()
              return
            }
            openAuthorization = null
            when (signed) {
              is AndroidVaultNativeTransferResult.Signed -> completeSigned(signed.rawTransaction)
              AndroidVaultNativeTransferResult.Expired -> finish("expired")
              is AndroidVaultNativeTransferResult.Failed -> interrupted()
            }
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            biometric = null
            interrupted()
          }
        },
      )
      biometric = prompt
      val info = BiometricPrompt.PromptInfo.Builder()
        .setTitle("Confirm call ${callIndex + 1} of ${session.calls.size}")
        .setDescription("Requested by ${session.requesterLabel}")
        .setAllowedAuthenticators(
          BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL,
        )
        .build()
      prompt.authenticate(info, BiometricPrompt.CryptoObject(open.cipher))
    } catch (_: RuntimeException) {
      interrupted()
    }
  }

  private fun completeSigned(rawTransaction: ByteArray) {
    try {
      if (!sessions.advanceSigned(sessionId, callIndex)) {
        interrupted()
        return
      }
      finish(
        outcome = "signed",
        rawTransaction = rawTransaction.joinToString(prefix = "0x", separator = "") {
          "%02x".format(it)
        },
      )
    } finally {
      rawTransaction.fill(0)
    }
  }

  private fun interrupted() {
    finish("interrupted")
  }

  private fun finish(outcome: String, rawTransaction: String? = null) {
    if (!settled.compareAndSet(false, true)) return
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    openAuthorization?.let { runCatching { coordinator.cancel(it) } }
    openAuthorization = null
    request.clear()
    AndroidNativeTransferAnalyzer.clear(analysis)
    runCatching(onSettled)
    val response = mutableMapOf<String, Any>("outcome" to outcome, "identity" to identity)
    rawTransaction?.let { response["rawTransaction"] = it }
    promise.resolve(response)
  }
}
