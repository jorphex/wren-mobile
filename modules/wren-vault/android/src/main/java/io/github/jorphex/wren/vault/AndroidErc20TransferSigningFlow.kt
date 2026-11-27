package io.github.jorphex.wren.vault

import android.app.Dialog
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.View
import android.view.WindowManager
import android.widget.Button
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
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

internal class AndroidErc20TransferSigningFlowFragment : DialogFragment() {
  private var controller: AndroidErc20TransferSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidErc20TransferSigningFlowRegistry::find)
  }

  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(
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
    val active = controller ?: AndroidErc20TransferSigningFlowRegistry.find(sessionId) ?: return null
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
    private const val ARG_SESSION_ID = "wren.erc20-transfer.session-id"

    fun show(activity: FragmentActivity, sessionId: String): AndroidErc20TransferSigningFlowFragment {
      val fragment = AndroidErc20TransferSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.erc20-transfer.$sessionId")
      return fragment
    }
  }
}

/** Secure, exact-profile token review. It never accepts arbitrary calldata or native value. */
internal class AndroidErc20TransferSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidErc20TransferReviewRequest,
  private val facts: AndroidErc20TransferReviewFacts,
  private val review: AndroidErc20TransferReviewController,
  pendingBackup: Boolean,
  private val admissionIsCurrent: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private val preflightReviewFingerprint =
    "0x${request.admission.preflightReviewFingerprint.joinToString("") { "%02x".format(it.toInt() and 0xff) }}"
  private val warnings = buildList {
    if (facts.amount == BigInteger.ZERO) add("Zero-value token transfer: only the network fee is spent.")
    if (request.feeEdit != null) {
      add("Custom fees can delay confirmation.")
    }
    if (request.additionalFee != null) {
      add(AndroidContractCallAdditionalFee.OP_STACK_ESTIMATE_NOTICE)
    }
    if (pendingBackup) add("Wallet backup not verified.")
    for (warning in facts.warnings) {
      if (warning != AndroidErc20TransferWarning.UNVERIFIED_RECIPIENT) add(warningCopy(warning))
    }
  }
  private val mainHandler = Handler(Looper.getMainLooper())
  private var fragment: AndroidErc20TransferSigningFlowFragment? = null
  private var operation: AndroidVaultOpenAuthorization? = null
  private var timedOperation: AndroidVaultTimedOpenAuthorization? = null
  private var biometric: BiometricPrompt? = null
  private var stopCapture: (() -> Unit)? = null
  private var approve: Button? = null
  private var accessibilityRoot: View? = null
  private var expiryAction: Runnable? = null
  private var expiryWarning: Runnable? = null

  fun present() {
    if (expired()) return settle("expired")
    if (!admissionIsCurrent()) return settle("interrupted")
    if (activity.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) {
      return reject("E_ERC20_TRANSFER_DEVICE_LOCK", "Set a device lock before signing.")
    }
    try {
      AndroidErc20TransferSigningFlowRegistry.register(this)
      if (Build.VERSION.SDK_INT >= 34) {
        stopCapture = AndroidErc20TransferCaptureApi34.register(activity) { settle("interrupted") }
      }
      fragment = AndroidErc20TransferSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
    } catch (_: RuntimeException) {
      settle("interrupted")
    }
  }

  fun createView(context: Context, owner: AndroidErc20TransferSigningFlowFragment): View {
    fragment = owner
    val routineContext = warnings.filter(::isRoutineContext)
      .filterNot { it == "Wallet backup not verified." }
    val risks = warnings.filterNot(::isRoutineContext)
      .filterNot { it == "Wallet backup not verified." }
    val supportingText = listOfNotNull(
      "Simulation passed",
      routineContext.firstOrNull(),
    ).joinToString("  ·  ")
    val reviewedSymbol = if (facts.provenance == AndroidErc20TokenProvenance.REVIEWED_CATALOG) {
      AndroidReviewedTokenPresentationCatalog.symbol(
        request.chain.id,
        address(facts.tokenContract),
        facts.tokenDecimals,
      )
    } else null
    val tokenUnit = reviewedSymbol ?: "token units"
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2) {
      addView(text(context, "Review token transfer", 28, true))
      addView(
        AndroidWrenSigningUi.transferHero(
          context,
          "${units(facts.amount, facts.tokenDecimals)} $tokenUnit",
          request.chain.name,
          supportingText,
        ),
      )
      addFact(context, "To", address(facts.recipient), mono = true)
      val opStack = request.additionalFee
      fun nativeAmount(amount: java.math.BigInteger) = "${units(amount, 18)} ${request.chain.currencySymbol}"
      if (opStack == null) {
        addFact(context, if (request.feeEdit == null) "Network fee (max)" else "Network fee (max) · Custom",
          nativeAmount(facts.maximumNativeFee), mono = true)
      } else {
        addFact(context, "Execution fee cap", nativeAmount(facts.gasLimit.multiply(facts.maxFeePerGas)), mono = true)
        addFact(context, "Estimated L1 data fee", nativeAmount(opStack.l1Fee), mono = true)
        opStack.operatorFee?.let { addFact(context, "Estimated operator fee", nativeAmount(it), mono = true) }
      }
      addFact(context, "Token balance after", "${units(facts.tokenBalanceAfter, facts.tokenDecimals)} $tokenUnit", mono = true)
      addFact(context, "From", request.signer.address, mono = true)
      addFact(context, "Token contract", address(facts.tokenContract), mono = true)
      val technical = AndroidWrenSigningUi.vertical(context).apply {
        background = AndroidWrenSigningUi.panelBackground(context, insetPanel = true)
        setPadding(dp(10), dp(10), dp(10), 0)
      }
      val technicalDetails = AndroidWrenSigningUi.vertical(context).apply {
        visibility = View.GONE
        if (facts.provenance == AndroidErc20TokenProvenance.CUSTOM) {
          addFact(context, "Token source", "Added by you · metadata is not verified")
        }
        addFact(context, if (opStack == null) "Native balance after" else "Native balance at quoted fees",
          nativeAmount(facts.nativeBalanceAfter), mono = true)
        request.feeEdit?.let { proof ->
          val originalExecutionFee = proof.original.gasLimit.multiply(proof.original.maxFeePerGas)
          val editedExecutionFee = facts.gasLimit.multiply(facts.maxFeePerGas)
          addFact(
            context,
            "Execution fee cap edited",
            "${units(originalExecutionFee, 18)} → ${units(editedExecutionFee, 18)} ${request.chain.currencySymbol}",
            mono = true,
          )
        }
        addFact(context, "Nonce", facts.nonce.toString(), mono = true)
        addFact(context, "Gas limit", facts.gasLimit.toString(), mono = true)
        addFact(context, "Maximum fee per gas", facts.maxFeePerGas.toString(), mono = true)
        addFact(context, "Priority fee per gas", facts.maxPriorityFeePerGas.toString(), mono = true)
      }
      lateinit var technicalButton: Button
      technicalButton = AndroidWrenSigningUi.disclosure(context, "Show transaction details") {
        technicalButton.visibility = View.GONE
        technicalDetails.visibility = View.VISIBLE
        technicalDetails.announceForAccessibility("Technical details shown")
      }
      technical.addView(technicalButton)
      technical.addView(technicalDetails)
      addView(technical)
      if (risks.isNotEmpty()) {
        addView(AndroidWrenSigningUi.riskNotice(context, risks))
      }
      addView(action(context, "Cancel", secondary = true, action = ::rejectByUser))
      approve = action(context, "Sign and send", action = ::approve).also(::addView)
      updateApproval()
    }.also { accessibilityRoot = it }
  }

  fun rejectByUser() = settle("rejected")

  fun cancelForApplication(operationId: String): Boolean {
    if (operationId != request.operationId || settled.get()) return false
    settle("interrupted")
    return true
  }

  fun dismissedUnexpectedly() {
    if (!settled.get()) settle("interrupted")
  }

  override fun interruptForLifecycle() = settle("interrupted")

  private fun approve() {
    if (expired()) return settle("expired")
    facts.warnings.forEach(review::acknowledge)
    if (review.beginAuthorization(System.currentTimeMillis()) != null || !securityActive() || !admissionIsCurrent()) {
      return settle("interrupted")
    }
    AndroidWrenSigningUi.setActionEnabled(approve, false)
    when (val opened = coordinator.beginOpen(request.signer.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject("E_ERC20_TRANSFER_AUTHENTICATION", "Wren could not authenticate this transfer.")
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
          val promptAccepted = AndroidKeystoreAuthentication.acceptsPrompt(result)
          val secure = securityActive()
          val admissionCurrent = admissionIsCurrent()
          val ticketCurrent = timedOperation === ticket
          qualificationDiagnostic(
            "timed prompt succeeded: type=${result.authenticationType}, crypto=${result.cryptoObject != null}, " +
              "accepted=$promptAccepted, secure=$secure, admission=$admissionCurrent, ticket=$ticketCurrent",
          )
          if (!promptAccepted || !secure || !admissionCurrent || !ticketCurrent
          ) {
            coordinator.cancel(ticket)
            timedOperation = null
            return settle("interrupted")
          }
          timedOperation = null
          when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
            is AndroidVaultOpenStart.Ready -> {
              qualificationDiagnostic("timed open authorized")
              finishAuthorized(authorized.operation)
            }
            is AndroidVaultOpenStart.Failed -> {
              qualificationDiagnostic("timed open failed: ${authorized.reason.javaClass.simpleName}")
              rejectAuthentication()
            }
            is AndroidVaultOpenStart.Authorize,
            is AndroidVaultOpenStart.AuthenticateTimed -> {
              qualificationDiagnostic("timed open returned another authorization step")
              settle("interrupted")
            }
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
    if (!securityActive() || !admissionIsCurrent() ||
      review.afterAuthorization(System.currentTimeMillis(), true) != null
    ) {
      coordinator.cancel(open)
      operation = null
      return settle("interrupted")
    }
    when (
      val signed = coordinator.finishErc20TransferSign(
        open, request, facts, review,
        { securityActive() && admissionIsCurrent() },
      )
    ) {
      is AndroidVaultErc20TransferResult.Signed -> settleSigned(signed.evidence)
      AndroidVaultErc20TransferResult.Expired -> settle("expired")
      is AndroidVaultErc20TransferResult.Failed -> {
        val detail = when (val reason = signed.reason) {
          is AndroidVaultCoordinatorFailure.Core -> "Core(${reason.reason.status})"
          is AndroidVaultCoordinatorFailure.Crypto -> "Crypto(${reason.reason})"
          is AndroidVaultCoordinatorFailure.Storage -> "Storage(${reason.reason})"
          else -> reason.javaClass.simpleName
        }
        qualificationDiagnostic("authorized signing failed: $detail")
        reject("E_ERC20_TRANSFER_AUTHENTICATION", "Wren could not sign this token transfer.")
      }
    }
    operation = null
  }

  private fun handleAuthenticationError(errorCode: Int) {
    if (errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
      errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON || errorCode == BiometricPrompt.ERROR_CANCELED
    ) {
      review.authenticationCancelled(System.currentTimeMillis())
      AndroidWrenSigningUi.setActionEnabled(approve, true)
      announce(approve, "Authentication cancelled. Review unchanged.")
    } else rejectAuthentication()
  }

  private fun rejectAuthentication() = reject(
    "E_ERC20_TRANSFER_AUTHENTICATION",
    "Wren could not authenticate this transfer.",
  )

  private fun qualificationDiagnostic(message: String) {
    if (BuildConfig.WREN_QUALIFICATION_BUILD) Log.w("WrenErc20Auth", message)
  }

  private fun authenticationPrompt() = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authenticate to sign and send this token transfer")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()

  private fun securityActive(): Boolean =
    !settled.get() && !expired() &&
      activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
      ((fragment?.dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0

  private fun expired(): Boolean = System.currentTimeMillis() >= request.expiresAtMs

  private fun updateApproval() {
    AndroidWrenSigningUi.setActionEnabled(approve, true)
  }

  private fun settleSigned(evidence: AndroidErc20TransferSignedEvidence) {
    if (!settled.compareAndSet(false, true)) {
      wipeEvidence(evidence)
      return
    }
    cleanup()
    val raw = hex(evidence.rawTransaction)
    val hash = hex(evidence.transactionHash)
    wipeEvidence(evidence)
    promise.resolve(
      mapOf(
        "outcome" to "signed",
        "phase" to "signed-erc20-transfer-evidence",
        "profile" to "erc20-transfer-type2-v1",
        "broadcastable" to false,
        "operationId" to request.operationId,
        "identity" to request.operationId,
        "rawTransaction" to raw,
        "transactionHash" to hash,
        "preflightReviewFingerprint" to preflightReviewFingerprint,
        "recoveredSigner" to request.signer.address,
        "evidenceExpiresAtMs" to request.expiresAtMs,
      ),
    )
  }

  private fun settle(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    cleanup()
    review.interruptForLifecycle()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.operationId))
  }

  private fun reject(code: String, message: String) {
    if (!settled.compareAndSet(false, true)) return
    cleanup()
    review.authenticationFailed()
    promise.reject(code, message, null)
  }

  private fun cleanup() {
    biometric?.cancelAuthentication()
    biometric = null
    operation?.let(coordinator::cancel)
    operation = null
    timedOperation?.let(coordinator::cancel)
    timedOperation = null
    stopCapture?.invoke()
    stopCapture = null
    expiryAction?.let(mainHandler::removeCallbacks)
    expiryWarning?.let(mainHandler::removeCallbacks)
    expiryAction = null
    expiryWarning = null
    accessibilityRoot = null
    AndroidErc20TransferSigningFlowRegistry.remove(sessionId)
    val current = fragment
    fragment = null
    current?.closeFromController()
    onSettled()
  }

  private fun LinearLayout.addFact(
    context: Context,
    label: String,
    value: String,
    mono: Boolean = false,
    strong: Boolean = false,
  ) {
    addView(AndroidWrenSigningUi.fact(context, label, value, mono, strong))
  }

  private fun text(context: Context, value: String, size: Int, strong: Boolean, mono: Boolean = false) =
    if (strong) AndroidWrenSigningUi.label(context, value, size, heading = true)
    else AndroidWrenSigningUi.value(context, value, mono)

  private fun action(context: Context, label: String, secondary: Boolean = false, action: () -> Unit) =
    AndroidWrenSigningUi.button(context, label, secondary, action = action)

  private fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density).toInt()

  private fun address(bytes: ByteArray): String = "0x${bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }}"
  private fun hex(bytes: ByteArray): String = "0x${bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }}"

  private fun units(value: BigInteger, decimals: Int): String {
    if (decimals == 0) return value.toString()
    val digits = value.toString().padStart(decimals + 1, '0')
    val whole = digits.dropLast(decimals)
    val fraction = digits.takeLast(decimals).trimEnd('0')
    return if (fraction.isEmpty()) whole else "$whole.$fraction"
  }


  private fun warningCopy(value: AndroidErc20TransferWarning): String = when (value) {
    AndroidErc20TransferWarning.TESTNET -> "This transfer uses a test network."
    AndroidErc20TransferWarning.STALE_EVIDENCE -> "The network evidence is near expiry."
    AndroidErc20TransferWarning.UNVERIFIED_RECIPIENT -> "The recipient is not a verified identity."
    AndroidErc20TransferWarning.CUSTOM_TOKEN -> "You added this token. Its metadata is not verified."
  }

  private fun isRoutineContext(value: String): Boolean =
    value.startsWith("Zero-value token transfer:") ||
      value.startsWith("Custom fees can delay confirmation.") ||
      value == "This transfer uses a test network."

  private fun wipeEvidence(value: AndroidErc20TransferSignedEvidence) {
    value.rawTransaction.fill(0)
    value.transactionHash.fill(0)
    value.recoveredSigner.fill(0)
  }

  private fun scheduleExpiry() {
    val remaining = request.expiresAtMs - System.currentTimeMillis()
    if (remaining <= 0) return settle("expired")
    expiryAction = Runnable { settle("expired") }.also { mainHandler.postDelayed(it, remaining) }
    if (remaining > 30_000) {
      expiryWarning = Runnable {
        announce(accessibilityRoot, "This token transfer review closes in 30 seconds.")
      }.also { mainHandler.postDelayed(it, remaining - 30_000) }
    }
  }

  @Suppress("DEPRECATION")
  private fun announce(view: View?, message: String) {
    view?.announceForAccessibility(message)
  }
}

private object AndroidErc20TransferSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidErc20TransferSigningFlowController>()
  fun register(value: AndroidErc20TransferSigningFlowController) { check(flows.putIfAbsent(value.sessionId, value) == null) }
  fun find(id: String): AndroidErc20TransferSigningFlowController? = flows[id]
  fun remove(id: String) { flows.remove(id) }
}

@RequiresApi(34)
private object AndroidErc20TransferCaptureApi34 {
  fun register(activity: FragmentActivity, onCapture: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback { onCapture() }
    activity.registerScreenCaptureCallback(activity.mainExecutor, callback)
    return { runCatching { activity.unregisterScreenCaptureCallback(callback) } }
  }
}
