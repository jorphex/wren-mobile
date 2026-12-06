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
import android.widget.CheckBox
import android.widget.LinearLayout
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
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
  override fun onCreateDialog(savedInstanceState: Bundle?) = Dialog(requireContext(), AndroidWrenSigningUi.DIALOG_THEME).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); AndroidWrenSigningUi.styleDialog(it)
  }
  override fun onCreateView(inflater: android.view.LayoutInflater, container: android.view.ViewGroup?, saved: Bundle?): View? {
    val active = controller ?: requireArguments().getString(ARG)?.let(AndroidEarnWorkflowSigningFlowRegistry::find) ?: return null
    controller = active; return active.createView(requireContext(), this)
  }
  override fun onStart() { super.onStart(); dialog?.window?.apply { addFlags(WindowManager.LayoutParams.FLAG_SECURE); AndroidWrenSigningUi.configureFullScreen(this) } }
  override fun onCancel(dialog: android.content.DialogInterface) { controller?.rejectByUser(); super.onCancel(dialog) }
  override fun onDismiss(dialog: android.content.DialogInterface) { controller?.dismissedUnexpectedly(); super.onDismiss(dialog) }
  override fun onDestroy() { controller?.interruptForLifecycle(); controller = null; super.onDestroy() }
  fun closeFromController() {
    if (parentFragmentManager.isStateSaved) {
      dismissAllowingStateLoss()
    } else {
      dismiss()
      parentFragmentManager.executePendingTransactions()
    }
  }
  companion object {
    private const val ARG = "wren.earn-workflow.session-id"
    fun show(activity: FragmentActivity, id: String) = AndroidEarnWorkflowSigningFlowFragment().apply {
      arguments = Bundle().apply { putString(ARG, id) }; isCancelable = true
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      showNow(activity.supportFragmentManager, "wren.earn-workflow.$id")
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
  private var fragment: AndroidEarnWorkflowSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var delayedClose: Runnable? = null
  private var approval: Button? = null
  private var broadAcknowledgment: CheckBox? = null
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
    val maximumExecutionFee = call.gasLimit.multiply(call.maxFeePerGas)
    val opStack = call.additionalFee as? AndroidContractCallAdditionalFee.OpStack
    fun nativeAmount(value: java.math.BigInteger) =
      AndroidNativeTransferReviewPolicy.formatUnits(value, 18, call.chain.currencySymbol)
    val vaultLabel = if (review.variantName == review.vaultName) {
      review.vaultName
    } else {
      "${review.vaultName} · ${review.variantName}"
    }
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2) {
      addView(text(context, review.title, 28, true))
      if (request.stepIndex > 0) {
        fact(context, "Step", "Step ${request.stepIndex + 1}")
      }
      fact(context, "Amount", review.amount.substringBefore(" · "), strong = true)
      fact(context, "Vault", vaultLabel)
      fact(context, "Network", review.networkName)
      fact(context, "From", call.signer.address, mono = true)
      call.destinationAddress?.let { fact(context, "Contract", it, mono = true) }
      fact(context, if (opStack == null) "Maximum fee" else "Execution fee cap", nativeAmount(maximumExecutionFee), mono = true)
      opStack?.let {
        fact(context, "Estimated L1 data fee", nativeAmount(it.l1Fee), mono = true)
        it.operatorFee?.let { fee -> fact(context, "Estimated operator fee", nativeAmount(fee), mono = true) }
      }
      if (review.warnings.isNotEmpty()) {
        addView(AndroidWrenSigningUi.notice(context, "Check", review.warnings))
      }
      AndroidTokenAuthorization.parse(analysis.calldata)?.let { authorization ->
        authorization.acknowledgement?.let { acknowledgment ->
          fact(context, "Spender", authorization.spender, mono = true)
          addView(AndroidWrenSigningUi.acknowledgment(context, acknowledgment) { updateApproval() }
            .also { broadAcknowledgment = it })
        }
      }
      val technicalDetails = AndroidWrenSigningUi.vertical(context).apply {
        visibility = View.GONE
        fact(context, "Nonce", call.nonce.toString(), mono = true)
        fact(context, "Gas limit", call.gasLimit.toString(), mono = true)
        fact(context, "Max fee per gas", "${call.maxFeePerGas} wei", mono = true)
        fact(context, "Priority fee", "${call.maxPriorityFeePerGas} wei", mono = true)
      }
      lateinit var technicalButton: Button
      technicalButton = button(context, "Show technical details", true) {
        technicalButton.visibility = View.GONE
        technicalDetails.visibility = View.VISIBLE
      }
      addView(technicalButton)
      addView(technicalDetails)
      addView(AndroidWrenSigningUi.divider(context))
      addView(button(context, "Cancel", true, ::rejectByUser))
      approval = button(context, "Sign step", false, ::approve).also(::addView)
      updateApproval()
    }.also { root = it }
  }

  fun rejectByUser() {
    if (delayedClose != null) {
      delayedClose?.let(handler::removeCallbacks)
      delayedClose = null
      finish("expired")
      return
    }
    settle("rejected")
  }
  fun dismissedUnexpectedly() {
    if (delayedClose != null) {
      delayedClose?.let(handler::removeCallbacks)
      delayedClose = null
      finish("expired")
      return
    }
    if (!settled.get()) settle("interrupted")
  }
  override fun interruptForLifecycle() {
    if (delayedClose != null) {
      delayedClose?.let(handler::removeCallbacks)
      delayedClose = null
      runCatching(coordinator::lock)
      finish("expired")
      return
    }
    settle("interrupted")
  }
  fun cancelForApplication(operationId: String): Boolean {
    if (operationId != request.contractCall.operationId) return false
    settle("interrupted", lockVaultOnInterrupt = false)
    return true
  }

  private fun approve() {
    if (broadAcknowledgment?.isChecked == false) return updateApproval()
    if (expired()) return settle("expired")
    if (!securityActive() || !admissionIsCurrent()) return settle("interrupted")
    approval?.let {
      it.text = "Signing…"
      AndroidWrenSigningUi.setActionEnabled(it, false)
    }
    when (val open = coordinator.beginOpen(request.contractCall.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject("E_EARN_WORKFLOW_AUTHENTICATION", "Wren could not authenticate this Earn step.")
      is AndroidVaultOpenStart.AuthenticateTimed -> { timedOperation = open.operation; authenticateTimed(open.operation) }
      is AndroidVaultOpenStart.Authorize -> { operation = open.operation; authenticate(open.operation) }
      is AndroidVaultOpenStart.Ready -> finishAuthorized(open.operation)
    }
  }

  private fun authenticateTimed(ticket: AndroidVaultTimedOpenAuthorization) {
    val info = authenticationPrompt()
    try {
      biometric = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (!AndroidKeystoreAuthentication.acceptsPrompt(result) || !securityActive() ||
            !admissionIsCurrent() || timedOperation !== ticket
          ) { coordinator.cancel(ticket); timedOperation = null; return settle("interrupted") }
          timedOperation = null
          when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
            is AndroidVaultOpenStart.Ready -> finishAuthorized(authorized.operation)
            is AndroidVaultOpenStart.Failed -> reject("E_EARN_WORKFLOW_AUTHENTICATION", "Wren could not authenticate this Earn step.")
            is AndroidVaultOpenStart.Authorize,
            is AndroidVaultOpenStart.AuthenticateTimed -> settle("interrupted")
          }
        }
        override fun onAuthenticationError(code: Int, error: CharSequence) {
          biometric = null; if (settled.get()) return; coordinator.cancel(ticket); timedOperation = null
          handleAuthenticationError(code)
        }
      }).also { it.authenticate(info) }
    } catch (_: RuntimeException) {
      coordinator.cancel(ticket); timedOperation = null
      reject("E_EARN_WORKFLOW_AUTHENTICATION", "Authentication did not complete. No signature was returned.")
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val info = authenticationPrompt()
    try {
      biometric = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (result.cryptoObject?.cipher !== cipher || !securityActive() || !admissionIsCurrent()) { cancel(open); return settle("interrupted") }
          finishAuthorized(open)
        }
        override fun onAuthenticationError(code: Int, error: CharSequence) {
          biometric = null; if (settled.get()) return; cancel(open)
          handleAuthenticationError(code)
        }
      }).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
    } catch (_: RuntimeException) { cancel(open); reject("E_EARN_WORKFLOW_AUTHENTICATION", "Authentication did not complete. No signature was returned.") }
  }

  private fun finishAuthorized(open: AndroidVaultOpenAuthorization) {
    operation = open
    if (!securityActive() || !admissionIsCurrent()) { cancel(open); return settle("interrupted") }
    when (val signed = coordinator.finishContractCallSign(open, request.contractCall, analysis) { securityActive() && admissionIsCurrent() }) {
      AndroidVaultContractCallResult.Expired -> settle("expired")
      is AndroidVaultContractCallResult.Failed -> reject("E_EARN_WORKFLOW_AUTHENTICATION", "Wren could not sign this Earn step.")
      is AndroidVaultContractCallResult.Signed -> if (!securityActive() || !admissionIsCurrent()) { signed.rawTransaction.fill(0); settle("interrupted") } else signed(signed.rawTransaction)
    }
    operation = null
  }

  private fun handleAuthenticationError(code: Int) {
    if (code == BiometricPrompt.ERROR_USER_CANCELED || code == BiometricPrompt.ERROR_NEGATIVE_BUTTON || code == BiometricPrompt.ERROR_CANCELED) {
      updateApproval(); root?.announceForAccessibility("Authentication ended. Nothing changed. You can try again.")
    } else reject("E_EARN_WORKFLOW_AUTHENTICATION", "Authentication did not complete. No signature was returned.")
  }

  private fun authenticationPrompt() = BiometricPrompt.PromptInfo.Builder().setTitle("Wren")
    .setDescription("Authenticate this one Earn step")
    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
    .build()

  private fun signed(raw: ByteArray) {
    if (!settled.compareAndSet(false, true)) { raw.fill(0); return }
    val rawHex = hex(raw); raw.fill(0); clear(); close()
    promise.resolve(mapOf("workflowId" to request.workflowId, "stepIndex" to request.stepIndex, "contractCall" to mapOf("outcome" to "signed", "identity" to request.contractCall.operationId, "rawTransaction" to rawHex)))
  }
  private fun settle(outcome: String, lockVaultOnInterrupt: Boolean = true) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let(::cancel); operation = null; timedOperation?.let { runCatching { coordinator.cancel(it) } }; timedOperation = null
    if (outcome == "interrupted" && lockVaultOnInterrupt) runCatching(coordinator::lock)
    if (outcome == "expired" && root != null) {
      approval?.let { AndroidWrenSigningUi.setActionEnabled(it, false) }
      root?.announceForAccessibility("This Earn review expired. It will close shortly.")
      delayedClose = Runnable { finish(outcome) }.also { handler.postDelayed(it, 2_000) }
      return
    }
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
  private fun reject(code: String, message: String) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let(::cancel); operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }; timedOperation = null
    runCatching(coordinator::lock)
    clear(); close(); promise.reject(code, message, null)
  }
  private fun cancel(open: AndroidVaultOpenAuthorization) { runCatching { coordinator.cancel(open) }; operation = null }
  private fun close() { AndroidEarnWorkflowSigningFlowRegistry.remove(sessionId); runCatching { fragment?.closeFromController() }; fragment = null; runCatching(onSettled) }
  private fun clear() {
    expiry?.let(handler::removeCallbacks); expiry = null; delayedClose?.let(handler::removeCallbacks); delayedClose = null
    if (Build.VERSION.SDK_INT >= 34) runCatching { stopCapture?.invoke() }; stopCapture = null
    runCatching { biometric?.cancelAuthentication() }; biometric = null; approval = null; broadAcknowledgment = null; root = null
    AndroidContractCallAnalyzer.clear(analysis); request.clear()
  }
  private fun scheduleExpiry() { expiry = Runnable { if (!settled.get()) settle("expired") }.also { handler.postDelayed(it, (request.contractCall.evidenceExpiresAtMs - System.currentTimeMillis()).coerceAtLeast(0)) } }
  private fun expired() = request.contractCall.evidenceExpiresAtMs <= System.currentTimeMillis()
  private fun securityActive() = !captureDetected.get() && !expired() && admissionIsCurrent() && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) && ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0
  private fun updateApproval() {
    approval?.let {
      it.text = "Sign step"
      AndroidWrenSigningUi.setActionEnabled(it, broadAcknowledgment?.isChecked != false)
    }
  }
  private fun LinearLayout.fact(
    context: Context,
    label: String,
    value: String,
    mono: Boolean = false,
    strong: Boolean = false,
  ) {
    addView(AndroidWrenSigningUi.fact(context, label, value, mono, strong))
  }
  private fun text(context: Context, value: String, size: Int, heading: Boolean, mono: Boolean = false) =
    if (heading) AndroidWrenSigningUi.label(context, value, size, heading = true)
    else AndroidWrenSigningUi.value(context, value, mono)
  private fun button(context: Context, label: String, secondary: Boolean, action: () -> Unit) =
    AndroidWrenSigningUi.button(context, label, secondary, action = action)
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
