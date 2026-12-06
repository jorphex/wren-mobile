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
  private val addressSafety: AndroidAddressSafetyHints,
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
    acknowledgments.clear()
    val destination = request.destinationAddress
    val authorization = destination?.let { AndroidTokenAuthorization.parse(initialAnalysis.calldata) }
    val nftRevocation = review.nftApprovalRevocation
    val movement = review.wrappedEther
    val preview = request.simulatedBalanceChanges
    val nativeDelta = preview?.nativeDelta
    val nativeChange = when {
      nativeDelta != null -> {
        val amount = AndroidNativeTransferReviewPolicy.formatUnits(
          nativeDelta.abs(), request.chain.currencyDecimals, request.chain.currencySymbol,
        )
        when (nativeDelta.signum()) {
          -1 -> AndroidTransactionReviewFact("You send", "−$amount")
          1 -> AndroidTransactionReviewFact("You receive", "+$amount")
          else -> AndroidTransactionReviewFact("Net native change", amount)
        }
      }
      initialAnalysis.value.signum() > 0 -> AndroidTransactionReviewFact("Transaction value", "−${review.nativeValue}")
      else -> null
    }
    val changes = buildList {
      if (movement != null) {
        add(AndroidTransactionReviewFact("You send", "−${movement.sent}"))
        add(AndroidTransactionReviewFact("You receive", "+${movement.received}"))
      } else {
        if (nativeDelta?.signum() != 1) nativeChange?.let(::add)
        for (change in preview?.tokens.orEmpty()) {
          val units = change.delta.abs().toString()
          val amount = AndroidReviewedTokenPresentationCatalog.amount(request.chain.id, change.token, units)
          val outgoing = change.delta.signum() < 0
          val sign = if (outgoing) "−" else "+"
          add(AndroidTransactionReviewFact(
            if (outgoing) "You send" else "You receive",
            "$sign${amount ?: "$units base units"}",
            note = change.token,
          ))
        }
        if (nativeDelta?.signum() == 1) nativeChange?.let(::add)
      }
    }
    val title = when {
      destination == null -> "Review contract deployment"
      nftRevocation != null -> "Revoke NFT approval"
      else -> movement?.title ?: authorization?.title(request.chain.id, destination) ?: "Review contract call"
    }
    val destinationFacts = buildList {
      if (destination == null) {
        add(AndroidTransactionReviewFact("Initialization code", "${initialAnalysis.calldata.size} bytes"))
        add(AndroidTransactionReviewFact("Code hash", hex(initialAnalysis.calldataHash), monospace = true))
      } else {
        if (initialAnalysis.value.signum() == 0) {
          AndroidErc20TransferRequestParser.transferRecipient(request.calldataHex)?.let { recipient ->
            add(AndroidTransactionReviewFact("Transfer recipient", recipient, monospace = true, note = "Encoded in the call"))
          }
        }
        add(AndroidTransactionReviewFact("Contract", destination, monospace = true))
        if (nftRevocation != null) {
          add(AndroidTransactionReviewFact("Approved address", nftRevocation.approvedAddress,
            monospace = true, note = "Reported by your configured RPC"))
          add(AndroidTransactionReviewFact("Token ID", nftRevocation.tokenId.toString(), monospace = true))
        } else if (authorization != null) {
          add(AndroidTransactionReviewFact(if (authorization.operator) "Operator" else "Spender",
            authorization.spender, monospace = true))
          val amount = authorization.amountLabel(request.chain.id, destination)
          add(AndroidTransactionReviewFact(amount.first, amount.second, monospace = true))
        }
      }
    }
    val anchoredCall = request.executionEvidence is AndroidContractExecutionEvidence.AnchoredCall
    val view = AndroidTransactionReviewUi.create(
      context,
      AndroidTransactionReview(
        title = title,
        network = request.chain.name,
        signerAddress = request.signer.address,
        changes = changes,
        anchoredCall = anchoredCall,
        changeNote = when {
          anchoredCall -> "Your RPC checked execution without reporting asset changes."
          movement != null -> null
          preview == null -> "No balance estimate available."
          preview.omittedTokenChanges > 0 -> {
            val count = preview.omittedTokenChanges
            val changesLabel = if (count == 1) "token change" else "token changes"
            val nativeNote = if (nativeDelta == null) " Native changes may be missing." else ""
            "This preview omits $count simulated $changesLabel.$nativeNote"
          }
          nativeDelta == null -> "From simulated token events. Native changes may be missing."
          else -> "From simulated transfers. The estimate can miss changes."
        },
        destination = destinationFacts,
        addressSafety = addressSafety,
        fee = AndroidTransactionReviewFee(
          amount = review.maximumFee,
          quoted = request.additionalFee is AndroidContractCallAdditionalFee.OpStack,
          custom = review.feeEdit != null,
          totalDebit = review.maximumTotal.takeIf { initialAnalysis.value.signum() > 0 },
          note = review.gasAdjustment,
        ),
        warnings = review.warnings,
        signLabel = when {
          destination == null -> "Sign deployment"
          nftRevocation != null -> "Sign revocation"
          else -> "Sign contract call"
        },
      ),
      disclose = { revealDetails(context, it) },
      acknowledge = { body ->
        val acknowledgmentText = if (destination == null) {
          "I reviewed the deployment, initialization code, value, and fees."
        } else "I reviewed the contract, value, data, and fees."
        body.addView(acknowledgment(context, acknowledgmentText))
        authorization?.acknowledgement?.let {
          val text = if (nftRevocation != null) "I reviewed the NFT token ID and the approval being revoked." else it
          body.addView(acknowledgment(context, text))
        }
        body.addView(AndroidWrenSigningUi.divider(context))
      },
      onCancel = ::rejectByUser,
      onApprove = ::approve,
    )
    detailsContainer = view.details
    reviewRoot = view.root
    approve = view.approve
    updateApproval()
    return view.root
  }

  fun rejectByUser() {
    if (delayedClose != null) {
      delayedClose?.let(mainHandler::removeCallbacks)
      delayedClose = null
      finishOutcome("expired")
      return
    }
    settle("rejected")
  }

  fun cancelForApplication(operationId: String): Boolean {
    if (operationId != request.operationId || settled.get()) return false
    settle("interrupted", lockCoordinator = false)
    return true
  }
  fun dismissedUnexpectedly() {
    if (delayedClose != null) {
      delayedClose?.let(mainHandler::removeCallbacks)
      delayedClose = null
      finishOutcome("expired")
      return
    }
    if (!settled.get()) settle("interrupted")
  }
  override fun interruptForLifecycle() {
    if (delayedClose != null) {
      delayedClose?.let(mainHandler::removeCallbacks)
      delayedClose = null
      runCatching(coordinator::lock)
      finishOutcome("expired")
      return
    }
    settle("interrupted")
  }

  private fun approve() {
    if (!ready()) return updateApproval(announce = true)
    if (expired()) return settle("expired")
    if (!securityActive() || !isSignerAdmitted()) return settle("interrupted")
    approve?.let { AndroidWrenSigningUi.setActionEnabled(it, false) }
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

  private fun revealDetails(context: Context, container: LinearLayout) {
    container.addView(AndroidWrenSigningUi.label(context, "Transaction facts", 18, heading = true))
    review.feeEdit?.let { fee ->
      section(context, "Execution fee cap edited", "${fee.originalMaximumNetworkFee} → ${fee.newMaximumNetworkFee}", mono = true, receiver = container)
    }
    section(context, "Transaction nonce", initialAnalysis.nonce.toString(), true, receiver = container)
    section(context, "Transaction value", review.nativeValue, true, receiver = container)
    section(context, "Transaction gas limit", initialAnalysis.gasLimit.toString(), true, receiver = container)
    section(context, "Transaction maximum fee per gas", "${initialAnalysis.maxFeePerGas} wei", true, receiver = container)
    section(context, "Transaction priority fee per gas", "${initialAnalysis.maxPriorityFeePerGas} wei", true, receiver = container)
    (request.additionalFee as? AndroidContractCallAdditionalFee.OpStack)?.let { fees ->
      fun nativeAmount(amount: java.math.BigInteger) =
        AndroidNativeTransferReviewPolicy.formatUnits(amount, 18, request.chain.currencySymbol)
      section(context, "Execution fee cap", nativeAmount(initialAnalysis.gasLimit.multiply(initialAnalysis.maxFeePerGas)), true, receiver = container)
      section(context, "Estimated L1 data fee", nativeAmount(fees.l1Fee), true, receiver = container)
      fees.operatorFee?.let { section(context, "Estimated operator fee", nativeAmount(it), true, receiver = container) }
    }
    section(context, "Chain ID", request.chain.id, true, receiver = container)
    section(context, if (request.destinationAddress == null) "Full initialization code" else "Full calldata", request.calldataHex, true, receiver = container)
    section(context, "Review expires", formatExpiry(request.evidenceExpiresAtMs), receiver = container)
    section(context, "Transaction calldata hash", hex(initialAnalysis.calldataHash), true, receiver = container)
    section(context, "Unsigned transaction digest", hex(initialAnalysis.digest), true, receiver = container)
    section(context, "Review commitment", hex(initialAnalysis.reviewCommitment), true, receiver = container)
    container.addView(AndroidWrenSigningUi.label(context, "Advisory evidence", 18, heading = true))
    section(context, "Advisory anchored balance", request.anchoredBalance.toString(), true, receiver = container)
    section(context, "Advisory pending balance", request.pendingBalance.toString(), true, receiver = container)
    section(context, "Advisory gas estimate", request.gasEstimated.toString(), true, receiver = container)
    request.requestedGasLimit?.let { requested ->
      section(context, "Gas suggested by the app", requested.toString(), true, receiver = container)
    }
    section(context, "Advisory next base fee per gas", request.nextBaseFeePerGas.toString(), true, receiver = container)
    section(context, "Advisory anchor block", "${request.anchorNumber} · ${request.anchorHash}", true, receiver = container)
    when (val evidence = request.executionEvidence) {
      is AndroidContractExecutionEvidence.AnchoredCall ->
        section(context, "RPC call return data hash", evidence.returnDataHash, true, receiver = container)
      is AndroidContractExecutionEvidence.Simulation -> {
        section(context, "Advisory simulation block", "${evidence.blockNumber} · ${evidence.blockHash}", true, receiver = container)
        section(context, "Advisory simulation parent hash", evidence.parentHash, true, receiver = container)
        section(context, "Advisory simulation gas used", evidence.gasUsed.toString(), true, receiver = container)
      }
    }
    section(context, "Advisory target code hash", hex(initialAnalysis.targetCodeHash), true, receiver = container)
    val targetCodeBytes = ((request.targetCodeHex.removePrefix("0x").length) / 2)
    section(context, "Advisory target code size", "$targetCodeBytes bytes", true, receiver = container)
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
    approve?.let { AndroidWrenSigningUi.setActionEnabled(it, false) }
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

  private fun section(context: Context, heading: String, content: String, mono: Boolean = false, receiver: LinearLayout) {
    receiver.addView(AndroidWrenSigningUi.fact(context, heading, content, mono))
  }

  private fun acknowledgment(context: Context, content: String) =
    AndroidWrenSigningUi.acknowledgment(
      context,
      content,
      changed = { updateApproval() },
    ).also(acknowledgments::add)
  private fun formatExpiry(ms: Long) = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ROOT).apply {
    timeZone = TimeZone.getTimeZone("UTC")
  }.format(Date(ms))
  private fun hex(bytes: ByteArray) = buildString(2 + bytes.size * 2) {
    append("0x"); val alphabet = "0123456789abcdef"
    bytes.forEach { val value = it.toInt() and 0xff; append(alphabet[value ushr 4]); append(alphabet[value and 15]) }
  }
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
