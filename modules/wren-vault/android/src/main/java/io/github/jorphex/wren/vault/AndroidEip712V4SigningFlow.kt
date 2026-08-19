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
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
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
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Claims one terminal delivery and isolates every cleanup/delivery action from its peers. */
internal class AndroidEip712TerminalOnce {
  private val delivered = AtomicBoolean(false)

  fun isDelivered(): Boolean = delivered.get()

  fun deliver(vararg actions: () -> Unit): Boolean {
    if (!delivered.compareAndSet(false, true)) return false
    actions.forEach { runCatching(it) }
    return true
  }
}

internal class AndroidEip712V4SigningFlowFragment : DialogFragment() {
  private var controller: AndroidEip712V4SigningFlowController? = null
  override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); controller = arguments?.getString(ARG)?.let(AndroidEip712V4SigningFlowRegistry::find) }
  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(requireContext(), android.R.style.Theme_DeviceDefault_NoActionBar).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); it.window?.setWindowAnimations(0); it.setCanceledOnTouchOutside(false)
  }
  override fun onCreateView(inflater: android.view.LayoutInflater, container: android.view.ViewGroup?, state: Bundle?): View? {
    val id = requireArguments().getString(ARG) ?: return null
    val active = controller ?: AndroidEip712V4SigningFlowRegistry.find(id) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply { addView(active.createView(requireContext(), this@AndroidEip712V4SigningFlowFragment)) }
  }
  override fun onStart() { super.onStart(); dialog?.window?.apply { addFlags(WindowManager.LayoutParams.FLAG_SECURE); setWindowAnimations(0); setLayout(-1, -1) } }
  override fun onCancel(dialog: android.content.DialogInterface) { controller?.rejectByUser(); super.onCancel(dialog) }
  override fun onDismiss(dialog: android.content.DialogInterface) { controller?.dismissedUnexpectedly(); super.onDismiss(dialog) }
  override fun onDestroy() { controller?.interruptForLifecycle(); controller = null; super.onDestroy() }
  fun closeFromController() = dismissAllowingStateLoss()
  companion object {
    private const val ARG = "wren.eip712-v4.session-id"
    fun show(activity: FragmentActivity, id: String): AndroidEip712V4SigningFlowFragment = AndroidEip712V4SigningFlowFragment().apply {
      arguments = Bundle().apply { putString(ARG, id) }; isCancelable = true
    }.also { check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }; it.show(activity.supportFragmentManager, "wren.eip712-v4.$id") }
  }
}

