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
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.CheckBox
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import java.math.BigInteger
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

internal data class AndroidPersonalSignRequest(
  val identity: String,
  val vaultId: String,
  val accountType: String,
  val address: String,
  val addressBytes: ByteArray,
  val derivationPath: String?,
  val chainId: String,
  val expiresAt: Long,
  val requesterLabel: String,
  val requesterUrl: String?,
  val messageHex: String,
  val messageBytes: ByteArray,
)

internal object AndroidPersonalSignRequestParser {
  fun parse(value: Map<String, Any?>, nowSeconds: Long): AndroidPersonalSignRequest? {
    if (value.keys != REQUEST_KEYS || value["kind"] != "personalSign") return null
    val identity = (value["identity"] as? String)
      ?.takeIf { it.length in 1..MAX_IDENTITY_LENGTH && IDENTITY.matches(it) }
      ?: return null
    val vaultId = (value["vaultId"] as? String)
      ?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?: return null
    val accountType = (value["accountType"] as? String)
      ?.takeIf { it == "seed" || it == "private-key" }
      ?: return null
    val derivationPath = value["derivationPath"]
    if (
      (accountType == "seed" && (derivationPath !is String || !isCanonicalDerivationPath(derivationPath))) ||
      (accountType == "private-key" && derivationPath != null)
    ) return null
    val address = (value["address"] as? String)?.takeIf(ADDRESS::matches) ?: return null
    val addressBytes = decodeHex(address) ?: return null
    val chainId = (value["chainId"] as? String)?.takeIf(::isCanonicalChainId) ?: return null
    val expiresAt = exactSafeLong(value["expiresAt"] as? Number) ?: return null
    if (expiresAt <= 0L) return null
    if (expiresAt > nowSeconds && expiresAt - nowSeconds > MAX_TTL_SECONDS) return null
    val requesterLabel = (value["requesterLabel"] as? String)
      ?.takeIf {
        it.length in 1..MAX_REQUESTER_LABEL_LENGTH &&
          isCanonicalRequesterLabel(it) &&
          isWellFormedUnicode(it) &&
          !hasUnsafeRequesterCharacter(it)
      }
      ?: return null
    val requesterUrlValue = value["requesterUrl"]
    val requesterUrl = when (requesterUrlValue) {
      null -> null
      is String -> requesterUrlValue.takeIf(::isValidRequesterUrl) ?: return null
      else -> return null
    }
    val messageHex = (value["messageHex"] as? String)?.takeIf(::isCanonicalMessageHex)
      ?: return null
    val messageBytes = decodeHex(messageHex) ?: return null
    return AndroidPersonalSignRequest(
      identity,
      vaultId,
      accountType,
      address,
      addressBytes,
      derivationPath as String?,
      chainId,
      expiresAt,
      requesterLabel,
      requesterUrl,
      messageHex,
      messageBytes,
    )
  }

