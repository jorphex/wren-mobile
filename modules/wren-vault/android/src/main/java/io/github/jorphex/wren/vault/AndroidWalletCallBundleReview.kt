package io.github.jorphex.wren.vault

import android.app.Dialog
import android.graphics.Color
import android.os.SystemClock
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.math.BigInteger
import androidx.fragment.app.FragmentActivity
import androidx.core.view.ViewCompat
import expo.modules.kotlin.Promise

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
  private val onSettled: () -> Unit,
) {
  private var dialog: Dialog? = null
  private var settled = false
  fun present() {
    if (System.currentTimeMillis() >= request.expiresAtMs) return settle("expired")
    val body = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 32, 32, 32); setBackgroundColor(Color.rgb(9, 12, 10)) }
    fun text(value: String, size: Float = 16f, heading: Boolean = false) = TextView(activity).apply {
      this.text = value; textSize = size; setTextColor(Color.WHITE); isFocusable = true
      if (heading) ViewCompat.setAccessibilityHeading(this, true)
      body.addView(this)
    }
    text("Review request", 26f, true)
    text("Requested by ${request.requesterLabel} (unverified)")
    request.requesterUrl?.let { text(it) }
    text("Account", 18f, true); text(request.signerAddress)
    text("Network", 18f, true); text(request.chainId)
    text("Review expires ${java.text.DateFormat.getDateTimeInstance().format(java.util.Date(request.expiresAtMs))}")
    request.calls.forEachIndexed { index, call ->
      text("Call ${index + 1} of ${request.calls.size}", 20f, true)
      text("To", 16f, true); text(call.to)
      val wei = BigInteger(call.value.removePrefix("0x"), 16)
      text("Amount", 16f, true); text("${java.math.BigDecimal(wei).movePointLeft(18).stripTrailingZeros().toPlainString()} ${request.currencySymbol}")
      text("Exact raw wei", 16f, true); text(call.value)
      text("Data", 16f, true)
      text("${(call.data.length - 2) / 2} bytes. Full data:")
      text(call.data)
    }
    text("These calls are sent one at a time. An earlier call may complete even if a later call fails. Completed calls cannot be undone.")
    text("Each call gets a separate device-lock confirmation.")
    val acknowledgement = CheckBox(activity).apply { text = "I understand that some calls may complete while others fail."; setTextColor(Color.WHITE); body.addView(this) }
    val footer = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(32, 8, 32, 24); setBackgroundColor(Color.rgb(9, 12, 10)) }
    val root = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; addView(ScrollView(activity).apply { addView(body) }, LinearLayout.LayoutParams(-1, 0, 1f)); addView(footer) }
    val dialog = Dialog(activity).apply { setContentView(root); setCanceledOnTouchOutside(false); window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE); window?.setLayout(-1, -1) }
    this.dialog = dialog
    footer.addView(Button(activity).apply { text = "Reject"; setOnClickListener { settle("rejected") } })
    footer.addView(Button(activity).apply { text = "Continue"; isEnabled = false; setOnClickListener { approve() }; acknowledgement.setOnCheckedChangeListener { _, checked -> isEnabled = checked } })
    dialog.setOnCancelListener { settle("interrupted") }; dialog.show(); dialog.window?.setLayout(-1, -1)
  }
  fun interrupt() = settle("interrupted")
  private fun approve() {
    if (System.currentTimeMillis() >= request.expiresAtMs) return settle("expired")
    val session = sessions.create(request.identity, request.intentFingerprint, request.requesterLabel, request.requesterUrl,
      request.signerId, request.signerAddress, request.chainId, request.expiresAtMs, request.calls, System.currentTimeMillis())
      ?: return settle("interrupted")
    if (settled) return
    settled = true; dialog?.dismiss(); onSettled()
    promise.resolve(mapOf("outcome" to "approved", "identity" to request.identity, "sessionId" to session.id))
  }
  private fun settle(outcome: String) {
    if (settled) return
    settled = true; dialog?.dismiss(); onSettled(); promise.resolve(mapOf("outcome" to outcome, "identity" to request.identity))
  }
}
