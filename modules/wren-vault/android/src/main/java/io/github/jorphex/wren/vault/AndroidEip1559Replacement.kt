package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.nio.ByteBuffer

/**
 * Native-only replacement-review boundary. It is intentionally not wired into product execution:
 * this controller can return signed bytes for qualification review evidence only, always marked
 * `broadcastable = false`; a later application path must separately admit/re-submit them.
 */
internal object AndroidEip1559ReplacementLaunchGate {
  val enabled: Boolean = AndroidBuildCapabilities.eip1559ReplacementSigningEnabled
  fun rejectsBeforeParse(): Boolean = !enabled
}

internal enum class AndroidEip1559ReplacementKind(val wireCode: Int, val label: String) {
  SPEED_UP(0, "Speed up"), CANCEL(1, "Cancel")
}

/** Public selected-account tuple, rebound to the current reconciliation publication before UI. */
internal data class AndroidEip1559ReplacementSigner(
  val vaultId: String,
  val accountType: String,
  val address: String,
  val derivationPath: String?,
) {
  fun admittedSigner() = AndroidAdmittedSigner(vaultId, accountType, address.lowercase(), derivationPath)
}

internal data class AndroidEip1559ReplacementAdmission(
  val signer: ByteArray,
  val chainId: BigInteger,
  val configFingerprint: ByteArray,
  val intentFingerprint: ByteArray,
) {
  fun encode(): ByteArray? {
    if (signer.size != 20 || signer.all { it == 0.toByte() } || chainId.signum() <= 0 ||
      configFingerprint.size != 32 || intentFingerprint.size != 32 ||
      configFingerprint.all { it == 0.toByte() } || intentFingerprint.all { it == 0.toByte() }
    ) return null
    return ByteArray(116).also { output ->
      signer.copyInto(output, 0)
      word(chainId).copyInto(output, 20)
      configFingerprint.copyInto(output, 52)
      intentFingerprint.copyInto(output, 84)
    }
  }
}

/** The JS parser retains no trusted display facts: RLP-derived calldata is extracted after core review. */
internal data class AndroidEip1559ReplacementRequest(
  val operationId: String,
  val kind: AndroidEip1559ReplacementKind,
  val signer: AndroidEip1559ReplacementSigner,
  val signedParent: ByteArray,
  val declaredParentHash: ByteArray,
  val replacementUnsigned: ByteArray,
  val candidatesFrame: ByteArray,
  val admission: AndroidEip1559ReplacementAdmission,
  val configFingerprintHex: String,
  val additionalL1Fee: BigInteger?,
  val observedAtMs: Long,
  val expiresAtMs: Long,
) {
  fun clear() {
    signedParent.fill(0); declaredParentHash.fill(0); replacementUnsigned.fill(0); candidatesFrame.fill(0)
    admission.signer.fill(0); admission.configFingerprint.fill(0); admission.intentFingerprint.fill(0)
  }
}

/**
 * Strict public bridge parser. The core remains the authority for RLP, exact same-nonce
 * candidates, Keccak ordering, fee floors, parent signature, and every call relationship.
 */
