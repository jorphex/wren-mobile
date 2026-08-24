package io.github.jorphex.wren.vault

import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.WindowManager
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
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import expo.modules.kotlin.Promise
import java.math.BigInteger
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Claims one terminal delivery and isolates every cleanup/delivery action from its peers. */
internal class AndroidEip712V3TerminalOnce {
  private val delivered = AtomicBoolean(false)

  fun isDelivered(): Boolean = delivered.get()

  fun deliver(vararg actions: () -> Unit): Boolean {
    if (!delivered.compareAndSet(false, true)) return false
    actions.forEach { runCatching(it) }
    return true
  }
}

/** Schedules the first instant strictly after an EIP-2612 deadline, without overflowing. */
internal object AndroidEip712V3PermitDeadlineSchedule {
  fun delayMillis(deadline: BigInteger, nowSeconds: BigInteger): Long? {
    val delaySeconds = deadline.subtract(nowSeconds).add(BigInteger.ONE)
    if (delaySeconds.signum() <= 0) return 0L
    if (delaySeconds > MAX_DELAY_SECONDS) return null
    return delaySeconds.toLong() * 1_000L
  }

  private val MAX_DELAY_SECONDS = BigInteger.valueOf(Long.MAX_VALUE / 1_000L)
}

internal class AndroidEip712V3SigningFlowFragment : DialogFragment() {
  private var controller: AndroidEip712V3SigningFlowController? = null
  override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); controller = arguments?.getString(ARG)?.let(AndroidEip712V3SigningFlowRegistry::find) }
  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(requireContext(), AndroidWrenSigningUi.DIALOG_THEME).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); AndroidWrenSigningUi.styleDialog(it)
  }
  override fun onCreateView(inflater: android.view.LayoutInflater, container: android.view.ViewGroup?, state: Bundle?): View? {
    val id = requireArguments().getString(ARG) ?: return null
    val active = controller ?: AndroidEip712V3SigningFlowRegistry.find(id) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply { addView(active.createView(requireContext(), this@AndroidEip712V3SigningFlowFragment)) }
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
    private const val ARG = "wren.eip712-v3.session-id"
    fun show(activity: FragmentActivity, id: String): AndroidEip712V3SigningFlowFragment = AndroidEip712V3SigningFlowFragment().apply {
      arguments = Bundle().apply { putString(ARG, id) }; isCancelable = true
    }.also { check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }; it.showNow(activity.supportFragmentManager, "wren.eip712-v3.$id") }
  }
}

