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
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import expo.modules.kotlin.Promise
import java.math.BigInteger
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

internal sealed interface AndroidSweepPreparedProfile {
  data class Native(
    val request: AndroidNativeTransferRequest,
    val analysis: AndroidNativeTransferAnalysis,
    val review: AndroidNativeTransferReview,
  ) : AndroidSweepPreparedProfile

  data class Erc20(
    val request: AndroidErc20TransferReviewRequest,
    val facts: AndroidErc20TransferReviewFacts,
    val review: AndroidErc20TransferReviewController,
  ) : AndroidSweepPreparedProfile
}

internal class AndroidSweepCallSigningFlowFragment : DialogFragment() {
  private var controller: AndroidSweepCallSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidSweepCallSigningFlowRegistry::find)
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
    val active = controller ?: AndroidSweepCallSigningFlowRegistry.find(sessionId) ?: return null
    controller = active
    return active.createView(requireContext(), this)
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
    private const val ARG_SESSION_ID = "wren.sweep-call.session-id"

    fun show(activity: FragmentActivity, sessionId: String): AndroidSweepCallSigningFlowFragment {
      val fragment = AndroidSweepCallSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.sweep-call.$sessionId")
      return fragment
    }
  }
}

/** One profile-specific call, one full-screen review, and one device authentication. */
internal class AndroidSweepCallSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidSweepCallRequest,
  private val prepared: AndroidSweepPreparedProfile,
  private val continuationAdmission: AndroidSweepContinuationRegistry.Admission,
  private val pendingBackup: Boolean,
  private val admissionIsCurrent: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private val captureDetected = AtomicBoolean(false)
  private val handler = Handler(Looper.getMainLooper())
  private val acknowledgements = mutableListOf<CheckBox>()
  private var fragment: AndroidSweepCallSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var expiry: Runnable? = null
  private var approve: Button? = null

  fun present() {
    if (expired()) return settle("expired")
    if (!admissionIsCurrent()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) {
      return reject("E_SWEEP_CALL_DEVICE_LOCK", "Set a device lock before signing this Sweep call.")
    }
    try {
      AndroidSweepCallSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) {
        stopCapture = AndroidSweepCallCaptureApi34.register(activity) {
          captureDetected.set(true)
          settle("interrupted")
        }
      }
      fragment = AndroidSweepCallSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) {
      settle("interrupted")
    }
  }

  fun createView(context: Context, owner: AndroidSweepCallSigningFlowFragment): View {
    fragment = owner
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2) {
      addView(AndroidWrenSigningUi.label(
        context,
        "Review transfer ${request.callIndex + 1} of ${request.callCount}",
        27,
        heading = true,
      ))
      fact(context, "Execution", "Sequential and non-atomic")
      fact(
        context,
        "Earlier in this native session",
        if (continuationAdmission.priorSignedCalls.isEmpty()) "No prior calls" else
          "${continuationAdmission.priorSignedCalls.size} transfer${if (continuationAdmission.priorSignedCalls.size == 1) " was" else "s were"} signed in this native session",
      )
      continuationAdmission.priorSignedCalls.forEach { completed ->
        fact(
          context,
          "Transfer ${completed.index + 1} signed in this native session",
          "${completed.transactionHash}\n${completed.operationId}",
          mono = true,
        )
      }
      if (continuationAdmission.priorSignedCalls.isNotEmpty()) {
        warning(context, AndroidSweepCallReviewCopy.PRIOR_NATIVE_SESSION)
        acknowledgement(context, AndroidSweepCallReviewCopy.PRIOR_NATIVE_SESSION)
      }
      fact(context, "From", request.signer.address, mono = true)
      fact(context, "Network", "${request.chain.name} · ${request.chain.id}")

      when (val profile = prepared) {
        is AndroidSweepPreparedProfile.Native -> {
          fact(context, "Current action", "Send native ${request.chain.currencySymbol}", strong = true)
          fact(
            context,
            "Amount",
            formatUnits(request.callValue, request.chain.currencyDecimals, request.chain.currencySymbol),
            mono = true,
            strong = true,
          )
          fact(context, "Recipient", request.callTo, mono = true)
          profile.review.warnings.forEach {
            warning(context, it)
            acknowledgement(context, it)
          }
        }
        is AndroidSweepPreparedProfile.Erc20 -> {
          fact(context, "Current action", "Transfer the selected token balance", strong = true)
          fact(
            context,
            "Token amount",
            formatUnits(profile.facts.amount, profile.facts.tokenDecimals, "token units"),
            mono = true,
            strong = true,
          )
          fact(context, "Recipient", address(profile.facts.recipient), mono = true)
          fact(context, "Token contract", request.callTo, mono = true)
          profile.request.warnings.forEach { entry ->
            val copy = erc20WarningCopy(entry)
            warning(context, copy)
            acknowledgement(context, copy)
          }
        }
      }

      fact(context, "Calldata", request.callData, mono = true)
      fact(context, "Nonce", request.nonce.toString(), mono = true)
      fact(context, "Gas estimate", request.gasEstimate.toString(), mono = true)
      fact(context, "Gas limit", request.gasLimit.toString(), mono = true)
      fact(context, "Maximum fee per gas", request.maxFeePerGas.toString(), mono = true)
      fact(context, "Priority fee per gas", request.maxPriorityFeePerGas.toString(), mono = true)
      fact(
        context,
        "Maximum execution fee",
        formatUnits(request.executionMaximumFee, 18, request.chain.currencySymbol),
        mono = true,
      )
      fact(
        context,
        "Additional data fee",
        formatUnits(request.l1Fee, 18, request.chain.currencySymbol),
        mono = true,
      )
      fact(context, "Configured-RPC check", simulationCopy(), mono = request.simulation.source == "eth-simulate-v1")
      fact(context, "Evidence fingerprint", request.evidenceFingerprint, mono = true)
      fact(context, "Unsigned transaction", request.unsignedTransactionHex, mono = true)

      addView(AndroidWrenSigningUi.label(context, "Partial completion", 18, heading = true))
      warning(context, AndroidSweepCallReviewCopy.PARTIAL_COMPLETION)
      acknowledgement(context, AndroidSweepCallReviewCopy.PARTIAL_COMPLETION)
      warning(context, AndroidSweepCallReviewCopy.NO_AUTOMATIC_SUFFIX)
      acknowledgement(context, AndroidSweepCallReviewCopy.NO_AUTOMATIC_SUFFIX)
      if (pendingBackup) {
        val backup = "This account backup has not been verified."
        warning(context, backup)
        acknowledgement(context, backup)
      }
      fact(
        context,
        "Transfers remaining after this one",
        "${request.remainingCallCount} · they will not auto-run",
        strong = true,
      )
      fact(context, "Review expires", formatExpiry(request.expiresAtMs))
      addView(AndroidWrenSigningUi.divider(context))
      addView(AndroidWrenSigningUi.button(context, "Reject", secondary = true, action = ::rejectByUser))
      approve = AndroidWrenSigningUi.button(context, "Sign this transfer", action = ::approve)
        .also(::addView)
      updateApproval()
    }
  }

  fun rejectByUser() = settle("rejected")

  fun dismissedUnexpectedly() {
    if (!settled.get()) settle("interrupted")
  }

  override fun interruptForLifecycle() = settle("interrupted")

  fun cancelForApplication(operationId: String): Boolean {
    if (!AndroidSweepCallCancellationPolicy.matches(request.operationId, operationId)) return false
    settle("interrupted")
    return true
  }

  private fun approve() {
    if (!acknowledgements.all(CheckBox::isChecked)) return updateApproval(announce = true)
    if (expired()) return settle("expired")
    if (!securityActive() || !admissionIsCurrent()) return settle("interrupted")
    if (prepared is AndroidSweepPreparedProfile.Erc20) {
      prepared.request.warnings.forEach(prepared.review::acknowledge)
      if (prepared.review.beginAuthorization(System.currentTimeMillis()) != null) {
        return settle("interrupted")
      }
    }
    approve?.isEnabled = false
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(
        "E_SWEEP_CALL_AUTHENTICATION",
        "Wren could not authenticate this Sweep call.",
      )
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
    biometric = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (!AndroidKeystoreAuthentication.acceptsPrompt(result) || !securityActive() ||
            !admissionIsCurrent() || timedOperation !== ticket
          ) {
            coordinator.cancel(ticket)
            timedOperation = null
            return settle("interrupted")
          }
          timedOperation = null
          when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
            is AndroidVaultOpenStart.Ready -> finishAuthorized(authorized.operation)
            is AndroidVaultOpenStart.Failed -> rejectAuthentication()
            is AndroidVaultOpenStart.Authorize,
            is AndroidVaultOpenStart.AuthenticateTimed -> settle("interrupted")
          }
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometric = null
          if (settled.get()) return
          coordinator.cancel(ticket)
          timedOperation = null
          handleAuthenticationError(errorCode)
        }
      },
    )
    try {
      biometric?.authenticate(authenticationPrompt())
    } catch (_: RuntimeException) {
      coordinator.cancel(ticket)
      timedOperation = null
      rejectAuthentication()
    }
  }

  private fun authenticate(open: AndroidVaultOpenAuthorization) {
    biometric = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometric = null
          if (settled.get()) return
          if (result.cryptoObject?.cipher !== open.cipher || !securityActive() || !admissionIsCurrent()) {
            coordinator.cancel(open)
            operation = null
            return settle("interrupted")
          }
          finishAuthorized(open)
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometric = null
          if (settled.get()) return
          coordinator.cancel(open)
          operation = null
          handleAuthenticationError(errorCode)
        }

        override fun onAuthenticationFailed() = Unit
      },
    )
    val prompt = authenticationPrompt()
    try {
      biometric?.authenticate(prompt, BiometricPrompt.CryptoObject(open.cipher))
    } catch (_: RuntimeException) {
      coordinator.cancel(open)
      operation = null
      rejectAuthentication()
    }
  }

  private fun finishAuthorized(open: AndroidVaultOpenAuthorization) {
    operation = open
    if (!securityActive() || !admissionIsCurrent()) {
      coordinator.cancel(open)
      operation = null
      return settle("interrupted")
    }
    if (prepared is AndroidSweepPreparedProfile.Erc20 &&
      prepared.review.afterAuthorization(System.currentTimeMillis(), true) != null
    ) {
      coordinator.cancel(open)
      operation = null
      return settle("interrupted")
    }
    when (val profile = prepared) {
      is AndroidSweepPreparedProfile.Native -> finishNative(open, profile)
      is AndroidSweepPreparedProfile.Erc20 -> finishErc20(open, profile)
    }
    operation = null
  }

  private fun handleAuthenticationError(errorCode: Int) {
    if (errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
      errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
      errorCode == BiometricPrompt.ERROR_CANCELED
    ) {
      if (prepared is AndroidSweepPreparedProfile.Erc20) {
        prepared.review.authenticationCancelled(System.currentTimeMillis())
      }
      approve?.isEnabled = acknowledgements.all(CheckBox::isChecked)
      approve?.announceForAccessibility("Authentication cancelled. Sweep review unchanged.")
    } else rejectAuthentication()
  }

  private fun rejectAuthentication() = reject(
    "E_SWEEP_CALL_AUTHENTICATION",
    "Wren could not authenticate this Sweep call.",
  )

  private fun authenticationPrompt() = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authenticate to sign this one Sweep call")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()

  private fun finishNative(
    open: AndroidVaultOpenAuthorization,
    profile: AndroidSweepPreparedProfile.Native,
  ) {
    when (
      val signed = coordinator.finishSweepNativeTransferSign(
        open,
        profile.request,
        profile.analysis,
        ::finalAuthorityIsCurrent,
      )
    ) {
      AndroidSweepNativeSignResult.Expired -> settle("expired")
      is AndroidSweepNativeSignResult.Failed -> reject(
        "E_SWEEP_CALL_SIGNING",
        "Wren could not sign this Sweep call.",
      )
      is AndroidSweepNativeSignResult.Signed -> settleSigned(
        signed.rawTransaction,
        signed.transactionHash,
      )
    }
  }

  private fun finishErc20(
    open: AndroidVaultOpenAuthorization,
    profile: AndroidSweepPreparedProfile.Erc20,
  ) {
    when (
      val signed = coordinator.finishErc20TransferSign(
        open,
        profile.request,
        profile.facts,
        profile.review,
        ::finalAuthorityIsCurrent,
      )
    ) {
      AndroidVaultErc20TransferResult.Expired -> settle("expired")
      is AndroidVaultErc20TransferResult.Failed -> reject(
        "E_SWEEP_CALL_SIGNING",
        "Wren could not sign this Sweep call.",
      )
      is AndroidVaultErc20TransferResult.Signed -> settleSigned(
        signed.evidence.rawTransaction,
        signed.evidence.transactionHash,
        signed.evidence.recoveredSigner,
      )
    }
  }

  private fun settleSigned(
    rawTransaction: ByteArray,
    transactionHash: ByteArray,
    recoveredSigner: ByteArray? = null,
  ) {
    if (!finalAuthorityIsCurrent()) {
      rawTransaction.fill(0)
      transactionHash.fill(0)
      recoveredSigner?.fill(0)
      return settle("interrupted")
    }
    if (!settled.compareAndSet(false, true)) {
      rawTransaction.fill(0)
      transactionHash.fill(0)
      recoveredSigner?.fill(0)
      return
    }
    if (rawTransaction.isEmpty() || transactionHash.size != 32 ||
      (recoveredSigner != null && !recoveredSigner.contentEquals(request.signer.addressBytes))
    ) {
      rawTransaction.fill(0)
      transactionHash.fill(0)
      recoveredSigner?.fill(0)
      cleanup()
      return promise.resolve(mapOf("outcome" to "interrupted", "identity" to request.operationId))
    }
    val raw = hex(rawTransaction)
    val hash = hex(transactionHash)
    val continuationSessionId = when (
      val advanced = AndroidSweepContinuationRegistry.advance(request, hash)
    ) {
      AndroidSweepContinuationRegistry.AdvanceResult.Rejected -> {
      rawTransaction.fill(0)
      transactionHash.fill(0)
      recoveredSigner?.fill(0)
      AndroidSweepContinuationRegistry.drop(request)
      cleanup()
      return promise.resolve(mapOf("outcome" to "interrupted", "identity" to request.operationId))
      }
      is AndroidSweepContinuationRegistry.AdvanceResult.Accepted ->
        advanced.continuationSessionId
    }
    rawTransaction.fill(0)
    transactionHash.fill(0)
    recoveredSigner?.fill(0)
    val result = mapOf(
      "outcome" to "signed",
      "identity" to request.operationId,
      "operationId" to request.operationId,
      "rawTransaction" to raw,
      "transactionHash" to hash,
      "evidenceFingerprint" to request.evidenceFingerprint,
      "evidenceExpiresAtMs" to request.expiresAtMs,
      "profile" to request.profile,
      "unsignedTransaction" to request.unsignedTransactionHex,
      "callIndex" to request.callIndex,
      "callCount" to request.callCount,
      "continuationSessionId" to continuationSessionId,
      "configFingerprint" to request.configFingerprint,
      "broadcastable" to false,
    )
    cleanup()
    promise.resolve(result)
  }

  private fun settle(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    if (outcome == "interrupted") runCatching(coordinator::lock)
    AndroidSweepContinuationRegistry.drop(request)
    cleanup()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.operationId))
  }

  private fun reject(code: String, message: String) {
    if (!settled.compareAndSet(false, true)) return
    operation?.let { runCatching { coordinator.cancel(it) } }
    operation = null
    timedOperation?.let { runCatching { coordinator.cancel(it) } }
    timedOperation = null
    runCatching(coordinator::lock)
    AndroidSweepContinuationRegistry.drop(request)
    cleanup()
    promise.reject(code, message, null)
  }

  private fun cleanup() {
    biometric?.cancelAuthentication()
    biometric = null
    expiry?.let(handler::removeCallbacks)
    expiry = null
    stopCapture?.invoke()
    stopCapture = null
    approve = null
    acknowledgements.clear()
    when (val profile = prepared) {
      is AndroidSweepPreparedProfile.Native -> AndroidNativeTransferAnalyzer.clear(profile.analysis)
      is AndroidSweepPreparedProfile.Erc20 -> profile.review.interruptForLifecycle()
    }
    request.clear()
    AndroidSweepCallSigningFlowRegistry.remove(sessionId)
    val active = fragment
    fragment = null
    active?.closeFromController()
    onSettled()
  }

  private fun scheduleExpiry() {
    expiry = Runnable { if (!settled.get()) settle("expired") }.also {
      handler.postDelayed(it, (request.expiresAtMs - System.currentTimeMillis()).coerceAtLeast(0))
    }
  }

  private fun finalAuthorityIsCurrent(): Boolean = securityActive() && admissionIsCurrent()

  private fun securityActive(): Boolean =
    !settled.get() && !captureDetected.get() && !expired() &&
      activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
      ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0

  private fun expired(): Boolean = System.currentTimeMillis() >= request.expiresAtMs

  private fun updateApproval(announce: Boolean = false) {
    val ready = acknowledgements.all(CheckBox::isChecked)
    approve?.isEnabled = ready
    approve?.alpha = if (ready) 1f else 0.45f
    if (announce && !ready) approve?.announceForAccessibility("Acknowledge each Sweep risk before signing.")
  }

  private fun LinearLayout.fact(
    context: Context,
    heading: String,
    content: String,
    mono: Boolean = false,
    strong: Boolean = false,
  ) {
    addView(AndroidWrenSigningUi.fact(context, heading, content, mono, strong))
  }

  private fun LinearLayout.warning(context: Context, content: String) {
    addView(AndroidWrenSigningUi.value(context, content))
  }

  private fun LinearLayout.acknowledgement(context: Context, content: String) {
    addView(AndroidWrenSigningUi.acknowledgment(
      context,
      "I understand.",
      "Acknowledge Sweep risk: $content",
      { updateApproval() },
    ).also(acknowledgements::add))
  }

  private fun simulationCopy(): String = when (request.simulation.source) {
    "eth-simulate-v1" ->
      "eth_simulateV1 succeeded · block ${request.simulation.blockNumber} · " +
        "gas used ${request.simulation.gasUsed} · ${request.simulation.blockHash}"
    else ->
      "eth_call fallback succeeded at anchor ${request.anchorNumber} · gas usage unavailable · " +
        request.anchorHash
  }

  private fun formatUnits(value: BigInteger, decimals: Int, symbol: String): String {
    val digits = value.toString().padStart(decimals + 1, '0')
    if (decimals == 0) return "$digits $symbol"
    val whole = digits.dropLast(decimals)
    val fraction = digits.takeLast(decimals).trimEnd('0')
    return if (fraction.isEmpty()) "$whole $symbol" else "$whole.$fraction $symbol"
  }

  private fun erc20WarningCopy(value: AndroidErc20TransferWarning): String = when (value) {
    AndroidErc20TransferWarning.TESTNET -> "This call is on a test network."
    AndroidErc20TransferWarning.STALE_EVIDENCE -> "The token evidence is close to expiry."
    AndroidErc20TransferWarning.UNVERIFIED_RECIPIENT -> "The recipient is not independently verified."
    AndroidErc20TransferWarning.CUSTOM_TOKEN ->
      "Token metadata is treated as custom and is not independently verified."
  }

  private fun formatExpiry(value: Long): String = SimpleDateFormat(
    "yyyy-MM-dd HH:mm:ss 'UTC'",
    Locale.US,
  ).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(value))

  private fun address(bytes: ByteArray): String = hex(bytes)

  private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) {
    append("0x")
    val alphabet = "0123456789abcdef"
    bytes.forEach { byte ->
      val value = byte.toInt() and 0xff
      append(alphabet[value ushr 4])
      append(alphabet[value and 0x0f])
    }
  }
}

internal object AndroidSweepCallSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidSweepCallSigningFlowController>()

  fun register(controller: AndroidSweepCallSigningFlowController) {
    check(flows.putIfAbsent(controller.sessionId, controller) == null) {
      "Sweep call signing session collision"
    }
  }

  fun find(sessionId: String): AndroidSweepCallSigningFlowController? = flows[sessionId]
  fun remove(sessionId: String) { flows.remove(sessionId) }
}

@RequiresApi(34)
private object AndroidSweepCallCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
