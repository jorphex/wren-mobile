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

internal class AndroidNativeTransferSigningFlowFragment : DialogFragment() {
  private var controller: AndroidNativeTransferSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidNativeTransferSigningFlowRegistry::find)
  }

  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(
    requireContext(),
    AndroidWrenSigningUi.DIALOG_THEME,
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
    val active = controller ?: AndroidNativeTransferSigningFlowRegistry.find(sessionId) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply {
      addView(active.createView(requireContext(), this@AndroidNativeTransferSigningFlowFragment))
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
      parentFragmentManager.beginTransaction().remove(this).commitNow()
    }
  }

  companion object {
    private const val ARG_SESSION_ID = "wren.native-transfer.session-id"

    fun show(
      activity: FragmentActivity,
      sessionId: String,
    ): AndroidNativeTransferSigningFlowFragment {
      val fragment = AndroidNativeTransferSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.native-transfer.$sessionId")
      return fragment
    }
  }
}

/** Native-only review; every consequential value comes from the Rust analysis. */
internal class AndroidNativeTransferSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidNativeTransferRequest,
  private val initialAnalysis: AndroidNativeTransferAnalysis,
  pendingBackup: Boolean,
  private val isSignerAdmitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val review = requireNotNull(
    AndroidNativeTransferReviewPolicy.review(request, initialAnalysis, pendingBackup),
  )
  private val settled = AtomicBoolean(false)
  private val captureDetected = AtomicBoolean(false)
  private val mainHandler = Handler(Looper.getMainLooper())
  private var fragment: AndroidNativeTransferSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var approve: Button? = null
  private var detailsContainer: LinearLayout? = null
  private var detailsButton: Button? = null
  private val acknowledgmentBoxes = mutableListOf<CheckBox>()

  fun present() {
    if (expired()) return settle("expired")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) {
      return reject(Failure.DEVICE_LOCK)
    }
    try {
      AndroidNativeTransferSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) {
        stopCapture = AndroidNativeTransferCaptureApi34.register(activity) {
          captureDetected.set(true)
          settle("interrupted")
        }
      }
      fragment = AndroidNativeTransferSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) {
      settle("interrupted")
    }
  }

  fun createView(context: Context, owner: AndroidNativeTransferSigningFlowFragment): View {
    fragment = owner
    return root(context) {
      addView(label(context, "Review transfer", 28, heading = true))
      section(context, "Amount", review.amount, mono = true, strong = true)
      section(context, "Send to", request.recipientAddress, mono = true)
      request.contact?.let {
        addView(value(context, "${it.label} · saved locally · not verified"))
      }
      section(context, "Network", "${request.chain.name} · ${request.chain.id}")
      section(context, "From", request.signer.address, mono = true)
      section(context, "Maximum fee", review.maximumFee, mono = true)
      section(context, "Maximum total", review.maximumTotal, mono = true)
      section(context, "Balance after maximum fee", review.balanceAfter, mono = true)
      review.feeEdit?.let { fee ->
        addView(label(context, "Fees edited", 18, heading = true))
        section(context, "Original max base fee per gas", "${fee.originalMaxBaseFeePerGas} wei", mono = true)
        section(context, "New max base fee per gas", "${fee.newMaxBaseFeePerGas} wei", mono = true)
        section(context, "Original max priority fee per gas", "${fee.originalMaxPriorityFeePerGas} wei", mono = true)
        section(context, "New max priority fee per gas", "${fee.newMaxPriorityFeePerGas} wei", mono = true)
        section(context, "Original max fee per gas", "${fee.originalMaxFeePerGas} wei", mono = true)
        section(context, "New max fee per gas", "${fee.newMaxFeePerGas} wei", mono = true)
        section(context, "Original maximum network fee", fee.originalMaximumNetworkFee, mono = true)
        section(context, "New maximum network fee", fee.newMaximumNetworkFee, mono = true)
        section(context, "Original maximum total", fee.originalMaximumTotal, mono = true)
        section(context, "New maximum total", fee.newMaximumTotal, mono = true)
      }

      val details = vertical(context).apply {
        background = AndroidWrenSigningUi.panelBackground(context, insetPanel = true)
        setPadding(dp(10), dp(10), dp(10), 0)
      }
      detailsContainer = details
      detailsButton = button(context, "Show transaction details", secondary = true) {
        revealDetails(context)
      }.also(details::addView)
      addView(details)

      section(
        context,
        "Network check (not a guarantee)",
        "The app network check reported success at block ${request.simulationBlockNumber}, using " +
          "${request.simulationGasUsed} gas. This does not guarantee execution.",
      )
      addView(label(context, "Warnings", 18, heading = true))
      if (review.warnings.isEmpty()) {
        addView(value(context, "No additional warning acknowledgement is required for this review."))
      } else {
        review.warnings.forEach { warning ->
          addView(acknowledgment(context, warning))
        }
      }
      section(context, "Review expires", formatExpiry(request.evidenceExpiresAtMs))
      addView(AndroidWrenSigningUi.divider(context))
      addView(button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = button(context, "Sign transfer", action = ::approve).also { addView(it) }
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")

  fun cancelForApplication(operationId: String): Boolean {
    if (operationId != request.operationId || settled.get()) return false
    settle("interrupted", lockCoordinator = false)
    return true
  }

  fun dismissedUnexpectedly() {
    if (!settled.get()) settle("interrupted")
  }

  override fun interruptForLifecycle() = settle("interrupted")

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
    val info = authenticationPrompt()
    biometric = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (!AndroidKeystoreAuthentication.acceptsPrompt(result) ||
            !securityActive() || !isSignerAdmitted() || timedOperation !== ticket
          ) {
            coordinator.cancel(ticket)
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
          coordinator.cancel(ticket)
          timedOperation = null
          settle("interrupted")
        }
      },
    ).also { it.authenticate(info) }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val info = authenticationPrompt()
    biometric = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (result.cryptoObject?.cipher !== cipher || !securityActive() || !isSignerAdmitted()) {
            coordinator.cancel(open)
            operation = null
            return settle("interrupted")
          }
          finishAuthorized(open)
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometric = null
          if (!settled.get()) settle("interrupted")
        }
      },
    ).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  private fun finishAuthorized(open: AndroidVaultOpenAuthorization) {
    operation = open
    if (!securityActive() || !isSignerAdmitted()) {
      coordinator.cancel(open)
      operation = null
      return settle("interrupted")
    }
    when (
      val signed = coordinator.finishNativeTransferSign(
        open,
        request,
        initialAnalysis,
        isSignerAdmitted,
      )
    ) {
            AndroidVaultNativeTransferResult.Expired -> {
              operation = null
              settle("expired")
            }
            is AndroidVaultNativeTransferResult.Failed -> {
              operation = null
              reject(mapFailure(signed.reason))
            }
            is AndroidVaultNativeTransferResult.Signed -> {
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

  private fun authenticationPrompt() = BiometricPrompt.PromptInfo.Builder()
    .setTitle("Wren")
    .setDescription("Authenticate to sign this transfer")
    .setAllowedAuthenticators(
      BiometricManager.Authenticators.BIOMETRIC_STRONG or
        BiometricManager.Authenticators.DEVICE_CREDENTIAL,
    )
    .build()

  private fun revealDetails(context: Context) {
    val container = detailsContainer ?: return
    detailsButton?.visibility = View.GONE
    section(context, "Nonce", initialAnalysis.nonce.toString(), mono = true, receiver = container)
    section(context, "Gas limit", initialAnalysis.gasLimit.toString(), mono = true, receiver = container)
    section(
      context,
      "Maximum fee per gas",
      "${initialAnalysis.maxFeePerGas} wei",
      mono = true,
      receiver = container,
    )
    section(
      context,
      "Priority fee per gas",
      "${initialAnalysis.maxPriorityFeePerGas} wei",
      mono = true,
      receiver = container,
    )
    section(context, "Amount in base units", initialAnalysis.value.toString(), mono = true, receiver = container)
    section(context, "Unsigned digest", hex(initialAnalysis.digest), mono = true, receiver = container)
    announce(container, "Transaction details shown")
  }

  private fun signed(rawTransaction: ByteArray) {
    if (!settled.compareAndSet(false, true)) {
      rawTransaction.fill(0)
      return
    }
    val rawHex = hex(rawTransaction)
    rawTransaction.fill(0)
    clear()
    closeAndRelease()
    promise.resolve(
      mapOf(
        "outcome" to "signed",
        "identity" to request.operationId,
        "rawTransaction" to rawHex,
      ),
    )
  }

  private fun settle(outcome: String, lockCoordinator: Boolean = true) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    if (outcome == "interrupted" && lockCoordinator) runCatching(coordinator::lock)
    closeAndRelease()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.operationId))
  }

  private fun reject(failure: Failure) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    runCatching(coordinator::lock)
    closeAndRelease()
    promise.reject(failure.code, failure.message, null)
  }

  private fun closeAndRelease() {
    AndroidNativeTransferSigningFlowRegistry.remove(sessionId)
    runCatching { fragment?.closeFromController() }
    fragment = null
    runCatching(onSettled)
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
    runCatching { detailsContainer?.removeAllViews() }
    detailsContainer = null
    acknowledgmentBoxes.clear()
    AndroidNativeTransferAnalyzer.clear(initialAnalysis)
    request.clear()
  }

  private fun scheduleExpiry() {
    val task = Runnable { if (!settled.get()) settle("expired") }
    expiry = task
    mainHandler.postDelayed(task, (request.evidenceExpiresAtMs - System.currentTimeMillis()).coerceAtLeast(0))
  }

  private fun expired() = request.evidenceExpiresAtMs <= System.currentTimeMillis()

  private fun securityActive(): Boolean =
    !captureDetected.get() && !expired() &&
      activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
      ((fragment?.dialog?.window?.attributes?.flags ?: 0) and
        WindowManager.LayoutParams.FLAG_SECURE) != 0

  private fun ready() = acknowledgmentBoxes.all { it.isChecked }

  private fun updateApproval(announce: Boolean = false) {
    val enabled = ready()
    approve?.isEnabled = enabled
    if (announce && !enabled) approve?.let { announce(it, "Acknowledge every warning before signing") }
  }

  private fun LinearLayout.section(
    context: Context,
    heading: String,
    content: String,
    mono: Boolean = false,
    strong: Boolean = false,
  ) = section(context, heading, content, mono, strong, this)

  private fun section(
    context: Context,
    heading: String,
    content: String,
    mono: Boolean = false,
    strong: Boolean = false,
    receiver: LinearLayout,
  ) {
    receiver.addView(AndroidWrenSigningUi.fact(context, heading, content, mono, strong))
  }

  private fun root(context: Context, content: LinearLayout.() -> Unit): View {
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2, content)
  }

  private fun vertical(context: Context) = AndroidWrenSigningUi.vertical(context)

  private fun label(context: Context, content: String, size: Int, heading: Boolean): TextView =
    AndroidWrenSigningUi.label(context, content, size, heading)

  private fun value(
    context: Context,
    content: String,
    mono: Boolean = false,
    strong: Boolean = false,
  ): TextView = AndroidWrenSigningUi.value(context, content, mono, strong)

  private fun acknowledgment(context: Context, warning: String) =
    AndroidWrenSigningUi.acknowledgment(
      context,
      "I understand this warning.",
      "Acknowledge warning: $warning",
      { updateApproval() },
    ).also(acknowledgmentBoxes::add)

  private fun button(
    context: Context,
    content: String,
    secondary: Boolean = false,
    action: () -> Unit,
  ): Button = AndroidWrenSigningUi.button(context, content, secondary, action = action)

  private fun formatExpiry(milliseconds: Long): String =
    SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply {
      timeZone = TimeZone.getTimeZone("UTC")
    }.format(Date(milliseconds))

  private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) {
    append("0x")
    val alphabet = "0123456789abcdef"
    bytes.forEach { byte ->
      val value = byte.toInt() and 0xff
      append(alphabet[value ushr 4])
      append(alphabet[value and 0x0f])
    }
  }

  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()

  @Suppress("DEPRECATION")
  private fun announce(view: View, message: String) {
    view.announceForAccessibility(message)
  }

  private fun mapFailure(failure: AndroidVaultCoordinatorFailure) = when (failure) {
    AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY
    is AndroidVaultCoordinatorFailure.Crypto -> if (failure.reason == VaultCryptoFailure.DEVICE_NOT_SECURE) {
      Failure.DEVICE_LOCK
    } else {
      Failure.FAILED
    }
    else -> Failure.FAILED
  }

  private enum class Failure(val code: String, val message: String) {
    BUSY("E_NATIVE_TRANSFER_BUSY", "A secure wallet operation is already in progress."),
    DEVICE_LOCK("E_NATIVE_TRANSFER_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."),
    FAILED("E_NATIVE_TRANSFER_FAILED", "The transfer could not be signed."),
  }

}

internal object AndroidNativeTransferSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidNativeTransferSigningFlowController>()

  fun register(controller: AndroidNativeTransferSigningFlowController) {
    check(flows.putIfAbsent(controller.sessionId, controller) == null) {
      "native transfer signing flow session collision"
    }
  }

  fun find(id: String): AndroidNativeTransferSigningFlowController? = flows[id]

  fun remove(id: String) {
    flows.remove(id)
  }
}

@RequiresApi(34)
private object AndroidNativeTransferCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
