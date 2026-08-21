package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.nio.ByteBuffer

/**
 * Separate launch boundary for the exact ERC-20 profile. It owns no parser and deliberately has
 * no path to authentication, outbox, or signing while the literal capability is false.
 */
internal object AndroidErc20TransferLaunchGate {
  val enabled: Boolean = AndroidBuildCapabilities.erc20TransferSigningEnabled

  fun rejectsBeforeParse(): Boolean = !enabled
}

/** Native-only identity that must remain current from review through finalization. */
internal data class AndroidErc20TransferAdmission(
  val signer: ByteArray,
  val chainId: BigInteger,
  val configFingerprint: ByteArray,
  val tokenContract: ByteArray,
  val erc20TokenIdentityFingerprint: ByteArray,
  val tokenDecimals: Int,
  val preflightReviewFingerprint: ByteArray,
) {
  fun encode(): ByteArray? {
    if (signer.size != 20 || chainId.signum() <= 0 || configFingerprint.size != 32 ||
      tokenContract.size != 20 || erc20TokenIdentityFingerprint.size != 32 || tokenDecimals !in 0..255 ||
      preflightReviewFingerprint.size != 32 ||
      signer.all { it == 0.toByte() } || tokenContract.all { it == 0.toByte() } ||
      configFingerprint.all { it == 0.toByte() } || erc20TokenIdentityFingerprint.all { it == 0.toByte() } ||
      preflightReviewFingerprint.all { it == 0.toByte() }
    ) return null
    return ByteArray(169).also { out ->
      signer.copyInto(out, 0); word(chainId).copyInto(out, 20); configFingerprint.copyInto(out, 52)
      tokenContract.copyInto(out, 84); erc20TokenIdentityFingerprint.copyInto(out, 104); out[136] = tokenDecimals.toByte()
      preflightReviewFingerprint.copyInto(out, 137)
    }
  }
}

/** All fields rendered by the dedicated token-transfer review, never an opaque call summary. */
internal data class AndroidErc20TransferReviewRequest(
  val unsignedTransaction: ByteArray,
  val admission: AndroidErc20TransferAdmission,
  val recipient: ByteArray,
  val amount: BigInteger,
  val preflightReviewFingerprint: ByteArray,
  val maximumNativeFee: BigInteger,
  val tokenBalanceAfter: BigInteger,
  val nativeBalanceAfter: BigInteger,
  val expiresAtMs: Long,
  val provenance: AndroidErc20TokenProvenance,
  val warnings: Set<AndroidErc20TransferWarning>,
)

internal enum class AndroidErc20TransferWarning { TESTNET, STALE_EVIDENCE, UNVERIFIED_RECIPIENT, CUSTOM_TOKEN }
internal enum class AndroidErc20TokenProvenance { CUSTOM, REVIEWED_CATALOG }

internal data class AndroidErc20TransferReviewFacts(
  val tokenContract: ByteArray, val recipient: ByteArray, val amount: BigInteger,
  val tokenDecimals: Int, val maximumNativeFee: BigInteger, val tokenBalanceAfter: BigInteger,
  val nativeBalanceAfter: BigInteger, val expiresAtMs: Long, val provenance: AndroidErc20TokenProvenance,
  val warnings: Set<AndroidErc20TransferWarning>, val reviewCommitment: ByteArray,
)

internal data class AndroidErc20TransferSignedEvidence(
  val rawTransaction: ByteArray, val transactionHash: ByteArray, val recoveredSigner: ByteArray,
  val broadcastable: Boolean = false,
)

internal sealed interface AndroidErc20TransferTerminal {
  data object Rejected : AndroidErc20TransferTerminal
  data object Expired : AndroidErc20TransferTerminal
  data object Interrupted : AndroidErc20TransferTerminal
  data class Signed(val evidence: AndroidErc20TransferSignedEvidence) : AndroidErc20TransferTerminal
  data object Invalid : AndroidErc20TransferTerminal
}

