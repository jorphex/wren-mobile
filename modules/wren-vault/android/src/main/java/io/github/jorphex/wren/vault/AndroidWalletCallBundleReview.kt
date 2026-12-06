package io.github.jorphex.wren.vault

import android.app.Dialog
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.TextView
import java.math.BigInteger
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.Lifecycle
import expo.modules.kotlin.Promise
import java.util.concurrent.atomic.AtomicBoolean

/** Bounded high-level consent only; fresh transaction preflights are parsed later. */
internal data class AndroidWalletCallBundleReviewRequest(
  val identity: String, val intentFingerprint: String, val requesterLabel: String, val requesterUrl: String?,
  val signerId: String, val signerAddress: String, val chainId: String, val currencySymbol: String, val expiresAtMs: Long,
  val calls: List<AndroidApprovedWalletCall>,
)

internal object AndroidWalletCallBundleReviewParser {
  private val hash = Regex("0x[0-9a-f]{64}")
  fun parse(value: Map<String, Any?>, nowMs: Long): AndroidWalletCallBundleReviewRequest? {
    val calls = value["calls"] as? List<*> ?: return null
    if (value["kind"] != "walletCallBundle" || value["phase"] != "wallet-call-bundle-review-request" ||
      value["profile"] != "eip5792-sequential-v1" || value["confirmable"] != false || value["atomic"] != false ||
      calls.size !in 1..4) return null
    val identity = value["identity"] as? String ?: return null
    val fingerprint = value["intentFingerprint"] as? String ?: return null
    val label = value["requesterLabel"] as? String ?: return null
    val url = value["requesterUrl"] as? String
    val expires = (value["expiresAtMs"] as? Number)?.toLong() ?: return null
    val signer = value["signer"] as? Map<*, *> ?: return null
    val chain = value["chain"] as? Map<*, *> ?: return null
    val currency = chain["currency"] as? Map<*, *> ?: return null
    val signerId = signer["id"] as? String ?: return null
    val signerAddress = signer["address"] as? String ?: return null
    val chainId = chain["id"] as? String ?: return null
    val currencySymbol = currency["symbol"] as? String ?: return null
    val currencyDecimals = (currency["decimals"] as? Number)?.toInt() ?: return null
    if (identity.isEmpty() || identity.length > 256 || !hash.matches(fingerprint) || label.isEmpty() ||
      label.length > 120 || url?.length ?: 0 > 512 || expires <= nowMs ||
      currencyDecimals != 18 ||
      !((chainId == "eip155:1" && currencySymbol == "ETH") ||
        (chainId == "eip155:11155111" && currencySymbol == "sepETH"))) return null
    val parsedCalls = calls.map { raw ->
      val call = raw as? Map<*, *> ?: return null
      val to = call["to"] as? String ?: return null
      val valueText = call["value"] as? String ?: return null
      val data = call["data"] as? String ?: return null
      if (!Regex("0x[0-9a-fA-F]{40}").matches(to) || !AndroidSiweReviewPolicy.isCanonicalEip55Address(to) || to.substring(2).all { it == '0' } ||
        !Regex("0x(?:0|[1-9a-f][0-9a-f]*)").matches(valueText) ||
        !Regex("0x(?:[0-9a-f]{2})*").matches(data) || data.length > 1538) return null
      AndroidApprovedWalletCall(to, valueText, data)
    }
    return AndroidWalletCallBundleReviewRequest(identity, fingerprint, label, url, signerId, signerAddress, chainId, currencySymbol, expires, parsedCalls)
  }
}

