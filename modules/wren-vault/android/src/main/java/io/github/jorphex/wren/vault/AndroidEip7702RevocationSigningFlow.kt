package io.github.jorphex.wren.vault

import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import expo.modules.kotlin.Promise
import java.math.BigInteger
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Dedicated native review/controller. It owns both authorization and outer signatures. */
internal class AndroidEip7702RevocationSigningFlowFragment : DialogFragment() {
  private var controller: AndroidEip7702RevocationSigningFlowController? = null
  override fun onCreate(state: Bundle?) { super.onCreate(state); controller = arguments?.getString(ARG)?.let(AndroidEip7702RevocationSigningFlowRegistry::find) }
  override fun onCreateDialog(state: Bundle?): Dialog = Dialog(requireContext(), AndroidWrenSigningUi.DIALOG_THEME).also { it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); AndroidWrenSigningUi.styleDialog(it) }
  override fun onCreateView(inflater: android.view.LayoutInflater, container: android.view.ViewGroup?, state: Bundle?): View? {
    val id = requireArguments().getString(ARG) ?: return null
    val active = controller ?: AndroidEip7702RevocationSigningFlowRegistry.find(id) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply { addView(active.createView(requireContext(), this@AndroidEip7702RevocationSigningFlowFragment)) }
  }
  override fun onStart() { super.onStart(); dialog?.window?.apply { addFlags(WindowManager.LayoutParams.FLAG_SECURE); AndroidWrenSigningUi.configureFullScreen(this) } }
  override fun onCancel(dialog: android.content.DialogInterface) { controller?.rejectByUser(); super.onCancel(dialog) }
  override fun onDismiss(dialog: android.content.DialogInterface) { controller?.dismissedUnexpectedly(); super.onDismiss(dialog) }
  override fun onDestroy() { controller?.interruptForLifecycle(); controller = null; super.onDestroy() }
  fun closeFromController() = dismissAllowingStateLoss()
  companion object {
    private const val ARG = "wren.eip7702-revocation.session-id"
    fun show(activity: FragmentActivity, id: String): AndroidEip7702RevocationSigningFlowFragment = AndroidEip7702RevocationSigningFlowFragment().apply { arguments = Bundle().apply { putString(ARG, id) }; isCancelable = true }.also { it.show(activity.supportFragmentManager, "wren.eip7702-revocation.$id") }
  }
}

