package io.github.jorphex.wren.vault

import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import expo.modules.kotlin.Promise
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

internal class AndroidEarnWorkflowSigningFlowFragment : DialogFragment() {
  private var controller: AndroidEarnWorkflowSigningFlowController? = null
  override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); controller = arguments?.getString(ARG)?.let(AndroidEarnWorkflowSigningFlowRegistry::find) }
  override fun onCreateDialog(savedInstanceState: Bundle?) = Dialog(requireContext(), android.R.style.Theme_DeviceDefault_NoActionBar).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); it.window?.setWindowAnimations(0); it.setCanceledOnTouchOutside(false)
  }
  override fun onCreateView(inflater: android.view.LayoutInflater, container: android.view.ViewGroup?, saved: Bundle?): View? {
    val active = controller ?: requireArguments().getString(ARG)?.let(AndroidEarnWorkflowSigningFlowRegistry::find) ?: return null
    controller = active; return active.createView(requireContext(), this)
  }
  override fun onStart() { super.onStart(); dialog?.window?.apply { addFlags(WindowManager.LayoutParams.FLAG_SECURE); setWindowAnimations(0); setLayout(-1, -1) } }
  override fun onCancel(dialog: android.content.DialogInterface) { controller?.rejectByUser(); super.onCancel(dialog) }
  override fun onDismiss(dialog: android.content.DialogInterface) { controller?.dismissedUnexpectedly(); super.onDismiss(dialog) }
  override fun onDestroy() { controller?.interruptForLifecycle(); controller = null; super.onDestroy() }
  fun closeFromController() = dismissAllowingStateLoss()
  companion object {
    private const val ARG = "wren.earn-workflow.session-id"
    fun show(activity: FragmentActivity, id: String) = AndroidEarnWorkflowSigningFlowFragment().apply {
      arguments = Bundle().apply { putString(ARG, id) }; isCancelable = true
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      show(activity.supportFragmentManager, "wren.earn-workflow.$id")
    }
  }
}

/**
 * The native Earn review owns every displayed consequence.  It handles precisely one step and
 * reuses the established core contract-call analyzer/finalizer after fresh authentication.
 */
internal class AndroidEarnWorkflowSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidEarnWorkflowRequest,
  private val analysis: AndroidContractCallAnalysis,
  private val review: AndroidEarnWorkflowReviewPolicy.Review,
  private val admissionIsCurrent: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private val captureDetected = AtomicBoolean(false)
  private val handler = Handler(Looper.getMainLooper())
  private val acknowledgments = mutableListOf<CheckBox>()
  private var fragment: AndroidEarnWorkflowSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var delayedClose: Runnable? = null
  private var approval: Button? = null
  private var root: View? = null

  fun present() {
    if (expired() || !admissionIsCurrent()) return settle(if (expired()) "expired" else "interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return reject("E_EARN_WORKFLOW_DEVICE_LOCK", "Set a device lock before signing.")
    try {
      AndroidEarnWorkflowSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) stopCapture = AndroidEarnWorkflowCaptureApi34.register(activity) { captureDetected.set(true); settle("interrupted") }
      fragment = AndroidEarnWorkflowSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) { settle("interrupted") }
  }

  fun createView(context: Context, owner: AndroidEarnWorkflowSigningFlowFragment): View {
    fragment = owner
    val call = request.contractCall
    val body = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL; gravity = Gravity.TOP; setPadding(dp(20), dp(20), dp(20), dp(28)); setBackgroundColor(Color.rgb(9, 12, 10))
      addView(text(context, review.title, 28, true))
      fact(context, "Built-in Earn catalog", review.vaultName)
      fact(context, "Position", review.variantName)
      fact(context, "Network", "Ethereum · eip155:1")
      fact(context, "From", call.signer.address, mono = true)
      fact(context, "${review.symbol} amount", review.amount, mono = true)
      fact(context, "Target", call.destinationAddress, mono = true)
      fact(context, "Full calldata", call.calldataHex, mono = true)
      fact(context, "Maximum network fee (configured-RPC advisory)", call.gasLimit.multiply(call.maxFeePerGas).toString(), mono = true)
      fact(context, "Maximum transaction total (configured-RPC advisory)", call.gasLimit.multiply(call.maxFeePerGas).add(call.value).toString(), mono = true)
      fact(context, "Balance after maximum (configured-RPC advisory)", call.anchoredBalance.subtract(call.gasLimit.multiply(call.maxFeePerGas)).toString(), mono = true)
      fact(context, "Anchor (configured-RPC advisory)", "${request.anchorNumber} · ${request.anchorHash}", mono = true)
      fact(context, "Review expires", expiryLabel(call.evidenceExpiresAtMs))
      addView(text(context, "Acknowledge before continuing", 18, true))
      review.warnings.forEachIndexed { index, warning -> addView(acknowledgment(context, index, warning)) }
      addView(button(context, "Reject", true, ::rejectByUser))
      approval = button(context, "Continue to authentication", false, ::approve).also(::addView)
      updateApproval()
    }
    return ScrollView(context).apply {
      isFillViewport = true; addView(body); root = this
      val heading = body.getChildAt(0); heading.isFocusable = true
      post { heading.sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED); heading.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) }
    }
  }

  fun rejectByUser() = settle("rejected")
  fun dismissedUnexpectedly() { if (!settled.get()) settle("interrupted") }
  override fun interruptForLifecycle() = settle("interrupted")

  private fun approve() {
    if (acknowledgments.any { !it.isChecked }) return updateApproval(true)
    if (expired()) return settle("expired")
    if (!securityActive() || !admissionIsCurrent()) return settle("interrupted")
    approval?.isEnabled = false
    when (val open = coordinator.beginOpen(request.contractCall.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject("E_EARN_WORKFLOW_AUTHENTICATION", "Wren could not authenticate this Earn step.")
      is AndroidVaultOpenStart.Authorize -> { operation = open.operation; authenticate(open.operation) }
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val info = BiometricPrompt.PromptInfo.Builder().setTitle("Wren").setDescription("Authenticate this one Earn step")
      .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
    try {
      biometric = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (result.cryptoObject?.cipher !== cipher || !securityActive() || !admissionIsCurrent()) { cancel(open); return settle("interrupted") }
          when (val signed = coordinator.finishContractCallSign(open, request.contractCall, analysis) { securityActive() && admissionIsCurrent() }) {
            AndroidVaultContractCallResult.Expired -> settle("expired")
            is AndroidVaultContractCallResult.Failed -> reject("E_EARN_WORKFLOW_AUTHENTICATION", "Wren could not sign this Earn step.")
            is AndroidVaultContractCallResult.Signed -> if (!securityActive() || !admissionIsCurrent()) { signed.rawTransaction.fill(0); settle("interrupted") } else signed(signed.rawTransaction)
          }
          operation = null
        }
        override fun onAuthenticationError(code: Int, error: CharSequence) {
          biometric = null; if (settled.get()) return; cancel(open)
          if (code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED) { updateApproval(); root?.announceForAccessibility("Authentication cancelled. This Earn review is unchanged.") }
          else reject("E_EARN_WORKFLOW_AUTHENTICATION", "Authentication did not complete. No signature was returned.")
        }
      }).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
    } catch (_: RuntimeException) { cancel(open); reject("E_EARN_WORKFLOW_AUTHENTICATION", "Authentication did not complete. No signature was returned.") }
  }

  private fun signed(raw: ByteArray) {
    if (!settled.compareAndSet(false, true)) { raw.fill(0); return }
    val rawHex = hex(raw); raw.fill(0); clear(); close()
    promise.resolve(mapOf("workflowId" to request.workflowId, "stepIndex" to request.stepIndex, "contractCall" to mapOf("outcome" to "signed", "identity" to request.contractCall.operationId, "rawTransaction" to rawHex)))
  }
  private fun settle(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let(::cancel); operation = null
    if (outcome == "interrupted") runCatching(coordinator::lock)
    if (outcome == "expired" && root != null) { root?.announceForAccessibility("This Earn review expired. It will close shortly."); delayedClose = Runnable { finish(outcome) }.also { handler.postDelayed(it, 2_000) }; return }
    finish(outcome)
  }
  private fun finish(outcome: String) {
    clear(); close()
    promise.resolve(mapOf(
      "workflowId" to request.workflowId,
      "stepIndex" to request.stepIndex,
      "contractCall" to mapOf("outcome" to outcome, "identity" to request.contractCall.operationId),
    ))
  }
  private fun reject(code: String, message: String) { if (!settled.compareAndSet(false, true)) return; clear(); close(); promise.reject(code, message, null) }
  private fun cancel(open: AndroidVaultOpenAuthorization) { runCatching { coordinator.cancel(open) }; operation = null }
  private fun close() { AndroidEarnWorkflowSigningFlowRegistry.remove(sessionId); runCatching { fragment?.closeFromController() }; fragment = null; runCatching(onSettled) }
  private fun clear() {
    expiry?.let(handler::removeCallbacks); expiry = null; delayedClose?.let(handler::removeCallbacks); delayedClose = null
    if (Build.VERSION.SDK_INT >= 34) runCatching { stopCapture?.invoke() }; stopCapture = null
    runCatching { biometric?.cancelAuthentication() }; biometric = null; approval = null; acknowledgments.clear(); root = null
    AndroidContractCallAnalyzer.clear(analysis); request.clear()
  }
  private fun scheduleExpiry() { expiry = Runnable { if (!settled.get()) settle("expired") }.also { handler.postDelayed(it, (request.contractCall.evidenceExpiresAtMs - System.currentTimeMillis()).coerceAtLeast(0)) } }
  private fun expired() = request.contractCall.evidenceExpiresAtMs <= System.currentTimeMillis()
  private fun securityActive() = !captureDetected.get() && !expired() && admissionIsCurrent() && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0
  private fun updateApproval(announce: Boolean = false) { val ready = acknowledgments.all { it.isChecked }; approval?.isEnabled = ready; if (announce && !ready) approval?.announceForAccessibility("Acknowledge every warning before continuing") }
  private fun LinearLayout.fact(context: Context, label: String, value: String, mono: Boolean = false) { addView(text(context, label, 16, true)); addView(text(context, value, 16, false, mono)) }
  private fun acknowledgment(context: Context, index: Int, warning: String) = CheckBox(context).apply { text = warning; contentDescription = "Acknowledge warning ${index + 1}: $warning"; minHeight = dp(48); setTextColor(Color.rgb(236, 241, 236)); setOnCheckedChangeListener { _, _ -> updateApproval() }; acknowledgments += this }
  private fun text(context: Context, value: String, size: Int, heading: Boolean, mono: Boolean = false) = TextView(context).apply { text = value; textSize = size.toFloat(); setTextColor(Color.rgb(236, 241, 236)); typeface = Typeface.create(if (mono) "monospace" else "sans-serif", Typeface.NORMAL); ViewCompat.setAccessibilityHeading(this, heading); layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(heading.then(12, 5)); bottomMargin = dp(4) } }
  private fun button(context: Context, label: String, secondary: Boolean, action: () -> Unit) = Button(context).apply { text = label; minHeight = dp(48); setOnClickListener { action() }; layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) }; background = GradientDrawable().apply { setColor(if (secondary) Color.rgb(42, 49, 43) else Color.rgb(135, 168, 128)); cornerRadius = dp(6).toFloat() } }
  private fun Boolean.then(trueValue: Int, falseValue: Int) = if (this) trueValue else falseValue
  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
  private fun expiryLabel(value: Long) = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(value))
  private fun hex(bytes: ByteArray) = buildString(2 + bytes.size * 2) { append("0x"); bytes.forEach { append("%02x".format(it.toInt() and 0xff)) } }
}

internal object AndroidEarnWorkflowSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidEarnWorkflowSigningFlowController>()
  fun register(value: AndroidEarnWorkflowSigningFlowController) { check(flows.putIfAbsent(value.sessionId, value) == null) { "Earn workflow session collision" } }
  fun find(id: String) = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@androidx.annotation.RequiresApi(34)
private object AndroidEarnWorkflowCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