internal object AndroidEip1559ReplacementRequestParser {
  fun parse(value: Map<String, Any?>, nowMs: Long): AndroidEip1559ReplacementRequest? {
    if (value.keys != ROOT_KEYS || value["kind"] != "eip1559Replacement" ||
      value["phase"] != "eip1559-replacement-signing-request" ||
      value["profile"] != "eip1559-replacement-type2-v1" || value["confirmable"] != false
    ) return null
    val operationId = value["operationId"] as? String ?: return null
    if (!OPERATION_ID.matches(operationId)) return null
    val kind = when (value["replacementKind"]) {
      "speed-up" -> AndroidEip1559ReplacementKind.SPEED_UP
      "cancel" -> AndroidEip1559ReplacementKind.CANCEL
      else -> return null
    }
    val signerValue = value["signer"] as? Map<*, *> ?: return null
    val signerKeys = if (signerValue["type"] == "seed") SIGNER_SEED_KEYS else SIGNER_PRIVATE_KEY_KEYS
    val signerRecord = record(signerValue, signerKeys) ?: return null
    val address = signerRecord["address"] as? String ?: return null
    if (!ADDRESS.matches(address) || address.substring(2).all { it == '0' }) return null
    val signerBytes = decodeHex(address) ?: return null
    val signer = signer(signerRecord, address) ?: return null
    val chain = record(value["chain"], CHAIN_KEYS) ?: return null
    val chainId = (chain["id"] as? String)?.takeIf(CHAIN::matches)?.substringAfter(':')
      ?.let { runCatching { BigInteger(it) }.getOrNull() } ?: return null
    if (chainId.signum() <= 0 || chainId.bitLength() > 256 || chain["name"] !is String ||
      (chain["name"] as String).isBlank() || chain["testnet"] !is Boolean
    ) return null
    val parent = record(value["parent"], PARENT_KEYS) ?: return null
    val replacement = record(value["replacement"], REPLACEMENT_KEYS) ?: return null
    val signedParent = hexType2(parent["signedSerialized"], MAX_SIGNED_BYTES) ?: return null
    val declaredParentHash = (parent["hash"] as? String)?.takeIf(HASH::matches)?.let(::decodeHex)
      ?: return null
    val replacementUnsigned = hexType2(replacement["unsignedSerialized"], MAX_UNSIGNED_BYTES) ?: return null
    val candidateValues = value["candidates"] as? List<*> ?: return null
    if (candidateValues.size !in 1..32) return null
    val candidateBytes = ArrayList<ByteArray>(candidateValues.size)
    for (candidate in candidateValues) {
      val record = record(candidate, CANDIDATE_KEYS) ?: return null
      candidateBytes += hexType2(record["unsignedSerialized"], MAX_UNSIGNED_BYTES) ?: return null
    }
    val parsedAdditionalFee = additionalFee(
      value["additionalFee"], chainId, candidateBytes, replacementUnsigned,
    ) ?: return null
    val additionalL1Fee = parsedAdditionalFee.takeIf { chainId == BASE_CHAIN_ID }
    val config = (value["configFingerprint"] as? String)?.takeIf(HASH::matches)?.let(::decodeHex) ?: return null
    val intent = (value["intentFingerprint"] as? String)?.takeIf(HASH::matches)?.let(::decodeHex) ?: return null
    val observedAt = safeTime(value["observedAtMs"] as? Number) ?: return null
    val expiresAt = safeTime(value["evidenceExpiresAtMs"] as? Number) ?: return null
    if (observedAt > nowMs || expiresAt <= observedAt || expiresAt - observedAt > MAX_TTL_MS) return null
    val frameLength = 1 + candidateBytes.sumOf { 2 + it.size }
    if (frameLength > MAX_CANDIDATE_FRAME_BYTES) return null
    val frame = ByteBuffer.allocate(frameLength).apply {
      put(candidateBytes.size.toByte())
      candidateBytes.forEach { bytes -> putShort(bytes.size.toShort()); put(bytes) }
    }.array()
    candidateBytes.forEach { it.fill(0) }
    return AndroidEip1559ReplacementRequest(
      operationId, kind, signer, signedParent, declaredParentHash, replacementUnsigned, frame,
      AndroidEip1559ReplacementAdmission(signerBytes, chainId, config, intent),
      value["configFingerprint"] as String, additionalL1Fee, observedAt, expiresAt,
    )
  }

  private fun additionalFee(
    value: Any?,
    chainId: BigInteger,
    candidates: List<ByteArray>,
    replacement: ByteArray,
  ): BigInteger? {
    if (chainId != BASE_CHAIN_ID) {
      val none = record(value, setOf("kind")) ?: return null
      return if (none["kind"] == "none") BigInteger.ZERO else null
    }
    val fee = record(value, ADDITIONAL_FEE_KEYS) ?: return null
    if (fee["kind"] != "op-stack-l1-fee" || fee["oracle"] != BASE_GAS_PRICE_ORACLE) return null
    val feeCandidates = fee["candidates"] as? List<*> ?: return null
    if (feeCandidates.size != candidates.size) return null
    val matched = BooleanArray(candidates.size)
    feeCandidates.forEach { item ->
      val record = record(item, ADDITIONAL_FEE_ENTRY_KEYS) ?: return null
      val unsigned = hexType2(record["unsignedTransaction"], MAX_UNSIGNED_BYTES) ?: return null
      val index = candidates.indices.singleOrNull { candidateIndex ->
        !matched[candidateIndex] && unsigned.contentEquals(candidates[candidateIndex])
      }
      unsigned.fill(0)
      if (index == null || decimalUInt256(record["l1Fee"]) == null) return null
      matched[index] = true
    }
    val replacementFee = record(fee["replacement"], ADDITIONAL_FEE_ENTRY_KEYS) ?: return null
    val replacementBytes = hexType2(replacementFee["unsignedTransaction"], MAX_UNSIGNED_BYTES) ?: return null
    val matches = replacementBytes.contentEquals(replacement)
    replacementBytes.fill(0)
    if (!matches) return null
    return decimalUInt256(replacementFee["l1Fee"])
  }

