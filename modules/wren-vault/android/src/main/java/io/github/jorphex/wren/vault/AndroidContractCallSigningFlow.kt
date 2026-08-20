package io.github.jorphex.wren.vault

import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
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
import androidx.core.view.ViewCompat
import androidx.core.widget.CompoundButtonCompat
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
    requireContext(), android.R.style.Theme_DeviceDefault_NoActionBar,
  ).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    it.window?.setWindowAnimations(0)
    it.setCanceledOnTouchOutside(false)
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
      setWindowAnimations(0)
      setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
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

  fun closeFromController() = dismissAllowingStateLoss()

  companion object {
    private const val ARG_SESSION_ID = "wren.contract-call.session-id"
    fun show(activity: FragmentActivity, sessionId: String): AndroidContractCallSigningFlowFragment {
      val fragment = AndroidContractCallSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.show(activity.supportFragmentManager, "wren.contract-call.$sessionId")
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
      addView(label(context, "Review contract call", 28, heading = true))
      section(context, "From", request.signer.address, mono = true)
      section(context, "Contract", request.destinationAddress, mono = true)
      section(context, "Network", "${request.chain.name} · ${request.chain.id}")
      section(context, "Native value", review.nativeValue, mono = true, strong = true)
      section(context, "Transaction maximum fee", review.maximumFee, mono = true)
      section(context, "Transaction maximum total", review.maximumTotal, mono = true)
      section(context, "Network balance after maximum (unverified)", review.balanceAfter, mono = true)
      // Calldata is consequential authority and is never collapsed or truncated.
      section(context, "Full calldata", request.calldataHex, mono = true)

      val details = vertical(context).apply {
        background = sharpBackground(Color.rgb(7, 10, 8), 0, Color.rgb(61, 73, 63))
      }
      detailsContainer = details
      detailsButton = button(context, "Show transaction details and network observations", secondary = true) { revealDetails(context) }
        .also(details::addView)
      addView(details)

      section(
        context, "Network check from the app (unverified)",
        "The app reports that a network simulation succeeded at block ${request.simulationBlockNumber} using " +
          "${request.simulationGasUsed} gas. Wren has not verified this evidence. It does not guarantee " +
          "current state or execution.",
      )
      addView(label(context, "Warnings", 18, heading = true))
      review.warnings.forEach { warning ->
        addView(value(context, warning))
        addView(acknowledgment(context, warning))
      }
      section(context, "Review expires", formatExpiry(request.evidenceExpiresAtMs))
      addView(View(context).apply {
        setBackgroundColor(Color.rgb(61, 73, 63))
        layoutParams = LinearLayout.LayoutParams(-1, dp(1)).apply { topMargin = dp(8); bottomMargin = dp(16) }
      })
      addView(button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = button(context, "Sign contract call", action = ::approve).also(::addView)
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")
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
          if (result.cryptoObject?.cipher !== cipher) {
            runCatching { coordinator.cancel(open) }
            operation = null
            return reject(Failure.AUTHENTICATION)
          }
          if (!securityActive() || !isSignerAdmitted()) {
            runCatching { coordinator.cancel(open) }
            operation = null
            return settle("interrupted")
          }
          val signed = try {
            coordinator.finishContractCallSign(open, request, initialAnalysis, isSignerAdmitted)
          } catch (_: RuntimeException) {
            operation = null
            return reject(Failure.FAILED)
          }
          when (signed) {
            AndroidVaultContractCallResult.Expired -> { operation = null; settle("expired") }
            is AndroidVaultContractCallResult.Failed -> { operation = null; reject(mapFailure(signed.reason)) }
            is AndroidVaultContractCallResult.Signed -> {
              operation = null
              if (!securityActive() || !isSignerAdmitted()) {
                signed.rawTransaction.fill(0)
                settle("interrupted")
              } else signed(signed.rawTransaction)
            }
          }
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

  private fun revealDetails(context: Context) {
    val container = detailsContainer ?: return
    detailsButton?.visibility = View.GONE
    container.addView(label(context, "Rust transaction facts", 18, heading = true))
    section(context, "Transaction nonce", initialAnalysis.nonce.toString(), true, receiver = container)
    section(context, "Transaction gas limit", initialAnalysis.gasLimit.toString(), true, receiver = container)
    section(context, "Transaction maximum fee per gas", initialAnalysis.maxFeePerGas.toString(), true, receiver = container)
    section(context, "Transaction priority fee per gas", initialAnalysis.maxPriorityFeePerGas.toString(), true, receiver = container)
    section(context, "Transaction calldata hash", hex(initialAnalysis.calldataHash), true, receiver = container)
    section(context, "Unsigned transaction digest", hex(initialAnalysis.digest), true, receiver = container)
    section(context, "Rust review commitment", hex(initialAnalysis.reviewCommitment), true, receiver = container)
    container.addView(label(context, "App/configured-RPC advisory evidence", 18, heading = true))
    section(context, "Advisory anchored balance", request.anchoredBalance.toString(), true, receiver = container)
    section(context, "Advisory pending balance", request.pendingBalance.toString(), true, receiver = container)
    section(context, "Advisory gas estimate", request.gasEstimated.toString(), true, receiver = container)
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

  private fun settle(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    runCatching { biometric?.cancelAuthentication() }
    biometric = null
    if (outcome == "interrupted") runCatching(coordinator::lock)
    if (outcome == "expired" && announceExpiryAndDelayClose()) return
    finishOutcome(outcome)
  }

  private fun reject(failure: Failure) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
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
  private fun ready() = acknowledgments.all { it.isChecked }
  private fun updateApproval(announce: Boolean = false) {
    val enabled = ready()
    approve?.isEnabled = enabled
    if (announce && !enabled) approve?.let { announce(it, "Acknowledge every warning before signing") }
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
    receiver.addView(label(context, heading, 16, true)); receiver.addView(value(context, content, mono, strong))
  }
  private fun root(context: Context, content: LinearLayout.() -> Unit): ScrollView {
    val body = vertical(context).apply {
      gravity = Gravity.TOP; setPadding(dp(20), dp(20), dp(20), dp(24)); setBackgroundColor(Color.rgb(9, 12, 10)); content()
    }
    return ScrollView(context).apply {
      isFillViewport = true; setBackgroundColor(Color.rgb(9, 12, 10)); addView(body, FrameLayout.LayoutParams(-1, -2))
      setOnApplyWindowInsetsListener { _, insets ->
        val bars = systemBarInsets(insets)
        body.setPadding(dp(20) + bars[0], dp(20) + bars[1], dp(20) + bars[2], dp(24) + bars[3]); insets
      }
      val title = body.getChildAt(0); title.isFocusable = true
      post {
        title.sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)
        title.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
      }
    }.also { reviewRoot = it }
  }
  private fun vertical(context: Context) = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; layoutParams = LinearLayout.LayoutParams(-1, -2) }
  private fun label(context: Context, content: String, size: Int, heading: Boolean) = TextView(context).apply {
    text = content; setTextColor(Color.rgb(242, 244, 239)); textSize = size.toFloat(); typeface = UI_TYPEFACE
    ViewCompat.setAccessibilityHeading(this, heading)
    layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = if (size >= 24) 0 else dp(12); bottomMargin = dp(5) }
  }
  private fun value(context: Context, content: String, mono: Boolean = false, strong: Boolean = false) =
    label(context, content, if (strong) 19 else 16, false).apply {
      typeface = if (mono) MONO_TYPEFACE else UI_TYPEFACE
      setTextColor(if (strong) Color.rgb(242, 244, 239) else Color.rgb(208, 214, 206))
      setHorizontallyScrolling(false)
      if (Build.VERSION.SDK_INT >= 23) breakStrategy = android.text.Layout.BREAK_STRATEGY_SIMPLE
      isLongClickable = false; setTextIsSelectable(false)
    }
  private fun acknowledgment(context: Context, warning: String) = CheckBox(context).apply {
    text = "I understand this warning."; contentDescription = "Acknowledge warning: $warning"
    setTextColor(Color.rgb(242, 244, 239)); textSize = 16f; typeface = UI_TYPEFACE; minHeight = dp(48)
    background = sharpBackground(Color.rgb(23, 29, 25), 5)
    CompoundButtonCompat.setButtonTintList(this, android.content.res.ColorStateList.valueOf(Color.rgb(191, 167, 126)))
    setOnCheckedChangeListener { _, _ -> updateApproval() }
    layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) }
    acknowledgments += this
  }
  private fun button(context: Context, content: String, secondary: Boolean = false, action: () -> Unit) = Button(context).apply {
    text = content; minHeight = dp(48); typeface = UI_TYPEFACE
    setTextColor(android.content.res.ColorStateList(
      arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
      intArrayOf(
        if (secondary) Color.rgb(142, 151, 141) else Color.rgb(184, 195, 181),
        if (secondary) Color.rgb(242, 244, 239) else Color.rgb(18, 21, 15),
      ),
    ))
    background = buttonBackground(secondary)
    setOnClickListener { action() }; layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) }
  }
  private fun buttonBackground(secondary: Boolean) = StateListDrawable().apply {
    addState(
      intArrayOf(-android.R.attr.state_enabled),
      sharpBackground(if (secondary) Color.rgb(21, 27, 23) else Color.rgb(66, 81, 64), if (secondary) 5 else 7),
    )
    addState(
      intArrayOf(),
      sharpBackground(if (secondary) Color.rgb(29, 37, 31) else Color.rgb(135, 168, 128), if (secondary) 5 else 7),
    )
  }
  private fun sharpBackground(color: Int, radiusDp: Int, stroke: Int? = null) = GradientDrawable().apply {
    setColor(color); cornerRadius = dp(radiusDp).toFloat(); stroke?.let { setStroke(dp(1), it) }
  }
  private fun formatExpiry(ms: Long) = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply {
    timeZone = TimeZone.getTimeZone("UTC")
  }.format(Date(ms))
  private fun hex(bytes: ByteArray) = buildString(2 + bytes.size * 2) {
    append("0x"); val alphabet = "0123456789abcdef"
    bytes.forEach { val value = it.toInt() and 0xff; append(alphabet[value ushr 4]); append(alphabet[value and 15]) }
  }
  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
  @Suppress("DEPRECATION")
  private fun systemBarInsets(insets: WindowInsets): IntArray = if (Build.VERSION.SDK_INT >= 30) {
    val bars = insets.getInsets(WindowInsets.Type.systemBars()); intArrayOf(bars.left, bars.top, bars.right, bars.bottom)
  } else intArrayOf(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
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
    // Expo fonts are not native resources; keep deterministic system fallbacks until deliberately bundled.
    val UI_TYPEFACE: Typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    val MONO_TYPEFACE: Typeface = Typeface.create("monospace", Typeface.NORMAL)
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
