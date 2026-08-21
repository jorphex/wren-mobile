package io.github.jorphex.wren.vault

import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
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
  override fun onCreateDialog(state: Bundle?): Dialog = Dialog(requireContext(), android.R.style.Theme_DeviceDefault_NoActionBar).also { it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); it.setCanceledOnTouchOutside(false) }
  override fun onCreateView(inflater: android.view.LayoutInflater, container: android.view.ViewGroup?, state: Bundle?): View? {
    val id = requireArguments().getString(ARG) ?: return null
    val active = controller ?: AndroidEip7702RevocationSigningFlowRegistry.find(id) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply { addView(active.createView(requireContext(), this@AndroidEip7702RevocationSigningFlowFragment)) }
  }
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
  private val handler = Handler(Looper.getMainLooper())
  private var fragment: AndroidEip7702RevocationSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var approve: Button? = null
  private var expiry: Runnable? = null

  fun present() {
    if (expired()) return settle("expired")
    if (!isSignerAdmitted()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return reject(Failure.DEVICE_LOCK)
    try { AndroidEip7702RevocationSigningFlowRegistry.register(this); fragment = AndroidEip7702RevocationSigningFlowFragment.show(activity, sessionId); expiry = Runnable { settle("expired") }.also { handler.postDelayed(it, (request.evidenceExpiresAtMs - System.currentTimeMillis()).coerceAtLeast(0)) } } catch (_: RuntimeException) { settle("interrupted") }
  }

  fun createView(context: Context, owner: AndroidEip7702RevocationSigningFlowFragment): View {
    fragment = owner
    val body = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 24, 24, 24); setBackgroundColor(Color.rgb(20, 20, 22)) }
    fun text(value: String, large: Boolean = false) = TextView(context).apply { this.text = value; setTextColor(Color.WHITE); textSize = if (large) 24f else 16f; setPadding(0, 0, 0, 12); body.addView(this) }
    text("Review delegation removal", true)
    text("Account\n${request.signer.address}")
    text("Network\n${request.chainId}")
    text("Delegate\n${request.currentDelegate}")
    text("Authorization nonce\n${request.authorizationNonce}")
    text("Transaction nonce\n${request.nonce} → ${request.expectedFinalNonce}")
    text("Maximum native fee\n${request.maximumNativeFee}")
    text("This action clears the account's EIP-7702 delegation. Receipt success alone does not prove clearance.")
    request.warnings.forEach { text("Warning\n$it") }
    Button(context).apply { this.text = "Reject"; setOnClickListener { rejectByUser() }; body.addView(this) }
    approve = Button(context).apply { this.text = "Remove delegation"; setOnClickListener { approve() }; body.addView(this) }
    return ScrollView(context).apply { addView(body) }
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
  private fun clear() { expiry?.let(handler::removeCallbacks); expiry = null; biometric?.cancelAuthentication(); biometric = null; approve = null; AndroidEip7702RevocationAnalyzer.clear(analysis); request.clear() }
  private fun close() { AndroidEip7702RevocationSigningFlowRegistry.remove(sessionId); runCatching { fragment?.closeFromController() }; fragment = null; runCatching(onSettled) }
  private fun expired() = request.evidenceExpiresAtMs <= System.currentTimeMillis()
  private fun active() = !settled.get() && !expired() && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && (fragment?.dialog?.window?.attributes?.flags?.and(WindowManager.LayoutParams.FLAG_SECURE) ?: 0) != 0 && isSignerAdmitted()
  private fun hex(value: ByteArray) = value.joinToString(prefix = "0x", separator = "") { "%02x".format(it) }
  private enum class Failure(val code: String, val message: String) { DEVICE_LOCK("E_EIP7702_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."), FAILED("E_EIP7702_SIGNING_FAILED", "Delegation removal could not be completed.") }
}

internal object AndroidEip7702RevocationSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidEip7702RevocationSigningFlowController>()
  fun register(value: AndroidEip7702RevocationSigningFlowController) { check(flows.putIfAbsent(value.sessionId, value) == null) }
  fun find(id: String) = flows[id]
  fun remove(id: String) { flows.remove(id) }
}
