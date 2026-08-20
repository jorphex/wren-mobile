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

internal class AndroidNativeTransferSigningFlowFragment : DialogFragment() {
  private var controller: AndroidNativeTransferSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidNativeTransferSigningFlowRegistry::find)
  }

  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(
    requireContext(),
    android.R.style.Theme_DeviceDefault_NoActionBar,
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
      fragment.show(activity.supportFragmentManager, "wren.native-transfer.$sessionId")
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
      section(context, "From", request.signer.address, mono = true)
      section(context, "Send to", request.recipientAddress, mono = true)
      request.contact?.let {
        addView(value(context, "${it.label} · saved locally · not verified"))
      }
      section(context, "Amount", review.amount, mono = true, strong = true)
      section(context, "Maximum fee", review.maximumFee, mono = true)
      section(context, "Maximum total", review.maximumTotal, mono = true)
      section(context, "Balance after maximum fee", review.balanceAfter, mono = true)

      val details = vertical(context).apply {
        background = sharpBackground(Color.rgb(7, 10, 8), radiusDp = 0, stroke = Color.rgb(61, 73, 63))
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
          addView(value(context, warning))
          addView(acknowledgment(context, warning))
        }
      }
      section(context, "Review expires", formatExpiry(request.evidenceExpiresAtMs))
      addView(View(context).apply {
        setBackgroundColor(Color.rgb(61, 73, 63))
        layoutParams = LinearLayout.LayoutParams(-1, dp(1)).apply {
          topMargin = dp(8)
          bottomMargin = dp(16)
        }
      })
      addView(button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = button(context, "Sign transfer", action = ::approve).also { addView(it) }
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")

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
      .setDescription("Authenticate to sign this transfer")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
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

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometric = null
          if (!settled.get()) settle("interrupted")
        }
      },
    ).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  private fun revealDetails(context: Context) {
    val container = detailsContainer ?: return
    detailsButton?.visibility = View.GONE
    section(context, "Network", "${request.chain.name} · ${request.chain.id}", receiver = container)
    section(context, "Nonce", initialAnalysis.nonce.toString(), mono = true, receiver = container)
    section(context, "Gas limit", initialAnalysis.gasLimit.toString(), mono = true, receiver = container)
    section(
      context,
      "Maximum fee per gas",
      initialAnalysis.maxFeePerGas.toString(),
      mono = true,
      receiver = container,
    )
    section(
      context,
      "Priority fee per gas",
      initialAnalysis.maxPriorityFeePerGas.toString(),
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

  private fun settle(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    if (outcome == "interrupted") runCatching(coordinator::lock)
    closeAndRelease()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.operationId))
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
    receiver.addView(label(context, heading, 16, heading = true))
    receiver.addView(value(context, content, mono, strong))
  }

  private fun root(context: Context, content: LinearLayout.() -> Unit): ScrollView {
    val body = vertical(context).apply {
      gravity = Gravity.TOP
      setPadding(dp(20), dp(20), dp(20), dp(24))
      setBackgroundColor(Color.rgb(9, 12, 10))
      content()
    }
    return ScrollView(context).apply {
      isFillViewport = true
      setBackgroundColor(Color.rgb(9, 12, 10))
      addView(body, FrameLayout.LayoutParams(-1, -2))
      setOnApplyWindowInsetsListener { _, insets ->
        val bars = systemBarInsets(insets)
        body.setPadding(
          dp(20) + bars[0],
          dp(20) + bars[1],
          dp(20) + bars[2],
          dp(24) + bars[3],
        )
        insets
      }
      val title = body.getChildAt(0)
      title.isFocusable = true
      post {
        title.sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)
        title.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
      }
    }
  }

  private fun vertical(context: Context) = LinearLayout(context).apply {
    orientation = LinearLayout.VERTICAL
    layoutParams = LinearLayout.LayoutParams(-1, -2)
  }

  private fun label(context: Context, content: String, size: Int, heading: Boolean): TextView =
    TextView(context).apply {
      text = content
      setTextColor(Color.rgb(242, 244, 239))
      textSize = size.toFloat()
      typeface = UI_TYPEFACE
      ViewCompat.setAccessibilityHeading(this, heading)
      layoutParams = LinearLayout.LayoutParams(-1, -2).apply {
        topMargin = if (size >= 24) 0 else dp(12)
        bottomMargin = dp(5)
      }
    }

  private fun value(
    context: Context,
    content: String,
    mono: Boolean = false,
    strong: Boolean = false,
  ): TextView = label(context, content, if (strong) 19 else 16, heading = false).apply {
    typeface = if (mono) MONO_TYPEFACE else UI_TYPEFACE
    setTextColor(if (strong) Color.rgb(242, 244, 239) else Color.rgb(208, 214, 206))
    setHorizontallyScrolling(false)
    if (Build.VERSION.SDK_INT >= 23) breakStrategy = android.text.Layout.BREAK_STRATEGY_SIMPLE
    isLongClickable = false
    setTextIsSelectable(false)
  }

  private fun acknowledgment(context: Context, warning: String) = CheckBox(context).apply {
    text = "I understand this warning."
    contentDescription = "Acknowledge warning: $warning"
    setTextColor(Color.rgb(242, 244, 239))
    textSize = 16f
    typeface = UI_TYPEFACE
    minHeight = dp(48)
    background = sharpBackground(Color.rgb(23, 29, 25), radiusDp = 5)
    CompoundButtonCompat.setButtonTintList(
      this,
      android.content.res.ColorStateList.valueOf(Color.rgb(191, 167, 126)),
    )
    setOnCheckedChangeListener { _, _ -> updateApproval() }
    layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) }
    acknowledgmentBoxes += this
  }

  private fun button(
    context: Context,
    content: String,
    secondary: Boolean = false,
    action: () -> Unit,
  ): Button = Button(context).apply {
    text = content
    minHeight = dp(48)
    typeface = UI_TYPEFACE
    setTextColor(if (secondary) Color.rgb(242, 244, 239) else Color.rgb(18, 21, 15))
    background = sharpBackground(
      if (secondary) Color.rgb(29, 37, 31) else Color.rgb(135, 168, 128),
      radiusDp = if (secondary) 5 else 7,
    )
    setOnClickListener { action() }
    layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) }
  }

  private fun sharpBackground(color: Int, radiusDp: Int, stroke: Int? = null) =
    GradientDrawable().apply {
      setColor(color)
      cornerRadius = dp(radiusDp).toFloat()
      stroke?.let { setStroke(dp(1), it) }
    }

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
  private fun systemBarInsets(insets: WindowInsets): IntArray = if (Build.VERSION.SDK_INT >= 30) {
    val bars = insets.getInsets(WindowInsets.Type.systemBars())
    intArrayOf(bars.left, bars.top, bars.right, bars.bottom)
  } else {
    intArrayOf(
      insets.systemWindowInsetLeft,
      insets.systemWindowInsetTop,
      insets.systemWindowInsetRight,
      insets.systemWindowInsetBottom,
    )
  }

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

  private companion object {
    // Expo-registered fonts are not addressable by programmatic native TextViews. These named
    // fallbacks remain until Recursive and Fira Code are deliberately bundled as res/font assets.
    val UI_TYPEFACE: Typeface = Typeface.create("sans-serif", Typeface.NORMAL)
    val MONO_TYPEFACE: Typeface = Typeface.create("monospace", Typeface.NORMAL)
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