/** Full-screen, native-only EIP-712 review. Values are emitted solely from the Rust review tree. */
internal class AndroidEip712V4SigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidEip712V4Request,
  private val initialAnalysis: AndroidEip712V4Analysis,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val terminal = AndroidEip712TerminalOnce()
  private val captureDetected = AtomicBoolean(false)
  private val mainHandler = Handler(Looper.getMainLooper())
  private var fragment: AndroidEip712V4SigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var rawShown = false
  private var approve: Button? = null
  private var guidance: TextView? = null
  private var raw: TextView? = null
  private var rawDisclosure: LinearLayout? = null
  private var rawDisclosureButton: Button? = null
  private val acknowledgments = mutableListOf<android.widget.CheckBox>()
  private val hiddenBranches = linkedSetOf<String>()
  private val permitClock = AndroidEip712PermitClock(
    System.currentTimeMillis(),
    SystemClock.elapsedRealtime(),
    SystemClock::elapsedRealtime,
  )
  private val initialPermitVerdict = initialAnalysis.permit?.let {
    AndroidEip2612PermitPolicy.evaluate(it, permitClock.nowSeconds())
  }

  init {
    collectBranches("types", initialAnalysis.review.get("types")!!)
    collectBranches("message", initialAnalysis.review.get("message")!!)
  }

  fun present() {
    if (expired()) return settle("expired")
    if (!permitVerdictStable()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return reject(Failure.DEVICE_LOCK)
    try {
      AndroidEip712V4SigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) stopCapture = AndroidEip712CaptureApi34.register(activity) {
        captureDetected.set(true)
        settle("interrupted")
      }
      fragment = AndroidEip712V4SigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) { settle("interrupted") }
  }

  fun createView(context: Context, owner: AndroidEip712V4SigningFlowFragment): View {
    fragment = owner
    return root(context) {
      addView(label(context, "Review typed data", 26))
      section(context, "Requester not verified", request.requesterLabel)
      request.requesterUrl?.let { section(context, "Requester URL", it) }
      section(context, "Account", request.address, true)
      request.derivationPath?.let { section(context, "Derivation path", it, true) }
      section(context, "Active network", request.chainId)
      addView(label(context, "Domain", 20))
      tree(context, "domain", initialAnalysis.review.get("domain")!!, 0, forceExpanded = true)
      addView(label(context, "Structural warnings", 20))
      riskWarnings(context)
      initialAnalysis.permit?.let { permit -> permitReview(context, permit) }
      addView(label(context, "Message", 20)); addView(value(context, "Primary type: ${(initialAnalysis.review.get("primaryType") as AndroidEip712Json.StringValue).value}"))
      addView(label(context, "Type schema", 18)); tree(context, "types", initialAnalysis.review.get("types")!!, 0)
      tree(context, "message", initialAnalysis.review.get("message")!!, 0)
      addView(label(context, "Raw data", 20))
      addView(value(context, "This is the exact UTF-8 JSON supplied for signing, shown as hex so no characters are hidden."))
      val rawContainer = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        layoutParams = LinearLayout.LayoutParams(-1, -2)
      }
      rawDisclosure = rawContainer
      val rawButton = button(context, "Show raw exact typed data (hex)") { showRaw(context) }
      rawDisclosureButton = rawButton
      rawContainer.addView(rawButton)
      addView(rawContainer)
      addView(label(context, "Confirm", 20))
      acknowledgement(context, "I understand Wren cannot verify the requester.")
      if (initialAnalysis.permit != null) {
        acknowledgement(context, AndroidEip2612PermitPolicy.detailAcknowledgement())
        initialPermitVerdict?.risks?.forEach { risk ->
          acknowledgement(context, AndroidEip2612PermitPolicy.riskAcknowledgement(risk))
        }
      }
      riskAcknowledgements(context)
      addView(value(context, "Expires ${formatExpiry(request.expiresAt)}"))
      guidance = value(context, "Expand to review all data").also { addView(it) }
      addView(button(context, "Reject", secondary = true) { rejectByUser() })
      approve = button(context, AndroidEip2612PermitPolicy.approvalLabel(initialAnalysis.permit)) { approve() }.also { addView(it) }
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")
  fun dismissedUnexpectedly() { if (!terminal.isDelivered()) settle("interrupted") }
  override fun interruptForLifecycle() = settle("interrupted")

  private fun showRaw(context: Context) {
    if (rawShown) return
    rawShown = true
    rawDisclosureButton?.visibility = View.GONE
    raw = value(context, request.typedDataHex, true)
    // This dedicated container is directly beneath the Raw data disclosure action.
    raw?.let { rawDisclosure?.addView(it) }
    raw?.announceForAccessibility("Raw exact typed data is now shown as hex.")
    updateApproval()
  }

  private fun approve() {
    if (!permitVerdictStable()) return settle("interrupted")
    if (!ready()) return updateApproval(announce = true)
    if (expired()) return settle("expired")
    if (!securityActive()) return settle("interrupted")
    approve?.isEnabled = false
    when (val started = coordinator.beginOpen(request.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(mapFailure(started.reason))
      is AndroidVaultOpenStart.Authorize -> { operation = started.operation; authenticate(started.operation) }
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val authenticationReason = if (initialAnalysis.permit == null) {
      "Authenticate to approve this request"
    } else {
      "Authenticate to sign this token permit"
    }
    val info = BiometricPrompt.PromptInfo.Builder().setTitle("Wren").setDescription(authenticationReason)
      .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
    biometric = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        biometric = null
        if (terminal.isDelivered()) return
        if (result.cryptoObject?.cipher !== cipher) return reject(Failure.AUTH)
        if (expired()) { runCatching { coordinator.cancel(open) }; operation = null; return settle("expired") }
        if (!securityActive()) return settle("interrupted")
        if (!permitVerdictStable()) { runCatching { coordinator.cancel(open) }; operation = null; return settle("interrupted") }
        // This second pass is intentionally after fresh auth and immediately before signing.
        when (val rerun = AndroidEip712V4Analyzer.analyze(request)) {
          is AndroidEip712V4AnalysisResult.Failed -> { runCatching { coordinator.cancel(open) }; operation = null; reject(Failure.FAILED) }
          is AndroidEip712V4AnalysisResult.Ready -> {
            try {
              if (!AndroidEip712V4Analyzer.same(initialAnalysis, rerun.analysis) || expired() || !permitVerdictStable()) {
                runCatching { coordinator.cancel(open) }; operation = null
                return when {
                  expired() -> settle("expired")
                  !permitVerdictStable() -> settle("interrupted")
                  else -> reject(Failure.FAILED)
                }
              }
              when (
                val signed = coordinator.finishEip712V4Sign(
                  open,
                  request.accountType,
                  request.derivationPath,
                  request.addressBytes,
                  rerun.analysis.digest,
                  request.expiresAt,
                  ::finalValidation,
                )
              ) {
                AndroidVaultPersonalSignResult.Expired -> settle("expired")
                is AndroidVaultPersonalSignResult.Failed -> reject(mapFailure(signed.reason))
                is AndroidVaultPersonalSignResult.Signed -> signed(signed.signature)
              }
              operation = null
            } finally { AndroidEip712V4Analyzer.clear(rerun.analysis) }
          }
        }
      }
      override fun onAuthenticationError(code: Int, message: CharSequence) { biometric = null; if (!terminal.isDelivered()) settle("interrupted") }
    }).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  private fun LinearLayout.riskAcknowledgements(context: Context) {
    val risk = initialAnalysis.risks
    if (risk and 0x01 != 0) acknowledgement(context, "I understand the signing domain does not declare a chain ID.")
    if (risk and 0x02 != 0) acknowledgement(context, "I understand the signing domain chain does not match the active network.")
    if (risk and 0x04 != 0) acknowledgement(context, "I understand the signing domain does not declare a verifying contract.")
    if (risk and 0x08 != 0) acknowledgement(context, "I understand the verifying contract is the all-zero address.")
    if (risk and 0x10 != 0) acknowledgement(context, "I understand hidden or non-printing characters were escaped in this review, and I inspected the raw data.")
  }

  private fun LinearLayout.riskWarnings(context: Context) {
    val risk = initialAnalysis.risks
    if (risk == 0) addView(value(context, "None"))
    if (risk and 0x01 != 0) addView(value(context, "Chain missing"))
    if (risk and 0x02 != 0) addView(value(context, "Chain does not match"))
    if (risk and 0x04 != 0) addView(value(context, "Verifying contract missing"))
    if (risk and 0x08 != 0) addView(value(context, "Verifying contract is zero"))
    if (risk and 0x10 != 0) addView(value(context, "Hidden format characters"))
  }

  private fun LinearLayout.permitReview(context: Context, permit: AndroidEip2612PermitAuthority) {
    addView(label(context, "Token permit", 20))
    AndroidEip2612PermitPolicy.reviewRows(permit).forEach { (heading, content) ->
      section(context, heading, content, heading != "Effect")
    }
    addView(label(context, "Permit warnings", 18))
    val warnings = initialPermitVerdict?.risks.orEmpty()
    if (warnings.isEmpty()) addView(value(context, "None"))
    warnings.forEach { addView(value(context, AndroidEip2612PermitPolicy.warning(it))) }
  }

  private fun LinearLayout.tree(
    context: Context,
    name: String,
    node: AndroidEip712Json,
    depth: Int,
    forceExpanded: Boolean = false,
  ) {
    val indent = "  ".repeat(depth.coerceAtMost(16))
    when (node) {
      is AndroidEip712Json.ObjectValue -> {
        addView(value(context, "$indent$name: object"))
        if (node.entries.isNotEmpty()) {
          val id = name
          if (forceExpanded) node.entries.forEach { (key, child) -> tree(context, "$name.$key", child, depth + 1, true) }
          else disclosure(context, id, "$indent Expand $name (${node.entries.size} fields)") {
            node.entries.forEach { (key, child) -> tree(context, "$name.$key", child, depth + 1) }
          }
        }
      }
      is AndroidEip712Json.ArrayValue -> {
        addView(value(context, "$indent$name: array (${node.values.size})"))
        if (node.values.isNotEmpty()) {
          val id = name
          if (forceExpanded) node.values.forEachIndexed { i, child -> tree(context, "$name[$i]", child, depth + 1, true) }
          else disclosure(context, id, "$indent Expand $name (${node.values.size} items)") {
            node.values.forEachIndexed { i, child -> tree(context, "$name[$i]", child, depth + 1) }
          }
        }
      }
      is AndroidEip712Json.StringValue -> addView(value(context, "$indent$name: ${node.value}", true))
      is AndroidEip712Json.NumberValue -> addView(value(context, "$indent$name: ${node.value}", true))
      is AndroidEip712Json.BooleanValue -> addView(value(context, "$indent$name: ${node.value}"))
      AndroidEip712Json.NullValue -> addView(value(context, "$indent$name: null"))
    }
  }

  private fun LinearLayout.disclosure(
    context: Context,
    id: String,
    text: String,
    reveal: LinearLayout.() -> Unit,
  ) {
    val branch = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(-1, -2)
    }
    val control = button(context, text, secondary = true) { }
    control.setOnClickListener {
      if (control.visibility != View.VISIBLE) return@setOnClickListener
      control.visibility = View.GONE
      hiddenBranches.remove(id)
      branch.reveal()
      updateApproval()
      control.announceForAccessibility("Expanded $id")
    }
    branch.addView(control)
    addView(branch)
  }

  private fun collectBranches(name: String, node: AndroidEip712Json) {
    when (node) {
      is AndroidEip712Json.ObjectValue -> if (node.entries.isNotEmpty()) {
        hiddenBranches += name
        node.entries.forEach { (key, child) -> collectBranches("$name.$key", child) }
      }
      is AndroidEip712Json.ArrayValue -> if (node.values.isNotEmpty()) {
        hiddenBranches += name
        node.values.forEachIndexed { index, child -> collectBranches("$name[$index]", child) }
      }
      else -> Unit
    }
  }

  private fun signed(signature: String) {
    terminal.deliver(
      ::clear,
      { operation = null },
      { AndroidEip712V4SigningFlowRegistry.remove(sessionId) },
      { fragment?.closeFromController() },
      { fragment = null },
      onSettled,
      { promise.resolve(mapOf("outcome" to "signed", "identity" to request.identity, "signature" to signature)) },
    )
  }
  private fun settle(outcome: String) {
    val activeOperation = operation
    terminal.deliver(
      ::clear,
      { activeOperation?.let(coordinator::cancel) },
      { operation = null },
      { if (outcome == "interrupted") coordinator.lock() },
      { AndroidEip712V4SigningFlowRegistry.remove(sessionId) },
      { fragment?.closeFromController() },
      { fragment = null },
      onSettled,
      { promise.resolve(mapOf("outcome" to outcome, "identity" to request.identity)) },
    )
  }
  private fun reject(failure: Failure) {
    val activeOperation = operation
    terminal.deliver(
      ::clear,
      { activeOperation?.let(coordinator::cancel) },
      { operation = null },
      coordinator::lock,
      { AndroidEip712V4SigningFlowRegistry.remove(sessionId) },
      { fragment?.closeFromController() },
      { fragment = null },
      onSettled,
      { promise.reject(failure.code, failure.message, null) },
    )
  }
  private fun clear() {
    expiry?.let { runCatching { mainHandler.removeCallbacks(it) } }; expiry = null
    if (Build.VERSION.SDK_INT >= 34) runCatching { stopCapture?.invoke() }; stopCapture = null
    runCatching { biometric?.cancelAuthentication() }; biometric = null
    runCatching { raw?.text = "" }; raw = null
    runCatching { rawDisclosure?.removeAllViews() }; rawDisclosure = null
    rawDisclosureButton = null
    approve = null; guidance = null; acknowledgments.clear()
    runCatching { AndroidEip712V4Analyzer.clear(initialAnalysis) }
    runCatching { request.typedDataBytes.fill(0) }
    runCatching { request.addressBytes.fill(0) }
  }
  private fun scheduleExpiry() { val task = Runnable { if (!terminal.isDelivered()) settle("expired") }; expiry = task; mainHandler.postDelayed(task, (request.expiresAt * 1000 - System.currentTimeMillis()).coerceAtLeast(0)) }
  private fun expired() = request.expiresAt <= System.currentTimeMillis() / 1000
  private fun permitVerdictStable(): Boolean = initialAnalysis.permit?.let {
    AndroidEip2612PermitPolicy.evaluate(it, permitClock.nowSeconds()) == initialPermitVerdict
  } ?: true
  private fun securityActive(): Boolean =
    !terminal.isDelivered() && !captureDetected.get() && !expired() &&
      activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
      ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0

  private fun finalValidation(): Boolean {
    if (!securityActive() || !permitVerdictStable()) return false
    return when (val rerun = AndroidEip712V4Analyzer.analyze(request)) {
      is AndroidEip712V4AnalysisResult.Failed -> false
      is AndroidEip712V4AnalysisResult.Ready -> try {
        AndroidEip712V4Analyzer.same(initialAnalysis, rerun.analysis) &&
          securityActive() && permitVerdictStable()
      } finally {
        AndroidEip712V4Analyzer.clear(rerun.analysis)
      }
    }
  }
  private fun ready() = rawShown && hiddenBranches.isEmpty() && acknowledgments.all { it.isChecked }
  private fun updateApproval(announce: Boolean = false) {
    val active = ready(); approve?.isEnabled = active
    guidance?.apply { visibility = if (active) View.GONE else View.VISIBLE; if (announce) announceForAccessibility(text) }
  }
  private fun LinearLayout.section(context: Context, heading: String, content: String, mono: Boolean = false) { addView(label(context, heading, 18)); addView(value(context, content, mono)) }
  private fun LinearLayout.acknowledgement(context: Context, text: String) { addView(android.widget.CheckBox(context).apply {
    this.text = text; minHeight = dp(48); setTextColor(Color.WHITE); textSize = 16f
    background = sharpBackground(Color.rgb(35,35,40)); CompoundButtonCompat.setButtonTintList(this, android.content.res.ColorStateList.valueOf(Color.rgb(170,195,255)))
    setOnFocusChangeListener { view, focused -> view.isSelected = focused }; setOnCheckedChangeListener { _, _ -> updateApproval() }
    layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) }; acknowledgments += this
  }) }
  private fun root(context: Context, content: LinearLayout.() -> Unit): ScrollView {
    val layout = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER_VERTICAL; setPadding(dp(24), dp(24), dp(24), dp(24)); setBackgroundColor(Color.rgb(20,20,22)); content() }
    return ScrollView(context).apply { isFillViewport = true; addView(layout, FrameLayout.LayoutParams(-1, -2)); val title = layout.getChildAt(0); title.isFocusable = true; post { title.sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED); title.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) } }
  }
  private fun label(context: Context, content: String, size: Int): TextView = TextView(context).apply { text = content; setTextColor(Color.WHITE); textSize = size.toFloat(); ViewCompat.setAccessibilityHeading(this, true); layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) } }
  private fun value(context: Context, content: String, mono: Boolean = false): TextView = label(context, content, 16).apply { ViewCompat.setAccessibilityHeading(this, false); if (mono) typeface = Typeface.MONOSPACE; setTextIsSelectable(false); isLongClickable = false }
  private fun button(context: Context, text: String, secondary: Boolean = false, action: () -> Unit): Button = Button(context).apply {
    this.text = text; minHeight = dp(48); setTextColor(Color.WHITE)
    background = sharpBackground(if (secondary) Color.rgb(65,65,70) else Color.rgb(54,85,184))
    setOnClickListener { action() }; setOnFocusChangeListener { view, focused -> view.isSelected = focused }
    layoutParams = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(12) }
  }
  private fun sharpBackground(color: Int) = GradientDrawable().apply { setColor(color); cornerRadius = dp(3).toFloat() }
  private fun formatExpiry(seconds: Long): String = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(seconds * 1000))
  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
  private fun mapFailure(failure: AndroidVaultCoordinatorFailure) = when (failure) { is AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY; is AndroidVaultCoordinatorFailure.Crypto -> if (failure.reason == VaultCryptoFailure.DEVICE_NOT_SECURE) Failure.DEVICE_LOCK else Failure.FAILED; else -> Failure.FAILED }
  private enum class Failure(val code: String, val message: String) { BUSY("E_SIGNING_FLOW_BUSY", "A secure wallet operation is already in progress."), DEVICE_LOCK("E_SIGNING_FLOW_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."), AUTH("E_SIGNING_FLOW_AUTHENTICATION", "Authentication did not complete."), FAILED("E_SIGNING_FLOW_FAILED", "The signing request could not be completed.") }
}

internal object AndroidEip712V4SigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidEip712V4SigningFlowController>()
  fun register(controller: AndroidEip712V4SigningFlowController) { check(flows.putIfAbsent(controller.sessionId, controller) == null) { "eip712 signing flow session collision" } }
  fun find(id: String): AndroidEip712V4SigningFlowController? = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@RequiresApi(34)
private object AndroidEip712CaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit { val callback = android.app.Activity.ScreenCaptureCallback(captured); activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback); return { activity.unregisterScreenCaptureCallback(callback) } }
}