  private fun exactSafeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { it in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER }
    is Float, is Double -> {
      val number = value.toDouble()
      if (!number.isFinite() || abs(number) > MAX_SAFE_INTEGER.toDouble() || number != number.toLong().toDouble()) {
        null
      } else {
        number.toLong()
      }
    }
    else -> null
  }

  private fun isCanonicalChainId(value: String): Boolean {
    val digits = CHAIN_ID.matchEntire(value)?.groupValues?.getOrNull(1) ?: return false
    if (digits.length > 78) return false
    return try {
      BigInteger(digits) <= MAX_EVM_CHAIN_ID
    } catch (_: NumberFormatException) {
      false
    }
  }

  private fun isCanonicalDerivationPath(value: String): Boolean {
    if (value.length !in 3..MAX_DERIVATION_PATH_LENGTH || !value.startsWith("m/")) return false
    val segments = value.substring(2).split('/')
    if (segments.isEmpty()) return false
    return segments.all { segment ->
      val match = DERIVATION_SEGMENT.matchEntire(segment) ?: return@all false
      val index = match.groupValues[1].toLongOrNull() ?: return@all false
      index <= MAX_DERIVATION_INDEX
    }
  }

  private fun isValidRequesterUrl(value: String): Boolean {
    if (value.length !in 1..MAX_REQUESTER_URL_LENGTH || !isWellFormedUnicode(value)) return false
    return try {
      val uri = URI(value)
      (uri.scheme == "https" || uri.scheme == "http") &&
        !uri.host.isNullOrEmpty() &&
        uri.host == uri.host.lowercase(Locale.ROOT) &&
        uri.userInfo == null &&
        uri.rawPath.isNotEmpty() &&
        uri.normalize() == uri &&
        uri.toASCIIString() == value &&
        !((uri.scheme == "https" && uri.port == 443) || (uri.scheme == "http" && uri.port == 80))
    } catch (_: Exception) {
      false
    }
  }

  private fun isCanonicalRequesterLabel(value: String): Boolean {
    if (value.firstOrNull() == ' ' || value.lastOrNull() == ' ') return false
    var previousSpace = false
    for (character in value) {
      val whitespace = Character.isWhitespace(character) || Character.isSpaceChar(character)
      if (whitespace && character != ' ') return false
      if (character == ' ') {
        if (previousSpace) return false
        previousSpace = true
      } else {
        previousSpace = false
      }
    }
    return value.isNotEmpty()
  }

  private fun hasUnsafeRequesterCharacter(value: String): Boolean {
    var index = 0
    while (index < value.length) {
      val codePoint = value.codePointAt(index)
      if (
        codePoint <= 0x1f ||
        codePoint in 0x7f..0x9f ||
        Character.getType(codePoint) == Character.FORMAT.toInt()
      ) return true
      index += Character.charCount(codePoint)
    }
    return false
  }

  private fun isCanonicalMessageHex(value: String): Boolean {
    if (!value.startsWith("0x") || value.length > 2 + MAX_MESSAGE_BYTES * 2 || value.length % 2 != 0) {
      return false
    }
    return value.substring(2).all { it in '0'..'9' || it in 'a'..'f' }
  }

  private fun decodeHex(value: String): ByteArray? {
    if (!value.startsWith("0x") || value.length % 2 != 0) return null
    val result = ByteArray((value.length - 2) / 2)
    for (index in result.indices) {
      val high = value[index * 2 + 2].digitToIntOrNull(16) ?: return null
      val low = value[index * 2 + 3].digitToIntOrNull(16) ?: return null
      result[index] = ((high shl 4) or low).toByte()
    }
    return result
  }

  private fun isWellFormedUnicode(value: String): Boolean {
    var index = 0
    while (index < value.length) {
      val unit = value[index]
      if (Character.isHighSurrogate(unit)) {
        if (index + 1 >= value.length || !Character.isLowSurrogate(value[index + 1])) return false
        index += 2
      } else if (Character.isLowSurrogate(unit)) {
        return false
      } else {
        index += 1
      }
    }
    return true
  }

  private val REQUEST_KEYS = setOf(
    "kind",
    "identity",
    "vaultId",
    "accountType",
    "address",
    "derivationPath",
    "chainId",
    "expiresAt",
    "requesterLabel",
    "requesterUrl",
    "messageHex",
  )
  private val IDENTITY = Regex("[A-Za-z0-9][A-Za-z0-9._:-]*")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val CHAIN_ID = Regex("eip155:([1-9][0-9]*)")
  private const val MAX_IDENTITY_LENGTH = 256
  private const val MAX_REQUESTER_LABEL_LENGTH = 80
  private const val MAX_REQUESTER_URL_LENGTH = 2_048
  private const val MAX_MESSAGE_BYTES = 8 * 1024
  private const val MAX_TTL_SECONDS = 15 * 60L
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
  private const val MAX_DERIVATION_PATH_LENGTH = 128
  private const val MAX_DERIVATION_INDEX = 0x7fff_ffffL
  private val MAX_EVM_CHAIN_ID = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val DERIVATION_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
}

internal enum class AndroidPersonalSignFormat { TEXT, HEX }

internal data class AndroidPersonalSignReview(
  val format: AndroidPersonalSignFormat,
  val display: String,
  val rawHex: String,
  val byteLength: Int,
  val risks: List<AndroidPersonalSignRisk>,
  val siweClaims: AndroidSiweClaims?,
  val siweLooking: Boolean,
)

internal object AndroidPersonalSignReviewPolicy {
  fun review(
    request: AndroidPersonalSignRequest,
    nowSeconds: Long = System.currentTimeMillis() / 1_000L,
  ): AndroidPersonalSignReview = reviewAtMillis(request, nowSeconds * 1_000L)

  fun reviewAtMillis(
    request: AndroidPersonalSignRequest,
    nowMillis: Long,
  ): AndroidPersonalSignReview {
    val rawHex = bytesToHex(request.messageBytes)
    val risks = mutableListOf(AndroidPersonalSignRisk.UNVERIFIED_REQUESTER)
    if (request.messageBytes.size == 32) {
      risks += AndroidPersonalSignRisk.OPAQUE_MESSAGE
      return AndroidPersonalSignReview(
        AndroidPersonalSignFormat.HEX,
        rawHex,
        rawHex,
        request.messageBytes.size,
        risks,
        null,
        false,
      )
    }
    val decoded = decodeUtf8(request.messageBytes)
    if (decoded == null) {
      risks += AndroidPersonalSignRisk.OPAQUE_MESSAGE
      return AndroidPersonalSignReview(
        AndroidPersonalSignFormat.HEX,
        rawHex,
        rawHex,
        request.messageBytes.size,
        risks,
        null,
        false,
      )
    }
    val safe = escapeNonPrinting(decoded)
    if (safe.second) risks += AndroidPersonalSignRisk.NON_PRINTING_CHARACTERS
    val siwe = when (
      val result = AndroidSiweReviewPolicy.reviewAtMillis(
        decoded,
        request.address,
        request.chainId,
        request.requesterUrl,
        nowMillis,
      )
    ) {
      AndroidSiweReviewResult.NotSiwe -> null
      AndroidSiweReviewResult.Malformed -> {
        risks += AndroidPersonalSignRisk.SIWE_MALFORMED
        AndroidSiweReviewResult.Malformed
      }
      is AndroidSiweReviewResult.Valid -> {
        risks += result.risks
        result
      }
    }
    return AndroidPersonalSignReview(
      AndroidPersonalSignFormat.TEXT,
      safe.first,
      rawHex,
      request.messageBytes.size,
      risks,
      (siwe as? AndroidSiweReviewResult.Valid)?.claims,
      siwe != null,
    )
  }