internal class AndroidEip7702RevocationSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidEip7702RevocationRequest,
  private val analysis: AndroidEip7702RevocationAnalysis,
  private val isSignerAdmitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private val captureDetected = AtomicBoolean(false)
  private val handler = Handler(Looper.getMainLooper())
  private var fragment: AndroidEip7702RevocationSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var approve: Button? = null
  private var expiry: Runnable? = null
  private var stopCapture: (() -> Unit)? = null

  fun present() {
    if (expired()) return settle("expired")
    if (!isSignerAdmitted()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return reject(Failure.DEVICE_LOCK)
    try {
      AndroidEip7702RevocationSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) {
        stopCapture = AndroidEip7702RevocationCaptureApi34.register(activity) {
          captureDetected.set(true)
          settle("interrupted")
        }
      }
      fragment = AndroidEip7702RevocationSigningFlowFragment.show(activity, sessionId)
      expiry = Runnable { settle("expired") }.also {
        handler.postDelayed(it, (request.evidenceExpiresAtMs - System.currentTimeMillis()).coerceAtLeast(0))
      }
    } catch (_: RuntimeException) {
      settle("interrupted")
    }
  }

  fun createView(context: Context, owner: AndroidEip7702RevocationSigningFlowFragment): View {
    fragment = owner
    return AndroidWrenSigningUi.root(context) {
      addView(AndroidWrenSigningUi.label(context, "Review delegation removal", 26, heading = true))
      addView(AndroidWrenSigningUi.value(
        context,
        "This action clears the account's EIP-7702 delegation. Receipt success alone does not prove clearance.",
        strong = true,
      ))
      fact(context, "Account", request.signer.address, technical = true)
      fact(context, "Network", request.chainId)
      fact(context, "Current delegate", request.currentDelegate, technical = true)
      fact(context, "Maximum native fee", request.maximumNativeFee.toString(), technical = true)
      addView(AndroidWrenSigningUi.label(context, "Technical details", 18, heading = true))
      fact(context, "Authorization nonce", request.authorizationNonce.toString(), technical = true)
      fact(context, "Transaction nonce", "${request.nonce} → ${request.expectedFinalNonce}", technical = true)
      fact(context, "Review expires", java.text.SimpleDateFormat(
        "yyyy-MM-dd HH:mm:ss 'UTC'",
        java.util.Locale.ROOT,
      ).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }.format(java.util.Date(request.evidenceExpiresAtMs)))
      if (request.warnings.isNotEmpty()) {
        addView(AndroidWrenSigningUi.label(context, "Warnings", 18, heading = true))
        request.warnings.forEach { addView(AndroidWrenSigningUi.value(context, it)) }
      }
      addView(AndroidWrenSigningUi.divider(context))
      addView(AndroidWrenSigningUi.button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = AndroidWrenSigningUi.button(
        context,
        "Remove delegation",
        destructive = true,
        action = ::approve,
      ).also(::addView)
    }
  }

  fun rejectByUser() = settle("rejected")
  fun dismissedUnexpectedly() { if (!settled.get()) settle("interrupted") }
  override fun interruptForLifecycle() = settle("interrupted")

  private fun approve() {
    if (settled.get() || expired() || !isSignerAdmitted()) return settle("interrupted")
    approve?.isEnabled = false
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(Failure.FAILED)
      is AndroidVaultOpenStart.Authorize -> { operation = opened.operation; authenticate(opened.operation) }
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        biometric = null
        if (settled.get() || result.cryptoObject?.cipher !== open.cipher || !active()) { coordinator.cancel(open); operation = null; return settle("interrupted") }
        when (val signed = coordinator.finishEip7702RevocationSign(open, request, analysis, ::active)) {
          AndroidVaultEip7702RevocationResult.Expired -> settle("expired")
          is AndroidVaultEip7702RevocationResult.Failed -> reject(Failure.FAILED)
          is AndroidVaultEip7702RevocationResult.Signed -> signed(signed.evidence)
        }
        operation = null
      }
      override fun onAuthenticationError(code: Int, message: CharSequence) { biometric = null; if (!settled.get()) settle("interrupted") }
    })
    biometric = prompt
    val info = BiometricPrompt.PromptInfo.Builder().setTitle("Wren").setDescription("Authenticate to remove this delegation").setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
    prompt.authenticate(info, BiometricPrompt.CryptoObject(open.cipher))
  }

  private fun signed(value: AndroidFinalizedEip7702Revocation) {
    if (!settled.compareAndSet(false, true)) { AndroidEip7702RevocationFinalizer.clear(value); return }
    val recoveredSigner = AndroidSeedChildDerivationPublicAddress.checksummed(ByteBuffer.wrap(value.recoveredSigner))
    val result = mapOf("outcome" to "signed", "phase" to "signed-eip7702-revocation-evidence", "profile" to "eip7702-self-revocation-type4-v1", "broadcastable" to false, "operationId" to request.operationId, "identity" to request.operationId, "rawTransaction" to hex(value.rawTransaction), "transactionHash" to hex(value.transactionHash), "preflightFingerprint" to request.preflightFingerprint, "recoveredSigner" to recoveredSigner, "evidenceExpiresAtMs" to request.evidenceExpiresAtMs)
    AndroidEip7702RevocationFinalizer.clear(value); clear(); close(); promise.resolve(result)
  }

  private fun settle(outcome: String) { if (!settled.compareAndSet(false, true)) return; clear(); operation?.let { runCatching { coordinator.cancel(it) } }; operation = null; close(); promise.resolve(mapOf("outcome" to outcome, "identity" to request.operationId)) }
  private fun reject(failure: Failure) { if (!settled.compareAndSet(false, true)) return; clear(); operation?.let { runCatching { coordinator.cancel(it) } }; operation = null; close(); promise.reject(failure.code, failure.message, null) }
  private fun clear() { expiry?.let(handler::removeCallbacks); expiry = null; biometric?.cancelAuthentication(); biometric = null; stopCapture?.let { runCatching(it) }; stopCapture = null; approve = null; AndroidEip7702RevocationAnalyzer.clear(analysis); request.clear() }
  private fun close() { AndroidEip7702RevocationSigningFlowRegistry.remove(sessionId); runCatching { fragment?.closeFromController() }; fragment = null; runCatching(onSettled) }
  private fun expired() = request.evidenceExpiresAtMs <= System.currentTimeMillis()
  private fun active() = !settled.get() && !captureDetected.get() && !expired() && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && (fragment?.dialog?.window?.attributes?.flags?.and(WindowManager.LayoutParams.FLAG_SECURE) ?: 0) != 0 && isSignerAdmitted()
  private fun LinearLayout.fact(context: Context, label: String, value: String, technical: Boolean = false) {
    addView(AndroidWrenSigningUi.label(context, label, 13, heading = true))
    addView(AndroidWrenSigningUi.value(context, value, monospace = technical))
  }
  private fun hex(value: ByteArray) = value.joinToString(prefix = "0x", separator = "") { "%02x".format(it) }
  private enum class Failure(val code: String, val message: String) { DEVICE_LOCK("E_EIP7702_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."), FAILED("E_EIP7702_SIGNING_FAILED", "Delegation removal could not be completed.") }
}

internal object AndroidEip7702RevocationSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidEip7702RevocationSigningFlowController>()
  fun register(value: AndroidEip7702RevocationSigningFlowController) { check(flows.putIfAbsent(value.sessionId, value) == null) }
  fun find(id: String) = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@RequiresApi(34)
private object AndroidEip7702RevocationCaptureApi34 {
  fun register(activity: FragmentActivity, onCapture: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback { onCapture() }
    activity.registerScreenCaptureCallback(activity.mainExecutor, callback)
    return { runCatching { activity.unregisterScreenCaptureCallback(callback) } }
  }
}