/** Full-screen, native-only EIP-712 V3 review. Values are emitted solely from the Rust review tree. */
internal class AndroidEip712V3SigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidEip712V3Request,
  private val initialAnalysis: AndroidEip712V3Analysis,
  private val isSignerAdmitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val terminal = AndroidEip712V3TerminalOnce()
  private val captureDetected = AtomicBoolean(false)
  private val mainHandler = Handler(Looper.getMainLooper())
  private var fragment: AndroidEip712V3SigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var expiryWarning: Runnable? = null
  private var permitExpiry: Runnable? = null
  private var finalClose: Runnable? = null
  private var stableAccessibilityRoot: View? = null
  private var rawShown = false
  private var approve: Button? = null
  private var guidance: TextView? = null
  private var raw: TextView? = null
  private var rawDisclosure: LinearLayout? = null
  private var rawDisclosureButton: Button? = null
  private val acknowledgments = mutableListOf<android.widget.CheckBox>()
  private val hiddenBranches = linkedSetOf<String>()
  private val permitClock = AndroidEip712V3PermitClock(
    System.currentTimeMillis(),
    SystemClock.elapsedRealtime(),
    SystemClock::elapsedRealtime,
  )
  private val initialPermitVerdict = initialAnalysis.permit?.let {
    AndroidEip712V3PermitPolicy.evaluate(it, permitClock.nowSeconds())
  }

  init {
    collectBranches("types", initialAnalysis.review.get("types")!!)
    collectBranches("message", initialAnalysis.review.get("message")!!)
  }

  fun present() {
    if (expired()) return settle("expired")
    if (permitExpired()) return settle("expired")
    if (!permitVerdictStable()) return settle("interrupted")
    if (!isSignerAdmitted()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) return reject(Failure.DEVICE_LOCK)
    try {
      AndroidEip712V3SigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) stopCapture = AndroidEip712V3CaptureApi34.register(activity) {
        captureDetected.set(true)
        settle("interrupted")
      }
      fragment = AndroidEip712V3SigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
      schedulePermitExpiry()
    } catch (_: RuntimeException) { settle("interrupted") }
  }

  fun createView(context: Context, owner: AndroidEip712V3SigningFlowFragment): View {
    fragment = owner
    return root(context) {
      addView(label(context, "Review legacy typed data (V3)", 26))
      addView(value(context, "V3 is opaque legacy typed data. Missing fields may be omitted from the V3 signing digest. Signing creates only a signature; Wren does not broadcast or execute it."))
      section(context, "Unverified requester", request.requesterLabel)
      request.requesterUrl?.let { section(context, "Requester URL", it) }
      section(context, "Account", request.address, true)
      request.derivationPath?.let { section(context, "Derivation path", it, true) }
      section(context, "Active network", request.chainId)
      addView(label(context, "Domain", 20))
      tree(context, "domain", initialAnalysis.review.get("domain")!!, 0, forceExpanded = true)
      addView(label(context, "Structural warnings", 20))
      riskWarnings(context)
      initialAnalysis.permit?.let { permit -> permitReview(context, permit) }
      addView(label(context, "Message", 20)); addView(value(context, "Primary type: ${(initialAnalysis.review.get("primaryType") as AndroidEip712V3Json.StringValue).value}"))
      addView(label(context, "Type schema", 18)); tree(context, "types", initialAnalysis.review.get("types")!!, 0)
      tree(context, "message", initialAnalysis.review.get("message")!!, 0)
      addView(label(context, "Fields omitted by V3", 20))
      tree(context, "omittedFields", initialAnalysis.review.get("omittedFields")!!, 0, forceExpanded = true)
      section(context, "Exact source commitment", request.sourceCommitment, true)
      section(context, "V3 signing digest", hex(initialAnalysis.digest), true)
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
      acknowledgement(context, "I understand legacy V3 omits missing struct fields from the signed digest, and I reviewed the omitted-fields list.")
      if (initialAnalysis.permit != null) {
        acknowledgement(context, AndroidEip712V3PermitPolicy.detailAcknowledgement())
        initialPermitVerdict?.risks?.forEach { risk ->
          acknowledgement(context, AndroidEip712V3PermitPolicy.riskAcknowledgement(risk))
        }
      }
      riskAcknowledgements(context)
      addView(value(context, "Expires ${formatExpiry(request.expiresAt)}"))
      guidance = value(context, "Expand to review all data").also { addView(it) }
      addView(AndroidWrenSigningUi.divider(context))
      addView(button(context, "Reject", secondary = true) { rejectByUser() })
      approve = button(context, AndroidEip712V3PermitPolicy.approvalLabel(initialAnalysis.permit)) { approve() }.also { addView(it) }
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")
  fun dismissedUnexpectedly() { if (!terminal.isDelivered()) settle("interrupted") }
  override fun interruptForLifecycle() = settle("interrupted")
  fun cancelForApplication(identity: String): Boolean {
    if (!AndroidEip712V3CancellationPolicy.matches(request.identity, identity)) return false
    settle("interrupted")
    return true
  }

  private fun showRaw(context: Context) {
    if (rawShown) return
    rawShown = true
    rawDisclosureButton?.visibility = View.GONE
    raw = value(context, request.typedDataHex, true)
    // This dedicated container is directly beneath the Raw data disclosure action.
    raw?.let { rawDisclosure?.addView(it) }
    raw?.announceForAccessibility("Raw exact typed data is now shown as hex.")
    raw?.let(::focusForAccessibility)
    updateApproval()
  }

  private fun approve() {
    if (!ready()) return updateApproval(announce = true)
    if (expired()) return settle("expired")
    if (permitExpired()) return settle("expired")
    if (!permitVerdictStable()) return settle("interrupted")
    if (!securityActive() || !isSignerAdmitted()) return settle("interrupted")
    approve?.isEnabled = false
    when (val started = coordinator.beginOpen(request.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(mapFailure(started.reason))
      is AndroidVaultOpenStart.Authorize -> { operation = started.operation; authenticate(started.operation) }
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedOperation = started.operation
        authenticateTimed(started.operation)
      }
      is AndroidVaultOpenStart.Ready -> {
        coordinator.cancel(started.operation)
        reject(Failure.AUTH)
      }
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    val cipher = open.cipher
    val info = BiometricPrompt.PromptInfo.Builder().setTitle("Wren").setDescription(authenticationReason())
      .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
    biometric = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        if (terminal.isDelivered() || operation !== open) return
        biometric = null
        if (!AndroidKeystoreAuthentication.acceptsCrypto(cipher, result)) return reject(Failure.AUTH)
        finishAuthenticated(open)
      }
      override fun onAuthenticationError(code: Int, message: CharSequence) {
        if (terminal.isDelivered() || operation !== open) return
        biometric = null
        when (code) {
          BiometricPrompt.ERROR_USER_CANCELED,
          BiometricPrompt.ERROR_NEGATIVE_BUTTON,
          BiometricPrompt.ERROR_CANCELED -> authenticationCancelled(open)
          else -> reject(Failure.AUTH)
        }
      }
    }).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  private fun authenticateTimed(ticket: AndroidVaultTimedOpenAuthorization) {
    val info = BiometricPrompt.PromptInfo.Builder().setTitle("Wren").setDescription(authenticationReason())
      .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL).build()
    biometric = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        if (terminal.isDelivered() || timedOperation !== ticket) return
        biometric = null
        if (!AndroidKeystoreAuthentication.acceptsPrompt(result)) {
          runCatching { coordinator.cancel(ticket) }; timedOperation = null
          return reject(Failure.AUTH)
        }
        if (expired() || permitExpired()) {
          runCatching { coordinator.cancel(ticket) }; timedOperation = null
          return settle("expired")
        }
        if (!securityActive() || !isSignerAdmitted() || !permitVerdictStable()) {
          runCatching { coordinator.cancel(ticket) }; timedOperation = null
          return settle("interrupted")
        }
        when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
          is AndroidVaultOpenStart.Ready -> {
            timedOperation = null
            operation = authorized.operation
            finishAuthenticated(authorized.operation)
          }
          is AndroidVaultOpenStart.Failed -> {
            runCatching { coordinator.cancel(ticket) }; timedOperation = null; reject(mapFailure(authorized.reason))
          }
          is AndroidVaultOpenStart.Authorize -> {
            runCatching { coordinator.cancel(authorized.operation) }; timedOperation = null; reject(Failure.AUTH)
          }
          is AndroidVaultOpenStart.AuthenticateTimed -> {
            runCatching { coordinator.cancel(authorized.operation) }; timedOperation = null; reject(Failure.AUTH)
          }
        }
      }
      override fun onAuthenticationError(code: Int, message: CharSequence) {
        if (terminal.isDelivered() || timedOperation !== ticket) return
        biometric = null
        when (code) {
          BiometricPrompt.ERROR_USER_CANCELED,
          BiometricPrompt.ERROR_NEGATIVE_BUTTON,
          BiometricPrompt.ERROR_CANCELED -> authenticationCancelled(ticket)
          else -> { runCatching { coordinator.cancel(ticket) }; timedOperation = null; reject(Failure.AUTH) }
        }
      }
    }).also { it.authenticate(info) }
  }

  private fun authenticationReason(): String = if (initialAnalysis.permit == null) {
    "Authenticate to approve this request"
  } else {
    "Authenticate to sign this token permit"
  }

  private fun finishAuthenticated(open: AndroidVaultOpenAuthorization) {
    if (expired()) { runCatching { coordinator.cancel(open) }; operation = null; return settle("expired") }
    if (permitExpired()) { runCatching { coordinator.cancel(open) }; operation = null; return settle("expired") }
    if (!securityActive() || !isSignerAdmitted()) {
      runCatching { coordinator.cancel(open) }
      operation = null
      return settle("interrupted")
    }
    if (!permitVerdictStable()) { runCatching { coordinator.cancel(open) }; operation = null; return settle("interrupted") }
    // This second pass is intentionally after fresh auth and immediately before signing.
    when (val rerun = AndroidEip712V3Analyzer.analyze(request)) {
      is AndroidEip712V3AnalysisResult.Failed -> { runCatching { coordinator.cancel(open) }; operation = null; reject(Failure.FAILED) }
      is AndroidEip712V3AnalysisResult.Ready -> {
        try {
          if (
            !AndroidEip712V3Analyzer.same(initialAnalysis, rerun.analysis) ||
            expired() ||
            !permitVerdictStable() ||
            !isSignerAdmitted()
          ) {
            runCatching { coordinator.cancel(open) }; operation = null
            return when {
              expired() || permitExpired() -> settle("expired")
              !permitVerdictStable() -> settle("interrupted")
              else -> reject(Failure.FAILED)
            }
          }
          when (
            val signed = coordinator.finishEip712V3Sign(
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
            is AndroidVaultPersonalSignResult.Failed -> {
              if (!isSignerAdmitted()) settle("interrupted")
              else if (permitExpired()) settle("expired")
              else reject(mapFailure(signed.reason))
            }
            is AndroidVaultPersonalSignResult.Signed -> {
              if (!isSignerAdmitted()) settle("interrupted")
              else if (expired()) settle("expired")
              else if (permitExpired()) settle("expired")
              else signed(signed.signature)
            }
          }
          operation = null
        } finally { AndroidEip712V3Analyzer.clear(rerun.analysis) }
      }
    }
  }

  /** A person declining or dismissing auth leaves the reviewed request available to retry. */
  private fun authenticationCancelled(open: AndroidVaultOpenAuthorization) {
    runCatching { coordinator.cancel(open) }
    if (operation === open) operation = null
    updateApproval()
    stableAccessibilityRoot?.announceForAccessibility(
      "Authentication was canceled. Your review is unchanged.",
    )
  }

  private fun authenticationCancelled(ticket: AndroidVaultTimedOpenAuthorization) {
    runCatching { coordinator.cancel(ticket) }
    if (timedOperation === ticket) timedOperation = null
    updateApproval()
    stableAccessibilityRoot?.announceForAccessibility(
      "Authentication was canceled. Your review is unchanged.",
    )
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

  private fun LinearLayout.permitReview(context: Context, permit: AndroidEip712V3PermitAuthority) {
    addView(label(context, "Token permit", 20))
    AndroidEip712V3PermitPolicy.reviewRows(permit).forEach { (heading, content) ->
      section(context, heading, content, heading != "Effect")
    }
    addView(label(context, "Permit warnings", 18))
    val warnings = initialPermitVerdict?.risks.orEmpty()
    if (warnings.isEmpty()) addView(value(context, "None"))
    warnings.forEach { addView(value(context, AndroidEip712V3PermitPolicy.warning(it))) }
  }

  private fun LinearLayout.tree(
    context: Context,
    name: String,
    node: AndroidEip712V3Json,
    depth: Int,
    forceExpanded: Boolean = false,
  ) {
    val indent = "  ".repeat(depth.coerceAtMost(16))
    when (node) {
      is AndroidEip712V3Json.ObjectValue -> {
        addView(value(context, "$indent$name: object"))
        if (node.entries.isNotEmpty()) {
          val id = name
          if (forceExpanded) node.entries.forEach { (key, child) -> tree(context, "$name.$key", child, depth + 1, true) }
          else disclosure(context, id, "$indent Expand $name (${node.entries.size} fields)") {
            node.entries.forEach { (key, child) -> tree(context, "$name.$key", child, depth + 1) }
          }
        }
      }
      is AndroidEip712V3Json.ArrayValue -> {
        addView(value(context, "$indent$name: array (${node.values.size})"))
        if (node.values.isNotEmpty()) {
          val id = name
          if (forceExpanded) node.values.forEachIndexed { i, child -> tree(context, "$name[$i]", child, depth + 1, true) }
          else disclosure(context, id, "$indent Expand $name (${node.values.size} items)") {
            node.values.forEachIndexed { i, child -> tree(context, "$name[$i]", child, depth + 1) }
          }
        }
      }
      is AndroidEip712V3Json.StringValue -> addView(value(context, "$indent$name: ${node.value}", true))
      is AndroidEip712V3Json.NumberValue -> addView(value(context, "$indent$name: ${node.value}", true))
      is AndroidEip712V3Json.BooleanValue -> addView(value(context, "$indent$name: ${node.value}"))
      AndroidEip712V3Json.NullValue -> addView(value(context, "$indent$name: null"))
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
      branch.announceForAccessibility(
        "Expanded ${humanBranchLabel(id)}. Review the revealed data.",
      )
      branch.getChildAt(1)?.let(::focusForAccessibility)
    }
    branch.addView(control)
    addView(branch)
  }

  private fun collectBranches(name: String, node: AndroidEip712V3Json) {
    when (node) {
      is AndroidEip712V3Json.ObjectValue -> if (node.entries.isNotEmpty()) {
        hiddenBranches += name
        node.entries.forEach { (key, child) -> collectBranches("$name.$key", child) }
      }
      is AndroidEip712V3Json.ArrayValue -> if (node.values.isNotEmpty()) {
        hiddenBranches += name
        node.values.forEachIndexed { index, child -> collectBranches("$name[$index]", child) }
      }
      else -> Unit
    }
  }

  private fun humanBranchLabel(path: String): String = BRANCH_INDEX.replace(path, " item $1")
    .replace('.', ' ')

  private fun signed(signature: String) {
    val inputCommitment = request.sourceCommitment
    val digest = hex(initialAnalysis.digest)
    val signer = request.address
    terminal.deliver(
      ::clear,
      { operation = null },
      { AndroidEip712V3SigningFlowRegistry.remove(sessionId) },
      { announceThenClose("Typed data signed. This screen will close.") },
      onSettled,
      { promise.resolve(mapOf(
        "outcome" to "signed",
        "identity" to request.identity,
        "inputCommitment" to inputCommitment,
        "digest" to digest,
        "signature" to signature,
        "signer" to signer,
      )) },
    )
  }
  private fun settle(outcome: String) {
    val activeOperation = operation
    val activeTimedOperation = timedOperation
    terminal.deliver(
      ::clear,
      { activeOperation?.let(coordinator::cancel) },
      { activeTimedOperation?.let(coordinator::cancel) },
      { operation = null },
      { timedOperation = null },
      { if (outcome == "interrupted") coordinator.lock() },
      { AndroidEip712V3SigningFlowRegistry.remove(sessionId) },
      { announceThenClose(finalAnnouncement(outcome)) },
      onSettled,
      { promise.resolve(mapOf("outcome" to outcome, "identity" to request.identity)) },
    )
  }
  private fun reject(failure: Failure) {
    val activeOperation = operation
    val activeTimedOperation = timedOperation
    terminal.deliver(
      ::clear,
      { activeOperation?.let(coordinator::cancel) },
      { activeTimedOperation?.let(coordinator::cancel) },
      { operation = null },
      { timedOperation = null },
      coordinator::lock,
      { AndroidEip712V3SigningFlowRegistry.remove(sessionId) },
      { announceThenClose("The signing request could not be completed. This screen will close.") },
      onSettled,
      { promise.reject(failure.code, failure.message, null) },
    )
  }
  private fun clear() {
    expiry?.let { runCatching { mainHandler.removeCallbacks(it) } }; expiry = null
    expiryWarning?.let { runCatching { mainHandler.removeCallbacks(it) } }; expiryWarning = null
    permitExpiry?.let { runCatching { mainHandler.removeCallbacks(it) } }; permitExpiry = null
    if (Build.VERSION.SDK_INT >= 34) runCatching { stopCapture?.invoke() }; stopCapture = null
    runCatching { biometric?.cancelAuthentication() }; biometric = null
    runCatching { raw?.text = "" }; raw = null
    runCatching { rawDisclosure?.removeAllViews() }; rawDisclosure = null
    rawDisclosureButton = null
    approve = null; guidance = null; acknowledgments.clear()
    runCatching { AndroidEip712V3Analyzer.clear(initialAnalysis) }
    runCatching { request.typedDataBytes.fill(0) }
    runCatching { request.addressBytes.fill(0) }
    runCatching { request.sourceCommitmentBytes.fill(0) }
  }
  private fun scheduleExpiry() {
    val expiryMillis = request.expiresAt * 1_000L
    val remaining = expiryMillis - System.currentTimeMillis()
    if (remaining > EXPIRY_WARNING_MILLIS) {
      val warning = Runnable {
        expiryWarning = null
        if (!terminal.isDelivered() && !expired()) {
          stableAccessibilityRoot?.announceForAccessibility(
            "This signing request will expire in 30 seconds.",
          )
        }
      }
      expiryWarning = warning
      mainHandler.postDelayed(warning, remaining - EXPIRY_WARNING_MILLIS)
    }
    val task = Runnable { if (!terminal.isDelivered()) settle("expired") }
    expiry = task
    mainHandler.postDelayed(task, remaining.coerceAtLeast(0L))
  }
  /** Permit deadlines use the same monotonic-derived clock as the signing gates. */
  private fun schedulePermitExpiry() {
    val authority = initialAnalysis.permit ?: return
    val deadline = runCatching { BigInteger(authority.deadline) }.getOrNull() ?: return
    val delay = AndroidEip712V3PermitDeadlineSchedule.delayMillis(deadline, permitClock.nowSeconds())
      ?: return
    if (delay == 0L) return settle("expired")
    val task = Runnable {
      permitExpiry = null
      if (!terminal.isDelivered() && permitExpired()) settle("expired")
    }
    permitExpiry = task
    mainHandler.postDelayed(task, delay)
  }
  private fun expired() = request.expiresAt <= System.currentTimeMillis() / 1000
  private fun permitExpired() = initialAnalysis.permit?.let {
    AndroidEip712V3PermitPolicy.evaluate(it, permitClock.nowSeconds()).expired
  } ?: false
  private fun permitVerdictStable(): Boolean = initialAnalysis.permit?.let {
    AndroidEip712V3PermitPolicy.evaluate(it, permitClock.nowSeconds()) == initialPermitVerdict
  } ?: true
  private fun securityActive(): Boolean =
    !terminal.isDelivered() && !captureDetected.get() && !expired() &&
      activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
      ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0

  private fun finalValidation(): Boolean {
    if (!securityActive() || permitExpired() || !permitVerdictStable() || !isSignerAdmitted()) return false
    return when (val rerun = AndroidEip712V3Analyzer.analyze(request)) {
      is AndroidEip712V3AnalysisResult.Failed -> false
      is AndroidEip712V3AnalysisResult.Ready -> try {
        AndroidEip712V3Analyzer.same(initialAnalysis, rerun.analysis) &&
          securityActive() && !permitExpired() && permitVerdictStable() && isSignerAdmitted()
      } finally {
        AndroidEip712V3Analyzer.clear(rerun.analysis)
      }
    }
  }
  private fun ready() = rawShown && hiddenBranches.isEmpty() && acknowledgments.all { it.isChecked }
  private fun updateApproval(announce: Boolean = false) {
    val active = ready()
    approve?.apply {
      val becameEnabled = active && !isEnabled
      isEnabled = active
      if (becameEnabled) announceForAccessibility("${text} is now available.")
    }
    guidance?.apply {
      text = unmetApprovalGuidance()
      visibility = if (active) View.GONE else View.VISIBLE
      if (announce) announceForAccessibility(text)
    }
  }
  private fun unmetApprovalGuidance(): String = buildList {
    if (!rawShown) add("Show the raw exact typed data in hex.")
    if (hiddenBranches.isNotEmpty()) add("Expand every collapsed data section.")
    if (acknowledgments.any { !it.isChecked }) add("Confirm every acknowledgment.")
  }.joinToString(" ").ifEmpty { "Review requirements are complete." }
  private fun LinearLayout.section(context: Context, heading: String, content: String, mono: Boolean = false) {
    addView(AndroidWrenSigningUi.fact(context, heading, content, mono))
  }
  private fun LinearLayout.acknowledgement(context: Context, text: String) {
    addView(AndroidWrenSigningUi.acknowledgment(context, text) { updateApproval() }.also(acknowledgments::add))
  }
  private fun root(context: Context, content: LinearLayout.() -> Unit): View {
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2, content)
      .also { stableAccessibilityRoot = it }
  }
  private fun label(context: Context, content: String, size: Int): TextView =
    AndroidWrenSigningUi.label(context, content, size, heading = true)
  private fun value(context: Context, content: String, mono: Boolean = false): TextView =
    AndroidWrenSigningUi.value(context, content, mono)
  private fun button(context: Context, text: String, secondary: Boolean = false, action: () -> Unit): Button =
    AndroidWrenSigningUi.button(context, text, secondary, action = action)
  private fun formatExpiry(seconds: Long): String = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(seconds * 1000))
  private fun focusForAccessibility(view: View) {
    view.isFocusable = true
    view.post { view.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null) }
  }
  private fun announceThenClose(message: String) {
    val close = Runnable {
      runCatching { fragment?.closeFromController() }
      fragment = null
      stableAccessibilityRoot = null
      finalClose = null
    }
    val root = stableAccessibilityRoot
    if (root == null) close.run()
    else {
      root.announceForAccessibility(message)
      finalClose = close
      mainHandler.postDelayed(close, FINAL_ANNOUNCEMENT_CLOSE_DELAY_MILLIS)
    }
  }
  private fun finalAnnouncement(outcome: String) = when (outcome) {
    "expired" -> "This signing request expired. This screen will close."
    "rejected" -> "Signing request rejected. This screen will close."
    else -> "Signing request interrupted. This screen will close."
  }
  private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()
  private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) {
    append("0x")
    val alphabet = "0123456789abcdef"
    bytes.forEach { byte ->
      val value = byte.toInt() and 0xff
      append(alphabet[value ushr 4]); append(alphabet[value and 0x0f])
    }
  }
  private fun mapFailure(failure: AndroidVaultCoordinatorFailure) = when (failure) {
    is AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY
    is AndroidVaultCoordinatorFailure.Crypto -> when (failure.reason) {
      VaultCryptoFailure.DEVICE_NOT_SECURE -> Failure.DEVICE_LOCK
      VaultCryptoFailure.AUTHENTICATION_REQUIRED,
      VaultCryptoFailure.AUTHENTICATION_FAILED,
      VaultCryptoFailure.KEY_INVALIDATED -> Failure.AUTH
      else -> Failure.FAILED
    }
    else -> Failure.FAILED
  }
  private enum class Failure(val code: String, val message: String) { BUSY("E_SIGNING_FLOW_BUSY", "A secure wallet operation is already in progress."), DEVICE_LOCK("E_SIGNING_FLOW_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."), AUTH("E_SIGNING_FLOW_AUTHENTICATION", "Authentication did not complete."), FAILED("E_SIGNING_FLOW_FAILED", "The signing request could not be completed.") }
  private companion object {
    val BRANCH_INDEX = Regex("\\[([0-9]+)]")
    const val EXPIRY_WARNING_MILLIS = 30_000L
    const val FINAL_ANNOUNCEMENT_CLOSE_DELAY_MILLIS = 1_000L
  }
}

internal object AndroidEip712V3SigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidEip712V3SigningFlowController>()
  fun register(controller: AndroidEip712V3SigningFlowController) { check(flows.putIfAbsent(controller.sessionId, controller) == null) { "eip712 signing flow session collision" } }
  fun find(id: String): AndroidEip712V3SigningFlowController? = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@RequiresApi(34)
private object AndroidEip712V3CaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit { val callback = android.app.Activity.ScreenCaptureCallback(captured); activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback); return { activity.unregisterScreenCaptureCallback(callback) } }
}