  private fun decimalUInt256(value: Any?): BigInteger? {
    val text = value as? String ?: return null
    if (!DECIMAL.matches(text)) return null
    return runCatching { BigInteger(text) }.getOrNull()?.takeIf { it.signum() >= 0 && it.bitLength() <= 256 }
  }

  private fun signer(value: Map<String, Any?>, address: String): AndroidEip1559ReplacementSigner? {
    val vaultId = value["vaultId"] as? String ?: return null
    if (!VAULT_ID.matches(vaultId)) return null
    val accountType = value["type"] as? String
    if (accountType != "seed" && accountType != "private-key") return null
    val path = value["derivationPath"]
    if ((accountType == "seed" && (path !is String || !CANONICAL_PATH.matches(path))) ||
      (accountType == "private-key" && value.containsKey("derivationPath"))
    ) return null
    val expectedId = "local:$vaultId:${address.lowercase()}"
    if (value["id"] != expectedId) return null
    return AndroidEip1559ReplacementSigner(vaultId, accountType, address, path as String?)
  }
  private fun hexType2(value: Any?, maximum: Int): ByteArray? {
    val text = value as? String ?: return null
    if (text.length !in 4..(2 + maximum * 2) || text.length % 2 != 0 || !TYPE2.matches(text)) return null
    return decodeHex(text)
  }
  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return raw as Map<String, Any?>
  }
  private fun decodeHex(value: String): ByteArray? = try {
    if (!value.startsWith("0x") || value.length % 2 != 0) null else ByteArray((value.length - 2) / 2) {
      value.substring(2 + it * 2, 4 + it * 2).toInt(16).toByte()
    }
  } catch (_: NumberFormatException) { null }
  private fun safeTime(value: Number?): Long? = value?.toLong()?.takeIf { it >= 0 && it <= MAX_TIME_MS && it.toDouble() == value.toDouble() }

  private val ROOT_KEYS = setOf("kind", "phase", "profile", "confirmable", "operationId", "replacementKind", "signer", "chain", "parent", "replacement", "candidates", "additionalFee", "configFingerprint", "intentFingerprint", "observedAtMs", "evidenceExpiresAtMs")
  private val SIGNER_SEED_KEYS = setOf("id", "type", "address", "vaultId", "derivationPath")
  private val SIGNER_PRIVATE_KEY_KEYS = setOf("id", "type", "address", "vaultId")
  private val CHAIN_KEYS = setOf("id", "name", "testnet")
  private val PARENT_KEYS = setOf("signedSerialized", "hash")
  private val REPLACEMENT_KEYS = setOf("unsignedSerialized")
  // Do not carry a display/domain fingerprint over this bridge: the Rust boundary compares
  // Keccak256 of each exact unsigned envelope, orders it strictly, and binds that raw set.
  private val CANDIDATE_KEYS = setOf("unsignedSerialized")
  private val ADDITIONAL_FEE_KEYS = setOf("kind", "oracle", "candidates", "replacement")
  private val ADDITIONAL_FEE_ENTRY_KEYS = setOf("unsignedTransaction", "l1Fee")
  private val OPERATION_ID = Regex("txra:[0-9a-f]{32}")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val CANONICAL_PATH = Regex("m/(?:0|[1-9][0-9]*)'?/(?:0|[1-9][0-9]*)'?/(?:0|[1-9][0-9]*)'?/(?:0|[1-9][0-9]*)'?/(?:0|[1-9][0-9]*)'?")
  private val ADDRESS = Regex("0x[0-9a-fA-F]{40}")
  private val CHAIN = Regex("eip155:[1-9][0-9]{0,77}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val TYPE2 = Regex("0x02[0-9a-f]+")
  private val DECIMAL = Regex("(?:0|[1-9][0-9]*)")
  private val BASE_CHAIN_ID = BigInteger("8453")
  private const val BASE_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F"
  private const val MAX_UNSIGNED_BYTES = MAX_CONTRACT_CALL_TRANSACTION_BYTES
  private const val MAX_SIGNED_BYTES = MAX_CONTRACT_CALL_TRANSACTION_BYTES
  private const val MAX_CANDIDATE_FRAME_BYTES = 1 + 32 * (2 + MAX_UNSIGNED_BYTES)
  private const val MAX_TTL_MS = 60_000L
  private const val MAX_TIME_MS = 8_640_000_000_000_000L
}

