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

internal class AndroidContractCallSigningFlowFragment : DialogFragment() {
  private var controller: AndroidContractCallSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidContractCallSigningFlowRegistry::find)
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
    val id = requireArguments().getString(ARG_SESSION_ID) ?: return null
    val active = controller ?: AndroidContractCallSigningFlowRegistry.find(id) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply {
      addView(active.createView(requireContext(), this@AndroidContractCallSigningFlowFragment))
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
    private const val ARG_SESSION_ID = "wren.contract-call.session-id"
    fun show(activity: FragmentActivity, sessionId: String): AndroidContractCallSigningFlowFragment {
      val fragment = AndroidContractCallSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.contract-call.$sessionId")
      return fragment
    }
  }
}

/** Native-only review. JavaScript supplies no digest, commitment, warnings, or approval state. */
internal class AndroidContractCallSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidContractCallRequest,
  private val initialAnalysis: AndroidContractCallAnalysis,
  pendingBackup: Boolean,
  private val isSignerAdmitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val review = requireNotNull(AndroidContractCallReviewPolicy.review(request, initialAnalysis, pendingBackup))
  private val settled = AtomicBoolean(false)
  private val captureDetected = AtomicBoolean(false)
  private val mainHandler = Handler(Looper.getMainLooper())
  private var fragment: AndroidContractCallSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var expiryWarning: Runnable? = null
  private var delayedClose: Runnable? = null
  private var approve: Button? = null
  private var detailsContainer: LinearLayout? = null
  private var detailsButton: Button? = null
  private var reviewRoot: View? = null
  private val acknowledgments = mutableListOf<CheckBox>()

  fun present() {
    if (expired()) return settle("expired")
    if (!isSignerAdmitted()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return reject(Failure.DEVICE_LOCK)
    try {
      AndroidContractCallSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) {
        stopCapture = AndroidContractCallCaptureApi34.register(activity) {
          captureDetected.set(true)
          settle("interrupted")
        }
      }
      fragment = AndroidContractCallSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) {
      settle("interrupted")
    }
  }

  fun createView(context: Context, owner: AndroidContractCallSigningFlowFragment): View {
    fragment = owner
    return root(context) {
      val destination = request.destinationAddress
      val authorization = destination?.let { AndroidTokenAuthorization.parse(initialAnalysis.calldata) }
      val movement = review.wrappedEther
      val title = if (destination == null) "Review contract deployment" else
        movement?.title ?: authorization?.title(request.chain.id, destination) ?: "Review contract call"
      addView(label(context, title, 28, heading = true))
      movement?.let {
        section(context, "Expected to send", it.sent, mono = true, strong = true)
        section(context, "Expected to receive", it.received, mono = true, strong = true)
      }
      if (authorization != null && destination != null) {
        section(context, if (authorization.operator) "Operator" else "Spender", authorization.spender, mono = true)
        val amount = authorization.amountLabel(request.chain.id, destination)
        section(context, amount.first, amount.second, mono = true, strong = true)
      }
      if (movement == null) section(context, "Native value", review.nativeValue, mono = true, strong = true)
      if (destination == null) {
        section(context, "Initialization code", "${initialAnalysis.calldata.size} bytes")
        section(context, "Code hash", hex(initialAnalysis.calldataHash), mono = true)
      } else {
        section(context, "Contract", destination, mono = true)
      }
      section(context, "Network", request.chain.name)
      section(context, "From", request.signer.address, mono = true)
      section(
        context,
        "Simulation",
        "Passed on your configured RPC at block ${request.simulationBlockNumber}. The result may change before confirmation.",
      )
      request.requestedGasLimit?.takeIf { it != initialAnalysis.gasLimit }?.let { requested ->
        section(
          context,
          "Gas limit",
          "The app suggested $requested gas. Wren will use ${initialAnalysis.gasLimit} gas based on its own estimate.",
        )
      }
      val opStack = request.additionalFee as? AndroidContractCallAdditionalFee.OpStack
      if (opStack == null) {
        section(context, "Maximum fee", review.maximumFee, mono = true)
      } else {
        fun nativeAmount(amount: java.math.BigInteger) =
          AndroidNativeTransferReviewPolicy.formatUnits(amount, 18, request.chain.currencySymbol)
        section(context, "Execution fee cap", nativeAmount(initialAnalysis.gasLimit.multiply(initialAnalysis.maxFeePerGas)), mono = true)
        section(context, "Estimated L1 data fee", nativeAmount(opStack.l1Fee), mono = true)
        opStack.operatorFee?.let { section(context, "Estimated operator fee", nativeAmount(it), mono = true) }
      }
      if (initialAnalysis.value.signum() > 0) {
        section(context, if (opStack == null) "Maximum total" else "Total at quoted fees", review.maximumTotal, mono = true)
      }
      review.feeEdit?.let { fee ->
        section(context, "Execution fee cap edited", "${fee.originalMaximumNetworkFee} → ${fee.newMaximumNetworkFee}", mono = true)
      }

      val details = vertical(context).apply {
        background = AndroidWrenSigningUi.panelBackground(context, insetPanel = true)
        setPadding(dp(10), dp(10), dp(10), 0)
      }
      detailsContainer = details
      detailsButton = button(context, "Show technical details", secondary = true) { revealDetails(context) }
        .also(details::addView)
      addView(details)
      if (review.warnings.isNotEmpty()) {
        addView(AndroidWrenSigningUi.notice(context, "Check", review.warnings))
      }
      val acknowledgement = if (destination == null) {
        "I reviewed the deployment, initialization code, value, and fees."
      } else "I reviewed the contract, value, data, and fees."
      addView(acknowledgment(context, acknowledgement))
      authorization?.acknowledgement?.let { addView(acknowledgment(context, it)) }
      addView(AndroidWrenSigningUi.divider(context))
      addView(button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = button(context, if (destination == null) "Sign deployment" else "Sign contract call", action = ::approve).also(::addView)
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")

  fun cancelForApplication(operationId: String): Boolean {
    if (operationId != request.operationId || settled.get()) return false
    settle("interrupted", lockCoordinator = false)
    return true
  }
  fun dismissedUnexpectedly() { if (!settled.get()) settle("interrupted") }
  override fun interruptForLifecycle() = settle("interrupted")

  private fun approve() {
    if (!ready()) return updateApproval(announce = true)
    if (expired()) return settle("expired")
    if (!securityActive() || !isSignerAdmitted()) return settle("interrupted")
    approve?.isEnabled = false
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(mapFailure(opened.reason))
      is AndroidVaultOpenStart.Authorize -> {
        operation = opened.operation
        authenticate(opened.operation)
      }
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedOperation = opened.operation
        authenticateTimed(opened.operation)
      }
      is AndroidVaultOpenStart.Ready -> {
        coordinator.cancel(opened.operation)
        reject(Failure.AUTHENTICATION)
      }
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authenticate to sign this contract call")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      ).build()
    try {
      biometric = BiometricPrompt(
        activity, ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (!AndroidKeystoreAuthentication.acceptsCrypto(cipher, result)) {
            runCatching { coordinator.cancel(open) }
            operation = null
            return reject(Failure.AUTHENTICATION)
          }
          finishAuthenticated(open)
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometric = null
          if (settled.get()) return
          if (isUserAuthenticationCancellation(errorCode)) {
            runCatching { coordinator.cancel(open) }
            operation = null
            if (expired()) settle("expired")
            else {
              updateApproval()
              announceReview("Authentication cancelled. This contract-call review is unchanged.")
            }
          } else {
            runCatching { coordinator.cancel(open) }
            operation = null
            reject(Failure.AUTHENTICATION)
          }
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

  private fun authenticateTimed(ticket: AndroidVaultTimedOpenAuthorization) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authenticate to sign this contract call")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      ).build()
    try {
      biometric = BiometricPrompt(
        activity, ContextCompat.getMainExecutor(activity),
        object : BiometricPrompt.AuthenticationCallback() {
          override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
            biometric = null
            if (settled.get() || timedOperation !== ticket) return
            if (!AndroidKeystoreAuthentication.acceptsPrompt(result)) {
              runCatching { coordinator.cancel(ticket) }
              timedOperation = null
              return reject(Failure.AUTHENTICATION)
            }
            if (expired()) {
              runCatching { coordinator.cancel(ticket) }
              timedOperation = null
              return settle("expired")
            }
            if (!securityActive() || !isSignerAdmitted()) {
              runCatching { coordinator.cancel(ticket) }
              timedOperation = null
              return settle("interrupted")
            }
            when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
              is AndroidVaultOpenStart.Ready -> {
                timedOperation = null
                operation = authorized.operation
                finishAuthenticated(authorized.operation)
              }
              is AndroidVaultOpenStart.Failed -> {
                runCatching { coordinator.cancel(ticket) }
                timedOperation = null
                reject(mapFailure(authorized.reason))
              }
              is AndroidVaultOpenStart.Authorize -> {
                runCatching { coordinator.cancel(authorized.operation) }
                timedOperation = null
                reject(Failure.AUTHENTICATION)
              }
              is AndroidVaultOpenStart.AuthenticateTimed -> {
                runCatching { coordinator.cancel(authorized.operation) }
                timedOperation = null
                reject(Failure.AUTHENTICATION)
              }
            }
          }

          override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
            biometric = null
            if (settled.get() || timedOperation !== ticket) return
            runCatching { coordinator.cancel(ticket) }
            timedOperation = null
            if (isUserAuthenticationCancellation(errorCode)) {
              if (expired()) settle("expired")
              else {
                updateApproval()
                announceReview("Authentication cancelled. This contract-call review is unchanged.")
              }
            } else {
              reject(Failure.AUTHENTICATION)
            }
          }
        },
      ).also { it.authenticate(info) }
    } catch (_: RuntimeException) {
      biometric = null
      runCatching { coordinator.cancel(ticket) }
      timedOperation = null
      reject(Failure.FAILED)
    }
  }

  private fun finishAuthenticated(open: AndroidVaultOpenAuthorization) {
    if (!securityActive() || !isSignerAdmitted()) {
      runCatching { coordinator.cancel(open) }
      operation = null
      settle("interrupted")
      return
    }
    val signedResult = try {
      coordinator.finishContractCallSign(open, request, initialAnalysis, isSignerAdmitted)
    } catch (_: RuntimeException) {
      operation = null
      reject(Failure.FAILED)
      return
    }
    when (signedResult) {
      AndroidVaultContractCallResult.Expired -> { operation = null; settle("expired") }
      is AndroidVaultContractCallResult.Failed -> { operation = null; reject(mapFailure(signedResult.reason)) }
      is AndroidVaultContractCallResult.Signed -> {
        operation = null
        if (!securityActive() || !isSignerAdmitted()) {
          signedResult.rawTransaction.fill(0)
          settle("interrupted")
        } else signed(signedResult.rawTransaction)
      }
    }
  }

  private fun revealDetails(context: Context) {
    val container = detailsContainer ?: return
    detailsButton?.visibility = View.GONE
    container.addView(label(context, "Rust transaction facts", 18, heading = true))
    section(context, "Transaction nonce", initialAnalysis.nonce.toString(), true, receiver = container)
    section(context, "Transaction gas limit", initialAnalysis.gasLimit.toString(), true, receiver = container)
    section(context, "Transaction maximum fee per gas", "${initialAnalysis.maxFeePerGas} wei", true, receiver = container)
    section(context, "Transaction priority fee per gas", "${initialAnalysis.maxPriorityFeePerGas} wei", true, receiver = container)
    section(context, "Chain ID", request.chain.id, true, receiver = container)
    section(context, if (request.destinationAddress == null) "Full initialization code" else "Full calldata", request.calldataHex, true, receiver = container)
    section(context, "Review expires", formatExpiry(request.evidenceExpiresAtMs), receiver = container)
    section(context, "Transaction calldata hash", hex(initialAnalysis.calldataHash), true, receiver = container)
    section(context, "Unsigned transaction digest", hex(initialAnalysis.digest), true, receiver = container)
    section(context, "Rust review commitment", hex(initialAnalysis.reviewCommitment), true, receiver = container)
    container.addView(label(context, "App/configured-RPC advisory evidence", 18, heading = true))
    section(context, "Advisory anchored balance", request.anchoredBalance.toString(), true, receiver = container)
    section(context, "Advisory pending balance", request.pendingBalance.toString(), true, receiver = container)
    section(context, "Advisory gas estimate", request.gasEstimated.toString(), true, receiver = container)
    request.requestedGasLimit?.let { requested ->
      section(context, "Gas suggested by the app", requested.toString(), true, receiver = container)
    }
    section(context, "Advisory next base fee per gas", request.nextBaseFeePerGas.toString(), true, receiver = container)
    section(context, "Advisory anchor block", "${request.anchorNumber} · ${request.anchorHash}", true, receiver = container)
    section(context, "Advisory simulation block", "${request.simulationBlockNumber} · ${request.simulationBlockHash}", true, receiver = container)
    section(context, "Advisory simulation parent hash", request.simulationParentHash, true, receiver = container)
    section(context, "Advisory simulation gas used", request.simulationGasUsed.toString(), true, receiver = container)
    section(context, "Advisory target code hash", hex(initialAnalysis.targetCodeHash), true, receiver = container)
    section(context, "Advisory full target bytecode", request.targetCodeHex, true, receiver = container)
    section(
      context,
      "Preflight fingerprint · recomputed by Wren from advisory inputs",
      request.preflightFingerprint,
      true,
      receiver = container,
    )
    section(
      context,
      "Configuration fingerprint · advisory, matched current selection at review",
      request.configFingerprint,
      true,
      receiver = container,
    )
    announce(container, "Technical details shown")
  }

  private fun signed(rawTransaction: ByteArray) {
    if (!settled.compareAndSet(false, true)) { rawTransaction.fill(0); return }
    val rawHex = hex(rawTransaction)
    rawTransaction.fill(0)
    clear(); closeAndRelease()
    promise.resolve(mapOf("outcome" to "signed", "identity" to request.operationId, "rawTransaction" to rawHex))
  }

  private fun settle(outcome: String, lockCoordinator: Boolean = true) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    if (outcome == "interrupted" && lockCoordinator) runCatching(coordinator::lock)
    if (outcome == "expired" && announceExpiryAndDelayClose()) return
    finishOutcome(outcome)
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

  private fun finishOutcome(outcome: String) {
    clear()
    closeAndRelease()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.operationId))
  }

  private fun announceExpiryAndDelayClose(): Boolean {
    val root = reviewRoot ?: return false
    announce(root, "This contract-call review expired. It will close shortly.")
    val task = Runnable {
      delayedClose = null
      finishOutcome("expired")
    }
    delayedClose = task
    mainHandler.postDelayed(task, EXPIRY_CLOSE_DELAY_MILLIS)
    return true
  }

  private fun closeAndRelease() {
    AndroidContractCallSigningFlowRegistry.remove(sessionId)
    runCatching { fragment?.closeFromController() }
    fragment = null
    runCatching(onSettled)
  }

  private fun clear() {
    expiry?.let { runCatching { mainHandler.removeCallbacks(it) } }
    expiry = null
    expiryWarning?.let { runCatching { mainHandler.removeCallbacks(it) } }
    expiryWarning = null
    delayedClose?.let { runCatching { mainHandler.removeCallbacks(it) } }
    delayedClose = null
    if (Build.VERSION.SDK_INT >= 34) runCatching { stopCapture?.invoke() }
    stopCapture = null
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    approve = null
    detailsButton = null
    runCatching { detailsContainer?.removeAllViews() }
    detailsContainer = null
    reviewRoot = null
    acknowledgments.clear()
    AndroidContractCallAnalyzer.clear(initialAnalysis)
    request.clear()
  }

  private fun scheduleExpiry() {
    val task = Runnable { if (!settled.get()) settle("expired") }
    expiry = task
    val remaining = request.evidenceExpiresAtMs - System.currentTimeMillis()
    if (remaining > EXPIRY_WARNING_MILLIS) {
      val warning = Runnable {
        expiryWarning = null
        if (!settled.get()) announceReview("This contract-call review expires in 30 seconds.")
      }
      expiryWarning = warning
      mainHandler.postDelayed(warning, remaining - EXPIRY_WARNING_MILLIS)
    }
    mainHandler.postDelayed(task, remaining.coerceAtLeast(0))
  }
  private fun expired() = request.evidenceExpiresAtMs <= System.currentTimeMillis()
  private fun securityActive() = !captureDetected.get() && !expired() &&
    activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
    ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0
  private fun ready() = acknowledgments.isNotEmpty() && acknowledgments.all { it.isChecked }
  private fun updateApproval(announce: Boolean = false) {
    val enabled = ready()
    approve?.isEnabled = enabled
    if (announce && !enabled) approve?.let { announce(it, "Confirm the contract-call review before signing") }
  }

  private fun announceReview(message: String) {
    reviewRoot?.let { announce(it, message) }
  }

  private fun isUserAuthenticationCancellation(errorCode: Int) = errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
    errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
    errorCode == BiometricPrompt.ERROR_CANCELED

  private fun LinearLayout.section(context: Context, heading: String, content: String, mono: Boolean = false, strong: Boolean = false) =
    section(context, heading, content, mono, strong, this)
  private fun section(context: Context, heading: String, content: String, mono: Boolean = false, strong: Boolean = false, receiver: LinearLayout) {
    receiver.addView(AndroidWrenSigningUi.fact(context, heading, content, mono, strong))
  }
  private fun root(context: Context, content: LinearLayout.() -> Unit): View {
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2, content).also { reviewRoot = it }
  }
  private fun vertical(context: Context) = AndroidWrenSigningUi.vertical(context)
  private fun label(context: Context, content: String, size: Int, heading: Boolean) =
    AndroidWrenSigningUi.label(context, content, size, heading)
  private fun value(context: Context, content: String, mono: Boolean = false, strong: Boolean = false) =
    AndroidWrenSigningUi.value(context, content, mono, strong)
  private fun acknowledgment(context: Context, content: String) =
    AndroidWrenSigningUi.acknowledgment(
      context,
      content,
      changed = { updateApproval() },
    ).also(acknowledgments::add)
  private fun button(context: Context, content: String, secondary: Boolean = false, action: () -> Unit) =
    AndroidWrenSigningUi.button(context, content, secondary, action = action)
  private fun formatExpiry(ms: Long) = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply {
    timeZone = TimeZone.getTimeZone("UTC")
  }.format(Date(ms))
  private fun hex(bytes: ByteArray) = buildString(2 + bytes.size * 2) {
    append("0x"); val alphabet = "0123456789abcdef"
    bytes.forEach { val value = it.toInt() and 0xff; append(alphabet[value ushr 4]); append(alphabet[value and 15]) }
  }
  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
  @Suppress("DEPRECATION") private fun announce(view: View, message: String) = view.announceForAccessibility(message)
  private fun mapFailure(failure: AndroidVaultCoordinatorFailure) = when (failure) {
    AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY
    is AndroidVaultCoordinatorFailure.Crypto -> when (failure.reason) {
      VaultCryptoFailure.DEVICE_NOT_SECURE -> Failure.DEVICE_LOCK
      VaultCryptoFailure.AUTHENTICATION_REQUIRED,
      VaultCryptoFailure.AUTHENTICATION_FAILED,
      VaultCryptoFailure.KEY_INVALIDATED -> Failure.AUTHENTICATION
      else -> Failure.FAILED
    }
    else -> Failure.FAILED
  }
  private enum class Failure(val code: String, val message: String) {
    BUSY("E_CONTRACT_CALL_BUSY", "A secure wallet operation is already in progress."),
    DEVICE_LOCK("E_CONTRACT_CALL_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."),
    AUTHENTICATION("E_CONTRACT_CALL_AUTHENTICATION", "Authentication did not complete. No signature was returned."),
    FAILED("E_CONTRACT_CALL_FAILED", "Contract-call signing did not finish. No signature was returned. Try again."),
  }
  private companion object {
    const val EXPIRY_WARNING_MILLIS = 30_000L
    const val EXPIRY_CLOSE_DELAY_MILLIS = 2_000L
  }
}

internal object AndroidContractCallSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidContractCallSigningFlowController>()
  fun register(controller: AndroidContractCallSigningFlowController) {
    check(flows.putIfAbsent(controller.sessionId, controller) == null) { "contract call signing flow session collision" }
  }
  fun find(id: String) = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@RequiresApi(34)
private object AndroidContractCallCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
