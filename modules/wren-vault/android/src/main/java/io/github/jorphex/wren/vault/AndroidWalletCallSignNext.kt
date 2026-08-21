package io.github.jorphex.wren.vault

import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise

/** Fresh-auth finalizer for one previously approved high-level contract call. */
internal class AndroidWalletCallSignNextController(
  private val activity: FragmentActivity, private val coordinator: AndroidVaultCoordinator,
  private val sessions: AndroidWalletCallSessionRegistry, private val sessionId: String, private val callIndex: Int,
  private val request: AndroidContractCallRequest, private val analysis: AndroidContractCallAnalysis,
  private val admitted: () -> Boolean, private val promise: Promise,
) {
  fun start() {
    val session = sessions.current(sessionId, callIndex, System.currentTimeMillis())
    if (session == null || !sessions.matches(session, request.signer.id, request.signer.address, request.chain.id,
        request.destinationAddress, "0x${request.value.toString(16)}", request.calldataHex) || !admitted()) return interrupted()
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> interrupted()
      is AndroidVaultOpenStart.Authorize -> authenticate(opened.operation, session)
    }
  }
  private fun authenticate(open: AndroidVaultOpenAuthorization, session: AndroidWalletCallApprovalSession) {
    val info = BiometricPrompt.PromptInfo.Builder().setTitle("Confirm call ${callIndex + 1} of ${session.calls.size}")
      .setDescription("Requested by ${session.requesterLabel}")
      .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
    BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        if (result.cryptoObject?.cipher !== open.cipher || !admitted()) { coordinator.cancel(open); return interrupted() }
        when (val signed = coordinator.finishContractCallSign(open, request, analysis) { admitted() && sessions.current(sessionId, callIndex, System.currentTimeMillis()) != null }) {
          is AndroidVaultContractCallResult.Signed -> if (sessions.advanceSigned(sessionId, callIndex)) {
            val raw = signed.rawTransaction; promise.resolve(mapOf("outcome" to "signed", "identity" to request.operationId, "rawTransaction" to raw.joinToString(prefix = "0x", separator = "") { "%02x".format(it) })); raw.fill(0)
          } else interrupted()
          AndroidVaultContractCallResult.Expired -> promise.resolve(mapOf("outcome" to "expired", "identity" to request.operationId))
          is AndroidVaultContractCallResult.Failed -> interrupted()
        }
        request.clear(); AndroidContractCallAnalyzer.clear(analysis)
      }
      override fun onAuthenticationError(errorCode: Int, errString: CharSequence) { coordinator.cancel(open); interrupted() }
    }).authenticate(info, BiometricPrompt.CryptoObject(open.cipher))
  }
  private fun interrupted() { request.clear(); AndroidContractCallAnalyzer.clear(analysis); promise.resolve(mapOf("outcome" to "interrupted", "identity" to request.operationId)) }
}

/** Native-transfer equivalent; no second transaction-review screen is shown. */
internal class AndroidWalletCallNativeTransferSignNextController(
  private val activity: FragmentActivity, private val coordinator: AndroidVaultCoordinator,
  private val sessions: AndroidWalletCallSessionRegistry, private val sessionId: String, private val callIndex: Int,
  private val request: AndroidNativeTransferRequest, private val analysis: AndroidNativeTransferAnalysis,
  private val admitted: () -> Boolean, private val promise: Promise,
) {
  fun start() {
    val session = sessions.current(sessionId, callIndex, System.currentTimeMillis())
    if (session == null || !sessions.matches(session, request.signer.id, request.signer.address, request.chain.id,
        request.recipientAddress, "0x${request.value.toString(16)}", "0x") || !admitted()) return interrupted()
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> interrupted()
      is AndroidVaultOpenStart.Authorize -> BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          if (result.cryptoObject?.cipher !== opened.operation.cipher || !admitted()) { coordinator.cancel(opened.operation); return interrupted() }
          when (val signed = coordinator.finishNativeTransferSign(opened.operation, request, analysis) {
            admitted() && sessions.current(sessionId, callIndex, System.currentTimeMillis()) != null
          }) {
            is AndroidVaultNativeTransferResult.Signed -> if (sessions.advanceSigned(sessionId, callIndex)) {
              val raw = signed.rawTransaction; promise.resolve(mapOf("outcome" to "signed", "identity" to request.operationId, "rawTransaction" to raw.joinToString(prefix = "0x", separator = "") { "%02x".format(it) })); raw.fill(0)
            } else interrupted()
            AndroidVaultNativeTransferResult.Expired -> promise.resolve(mapOf("outcome" to "expired", "identity" to request.operationId))
            is AndroidVaultNativeTransferResult.Failed -> interrupted()
          }
          request.clear(); AndroidNativeTransferAnalyzer.clear(analysis)
        }
        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) { coordinator.cancel(opened.operation); interrupted() }
      }).authenticate(BiometricPrompt.PromptInfo.Builder().setTitle("Confirm call ${callIndex + 1} of ${session.calls.size}")
        .setDescription("Requested by ${session.requesterLabel}").setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build(), BiometricPrompt.CryptoObject(opened.operation.cipher))
    }
  }
  private fun interrupted() { request.clear(); AndroidNativeTransferAnalyzer.clear(analysis); promise.resolve(mapOf("outcome" to "interrupted", "identity" to request.operationId)) }
}