internal data class AndroidEip1559ReplacementReviewFacts(
  val kind: AndroidEip1559ReplacementKind,
  val parentCalldataHex: String,
  val replacementCalldataHex: String,
  val parentPriorityFee: String,
  val parentMaxFee: String,
  val parentGasLimit: String,
  val parentDestination: String,
  val parentValue: String,
  val replacementPriorityFee: String,
  val replacementMaxFee: String,
  val replacementGasLimit: String,
  val replacementDestination: String,
  val replacementValue: String,
  val parentHash: ByteArray,
  val replacementDigest: ByteArray,
  val reviewCommitment: ByteArray,
  val candidateCommitment: ByteArray,
  val candidateCount: Int,
)

internal sealed interface AndroidEip1559ReplacementTerminal {
  data class Signed(val rawTransaction: ByteArray, val hash: ByteArray, val signer: ByteArray) : AndroidEip1559ReplacementTerminal {
    /** No constructor path can turn native review evidence into submission authority. */
    val broadcastable: Boolean = false
  }
  data object Rejected : AndroidEip1559ReplacementTerminal
  data object Expired : AndroidEip1559ReplacementTerminal
  data object Interrupted : AndroidEip1559ReplacementTerminal
  data object Invalid : AndroidEip1559ReplacementTerminal
}