  fun safeMetadataDisplay(value: String): String = escapeNonPrinting(value).first

  private fun decodeUtf8(value: ByteArray): String? = try {
    StandardCharsets.UTF_8.newDecoder()
      .onMalformedInput(CodingErrorAction.REPORT)
      .onUnmappableCharacter(CodingErrorAction.REPORT)
      .decode(ByteBuffer.wrap(value))
      .toString()
  } catch (_: Exception) {
    null
  }

  private fun escapeNonPrinting(value: String): Pair<String, Boolean> {
    val output = StringBuilder(value.length)
    var changed = false
    var index = 0
    while (index < value.length) {
      val codePoint = value.codePointAt(index)
      val unsafe =
        (codePoint <= 0x1f && codePoint != 0x0a && codePoint != 0x0d) ||
          codePoint in 0x7f..0x9f ||
          Character.getType(codePoint) == Character.FORMAT.toInt()
      if (unsafe) {
        output.append("\\u{").append(codePoint.toString(16).uppercase(Locale.ROOT)).append('}')
        changed = true
      } else {
        output.appendCodePoint(codePoint)
      }
      index += Character.charCount(codePoint)
    }
    return output.toString() to changed
  }

  private fun bytesToHex(value: ByteArray): String = buildString(2 + value.size * 2) {
    append("0x")
    val alphabet = "0123456789abcdef"
    for (byte in value) {
      val unsigned = byte.toInt() and 0xff
      append(alphabet[unsigned ushr 4])
      append(alphabet[unsigned and 0x0f])
    }
  }
}

/** Canonical public conversion from core `r || s || yParity` to RPC `r || s || v`. */
internal object AndroidPersonalSignSignaturePolicy {
  fun toRpc(signature: ByteBuffer): String? {
    if (!signature.isDirect || signature.remaining() != SIGNATURE_LENGTH) return null
    val source = signature.duplicate()
    val alphabet = "0123456789abcdef"
    val parity = source.get(64).toInt() and 0xff
    if (parity != 0 && parity != 1) return null
    return buildString(RPC_SIGNATURE_LENGTH) {
      append("0x")
      repeat(64) {
        val value = source.get(it).toInt() and 0xff
        append(alphabet[value ushr 4])
        append(alphabet[value and 0x0f])
      }
      append(if (parity == 0) "1b" else "1c")
    }
  }

  private const val SIGNATURE_LENGTH = 65
  private const val RPC_SIGNATURE_LENGTH = 132
}

internal class AndroidSigningFlowFragment : DialogFragment() {
  private var controller: AndroidSigningFlowController? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    controller = arguments?.getString(ARG_SESSION_ID)?.let(AndroidSigningFlowRegistry::find)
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
    val active = controller ?: AndroidSigningFlowRegistry.find(sessionId) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply {
      addView(active.createView(requireContext(), this@AndroidSigningFlowFragment))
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
    private const val ARG_SESSION_ID = "wren.signing-flow.session-id"

    fun show(activity: FragmentActivity, sessionId: String): AndroidSigningFlowFragment {
      val fragment = AndroidSigningFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.signing-flow.$sessionId")
      return fragment
    }
  }
}

internal interface AndroidSigningFlowLifecycle {
  fun interruptForLifecycle()
}

