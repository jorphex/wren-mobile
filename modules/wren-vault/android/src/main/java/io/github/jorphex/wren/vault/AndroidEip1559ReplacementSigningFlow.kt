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
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.annotation.RequiresApi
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

internal class AndroidEip1559ReplacementSigningFlowFragment : DialogFragment() {
  private var controller: AndroidEip1559ReplacementSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidEip1559ReplacementSigningFlowRegistry::find)
  }

  override fun onCreateDialog(savedInstanceState: Bundle?) = Dialog(
    requireContext(), AndroidWrenSigningUi.DIALOG_THEME,
  ).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    AndroidWrenSigningUi.styleDialog(it)
  }

  override fun onCreateView(
    inflater: android.view.LayoutInflater,
    container: android.view.ViewGroup?,
    savedInstanceState: Bundle?,
  ): View? {
    val sessionId = requireArguments().getString(ARG_SESSION_ID) ?: return null
    val active = controller ?: AndroidEip1559ReplacementSigningFlowRegistry.find(sessionId) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply {
      addView(active.createView(requireContext(), this@AndroidEip1559ReplacementSigningFlowFragment))
    }
  }

  override fun onStart() {
    super.onStart()
    dialog?.window?.apply {
      addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      AndroidWrenSigningUi.configureFullScreen(this)
    }
  }

  override fun onCancel(dialog: android.content.DialogInterface) {
    controller?.rejectByUser()
    super.onCancel(dialog)
  }

  override fun onDismiss(dialog: android.content.DialogInterface) {
    controller?.dismissedUnexpectedly()
    super.onDismiss(dialog)
  }

  override fun onDestroy() {
    controller?.interruptForLifecycle()
    controller = null
    super.onDestroy()
  }

  fun closeFromController() {
    if (parentFragmentManager.isStateSaved) {
      dismissAllowingStateLoss()
    } else {
      dismiss()
      parentFragmentManager.executePendingTransactions()
    }
  }

  companion object {
    private const val ARG_SESSION_ID = "wren.eip1559-replacement.session-id"

    fun show(activity: FragmentActivity, sessionId: String): AndroidEip1559ReplacementSigningFlowFragment {
      val fragment = AndroidEip1559ReplacementSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.eip1559-replacement.$sessionId")
      return fragment
    }
  }
}

/**
 * One native-owned type-2 replacement review. The screen has no broadcast control: even a
 * signed result is returned as explicitly non-broadcastable evidence for the separate app policy.
 */
internal object AndroidEip1559ReplacementReviewCopy {
  const val ATTEMPT_ONLY = "This signs a separate same-nonce attempt. Signing alone does not submit it. If it is submitted later, the original transaction may still confirm first."
  const val ACKNOWLEDGEMENT = "I understand this is a separate same-nonce attempt; signing or later submission cannot guarantee the outcome."

  fun consequence(kind: AndroidEip1559ReplacementKind): String = when (kind) {
    AndroidEip1559ReplacementKind.SPEED_UP ->
      "The replacement preserves the parent destination, value, calldata, and gas limit. Only fees change. If later submitted, this attempt can still lose to the original transaction."
    AndroidEip1559ReplacementKind.CANCEL ->
      "The replacement is an empty zero-value transfer to this signing account. This is a cancellation attempt only; the original transaction may confirm first."
  }
}