/** Lifecycle/capture/final-admission state machine. It has no UI/broadcast owner. */
internal class AndroidEip1559ReplacementReviewController(
  private val request: AndroidEip1559ReplacementRequest,
  private val admissionIsCurrent: () -> Boolean,
) {
  private var facts: AndroidEip1559ReplacementReviewFacts? = null
  private var terminal: AndroidEip1559ReplacementTerminal? = null

  fun review(nowMs: Long): AndroidEip1559ReplacementReviewFacts? {
    if (ready(nowMs) != null) return null
    val admission = request.admission.encode() ?: return settle(AndroidEip1559ReplacementTerminal.Invalid).let { null }
    val parent = direct(request.signedParent); val replacement = direct(request.replacementUnsigned)
    val candidates = direct(request.candidatesFrame); val admissionBuffer = direct(admission); val output = ByteBuffer.allocateDirect(616)
    return try {
      val status = WrenCoreNative.analyzeEip1559Replacement(parent, request.signedParent.size, replacement,
        request.replacementUnsigned.size, admissionBuffer, request.kind.wireCode, candidates,
        request.candidatesFrame.size, output)
      if (status != 0) return settle(AndroidEip1559ReplacementTerminal.Invalid).let { null }
      decode(outputBytes(output, 616))?.also { decoded ->
        facts?.clear()
        facts = decoded
      }?.presentationCopy() ?: settle(AndroidEip1559ReplacementTerminal.Invalid).let { null }
    } finally { admission.fill(0); wipe(parent); wipe(replacement); wipe(candidates); wipe(admissionBuffer); wipe(output) }
  }

  fun reject() = settle(AndroidEip1559ReplacementTerminal.Rejected)
  fun interruptForLifecycle() = settle(AndroidEip1559ReplacementTerminal.Interrupted)
  /** Screen capture interrupts the review before authentication or finalization. */
  fun interruptForCapture() = settle(AndroidEip1559ReplacementTerminal.Interrupted)

  /** The flow owns this after terminal resolution; no review fact survives a settled session. */
  fun clear() {
    facts?.clear()
    facts = null
    (terminal as? AndroidEip1559ReplacementTerminal.Signed)?.let {
      it.rawTransaction.fill(0)
      it.hash.fill(0)
      it.signer.fill(0)
    }
    terminal = null
    request.clear()
  }

  fun finalize(nowMs: Long, signature: ByteArray): AndroidEip1559ReplacementTerminal {
    ready(nowMs)?.let { signature.fill(0); return it }
    val review = facts ?: run { signature.fill(0); return settle(AndroidEip1559ReplacementTerminal.Invalid) }
    val admission = request.admission.encode() ?: run { signature.fill(0); return settle(AndroidEip1559ReplacementTerminal.Invalid) }
    val parent = direct(request.signedParent); val replacement = direct(request.replacementUnsigned); val candidates = direct(request.candidatesFrame)
    val admissionBuffer = direct(admission); val commitment = direct(review.reviewCommitment); val signatureBuffer = direct(signature)
    val raw = ByteBuffer.allocateDirect(
      (request.replacementUnsigned.size + 80).coerceAtMost(MAX_CONTRACT_CALL_TRANSACTION_BYTES),
    )
    val hash = ByteBuffer.allocateDirect(32); val signer = ByteBuffer.allocateDirect(20)
    return try {
      val packed = WrenCoreNative.finalizeEip1559Replacement(parent, request.signedParent.size, replacement,
        request.replacementUnsigned.size, admissionBuffer, request.kind.wireCode, candidates,
        request.candidatesFrame.size, commitment, signatureBuffer, raw, hash, signer)
      val status = (packed ushr 32).toInt(); val written = packed.toInt()
      if (status != 0 || written !in 1..raw.capacity() || !admissionIsCurrent()) return settle(AndroidEip1559ReplacementTerminal.Invalid)
      val recovered = outputBytes(signer, 20)
      if (!recovered.contentEquals(request.admission.signer)) return settle(AndroidEip1559ReplacementTerminal.Invalid)
      settle(AndroidEip1559ReplacementTerminal.Signed(outputBytes(raw, written), outputBytes(hash, 32), recovered))
    } finally {
      admission.fill(0); signature.fill(0); wipe(parent); wipe(replacement); wipe(candidates); wipe(admissionBuffer)
      wipe(commitment); wipe(signatureBuffer); wipe(raw); wipe(hash); wipe(signer)
    }
  }

  private fun ready(nowMs: Long): AndroidEip1559ReplacementTerminal? {
    terminal?.let { return it }
    if (nowMs >= request.expiresAtMs) return settle(AndroidEip1559ReplacementTerminal.Expired)
    if (!admissionIsCurrent()) return settle(AndroidEip1559ReplacementTerminal.Interrupted)
    return null
  }
  private fun settle(value: AndroidEip1559ReplacementTerminal): AndroidEip1559ReplacementTerminal {
    if (terminal == null) { terminal = value; if (value !is AndroidEip1559ReplacementTerminal.Signed) request.clear() }
    return terminal!!
  }
  private fun decode(bytes: ByteArray): AndroidEip1559ReplacementReviewFacts? {
    if (bytes.size != 616 || bytes[614].toInt() != 1 || bytes[615].toInt() != 0 ||
      bytes[612].toInt() != request.kind.wireCode || bytes[613].toInt() !in 1..32
    ) return null
    // The data is parsed from the exact core-admitted wire after analysis. This avoids displaying
    // an untrusted bridge copy while retaining every parent calldata byte for the native screen.
    val parentData = type2Calldata(request.signedParent, 12) ?: return null
    val replacementData = type2Calldata(request.replacementUnsigned, 9) ?: return null
    val parentHash = bytes.copyOfRange(0, 32)
    if (!parentHash.contentEquals(request.declaredParentHash)) {
      parentHash.fill(0)
      return null
    }
    return AndroidEip1559ReplacementReviewFacts(
      request.kind, hex(parentData), hex(replacementData),
      decimalWord(bytes, 244), decimalWord(bytes, 276), decimalWord(bytes, 308), destinationLabel(bytes.copyOfRange(340, 360)), decimalWord(bytes, 360),
      decimalWord(bytes, 428), decimalWord(bytes, 460), decimalWord(bytes, 492), destinationLabel(bytes.copyOfRange(524, 544)), decimalWord(bytes, 544),
      parentHash, bytes.copyOfRange(64, 96), bytes.copyOfRange(96, 128), bytes.copyOfRange(128, 160), bytes[613].toInt(),
    )
  }

  private fun destinationLabel(bytes: ByteArray): String =
    if (bytes.all { it == 0.toByte() }) "Contract deployment" else hex(bytes)
}