internal class AndroidSigningFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val request: AndroidPersonalSignRequest,
  private val isSignerAdmitted: () -> Boolean,
  private val promise: Promise,
  private val onSettled: () -> Unit,
) : AndroidSigningFlowLifecycle {
  val sessionId: String = UUID.randomUUID().toString()
  private var review = AndroidPersonalSignReviewPolicy.review(request)
  private val settled = AtomicBoolean(false)
  private val mainHandler = Handler(Looper.getMainLooper())
  private var fragment: AndroidSigningFlowFragment? = null
  private var openAuthorization: AndroidVaultOpenAuthorization? = null
  private var timedOpenAuthorization: AndroidVaultTimedOpenAuthorization? = null
  private var biometricPrompt: BiometricPrompt? = null
  private var stopCaptureProtection: (() -> Unit)? = null
  private var expiryTimeout: Runnable? = null
  private var expiryWarningTimeout: Runnable? = null
  private var expiryCloseTimeout: Runnable? = null
  private var siweExpiryTimeout: Runnable? = null
  private var reviewRoot: View? = null
  private var warningContainer: LinearLayout? = null
  private var acknowledgmentContainer: LinearLayout? = null
  private var messageFormatText: TextView? = null
  private var messageText: TextView? = null
  private var expansionButton: Button? = null
  private var hexButton: Button? = null
  private var approveButton: Button? = null
  private var approvalGuidance: TextView? = null
  private var reviewStatus: TextView? = null
  private var expiryClosePending = false
  private val acknowledgmentBoxes = mutableListOf<CheckBox>()
  private var showingHex = review.format == AndroidPersonalSignFormat.HEX
  private val expandedFormats = mutableSetOf<AndroidPersonalSignFormat>()

  fun present() {
    if (isExpired()) {
      settleOutcome("expired")
      return
    }
    if (!isSigningDeviceSecure(activity)) {
      reject(Failure.DEVICE_LOCK_REQUIRED)
      return
    }
    if (!isSignerAdmitted()) {
      settleOutcome("interrupted")
      return
    }
    try {
      AndroidSigningFlowRegistry.register(this)
      registerCaptureProtection()
      fragment = AndroidSigningFlowFragment.show(activity, sessionId)
      scheduleExpiry()
      scheduleSiweExpiry()
    } catch (_: RuntimeException) {
      settleOutcome("interrupted")
    }
  }

  fun createView(context: Context, fragment: AndroidSigningFlowFragment): View {
    this.fragment = fragment
    val root = root(context) {
      addView(label(context, "Sign message", 26))
      addSection(
        context,
        "Unverified requester",
        AndroidPersonalSignReviewPolicy.safeMetadataDisplay(request.requesterLabel),
      )
      request.requesterUrl?.let {
        addView(value(context, AndroidPersonalSignReviewPolicy.safeMetadataDisplay(it)))
      }
      addView(label(context, "Warnings", 18))
      val warnings = verticalContainer(context)
      warningContainer = warnings
      addView(warnings)
      renderWarnings()
      review.siweClaims?.let { addSiweClaims(context, it) }
      addSection(context, "Account", request.address, monospace = true)
      request.derivationPath?.let { addSection(context, "Derivation path", it, monospace = true) }
      addSection(context, "Network", request.chainId)
      addView(label(context, "Raw message", 18))
      val format = value(context, "")
      messageFormatText = format
      addView(format)
      val body = value(context, "", monospace = showingHex).apply {
        setHorizontallyScrolling(false)
      }
      messageText = body
      addView(body)
      val expansion = button(context, "Show full message", ::expandCurrentFormat)
      expansionButton = expansion
      addView(expansion)
      if (review.format == AndroidPersonalSignFormat.TEXT) {
        val showHex = button(context, "Show as hex", ::showHex, secondary = true)
        hexButton = showHex
        addView(showHex)
      }
      addSection(context, "Signing request expires", formatExpiry(request.expiresAt))
      val acknowledgments = verticalContainer(context)
      acknowledgmentContainer = acknowledgments
      addView(acknowledgments)
      renderAcknowledgments()
      val guidance = value(context, "Show the full message before signing.")
      approvalGuidance = guidance
      addView(guidance)
      val status = value(context, "").apply { visibility = View.GONE }
      reviewStatus = status
      addView(status)
      addView(button(context, "Reject", ::rejectByUser, secondary = true))
      val approve = button(context, "Sign message", ::approve)
      approveButton = approve
      addView(approve)
      updateMessage()
    }
    reviewRoot = root
    return root
  }

  fun rejectByUser() {
    if (!expiryClosePending) settleOutcome("rejected")
  }

  fun dismissedUnexpectedly() {
    if (!settled.get() && !expiryClosePending) settleOutcome("interrupted")
  }

  override fun interruptForLifecycle() {
    if (!expiryClosePending) settleOutcome("interrupted")
  }

  private fun LinearLayout.addSection(
    context: Context,
    heading: String,
    content: String,
    monospace: Boolean = false,
  ) {
    addView(AndroidWrenSigningUi.fact(context, heading, content, monospace))
  }

  private fun LinearLayout.addSiweClaims(context: Context, claims: AndroidSiweClaims) {
    addView(label(context, "Sign-In with Ethereum", 20))
    addSection(
      context,
      "Claimed domain",
      if (claims.scheme == null) claims.domain else "${claims.scheme}://${claims.domain}",
    )
    addSection(context, "Message account", claims.address, monospace = true)
    claims.statement?.let { addSection(context, "Statement", it.ifEmpty { "(empty)" }) }
    addSection(context, "Sign-in URI", claims.uri)
    addSection(context, "Version", claims.version)
    addSection(context, "Message network", "eip155:${claims.chainId}")
    addSection(context, "Nonce", claims.nonce, monospace = true)
    addSection(context, "Issued", claims.issuedAt)
    claims.expirationTime?.let { addSection(context, "SIWE expiration", it) }
    claims.notBefore?.let { addSection(context, "Valid from", it) }
    claims.requestId?.let { addSection(context, "Request ID", it.ifEmpty { "(empty)" }) }
    claims.resources?.let {
      addSection(context, "Resources", if (it.isEmpty()) "(none)" else it.joinToString("\n"))
    }
  }

  private fun approve() {
    clearReviewStatus()
    if (refreshSiweReviewIfChanged()) return
    if (!approvalReady()) {
      approvalGuidance?.announceForAccessibility(approvalGuidance?.text)
      return
    }
    if (isExpired()) {
      expireWithAnnouncement()
      return
    }
    if (!isSignerAdmitted()) {
      settleOutcome("interrupted")
      return
    }
    approveButton?.isEnabled = false
    when (val started = coordinator.beginOpen(request.vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(mapFailure(started.reason))
      is AndroidVaultOpenStart.Authorize -> {
        openAuthorization = started.operation
        authenticate(started.operation)
      }
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedOpenAuthorization = started.operation
        authenticateTimed(started.operation)
      }
      is AndroidVaultOpenStart.Ready -> {
        coordinator.cancel(started.operation)
        reject(Failure.AUTHENTICATION)
      }
    }
  }

  private fun authenticate(operation: AndroidVaultOpenAuthorization) {
    val cipher = operation.cipher
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authorize message signing")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
    biometricPrompt = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometricPrompt = null
          if (settled.get()) return
          if (!AndroidKeystoreAuthentication.acceptsCrypto(cipher, result)) {
            reject(Failure.AUTHENTICATION)
            return
          }
          finishAuthenticated(operation)
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometricPrompt = null
          if (settled.get() || expiryClosePending) return
          if (isUserCancellation(errorCode)) {
            cancelAuthorizationAfterAuthenticationCancellation(operation)
          } else {
            reject(Failure.AUTHENTICATION)
          }
        }
      },
    ).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  private fun showHex() {
    showingHex = true
    hexButton?.visibility = View.GONE
    updateMessage()
    messageText?.announceForAccessibility("Message shown as raw hex.")
  }

  private fun authenticateTimed(ticket: AndroidVaultTimedOpenAuthorization) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription("Authorize message signing")
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
    biometricPrompt = BiometricPrompt(
      activity,
      ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometricPrompt = null
          if (settled.get() || timedOpenAuthorization !== ticket) return
          if (!AndroidKeystoreAuthentication.acceptsPrompt(result)) {
            coordinator.cancel(ticket)
            timedOpenAuthorization = null
            reject(Failure.AUTHENTICATION)
            return
          }
          if (!isSignerAdmitted()) {
            coordinator.cancel(ticket)
            timedOpenAuthorization = null
            settleOutcome("interrupted")
            return
          }
          if (isExpired()) {
            coordinator.cancel(ticket)
            timedOpenAuthorization = null
            expireWithAnnouncement()
            return
          }
          if (refreshSiweReviewIfChanged() || !approvalReady()) {
            coordinator.cancel(ticket)
            timedOpenAuthorization = null
            approvalGuidance?.announceForAccessibility(
              "Review the updated warnings before signing again.",
            )
            return
          }
          when (val authorized = coordinator.authorizeTimedOpen(ticket)) {
            is AndroidVaultOpenStart.Ready -> {
              timedOpenAuthorization = null
              openAuthorization = authorized.operation
              finishAuthenticated(authorized.operation)
            }
            is AndroidVaultOpenStart.Failed -> {
              coordinator.cancel(ticket)
              timedOpenAuthorization = null
              reject(mapFailure(authorized.reason))
            }
            is AndroidVaultOpenStart.Authorize -> {
              coordinator.cancel(authorized.operation)
              timedOpenAuthorization = null
              reject(Failure.AUTHENTICATION)
            }
            is AndroidVaultOpenStart.AuthenticateTimed -> {
              coordinator.cancel(authorized.operation)
              timedOpenAuthorization = null
              reject(Failure.AUTHENTICATION)
            }
          }
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometricPrompt = null
          if (settled.get() || expiryClosePending || timedOpenAuthorization !== ticket) return
          if (isUserCancellation(errorCode)) {
            coordinator.cancel(ticket)
            timedOpenAuthorization = null
            approveButton?.isEnabled = approvalReady()
            announceReviewStatus("Authentication was cancelled. You can try again.")
          } else {
            coordinator.cancel(ticket)
            timedOpenAuthorization = null
            reject(Failure.AUTHENTICATION)
          }
        }
      },
    ).also { it.authenticate(info) }
  }

  private fun finishAuthenticated(operation: AndroidVaultOpenAuthorization) {
    if (!isSignerAdmitted()) {
      coordinator.cancel(operation)
      openAuthorization = null
      settleOutcome("interrupted")
      return
    }
    if (isExpired()) {
      coordinator.cancel(operation)
      openAuthorization = null
      expireWithAnnouncement()
      return
    }
    if (refreshSiweReviewIfChanged() || !approvalReady()) {
      coordinator.cancel(operation)
      openAuthorization = null
      approvalGuidance?.announceForAccessibility(
        "Review the updated warnings before signing again.",
      )
      return
    }
    val signing = coordinator.finishPersonalSign(
      operation,
      request.accountType,
      request.derivationPath,
      request.addressBytes,
      request.messageBytes,
      request.expiresAt,
      isSignerAdmitted,
    )
    openAuthorization = null
    when (signing) {
      AndroidVaultPersonalSignResult.Expired -> expireWithAnnouncement()
      is AndroidVaultPersonalSignResult.Failed -> {
        if (!isSignerAdmitted()) settleOutcome("interrupted")
        else reject(mapFailure(signing.reason))
      }
      is AndroidVaultPersonalSignResult.Signed -> {
        if (!isSignerAdmitted()) settleOutcome("interrupted")
        else if (isExpired()) expireWithAnnouncement()
        else settleSigned(signing.signature)
      }
    }
  }

  private fun expandCurrentFormat() {
    expandedFormats += currentFormat()
    updateMessage()
    messageText?.announceForAccessibility(
      if (showingHex) "All ${review.byteLength} bytes are shown." else "The full message is shown.",
    )
  }

  private fun updateMessage() {
    val format = currentFormat()
    val complete = if (showingHex) review.rawHex else review.display
    val requiresExpansion = complete.length > MESSAGE_PREVIEW_CHARS && format !in expandedFormats
    val shown = if (requiresExpansion) complete.take(MESSAGE_PREVIEW_CHARS) + "…" else complete
    messageFormatText?.text = if (showingHex) "Raw hex" else "Text"
    messageText?.apply {
      text = if (shown.isEmpty()) "(empty message)" else shown
      typeface = if (showingHex) AndroidWrenSigningUi.monoTypeface else AndroidWrenSigningUi.uiTypeface
    }
    expansionButton?.apply {
      visibility = if (requiresExpansion) View.VISIBLE else View.GONE
      text = if (showingHex) "Show all ${review.byteLength} bytes" else "Show full message"
    }
    val ready = approvalReady()
    approveButton?.apply {
      val becameEnabled = ready && !isEnabled
      isEnabled = ready
      if (becameEnabled) announceForAccessibility("Sign message is now available.")
    }
    approvalGuidance?.apply {
      text = approvalGuidanceText()
      visibility = if (ready) View.GONE else View.VISIBLE
    }
  }

  private fun approvalGuidanceText(): String = when {
    !messageInspectionReady() &&
      AndroidPersonalSignRisk.NON_PRINTING_CHARACTERS in review.risks && !showingHex ->
      "Show as hex before signing."
    !messageInspectionReady() -> "Show the full message before signing."
    else -> "Confirm each acknowledgment before signing."
  }

  private fun approvalReady(): Boolean {
    return messageInspectionReady() && acknowledgmentBoxes.all { it.isChecked }
  }

  private fun messageInspectionReady(): Boolean {
    val format = currentFormat()
    val complete = if (showingHex) review.rawHex else review.display
    val expanded = complete.length <= MESSAGE_PREVIEW_CHARS || format in expandedFormats
    val requiresHex = AndroidPersonalSignRisk.NON_PRINTING_CHARACTERS in review.risks
    return expanded && (!requiresHex || showingHex)
  }

  private fun currentFormat(): AndroidPersonalSignFormat =
    if (showingHex) AndroidPersonalSignFormat.HEX else AndroidPersonalSignFormat.TEXT

  private fun settleSigned(signature: String) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    AndroidSigningFlowRegistry.remove(sessionId)
    fragment?.closeFromController()
    onSettled()
    promise.resolve(mapOf("outcome" to "signed", "identity" to request.identity, "signature" to signature))
  }

  private fun settleOutcome(outcome: String) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    openAuthorization?.let(coordinator::cancel)
    openAuthorization = null
    timedOpenAuthorization?.let(coordinator::cancel)
    timedOpenAuthorization = null
    if (outcome == "interrupted") coordinator.lock()
    AndroidSigningFlowRegistry.remove(sessionId)
    fragment?.closeFromController()
    onSettled()
    promise.resolve(mapOf("outcome" to outcome, "identity" to request.identity))
  }

  private fun reject(failure: Failure) {
    if (!settled.compareAndSet(false, true)) return
    clear()
    openAuthorization?.let(coordinator::cancel)
    openAuthorization = null
    timedOpenAuthorization?.let(coordinator::cancel)
    timedOpenAuthorization = null
    coordinator.lock()
    AndroidSigningFlowRegistry.remove(sessionId)
    fragment?.closeFromController()
    onSettled()
    promise.reject(failure.code, failure.message, null)
  }

  private fun clear() {
    expiryTimeout?.let(mainHandler::removeCallbacks)
    expiryTimeout = null
    expiryWarningTimeout?.let(mainHandler::removeCallbacks)
    expiryWarningTimeout = null
    expiryCloseTimeout?.let(mainHandler::removeCallbacks)
    expiryCloseTimeout = null
    siweExpiryTimeout?.let(mainHandler::removeCallbacks)
    siweExpiryTimeout = null
    unregisterCaptureProtection()
    biometricPrompt?.cancelAuthentication()
    biometricPrompt = null
    messageText?.text = ""
    messageFormatText?.text = ""
    messageFormatText = null
    messageText = null
    expansionButton = null
    hexButton = null
    approveButton = null
    approvalGuidance = null
    reviewStatus?.text = ""
    reviewStatus = null
    reviewRoot = null
    warningContainer?.removeAllViews()
    acknowledgmentContainer?.removeAllViews()
    warningContainer = null
    acknowledgmentContainer = null
    acknowledgmentBoxes.clear()
    request.messageBytes.fill(0)
    request.addressBytes.fill(0)
  }

  private fun scheduleExpiry() {
    val remaining = request.expiresAt * 1_000L - System.currentTimeMillis()
    if (remaining > EXPIRY_WARNING_LEAD_MILLIS) {
      val warning = Runnable {
        expiryWarningTimeout = null
        if (!settled.get() && !expiryClosePending) {
          announceReviewStatus("This signing request expires in about 30 seconds.")
        }
      }
      expiryWarningTimeout = warning
      mainHandler.postDelayed(warning, (remaining - EXPIRY_WARNING_LEAD_MILLIS).coerceAtLeast(0L))
    }
    val timeout = Runnable {
      expiryTimeout = null
      if (!settled.get()) expireWithAnnouncement()
    }
    expiryTimeout = timeout
    mainHandler.postDelayed(timeout, remaining.coerceAtLeast(0L))
  }

  private fun scheduleSiweExpiry() {
    siweExpiryTimeout?.let(mainHandler::removeCallbacks)
    siweExpiryTimeout = null
    val claims = review.siweClaims ?: return
    val expiration = AndroidSiweReviewPolicy.expirationTimeMillis(claims) ?: return
    val delay = expiration - System.currentTimeMillis()
    if (delay <= 0L) {
      refreshSiweReviewIfChanged()
      return
    }
    val timeout = Runnable {
      siweExpiryTimeout = null
      if (!settled.get()) {
        refreshSiweReviewIfChanged()
        scheduleSiweExpiry()
      }
    }
    siweExpiryTimeout = timeout
    mainHandler.postDelayed(timeout, delay.coerceAtLeast(1L))
  }

  private fun refreshSiweReviewIfChanged(): Boolean {
    if (!review.siweLooking) return false
    val updated = AndroidPersonalSignReviewPolicy.reviewAtMillis(
      request,
      System.currentTimeMillis(),
    )
    if (updated.risks == review.risks) return false
    review = updated
    renderWarnings()
    renderAcknowledgments()
    updateMessage()
    announceReviewStatus("Warnings changed. Review the new acknowledgments before signing.")
    acknowledgmentBoxes.firstOrNull()?.apply {
      requestFocus()
      performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
    }
    scheduleSiweExpiry()
    return true
  }

  private fun cancelAuthorizationAfterAuthenticationCancellation(operation: AndroidVaultOpenAuthorization) {
    if (openAuthorization !== operation) return
    coordinator.cancel(operation)
    openAuthorization = null
    approveButton?.isEnabled = approvalReady()
    announceReviewStatus("Authentication was cancelled. You can try again.")
  }

  private fun isUserCancellation(errorCode: Int): Boolean =
    errorCode == BiometricPrompt.ERROR_CANCELED ||
      errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
      errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON

  private fun expireWithAnnouncement() {
    if (settled.get() || expiryClosePending) return
    expiryClosePending = true
    expiryWarningTimeout?.let(mainHandler::removeCallbacks)
    expiryWarningTimeout = null
    openAuthorization?.let(coordinator::cancel)
    openAuthorization = null
    timedOpenAuthorization?.let(coordinator::cancel)
    timedOpenAuthorization = null
    biometricPrompt?.cancelAuthentication()
    biometricPrompt = null
    approveButton?.isEnabled = false
    approvalGuidance?.visibility = View.GONE
    announceReviewStatus("This signing request expired.")
    val close = Runnable {
      expiryCloseTimeout = null
      settleOutcome("expired")
    }
    expiryCloseTimeout = close
    mainHandler.postDelayed(close, ACCESSIBILITY_ANNOUNCEMENT_MILLIS)
  }

  private fun announceReviewStatus(message: String) {
    reviewStatus?.apply {
      text = message
      visibility = View.VISIBLE
    }
    reviewRoot?.announceForAccessibility(message)
  }

  private fun clearReviewStatus() {
    reviewStatus?.apply {
      text = ""
      visibility = View.GONE
    }
  }

  private fun renderWarnings() {
    val container = warningContainer ?: return
    container.removeAllViews()
    for (risk in review.risks) {
      container.addView(value(container.context, riskCopy(risk)))
    }
  }

  private fun renderAcknowledgments() {
    val container = acknowledgmentContainer ?: return
    container.removeAllViews()
    acknowledgmentBoxes.clear()
    container.visibility = if (review.siweLooking) View.VISIBLE else View.GONE
    if (!review.siweLooking) return
    container.addView(acknowledgment(
      container.context,
      "I understand the requester and claimed domain are unverified.",
    ))
    if (review.risks.any { it in SIWE_ELEVATED_RISKS }) {
      container.addView(acknowledgment(
        container.context,
        "I reviewed these warnings and still want to sign.",
      ))
    }
  }

  private fun isExpired(): Boolean = request.expiresAt <= System.currentTimeMillis() / 1_000L

  private fun registerCaptureProtection() {
    if (Build.VERSION.SDK_INT < 34) return
    stopCaptureProtection = AndroidSigningCaptureApi34.register(activity) {
      settleOutcome("interrupted")
    }
  }

  private fun unregisterCaptureProtection() {
    if (Build.VERSION.SDK_INT < 34) return
    stopCaptureProtection?.invoke()
    stopCaptureProtection = null
  }

  private fun mapFailure(failure: AndroidVaultCoordinatorFailure): Failure = when (failure) {
    is AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY
    is AndroidVaultCoordinatorFailure.Crypto -> when (failure.reason) {
      VaultCryptoFailure.DEVICE_NOT_SECURE -> Failure.DEVICE_LOCK_REQUIRED
      VaultCryptoFailure.AUTHENTICATION_REQUIRED,
      VaultCryptoFailure.AUTHENTICATION_FAILED,
      VaultCryptoFailure.KEY_INVALIDATED -> Failure.AUTHENTICATION
      else -> Failure.FAILED
    }
    else -> Failure.FAILED
  }

  private fun root(context: Context, content: LinearLayout.() -> Unit): View {
    return AndroidWrenSigningUi.rootWithPinnedActions(context, 2, content)
  }

  private fun label(context: Context, content: String, size: Int): TextView =
    AndroidWrenSigningUi.label(context, content, size, heading = true)

  private fun value(context: Context, content: String, monospace: Boolean = false): TextView =
    AndroidWrenSigningUi.value(context, content, monospace)

  private fun button(
    context: Context,
    content: String,
    action: () -> Unit,
    secondary: Boolean = false,
  ): Button = AndroidWrenSigningUi.button(context, content, secondary, action = action)

  private fun acknowledgment(context: Context, content: String): CheckBox =
    AndroidWrenSigningUi.acknowledgment(context, content) { updateMessage() }
      .also(acknowledgmentBoxes::add)

  private fun verticalContainer(context: Context): LinearLayout = AndroidWrenSigningUi.vertical(context)

  private fun riskCopy(risk: AndroidPersonalSignRisk): String = when (risk) {
    AndroidPersonalSignRisk.UNVERIFIED_REQUESTER ->
      "Wren cannot verify the app or website that sent this request."
    AndroidPersonalSignRisk.OPAQUE_MESSAGE -> "The message is not readable text."
    AndroidPersonalSignRisk.NON_PRINTING_CHARACTERS ->
      "The message contains hidden or non-printing characters."
    AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED ->
      "This sign-in's claimed domain is not verified."
    AndroidPersonalSignRisk.SIWE_ORIGIN_MISMATCH ->
      "The claimed domain does not match the requester URL."
    AndroidPersonalSignRisk.SIWE_ADDRESS_MISMATCH ->
      "The message account does not match the selected account."
    AndroidPersonalSignRisk.SIWE_CHAIN_MISMATCH ->
      "The message network does not match the selected network."
    AndroidPersonalSignRisk.SIWE_EXPIRED -> "This sign-in message has expired."
    AndroidPersonalSignRisk.SIWE_NOT_YET_VALID -> "This sign-in message is not valid yet."
    AndroidPersonalSignRisk.SIWE_ISSUED_IN_FUTURE ->
      "This sign-in message says it was issued in the future."
    AndroidPersonalSignRisk.SIWE_MALFORMED ->
      "This looks like a Sign-In with Ethereum message, but its format is invalid."
  }

  private fun formatExpiry(expiresAt: Long): String = SimpleDateFormat(
    "yyyy-MM-dd HH:mm:ss 'UTC'",
    Locale.ROOT,
  ).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(expiresAt * 1_000L))

  private fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density).toInt()

  private enum class Failure(val code: String, val message: String) {
    BUSY("E_SIGNING_FLOW_BUSY", "A secure wallet operation is already in progress."),
    DEVICE_LOCK_REQUIRED("E_SIGNING_FLOW_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."),
    AUTHENTICATION("E_SIGNING_FLOW_AUTHENTICATION", "Authentication did not complete."),
    FAILED("E_SIGNING_FLOW_FAILED", "The signing request could not be completed."),
  }

  private companion object {
    const val MESSAGE_PREVIEW_CHARS = 512
    const val EXPIRY_WARNING_LEAD_MILLIS = 30_000L
    const val ACCESSIBILITY_ANNOUNCEMENT_MILLIS = 1_000L
    val SIWE_ELEVATED_RISKS = setOf(
      AndroidPersonalSignRisk.SIWE_ORIGIN_MISMATCH,
      AndroidPersonalSignRisk.SIWE_ADDRESS_MISMATCH,
      AndroidPersonalSignRisk.SIWE_CHAIN_MISMATCH,
      AndroidPersonalSignRisk.SIWE_EXPIRED,
      AndroidPersonalSignRisk.SIWE_NOT_YET_VALID,
      AndroidPersonalSignRisk.SIWE_ISSUED_IN_FUTURE,
      AndroidPersonalSignRisk.SIWE_MALFORMED,
    )
  }
}

internal object AndroidSigningFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidSigningFlowController>()

  fun register(controller: AndroidSigningFlowController) {
    check(flows.putIfAbsent(controller.sessionId, controller) == null) {
      "signing flow session collision"
    }
  }

  fun find(sessionId: String): AndroidSigningFlowController? = flows[sessionId]

  fun remove(sessionId: String) {
    flows.remove(sessionId)
  }
}

private fun isSigningDeviceSecure(context: Context): Boolean =
  context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

@RequiresApi(34)
private object AndroidSigningCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