/**
 * Unreachable while [AndroidErc20TransferLaunchGate.enabled] is false. It is deliberately a
 * separate controller from contract-call review: only token/recipient/amount/fixed fee facts are
 * decoded and rendered by callers, and no broadcast capability is produced.
 */
internal class AndroidErc20TransferReviewController(
  private val request: AndroidErc20TransferReviewRequest,
  private val admissionIsCurrent: () -> Boolean,
) {
  private var facts: AndroidErc20TransferReviewFacts? = null
  private val acknowledgements = mutableSetOf<AndroidErc20TransferWarning>()
  private var terminal: AndroidErc20TransferTerminal? = null

  fun review(nowMs: Long): AndroidErc20TransferReviewFacts? {
    if (terminal != null) return null
    if (nowMs >= request.expiresAtMs) { settle(AndroidErc20TransferTerminal.Expired); return null }
    if (!admissionIsCurrent()) { settle(AndroidErc20TransferTerminal.Interrupted); return null }
    val encodedAdmission = request.admission.encode() ?: run { settle(AndroidErc20TransferTerminal.Invalid); return null }
    val transaction = direct(request.unsignedTransaction); val admission = direct(encodedAdmission); val output = ByteBuffer.allocateDirect(344)
    return try {
      val status = WrenCoreNative.analyzeErc20Transfer(transaction, request.unsignedTransaction.size, admission, output)
      if (status != 0) { settle(AndroidErc20TransferTerminal.Invalid); null } else decode(outputBytes(output, 344))?.also { decoded -> facts = decoded } ?: run { settle(AndroidErc20TransferTerminal.Invalid); null }
    } finally { encodedAdmission.fill(0); wipe(transaction); wipe(admission); wipe(output) }
  }

  fun acknowledge(warning: AndroidErc20TransferWarning) { if (warning in request.warnings) acknowledgements += warning }
  fun beginAuthorization(nowMs: Long): AndroidErc20TransferTerminal? = ready(nowMs)
  /** Biometric cancellation restores the existing reviewed state; it never signs or clears it. */
  fun authenticationCancelled(nowMs: Long): AndroidErc20TransferTerminal? = ready(nowMs)
  /** Coarse native-auth failure; no biometric detail is exposed to callers. */
  fun authenticationFailed(): AndroidErc20TransferTerminal = settle(AndroidErc20TransferTerminal.Invalid)
  fun afterAuthorization(nowMs: Long, authenticated: Boolean): AndroidErc20TransferTerminal? {
    if (!authenticated) return settle(AndroidErc20TransferTerminal.Rejected)
    return ready(nowMs)
  }
  fun interruptForLifecycle(): AndroidErc20TransferTerminal = settle(AndroidErc20TransferTerminal.Interrupted)

  fun finalize(nowMs: Long, signature: ByteArray): AndroidErc20TransferTerminal {
    ready(nowMs)?.let { signature.fill(0); return it }
    val review = facts ?: run { signature.fill(0); return settle(AndroidErc20TransferTerminal.Invalid) }
    val encodedAdmission = request.admission.encode()
      ?: run { signature.fill(0); return settle(AndroidErc20TransferTerminal.Invalid) }
    val transaction = direct(request.unsignedTransaction); val admission = direct(encodedAdmission)
    val signatureBuffer = direct(signature); val commitment = direct(review.reviewCommitment)
    val raw = ByteBuffer.allocateDirect(1024); val hash = ByteBuffer.allocateDirect(32); val signer = ByteBuffer.allocateDirect(20)
    return try {
      val packed = WrenCoreNative.finalizeErc20Transfer(transaction, request.unsignedTransaction.size,
        admission, commitment, signatureBuffer, raw, hash, signer)
      val status = (packed ushr 32).toInt(); val written = packed.toInt()
      if (status != 0 || written !in 1..1024 || !admissionIsCurrent()) return settle(AndroidErc20TransferTerminal.Invalid)
      val recovered = outputBytes(signer, 20)
      if (!recovered.contentEquals(request.admission.signer)) return settle(AndroidErc20TransferTerminal.Invalid)
      settle(AndroidErc20TransferTerminal.Signed(AndroidErc20TransferSignedEvidence(outputBytes(raw, written), outputBytes(hash, 32), recovered)))
    } finally { encodedAdmission.fill(0); signature.fill(0); wipe(transaction); wipe(admission); wipe(signatureBuffer); wipe(commitment); wipe(raw); wipe(hash); wipe(signer) }
  }

  private fun ready(nowMs: Long): AndroidErc20TransferTerminal? {
    if (terminal != null) return terminal
    if (nowMs >= request.expiresAtMs) return settle(AndroidErc20TransferTerminal.Expired)
    if (!admissionIsCurrent()) return settle(AndroidErc20TransferTerminal.Interrupted)
    if (facts == null || !acknowledgements.containsAll(request.warnings)) return AndroidErc20TransferTerminal.Invalid
    return null
  }
  private fun settle(value: AndroidErc20TransferTerminal): AndroidErc20TransferTerminal { terminal ?: run { terminal = value; clear() }; return terminal!! }
  private fun clear() { facts?.reviewCommitment?.fill(0); facts = null; acknowledgements.clear(); request.unsignedTransaction.fill(0) }

  private fun decode(bytes: ByteArray): AndroidErc20TransferReviewFacts? {
    if (bytes.size != 344 || bytes[296].toInt() != 1 || bytes.copyOfRange(297, 344).any { it != 0.toByte() }) return null
    val chain = word(bytes, 0); val priority = word(bytes, 64); val maximum = word(bytes, 96); val gas = word(bytes, 128)
    val token = bytes.copyOfRange(160, 180); val recipient = bytes.copyOfRange(180, 200); val amount = word(bytes, 200)
    val commitment = bytes.copyOfRange(264, 296)
    if (chain != request.admission.chainId || priority > maximum || gas.signum() <= 0 || !token.contentEquals(request.admission.tokenContract) ||
      !recipient.contentEquals(request.recipient) || amount != request.amount || amount.signum() <= 0 || request.admission.tokenDecimals !in 0..255 ||
      !request.preflightReviewFingerprint.contentEquals(request.admission.preflightReviewFingerprint) ||
      gas.multiply(maximum) != request.maximumNativeFee || request.maximumNativeFee.signum() < 0 ||
      request.tokenBalanceAfter.signum() < 0 || request.nativeBalanceAfter.signum() < 0 || commitment.all { it == 0.toByte() }
    ) return null
    return AndroidErc20TransferReviewFacts(token, recipient, amount, request.admission.tokenDecimals, request.maximumNativeFee,
      request.tokenBalanceAfter, request.nativeBalanceAfter, request.expiresAtMs, request.provenance, request.warnings, commitment)
  }

  internal fun decodeAnalysisForTest(bytes: ByteArray): AndroidErc20TransferReviewFacts? = decode(bytes)
  internal fun injectReviewedFactsForTest(value: AndroidErc20TransferReviewFacts) { facts = value }
}

private fun word(value: BigInteger): ByteArray = value.toByteArray().let { encoded ->
  if (encoded.size > 33 || value.signum() < 0) throw IllegalArgumentException("not uint256")
  val unsigned = if (encoded.size == 33) encoded.copyOfRange(1, 33) else encoded
  ByteArray(32).also { unsigned.copyInto(it, 32 - unsigned.size) }
}
private fun word(bytes: ByteArray, offset: Int): BigInteger = BigInteger(1, bytes.copyOfRange(offset, offset + 32))
private fun direct(bytes: ByteArray): ByteBuffer = ByteBuffer.allocateDirect(bytes.size).apply { put(bytes); flip() }
private fun outputBytes(buffer: ByteBuffer, length: Int): ByteArray = ByteArray(length).also { buffer.duplicate().apply { position(0); limit(length) }.get(it) }
private fun wipe(buffer: ByteBuffer) { buffer.duplicate().apply { position(0); limit(capacity()); while (hasRemaining()) put(0.toByte()) } }