internal fun AndroidEip1559ReplacementReviewFacts.sameAs(other: AndroidEip1559ReplacementReviewFacts): Boolean =
  kind == other.kind && parentCalldataHex == other.parentCalldataHex &&
    replacementCalldataHex == other.replacementCalldataHex && parentHash.contentEquals(other.parentHash) &&
    replacementDigest.contentEquals(other.replacementDigest) && reviewCommitment.contentEquals(other.reviewCommitment) &&
    candidateCommitment.contentEquals(other.candidateCommitment) && candidateCount == other.candidateCount

/**
 * The controller keeps one private analysis for finalization. Review callers
 * receive independent public facts so a post-auth reanalysis can wipe and
 * replace the controller-owned arrays without zeroing the facts being
 * compared or displayed.
 */
internal fun AndroidEip1559ReplacementReviewFacts.presentationCopy(): AndroidEip1559ReplacementReviewFacts =
  copy(
    parentHash = parentHash.copyOf(),
    replacementDigest = replacementDigest.copyOf(),
    reviewCommitment = reviewCommitment.copyOf(),
    candidateCommitment = candidateCommitment.copyOf(),
  )

internal fun AndroidEip1559ReplacementReviewFacts.clear() {
  parentHash.fill(0); replacementDigest.fill(0); reviewCommitment.fill(0); candidateCommitment.fill(0)
}

/** Extract field eight only after Rust has accepted canonical type-2 bytes. */
private fun type2Calldata(bytes: ByteArray, fieldCount: Int): ByteArray? {
  if (bytes.firstOrNull()?.toInt() != 2) return null
  val outer = rlp(bytes, 1) ?: return null
  if (!outer.list || outer.next != bytes.size) return null
  var offset = outer.dataOffset
  repeat(fieldCount) { index ->
    val item = rlp(bytes, offset) ?: return null
    if (index == 7) return if (!item.list) bytes.copyOfRange(item.dataOffset, item.dataOffset + item.length) else null
    offset = item.next
  }
  return null
}

private data class AndroidReplacementRlp(val list: Boolean, val dataOffset: Int, val length: Int, val next: Int)
private fun rlp(bytes: ByteArray, offset: Int): AndroidReplacementRlp? {
  if (offset !in bytes.indices) return null
  val first = bytes[offset].toInt() and 0xff
  if (first < 0x80) return AndroidReplacementRlp(false, offset, 1, offset + 1)
  val list = first >= 0xc0; val shortBase = if (list) 0xc0 else 0x80; val longBase = if (list) 0xf7 else 0xb7
  if (first <= longBase) { val length = first - shortBase; val data = offset + 1; return if (data + length <= bytes.size) AndroidReplacementRlp(list, data, length, data + length) else null }
  val lengthBytes = first - longBase
  if (lengthBytes !in 1..4 || offset + 1 + lengthBytes > bytes.size) return null
  var length = 0; repeat(lengthBytes) { length = (length shl 8) or (bytes[offset + 1 + it].toInt() and 0xff) }
  val data = offset + 1 + lengthBytes
  return if (length >= 56 && data + length <= bytes.size) AndroidReplacementRlp(list, data, length, data + length) else null
}

private fun word(value: BigInteger): ByteArray = value.toByteArray().let { encoded ->
  val unsigned = if (encoded.size == 33) encoded.copyOfRange(1, 33) else encoded
  ByteArray(32).also { unsigned.copyInto(it, 32 - unsigned.size) }
}
private fun direct(bytes: ByteArray): ByteBuffer = ByteBuffer.allocateDirect(bytes.size.coerceAtLeast(1)).apply { put(bytes); flip() }
private fun outputBytes(buffer: ByteBuffer, length: Int): ByteArray = ByteArray(length).also { buffer.duplicate().apply { position(0); limit(length) }.get(it) }
private fun wipe(buffer: ByteBuffer) = AndroidByteBufferWiper.wipe(buffer)
private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) { append("0x"); bytes.forEach { append("%02x".format(it.toInt() and 0xff)) } }
private fun decimalWord(bytes: ByteArray, offset: Int): String = BigInteger(1, bytes.copyOfRange(offset, offset + 32)).toString()