internal class AndroidEip1559ReplacementSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidEip1559ReplacementRequest,
  private val initialFacts: AndroidEip1559ReplacementReviewFacts,
  private val reviewController: AndroidEip1559ReplacementReviewController,
  private val pendingBackup: Boolean,
  private val isSignerAdmitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private val captureDetected = AtomicBoolean(false)
  private val mainHandler = Handler(Looper.getMainLooper())
  private val acknowledgments = mutableListOf<CheckBox>()
  private var fragment: AndroidEip1559ReplacementSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var approve: Button? = null
  private var details: LinearLayout? = null
  private var detailsButton: Button? = null

  fun present() {
    if (expired()) return settle("expired")
    if (!isSignerAdmitted()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) {
      return reject(Failure.DEVICE_LOCK)
    }
    try {
      AndroidEip1559ReplacementSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) {
        stopCapture = AndroidEip1559ReplacementCaptureApi34.register(activity) {
          captureDetected.set(true)
          reviewController.interruptForCapture()
          settle("interrupted")
        }
      }
      fragment = AndroidEip1559ReplacementSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) {
      settle("interrupted")
    }
  }

  fun createView(context: Context, owner: AndroidEip1559ReplacementSigningFlowFragment): View {
    fragment = owner
    return root(context) {
      val action = when (initialFacts.kind) {
        AndroidEip1559ReplacementKind.SPEED_UP -> "speed up"
        AndroidEip1559ReplacementKind.CANCEL -> "cancel"
      }
      addView(label(context, "Review $action", 28, heading = true))
      section(context, "Attempt only", AndroidEip1559ReplacementReviewCopy.ATTEMPT_ONLY, strong = true)
      section(
        context,
        "Exact action",
        AndroidEip1559ReplacementReviewCopy.consequence(initialFacts.kind),
      )
      section(context, "Network", "eip155:${request.admission.chainId}")
      section(context, "From", request.signer.address, mono = true)
      section(context, "Known same-nonce candidates", initialFacts.candidateCount.toString())
      section(context, "Parent destination", initialFacts.parentDestination, mono = true)
      section(context, "Parent value (base units)", initialFacts.parentValue, mono = true)
      section(context, "Parent max fee per gas", initialFacts.parentMaxFee, mono = true)
      section(context, "Replacement max fee per gas", initialFacts.replacementMaxFee, mono = true, strong = true)
      section(context, "Parent calldata · full", initialFacts.parentCalldataHex, mono = true)
      section(context, "Replacement calldata · full", initialFacts.replacementCalldataHex, mono = true)

      val technical = vertical(context).apply {
        background = AndroidWrenSigningUi.panelBackground(context, insetPanel = true)
        setPadding(dp(10), dp(10), dp(10), 0)
      }
      details = technical
      detailsButton = button(context, "Show exact transaction details", secondary = true) {
        revealDetails(context)
      }.also(technical::addView)
      addView(technical)

      addView(label(context, "Acknowledgements", 18, heading = true))
      addView(acknowledgment(context, AndroidEip1559ReplacementReviewCopy.ACKNOWLEDGEMENT))
      if (pendingBackup) {
        addView(acknowledgment(context, "I understand this seed wallet backup has not been verified."))
      }
      section(context, "Review expires", formatExpiry(request.expiresAtMs))
      addView(AndroidWrenSigningUi.divider(context))
      addView(button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = button(context, "Sign $action attempt", action = ::approve).also(::addView)
      updateApproval()
    }
  }

  fun rejectByUser() {
    reviewController.reject()
    settle("rejected")
  }

  /**
   * Idempotent application-deadline cancellation. The exact operation ID is
   * checked before touching the active native flow; no caller can cancel a
   * different wallet operation through this bridge.
   */
  fun cancelForApplication(operationId: String): Boolean {
    if (!AndroidEip1559ReplacementCancellationPolicy.matches(request.operationId, operationId)) return false
    reviewController.interruptForLifecycle()
    // `operation`, if present, is cancelled below. Do not lock an unrelated
    // vault operation for an application deadline after the exact-ID check.
    settle("interrupted", lockCoordinator = false)
    return true
  }

  fun dismissedUnexpectedly() {
    if (!settled.get()) {
      reviewController.interruptForLifecycle()
      settle("interrupted")
    }
  }

  override fun interruptForLifecycle() {
    reviewController.interruptForLifecycle()
    settle("interrupted")
  }

  private fun approve() {
    if (!ready()) return updateApproval(announce = true)
    if (expired()) return settle("expired")
    if (!securityActive() || !isSignerAdmitted()) return settle("interrupted")
    approve?.isEnabled = false
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(mapFailure(opened.reason))
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedOperation = opened.operation
        authenticateTimed(opened.operation)
      }
      is AndroidVaultOpenStart.Authorize -> {
        operation = opened.operation
        authenticate(opened.operation)
      }
      is AndroidVaultOpenStart.Ready -> finishAuthorized(opened.operation)
    }
  }

  private fun authenticateTimed(ticket: AndroidVaultTimedOpenAuthorization) {
    try {
      biometric = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            biometric = null
            if (settled.get()) return
            if (!AndroidKeystoreAuthentication.acceptsPrompt(result) || !securityActive() ||
              !isSignerAdmitted() || timedOperation !== ticket
            ) {
              runCatching { coordinator.cancel(ticket) }
              timedOperation = null
              return settle("interrupted")
            }
            timedOperation = null
            when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
              is AndroidVaultOpenStart.Ready -> finishAuthorized(authorized.operation)
              is AndroidVaultOpenStart.Failed -> reject(mapFailure(authorized.reason))
              is AndroidVaultOpenStart.Authorize,
              is AndroidVaultOpenStart.AuthenticateTimed -> settle("interrupted")
            }
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            biometric = null
            if (settled.get()) return
            runCatching { coordinator.cancel(ticket) }
            timedOperation = null
            handleAuthenticationError(errorCode)
          }
        },
      ).also { it.authenticate(authenticationPrompt()) }
    } catch (_: RuntimeException) {
      biometric = null
      runCatching { coordinator.cancel(ticket) }
      timedOperation = null
      reject(Failure.FAILED)
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val info = authenticationPrompt()
    try {
      biometric = BiometricPrompt(
        activity,
        ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            biometric = null
            if (settled.get()) return
            if (result.cryptoObject?.cipher !== cipher || !securityActive() || !isSignerAdmitted()) {
              runCatching { coordinator.cancel(open) }
              operation = null
              return settle("interrupted")
            }
            finishAuthorized(open)
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            biometric = null
            if (settled.get()) return
            runCatching { coordinator.cancel(open) }
            operation = null
            handleAuthenticationError(errorCode)
          }
        },
      ).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
    } catch (_: RuntimeException) {
      biometric = null
      runCatching { coordinator.cancel(open) }
      operation = null
      reject(Failure.FAILED)
    }
  }

  private fun finishAuthorized(open: AndroidVaultOpenAuthorization) {
    operation = open
    if (!securityActive() || !isSignerAdmitted()) {
      runCatching { coordinator.cancel(open) }
      operation = null
      return settle("interrupted")
    }
    when (
      val signed = coordinator.finishEip1559ReplacementSign(
        open, request, initialFacts, reviewController, isSignerAdmitted,
      )
    ) {
              AndroidVaultEip1559ReplacementResult.Expired -> {
                operation = null
                settle("expired")
              }
              is AndroidVaultEip1559ReplacementResult.Failed -> {
                operation = null
                reject(mapFailure(signed.reason))
              }
              is AndroidVaultEip1559ReplacementResult.Signed -> {
                operation = null
                if (!securityActive() || !isSignerAdmitted()) {
                  signed.rawTransaction.fill(0)
                  settle("interrupted")
                } else {
                  signed(signed.rawTransaction)
                }
              }
    }
  }

  private fun handleAuthenticationError(errorCode: Int) {
    if (isUserAuthenticationCancellation(errorCode)) {
      updateApproval()
      announce(approve ?: return, "Authentication cancelled. This replacement review is unchanged.")
    } else reject(Failure.FAILED)
  }

  private fun authenticationPrompt() = BiometricPrompt.PromptInfo.Builder()
    .setTitle("Wren")
    .setDescription("Authenticate to sign this ${if (initialFacts.kind == AndroidEip1559ReplacementKind.CANCEL) "cancellation" else "speed-up"} attempt")
    .setAllowedAuthenticators(
      BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.DEVICE_CREDENTIAL,
    )
    .build()

  private fun revealDetails(context: Context) {
    val container = details ?: return
    detailsButton?.visibility = View.GONE
    section(context, "Parent priority fee per gas", initialFacts.parentPriorityFee, mono = true, receiver = container)
    section(context, "Parent gas limit", initialFacts.parentGasLimit, mono = true, receiver = container)
    section(context, "Replacement priority fee per gas", initialFacts.replacementPriorityFee, mono = true, receiver = container)
    section(context, "Replacement gas limit", initialFacts.replacementGasLimit, mono = true, receiver = container)
    section(context, "Replacement destination", initialFacts.replacementDestination, mono = true, receiver = container)
    section(context, "Replacement value (base units)", initialFacts.replacementValue, mono = true, receiver = container)
    section(context, "Parent transaction hash", hex(initialFacts.parentHash), mono = true, receiver = container)
    section(context, "Replacement unsigned digest", hex(initialFacts.replacementDigest), mono = true, receiver = container)
    section(context, "Candidate-set commitment", hex(initialFacts.candidateCommitment), mono = true, receiver = container)
    section(context, "Native review commitment", hex(initialFacts.reviewCommitment), mono = true, receiver = container)
    announce(container, "Exact transaction details shown")
  }

  private fun signed(rawTransaction: ByteArray) {
    if (!settled.compareAndSet(false, true)) {
      rawTransaction.fill(0)
      return
    }
    val rawHex = hex(rawTransaction)
    rawTransaction.fill(0)
    val identity = request.operationId
    clear()
    closeAndRelease()
    promise.resolve(mapOf("outcome" to "signed", "identity" to identity, "rawTransaction" to rawHex, "broadcastable" to false))
  }

  private fun settle(outcome: String, lockCoordinator: Boolean = outcome == "interrupted") {
    if (!settled.compareAndSet(false, true)) return
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    if (lockCoordinator) runCatching(coordinator::lock)
    val identity = request.operationId
    clear()
    closeAndRelease()
    promise.resolve(mapOf("outcome" to outcome, "identity" to identity))
  }

  private fun reject(failure: Failure) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    runCatching(coordinator::lock)
    clear()
    closeAndRelease()
    promise.reject(failure.code, failure.message, null)
  }

  private fun clear() {
    expiry?.let { runCatching { mainHandler.removeCallbacks(it) } }
    expiry = null
    if (Build.VERSION.SDK_INT >= 34) runCatching { stopCapture?.invoke() }
    stopCapture = null
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    approve = null
    detailsButton = null
    runCatching { details?.removeAllViews() }
    details = null
    acknowledgments.clear()
    initialFacts.clear()
    reviewController.clear()
  }

  private fun closeAndRelease() {
    AndroidEip1559ReplacementSigningFlowRegistry.remove(sessionId)
    runCatching { fragment?.closeFromController() }
    fragment = null
    runCatching(onSettled)
  }

  private fun scheduleExpiry() {
    val task = Runnable { if (!settled.get()) settle("expired") }
    expiry = task
    mainHandler.postDelayed(task, (request.expiresAtMs - System.currentTimeMillis()).coerceAtLeast(0))
  }

  private fun expired() = request.expiresAtMs <= System.currentTimeMillis()

  private fun securityActive(): Boolean =
    !captureDetected.get() && !expired() && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
      ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0

  private fun ready() = acknowledgments.all { it.isChecked }

  private fun updateApproval(announce: Boolean = false) {
    val enabled = ready()
    approve?.isEnabled = enabled
    if (announce && !enabled) approve?.let { announce(it, "Acknowledge every warning before signing") }
  }

  private fun LinearLayout.section(
    context: Context, heading: String, content: String, mono: Boolean = false, strong: Boolean = false,
  ) = section(context, heading, content, mono, strong, this)

  private fun section(
    context: Context, heading: String, content: String, mono: Boolean = false, strong: Boolean = false,
    receiver: LinearLayout,
  ) {
    receiver.addView(AndroidWrenSigningUi.fact(context, heading, content, mono, strong))
  }

  private fun root(context: Context, content: LinearLayout.() -> Unit): View =
    AndroidWrenSigningUi.rootWithPinnedActions(context, 2, content)
  private fun vertical(context: Context) = AndroidWrenSigningUi.vertical(context)
  private fun label(context: Context, content: String, size: Int, heading: Boolean): TextView = AndroidWrenSigningUi.label(context, content, size, heading)
  private fun value(context: Context, content: String, mono: Boolean = false, strong: Boolean = false): TextView = AndroidWrenSigningUi.value(context, content, mono, strong)
  private fun button(context: Context, content: String, secondary: Boolean = false, action: () -> Unit): Button = AndroidWrenSigningUi.button(context, content, secondary, action = action)
  private fun acknowledgment(context: Context, content: String): CheckBox = AndroidWrenSigningUi.acknowledgment(context, content, content) { updateApproval() }.also(acknowledgments::add)
  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
  private fun formatExpiry(milliseconds: Long): String = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(milliseconds))
  private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) {
    append("0x"); val alphabet = "0123456789abcdef"; bytes.forEach { byte -> val value = byte.toInt() and 0xff; append(alphabet[value ushr 4]); append(alphabet[value and 0x0f]) }
  }
  @Suppress("DEPRECATION") private fun announce(view: View, message: String) = view.announceForAccessibility(message)

  private fun mapFailure(failure: AndroidVaultCoordinatorFailure) = when (failure) {
    AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY
    is AndroidVaultCoordinatorFailure.Crypto -> if (failure.reason == VaultCryptoFailure.DEVICE_NOT_SECURE) Failure.DEVICE_LOCK else Failure.FAILED
    else -> Failure.FAILED
  }

  private fun isUserAuthenticationCancellation(errorCode: Int): Boolean =
    errorCode == BiometricPrompt.ERROR_USER_CANCELED || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
      errorCode == BiometricPrompt.ERROR_CANCELED

  private enum class Failure(val code: String, val message: String) {
    BUSY("E_EIP1559_REPLACEMENT_BUSY", "A secure wallet operation is already in progress."),
    DEVICE_LOCK("E_EIP1559_REPLACEMENT_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."),
    FAILED("E_EIP1559_REPLACEMENT_FAILED", "The replacement attempt could not be signed."),
  }
}

/** Pure id-scope policy keeps cancellation unable to affect a different flow. */
internal object AndroidEip1559ReplacementCancellationPolicy {
  private val operationId = Regex("txra:[0-9a-f]{32}")

  fun matches(activeOperationId: String, requestedOperationId: String): Boolean =
    operationId.matches(requestedOperationId) && activeOperationId == requestedOperationId
}

internal object AndroidEip1559ReplacementSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidEip1559ReplacementSigningFlowController>()

  fun register(controller: AndroidEip1559ReplacementSigningFlowController) {
    check(flows.putIfAbsent(controller.sessionId, controller) == null) { "replacement signing session collision" }
  }

  fun find(id: String): AndroidEip1559ReplacementSigningFlowController? = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@RequiresApi(34)
private object AndroidEip1559ReplacementCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