/** Full-screen native consent disclosure. It never authenticates or signs. */
internal class AndroidWalletCallBundleReviewController(
  private val activity: FragmentActivity,
  private val request: AndroidWalletCallBundleReviewRequest,
  private val sessions: AndroidWalletCallSessionRegistry,
  private val promise: Promise,
  private val addressSafety: AndroidAddressSafetyHints,
  private val onSettled: () -> Unit,
) {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var dialog: Dialog? = null
  private val settled = AtomicBoolean(false)
  private var expiryTask: Runnable? = null
  private val acknowledgments = mutableListOf<CheckBox>()

  fun present() {
    if (System.currentTimeMillis() >= request.expiresAtMs) return settle("expired")
    fun text(
      value: String,
      size: Int = 16,
      heading: Boolean = false,
      technical: Boolean = false,
      strong: Boolean = false,
    ): TextView = if (heading) {
      AndroidWrenSigningUi.label(activity, value, size, heading = true)
    } else {
      AndroidWrenSigningUi.value(activity, value, monospace = technical, strong = strong)
    }
    var continueButton: Button? = null
    fun acknowledge(text: String): CheckBox = AndroidWrenSigningUi.acknowledgment(activity, text) {
      continueButton?.isEnabled = acknowledgments.all { it.isChecked }
    }.also(acknowledgments::add)
    val reviewRoot = AndroidWrenSigningUi.rootWithPinnedActions(activity, 2) {
      addView(text("Review sequential calls", 26, heading = true))
      addView(text("${request.calls.size} calls will be reviewed and sent one at a time.", strong = true))
      addView(AndroidWrenSigningUi.fact(activity, "Requested by", "${request.requesterLabel} · unverified"))
      request.requesterUrl?.let {
        addView(AndroidWrenSigningUi.fact(activity, "Requester URL", it))
      }
      addView(AndroidWrenSigningUi.fact(activity, "Account", request.signerAddress, monospace = true))
      addView(AndroidWrenSigningUi.fact(activity, "Network", request.chainId))
      val technical = AndroidWrenSigningUi.vertical(activity).apply {
        background = AndroidWrenSigningUi.panelBackground(activity, insetPanel = true)
        setPadding(dp(10), dp(10), dp(10), 0)
      }
      val technicalDetails = AndroidWrenSigningUi.vertical(activity).apply {
        visibility = View.GONE
      }
      request.calls.forEachIndexed { index, call ->
        addView(text("Call ${index + 1} of ${request.calls.size}", 18, heading = true))
        val wei = BigInteger(call.value.removePrefix("0x"), 16)
        addView(AndroidWrenSigningUi.fact(
          activity,
          "Amount",
          "${java.math.BigDecimal(wei).movePointLeft(18).stripTrailingZeros().toPlainString()} ${request.currencySymbol}",
          monospace = true,
          strong = true,
        ))
        addView(AndroidWrenSigningUi.fact(activity, "To", call.to, monospace = true, addressSafety = addressSafety))
        if (wei.signum() == 0) {
          AndroidErc20TransferRequestParser.transferRecipient(call.data)?.let { recipient ->
            addView(AndroidWrenSigningUi.fact(
              activity, "Transfer recipient", recipient, monospace = true, addressSafety = addressSafety,
            ))
          }
        }
        AndroidTokenAuthorization.parse(call.data)?.let { authorization ->
          addView(AndroidWrenSigningUi.fact(activity, "Action", authorization.title(request.chainId, call.to)))
          val amount = authorization.amountLabel(request.chainId, call.to)
          addView(AndroidWrenSigningUi.fact(activity, amount.first, amount.second, monospace = true, strong = true))
          addView(AndroidWrenSigningUi.fact(
            activity, if (authorization.operator) "Operator" else "Spender", authorization.spender,
            monospace = true, addressSafety = addressSafety,
          ))
          if (authorization.riskFlag != 0) {
            addView(acknowledge("Call ${index + 1}: ${authorization.acknowledgement}"))
          }
        }
        addView(AndroidWrenSigningUi.fact(
          activity,
          "Data",
          if (call.data == "0x") "None" else "${(call.data.length - 2) / 2} bytes · ${call.data.take(10)}",
          monospace = true,
        ))
        technicalDetails.addView(AndroidWrenSigningUi.fact(activity, "Call ${index + 1} raw value", call.value, monospace = true))
        technicalDetails.addView(AndroidWrenSigningUi.fact(activity, "Call ${index + 1} full calldata", call.data, monospace = true))
      }
      lateinit var technicalButton: Button
      technicalButton = AndroidWrenSigningUi.button(activity, "Show technical details", secondary = true) {
        technicalButton.visibility = View.GONE
        technicalDetails.visibility = View.VISIBLE
      }
      technical.addView(technicalButton)
      technical.addView(technicalDetails)
      addView(technical)
      addView(AndroidWrenSigningUi.notice(
        activity,
        "Sequential calls",
        listOf("Earlier calls may complete if a later call fails. Each call has its own confirmation."),
      ))
      addView(acknowledge("I understand that some calls may complete while others fail."))
      addView(AndroidWrenSigningUi.divider(activity))
      addView(AndroidWrenSigningUi.button(activity, "Reject", secondary = true) { settle("rejected") })
      continueButton = AndroidWrenSigningUi.button(activity, "Continue") { approve() }.apply {
        isEnabled = false
      }.also(::addView)
    }
    val dialog = Dialog(activity, AndroidWrenSigningUi.DIALOG_THEME).apply {
      window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      AndroidWrenSigningUi.styleDialog(this)
      setContentView(reviewRoot)
    }
    this.dialog = dialog
    dialog.setOnCancelListener { settle("rejected") }
    dialog.setOnDismissListener { if (!settled.get()) settle("interrupted") }
    try {
      dialog.show()
    } catch (_: RuntimeException) {
      settle("interrupted")
      return
    }
    dialog.window?.apply {
      addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      AndroidWrenSigningUi.configureFullScreen(this)
    }
    scheduleExpiry()
  }
  fun interrupt() = settle("interrupted")
  private fun approve() {
    if (acknowledgments.isEmpty() || acknowledgments.any { !it.isChecked }) return
    val nowMs = System.currentTimeMillis()
    if (nowMs >= request.expiresAtMs) return settle("expired")
    if (!securePresentationActive()) return settle("interrupted")
    if (!settled.compareAndSet(false, true)) return
    clearExpiry()
    val session = sessions.create(request.identity, request.intentFingerprint, request.requesterLabel, request.requesterUrl,
      request.signerId, request.signerAddress, request.chainId, request.expiresAtMs, request.calls, nowMs)
    if (session == null) {
      close()
      return promise.resolve(mapOf("outcome" to "interrupted", "identity" to request.identity))
    }
    close()
    promise.resolve(mapOf("outcome" to "approved", "identity" to request.identity, "sessionId" to session.id))
  }
  private fun settle(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    close()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.identity))
  }

  private fun scheduleExpiry() {
    val remainingMs = request.expiresAtMs - System.currentTimeMillis()
    if (remainingMs <= 0L) return settle("expired")
    expiryTask = Runnable {
      expiryTask = null
      settle("expired")
    }.also { mainHandler.postDelayed(it, remainingMs) }
  }

  private fun clearExpiry() {
    expiryTask?.let(mainHandler::removeCallbacks)
    expiryTask = null
  }

  private fun close() {
    clearExpiry()
    dialog?.dismiss()
    dialog = null
    acknowledgments.clear()
    onSettled()
  }

  private fun securePresentationActive(): Boolean =
    activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) &&
    dialog?.isShowing == true &&
      (((dialog?.window?.attributes?.flags ?: 0) and WindowManager.LayoutParams.FLAG_SECURE) != 0)

  private fun dp(value: Int): Int =
    (value * activity.resources.displayMetrics.density).toInt()
}
