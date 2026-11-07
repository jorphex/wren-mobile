package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import kotlin.math.abs

/**
 * Boundary validation for an eth_signTypedData_v4 request.  This deliberately accepts no
 * caller-provided digest, review, or risk information: all of those are derived by Rust below.
 */
internal data class AndroidEip712V4Request(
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
  val typedDataHex: String,
  val typedDataBytes: ByteArray,
)

internal object AndroidEip712V4RequestParser {
  fun parse(value: Map<String, Any?>, nowSeconds: Long): AndroidEip712V4Request? {
    if (value.keys != REQUEST_KEYS || value["kind"] != "eip712V4") return null
    val identity = (value["identity"] as? String)?.takeIf { IDENTITY.matches(it) && it.length in 1..256 }
      ?: return null
    val vaultId = (value["vaultId"] as? String)?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?: return null
    val accountType = (value["accountType"] as? String)?.takeIf { it == "seed" || it == "private-key" }
      ?: return null
    val derivationPath = value["derivationPath"]
    if (
      (accountType == "seed" && (derivationPath !is String || !canonicalPath(derivationPath))) ||
      (accountType == "private-key" && derivationPath != null)
    ) return null
    val address = (value["address"] as? String)?.takeIf(ADDRESS::matches) ?: return null
    val addressBytes = decodeHex(address) ?: return null
    val chainId = (value["chainId"] as? String)?.takeIf(::canonicalChain) ?: return null
    val expiresAt = safeLong(value["expiresAt"] as? Number) ?: return null
    if (expiresAt <= 0 || (expiresAt > nowSeconds && expiresAt - nowSeconds > MAX_TTL_SECONDS)) return null
    val requesterLabel = (value["requesterLabel"] as? String)?.takeIf(::canonicalRequesterLabel)
      ?: return null
    val requesterUrl = when (val raw = value["requesterUrl"]) {
      null -> null
      is String -> raw.takeIf(::canonicalRequesterUrl) ?: return null
      else -> return null
    }
    val typedDataHex = (value["typedDataHex"] as? String)?.takeIf(::canonicalTypedDataHex)
      ?: return null
    val typedDataBytes = decodeHex(typedDataHex) ?: return null
    // Rust validates JSON semantics. Decode here too so malformed UTF-8 never reaches UI or JNI.
    if (!wellFormedUtf8(typedDataBytes)) return null
    return AndroidEip712V4Request(
      identity, vaultId, accountType, address, addressBytes, derivationPath as String?, chainId,
      expiresAt, requesterLabel, requesterUrl, typedDataHex, typedDataBytes,
    )
  }

  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { it in -MAX_SAFE_INTEGER..MAX_SAFE_INTEGER }
    is Float, is Double -> value.toDouble().takeIf {
      it.isFinite() && abs(it) <= MAX_SAFE_INTEGER.toDouble() && it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }

  private fun canonicalChain(value: String): Boolean {
    val digits = CHAIN.matchEntire(value)?.groupValues?.getOrNull(1) ?: return false
    if (digits.length > 78) return false
    return try { BigInteger(digits) <= MAX_CHAIN } catch (_: NumberFormatException) { false }
  }

  private fun canonicalPath(value: String): Boolean {
    if (value.length !in 3..128 || !value.startsWith("m/")) return false
    return value.substring(2).split('/').all { part ->
      val match = SEGMENT.matchEntire(part) ?: return@all false
      (match.groupValues[1].toLongOrNull() ?: return@all false) <= 0x7fff_ffffL
    }
  }

  private fun canonicalRequesterLabel(value: String): Boolean {
    if (value.length !in 1..80 || value.first() == ' ' || value.last() == ' ') return false
    var lastSpace = false
    var i = 0
    while (i < value.length) {
      val point = value.codePointAt(i)
      if (point <= 0x1f || point in 0x7f..0x9f || Character.getType(point) == Character.FORMAT.toInt()) return false
      val space = point == 0x20
      if ((Character.isWhitespace(point) || Character.isSpaceChar(point)) && !space) return false
      if (space && lastSpace) return false
      lastSpace = space
      i += Character.charCount(point)
    }
    return true
  }

  private fun canonicalRequesterUrl(value: String): Boolean {
    if (value.length !in 1..2048 || !wellFormedUnicode(value)) return false
    return try {
      val uri = URI(value)
      (uri.scheme == "https" || uri.scheme == "http") && !uri.host.isNullOrEmpty() &&
        uri.host == uri.host.lowercase() && uri.userInfo == null && uri.rawPath.isNotEmpty() &&
        uri.normalize() == uri && uri.toASCIIString() == value &&
        !((uri.scheme == "https" && uri.port == 443) || (uri.scheme == "http" && uri.port == 80))
    } catch (_: Exception) { false }
  }

  private fun canonicalTypedDataHex(value: String): Boolean =
    value.startsWith("0x") && value.length in 2..(2 + MAX_PAYLOAD * 2) && value.length % 2 == 0 &&
      value.substring(2).all { it in '0'..'9' || it in 'a'..'f' }

  private fun decodeHex(value: String): ByteArray? {
    if (!value.startsWith("0x") || value.length % 2 != 0) return null
    return ByteArray((value.length - 2) / 2).also { output ->
      for (i in output.indices) {
        val high = value[i * 2 + 2].digitToIntOrNull(16) ?: return null
        val low = value[i * 2 + 3].digitToIntOrNull(16) ?: return null
        output[i] = ((high shl 4) or low).toByte()
      }
    }
  }

  private fun wellFormedUtf8(value: ByteArray): Boolean = try {
    StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
      .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(value))
    true
  } catch (_: Exception) { false }

  private fun wellFormedUnicode(value: String): Boolean {
    var i = 0
    while (i < value.length) {
      if (Character.isHighSurrogate(value[i])) {
        if (i + 1 >= value.length || !Character.isLowSurrogate(value[i + 1])) return false
        i += 2
      } else {
        if (Character.isLowSurrogate(value[i])) return false
        i++
      }
    }
    return true
  }

  private val REQUEST_KEYS = setOf("kind", "identity", "vaultId", "accountType", "address", "derivationPath", "chainId", "expiresAt", "requesterLabel", "requesterUrl", "typedDataHex")
  private val IDENTITY = Regex("[A-Za-z0-9][A-Za-z0-9._:-]*")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val CHAIN = Regex("eip155:([1-9][0-9]*)")
  private val SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private val MAX_CHAIN = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private const val MAX_PAYLOAD = 32 * 1024
  private const val MAX_TTL_SECONDS = 15 * 60L
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
}

internal sealed interface AndroidEip712V4AnalysisResult {
  data class Ready(val analysis: AndroidEip712V4Analysis) : AndroidEip712V4AnalysisResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidEip712V4AnalysisResult
}

internal data class AndroidEip712V4Analysis(
  val reviewJson: ByteArray,
  val review: AndroidEip712Json.ObjectValue,
  val permit: AndroidEip712V4Authority?,
  val analysisBytes: ByteArray,
  val digest: ByteArray,
  val risks: Int,
)

/** Strict JNI ABI adapter. Every output is independently schema-checked before it is rendered. */
internal object AndroidEip712V4Analyzer {
  fun analyze(request: AndroidEip712V4Request): AndroidEip712V4AnalysisResult {
    val payload = direct(request.typedDataBytes)
    val chain = direct(request.chainId.toByteArray(StandardCharsets.UTF_8))
    val reviewOut = ByteBuffer.allocateDirect(MAX_REVIEW)
    val analysisOut = ByteBuffer.allocateDirect(ANALYSIS_LENGTH)
    return try {
      val packed = WrenCoreNative.analyzeEip712V4(payload, request.typedDataBytes.size, chain, request.chainId.length, reviewOut, analysisOut)
      val status = (packed ushr 32).toInt()
      val written = (packed and 0xffff_ffffL).toInt()
      if (status != CORE_OK || written !in 1..MAX_REVIEW) return AndroidEip712V4AnalysisResult.Failed(AndroidNativeCoreFailure(if (status == CORE_OK) CORE_INVALID_ARGUMENT else status))
      val block = ByteArray(ANALYSIS_LENGTH)
      analysisOut.duplicate().apply { position(0); limit(ANALYSIS_LENGTH) }.get(block)
      val risk = block[97].toInt() and 0xff
      if (block[96].toInt() != REVIEW_SCHEMA || block[98].toInt() != 0 || block[99].toInt() != 0 || risk and RISK_MASK.inv() != 0) {
        block.fill(0)
        return AndroidEip712V4AnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      }
      val reviewBytes = ByteArray(written)
      reviewOut.duplicate().apply { position(0); limit(written) }.get(reviewBytes)
      val reviewString = try {
        StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(reviewBytes)).toString()
      } catch (_: Exception) { null }
      val review = reviewString?.let { AndroidEip712ReviewSchema.parse(it, request.address) } ?: run {
        reviewBytes.fill(0); block.fill(0)
        return AndroidEip712V4AnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      }
      val digest = block.copyOfRange(64, 96)
      AndroidEip712V4AnalysisResult.Ready(AndroidEip712V4Analysis(reviewBytes, review.root, review.permit, block, digest, risk))
    } catch (_: RuntimeException) {
      AndroidEip712V4AnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally {
      wipe(payload); wipe(chain); wipe(reviewOut); wipe(analysisOut)
    }
  }

  fun same(first: AndroidEip712V4Analysis, second: AndroidEip712V4Analysis): Boolean =
    first.reviewJson.contentEquals(second.reviewJson) && first.analysisBytes.contentEquals(second.analysisBytes)

  fun clear(analysis: AndroidEip712V4Analysis) {
    analysis.reviewJson.fill(0); analysis.analysisBytes.fill(0); analysis.digest.fill(0)
  }

  private fun direct(bytes: ByteArray): ByteBuffer = ByteBuffer.allocateDirect(bytes.size.coerceAtLeast(1)).apply { put(bytes); flip() }
  private fun wipe(buffer: ByteBuffer) = AndroidByteBufferWiper.wipe(buffer)
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
  private const val ANALYSIS_LENGTH = 100
  private const val MAX_REVIEW = 256 * 1024
  private const val REVIEW_SCHEMA = 2
  private const val RISK_MASK = 0x1f
}

/** Minimal duplicate-key rejecting JSON parser used only for the Rust-produced review document. */
internal sealed interface AndroidEip712Json {
  data class ObjectValue(val entries: List<Pair<String, AndroidEip712Json>>) : AndroidEip712Json {
    fun get(name: String): AndroidEip712Json? = entries.firstOrNull { it.first == name }?.second
    fun keys(): Set<String> = entries.mapTo(linkedSetOf()) { it.first }
  }
  data class ArrayValue(val values: List<AndroidEip712Json>) : AndroidEip712Json
  data class StringValue(val value: String) : AndroidEip712Json
  data class NumberValue(val value: String) : AndroidEip712Json
  data class BooleanValue(val value: Boolean) : AndroidEip712Json
  data object NullValue : AndroidEip712Json
}

internal enum class AndroidEip712AuthorityRisk(val wireName: String?) {
  TOKEN_SPEND_AUTHORITY("token-spend-authority"),
  TOKEN_TRANSFER_AUTHORITY("token-transfer-authority"),
  MAXIMUM_AMOUNT("maximum-amount"),
  UNLIMITED_ALLOWANCE("unlimited-allowance"),
  EXPIRED(null),
  NOT_YET_VALID(null),
  INVALID_WINDOW(null),
  NONCANONICAL_PERMIT2_CONTRACT("noncanonical-permit2-contract"),
  ZERO_SPENDER("zero-spender"),
}

internal sealed interface AndroidEip712V4Authority {
  val verifyingContract: String
  val domainChainId: String
  val structuralRisks: List<AndroidEip712AuthorityRisk>
  fun admitsSigner(address: String): Boolean
}

internal data class AndroidEip2612PermitAuthority(
  val owner: String,
  val spender: String,
  val value: String,
  val nonce: String,
  val deadline: String,
  override val verifyingContract: String,
  override val domainChainId: String,
  val grantsAuthority: Boolean,
  val maximumAmount: Boolean,
  override val structuralRisks: List<AndroidEip712AuthorityRisk>,
) : AndroidEip712V4Authority {
  override fun admitsSigner(address: String): Boolean = owner == address
}

internal data class AndroidDaiPermitAuthority(
  val holder: String,
  val spender: String,
  val nonce: String,
  val expiry: String,
  val unboundedExpiry: Boolean,
  val allowed: Boolean,
  override val verifyingContract: String,
  override val domainChainId: String,
  val grantsAuthority: Boolean,
  val unlimitedAllowance: Boolean,
  override val structuralRisks: List<AndroidEip712AuthorityRisk>,
) : AndroidEip712V4Authority {
  override fun admitsSigner(address: String): Boolean = holder == address
}

internal data class AndroidPermit2Permission(
  val token: String,
  val amount: String,
  val expiration: String?,
  val nonce: String?,
)

internal data class AndroidPermit2Authority(
  val kind: String,
  val primaryType: String,
  override val verifyingContract: String,
  override val domainChainId: String,
  val canonicalContract: Boolean,
  val spender: String,
  val deadline: String,
  val permissions: List<AndroidPermit2Permission>,
  val batch: Boolean,
  val witness: Boolean,
  val grantsAuthority: Boolean,
  val maximumAmount: Boolean,
  override val structuralRisks: List<AndroidEip712AuthorityRisk>,
  val nonce: String?,
  val witnessHash: String?,
) : AndroidEip712V4Authority {
  // Permit2 has no owner field. The enclosing native admission binds the digest to the selected key.
  override fun admitsSigner(address: String): Boolean = ADDRESS.matches(address)

  private companion object { val ADDRESS = Regex("0x[0-9a-f]{40}") }
}

internal data class AndroidErc3009TransferAuthority(
  val kind: String,
  val primaryType: String,
  val from: String,
  val to: String,
  val value: String,
  val validAfter: String,
  val validBefore: String,
  val nonce: String,
  override val verifyingContract: String,
  override val domainChainId: String,
  val grantsAuthority: Boolean,
  val maximumAmount: Boolean,
  override val structuralRisks: List<AndroidEip712AuthorityRisk>,
) : AndroidEip712V4Authority {
  override fun admitsSigner(address: String): Boolean = from == address
}

internal data class AndroidErc3009CancelAuthority(
  val primaryType: String,
  val authorizer: String,
  val nonce: String,
  override val verifyingContract: String,
  override val domainChainId: String,
  override val structuralRisks: List<AndroidEip712AuthorityRisk> = emptyList(),
) : AndroidEip712V4Authority {
  override fun admitsSigner(address: String): Boolean = authorizer == address
}

internal data class AndroidEip712AuthorityVerdict(
  val expired: Boolean,
  val risks: List<AndroidEip712AuthorityRisk>,
)

internal data class AndroidEip712ReviewDocument(
  val root: AndroidEip712Json.ObjectValue,
  val permit: AndroidEip712V4Authority?,
)

/** Android owns the clock verdict. Rust owns the exact static authority projection. */
internal object AndroidEip712AuthorityPolicy {
  fun evaluate(authority: AndroidEip712V4Authority, nowSeconds: BigInteger): AndroidEip712AuthorityVerdict {
    require(nowSeconds.signum() >= 0)
    val expired = when (authority) {
      is AndroidEip2612PermitAuthority -> nowSeconds > BigInteger(authority.deadline)
      is AndroidDaiPermitAuthority -> !authority.unboundedExpiry && nowSeconds > BigInteger(authority.expiry)
      is AndroidPermit2Authority -> nowSeconds > BigInteger(authority.deadline) ||
        authority.permissions.any { permission ->
          permission.expiration?.let { nowSeconds > BigInteger(it) } == true
        }
      is AndroidErc3009TransferAuthority -> nowSeconds >= BigInteger(authority.validBefore)
      is AndroidErc3009CancelAuthority -> false
    }
    val notYetValid = authority is AndroidErc3009TransferAuthority &&
      nowSeconds <= BigInteger(authority.validAfter)
    val invalidWindow = authority is AndroidErc3009TransferAuthority &&
      BigInteger(authority.validAfter) >= BigInteger(authority.validBefore)
    val riskSet = authority.structuralRisks.toMutableSet()
    if (expired) riskSet += AndroidEip712AuthorityRisk.EXPIRED
    if (notYetValid) riskSet += AndroidEip712AuthorityRisk.NOT_YET_VALID
    if (invalidWindow) riskSet += AndroidEip712AuthorityRisk.INVALID_WINDOW
    val ordered = AndroidEip712AuthorityRisk.entries.filter(riskSet::contains)
    return AndroidEip712AuthorityVerdict(expired, ordered)
  }

  fun expiryBoundary(authority: AndroidEip712V4Authority): BigInteger? = when (authority) {
    is AndroidEip2612PermitAuthority -> BigInteger(authority.deadline).add(BigInteger.ONE)
    is AndroidDaiPermitAuthority -> if (authority.unboundedExpiry) null else BigInteger(authority.expiry).add(BigInteger.ONE)
    is AndroidPermit2Authority -> buildList {
      add(BigInteger(authority.deadline).add(BigInteger.ONE))
      authority.permissions.mapNotNullTo(this) { permission ->
        permission.expiration?.let { BigInteger(it).add(BigInteger.ONE) }
      }
    }.minOrNull()
    is AndroidErc3009TransferAuthority -> BigInteger(authority.validBefore)
    is AndroidErc3009CancelAuthority -> null
  }

  fun approvalLabel(authority: AndroidEip712V4Authority?): String =
    if (authority == null) "Sign typed data" else "Sign authorization"

  fun detailAcknowledgement(): String = "I reviewed every recognized authority detail above."

  private fun amountRow(activeChainId: String?, domainChainId: String, token: String, amount: String): Pair<String, String> =
    if (activeChainId == "eip155:$domainChainId") {
      AndroidReviewedTokenPresentationCatalog.amount(activeChainId, token, amount)
        ?.let { "Amount (catalog units)" to it } ?: ("Amount (base units)" to amount)
    } else "Amount (base units)" to amount

  fun reviewRows(authority: AndroidEip712V4Authority, activeChainId: String? = null): List<Pair<String, String>> = when (authority) {
    is AndroidEip2612PermitAuthority -> listOf(
      "Effect" to if (authority.grantsAuthority) "Grants the exact token allowance shown." else "Sets the token allowance to zero.",
      "Contract" to authority.verifyingContract, "Owner" to authority.owner,
      "Spender" to authority.spender, amountRow(activeChainId, authority.domainChainId, authority.verifyingContract, authority.value),
      "Deadline" to authority.deadline, "Nonce" to authority.nonce, "Domain chain" to authority.domainChainId,
    )
    is AndroidDaiPermitAuthority -> listOf(
      "Effect" to if (authority.allowed) "Grants an unlimited token allowance." else "Revokes the token allowance.",
      "Contract" to authority.verifyingContract, "Holder" to authority.holder,
      "Spender" to authority.spender, "Nonce" to authority.nonce,
      "Expiry" to if (authority.unboundedExpiry) "0 (no expiry)" else authority.expiry,
      "Unbounded expiry" to authority.unboundedExpiry.toString(),
      "Allowed" to authority.allowed.toString(), "Domain chain" to authority.domainChainId,
    )
    is AndroidPermit2Authority -> buildList {
      add("Effect" to if (authority.grantsAuthority) "Grants the exact Permit2 authority shown." else "Does not grant token authority.")
      add("Permit2 form" to authority.primaryType); add("Contract" to authority.verifyingContract)
      add("Canonical Permit2 contract" to authority.canonicalContract.toString()); add("Domain chain" to authority.domainChainId)
      add("Spender" to authority.spender)
      add("Batch" to authority.batch.toString())
      add("Witness" to if (authority.witness) "present (content hidden)" else "false")
      authority.permissions.forEachIndexed { index, permission ->
        val position = index + 1
        add("Permission $position token" to permission.token)
        val amount = amountRow(activeChainId, authority.domainChainId, permission.token, permission.amount)
        add("Permission $position ${amount.first.lowercase()}" to amount.second)
        permission.expiration?.let { add("Permission $position expiration" to it) }
        permission.nonce?.let { add("Permission $position nonce" to it) }
      }
      add("Signature deadline" to authority.deadline)
      authority.nonce?.let { add("Transfer nonce" to it) }
      authority.witnessHash?.let { add("Witness hash (only; witness content is hidden)" to it) }
    }
    is AndroidErc3009TransferAuthority -> listOf(
      "Effect" to if (authority.grantsAuthority) "Authorizes the exact token transfer shown." else "Authorizes a zero-amount transfer.",
      "Authorization form" to authority.primaryType, "Contract" to authority.verifyingContract,
      "Domain chain" to authority.domainChainId, "From" to authority.from, "To" to authority.to,
      amountRow(activeChainId, authority.domainChainId, authority.verifyingContract, authority.value), "Valid after" to authority.validAfter,
      "Valid before" to authority.validBefore, "Nonce" to authority.nonce,
    )
    is AndroidErc3009CancelAuthority -> listOf(
      "Effect" to "Revokes the exact authorization nonce shown. It grants no spending or transfer authority.",
      "Authorization form" to authority.primaryType, "Contract" to authority.verifyingContract,
      "Domain chain" to authority.domainChainId, "Authorizer" to authority.authorizer,
      "Nonce" to authority.nonce,
    )
  }

  fun riskAcknowledgement(risk: AndroidEip712AuthorityRisk): String = when (risk) {
    AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY -> "I understand this grants token spending authority."
    AndroidEip712AuthorityRisk.TOKEN_TRANSFER_AUTHORITY -> "I understand this grants token transfer authority."
    AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT -> "I understand this authorizes the maximum possible amount."
    AndroidEip712AuthorityRisk.UNLIMITED_ALLOWANCE -> "I understand this grants an unlimited allowance."
    AndroidEip712AuthorityRisk.EXPIRED -> "I understand an authorization time limit has passed."
    AndroidEip712AuthorityRisk.NOT_YET_VALID -> "I understand this transfer authorization is not valid yet."
    AndroidEip712AuthorityRisk.INVALID_WINDOW -> "I understand this authorization has no usable validity window."
    AndroidEip712AuthorityRisk.NONCANONICAL_PERMIT2_CONTRACT -> "I understand this is not the canonical Permit2 contract."
    AndroidEip712AuthorityRisk.ZERO_SPENDER -> "I understand the spender is the all-zero address."
  }

  fun warning(risk: AndroidEip712AuthorityRisk): String = when (risk) {
    AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY -> "Grants token spending authority."
    AndroidEip712AuthorityRisk.TOKEN_TRANSFER_AUTHORITY -> "Grants token transfer authority."
    AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT -> "Authorizes the maximum token amount."
    AndroidEip712AuthorityRisk.UNLIMITED_ALLOWANCE -> "Grants an unlimited token allowance."
    AndroidEip712AuthorityRisk.EXPIRED -> "An authorization deadline or validity window has passed."
    AndroidEip712AuthorityRisk.NOT_YET_VALID -> "This transfer authorization is not valid yet."
    AndroidEip712AuthorityRisk.INVALID_WINDOW -> "This authorization has no usable validity window."
    AndroidEip712AuthorityRisk.NONCANONICAL_PERMIT2_CONTRACT -> "The verifying contract is not canonical Permit2."
    AndroidEip712AuthorityRisk.ZERO_SPENDER -> "The spender is the zero address."
  }
}

/** Stable wall time advanced by elapsed realtime so a wall-clock edit cannot change the review. */
internal class AndroidEip712PermitClock(
  wallStartMillis: Long,
  monotonicStartMillis: Long,
  private val monotonicNowMillis: () -> Long,
) {
  private val wallStart = BigInteger.valueOf(wallStartMillis)
  private val monotonicStart = BigInteger.valueOf(monotonicStartMillis)

  init { require(wallStartMillis >= 0 && monotonicStartMillis >= 0) }

  fun nowSeconds(): BigInteger {
    val elapsed = BigInteger.valueOf(monotonicNowMillis()).subtract(monotonicStart).max(BigInteger.ZERO)
    return wallStart.add(elapsed).divide(MILLIS_PER_SECOND)
  }

  private companion object { val MILLIS_PER_SECOND: BigInteger = BigInteger.valueOf(1_000) }
}

internal enum class AndroidEip712FinalValidationVerdict { ALLOWED, EXPIRED, REJECTED }

/** Pure final gate used immediately beside the secret signing primitive. */
internal object AndroidEip712FinalValidationPolicy {
  fun evaluate(
    operationCancelled: Boolean,
    expiresAt: Long,
    nowSeconds: Long,
    finalValidation: () -> Boolean,
  ): AndroidEip712FinalValidationVerdict {
    if (expiresAt <= nowSeconds) return AndroidEip712FinalValidationVerdict.EXPIRED
    if (operationCancelled) return AndroidEip712FinalValidationVerdict.REJECTED
    return if (runCatching(finalValidation).getOrDefault(false)) {
      AndroidEip712FinalValidationVerdict.ALLOWED
    } else {
      AndroidEip712FinalValidationVerdict.REJECTED
    }
  }
}

internal object AndroidEip712ReviewSchema {
  fun parse(input: String, admittedOwner: String): AndroidEip712ReviewDocument? {
    return try {
    val parser = Parser(input)
    val root = parser.value()
    if (!parser.finished()) throw IllegalArgumentException()
    val objectValue = root as? AndroidEip712Json.ObjectValue ?: return null
    if (
      objectValue.keys() != ROOT_KEYS ||
      (objectValue.get("version") as? AndroidEip712Json.NumberValue)?.value != "2" ||
      !ADDRESS.matches(admittedOwner)
    ) return null
    val primary = (objectValue.get("primaryType") as? AndroidEip712Json.StringValue)?.value ?: return null
    val types = objectValue.get("types") as? AndroidEip712Json.ObjectValue ?: return null
    val domain = objectValue.get("domain") as? AndroidEip712Json.ObjectValue ?: return null
    val message = objectValue.get("message") as? AndroidEip712Json.ObjectValue ?: return null
    if (primary !in types.keys() || "EIP712Domain" !in types.keys() || !validTypes(types) || !validTree(domain) || !validTree(message)) return null
    val permit = parsePermit(objectValue.get("permit"), primary, types, domain, message, admittedOwner)
      ?: return null
    AndroidEip712ReviewDocument(objectValue, permit.authority)
    } catch (_: Exception) { null }
  }

  private data class ParsedPermit(val authority: AndroidEip712V4Authority?)
  private data class Permit2Shape(val allowance: Boolean, val batch: Boolean, val witness: Boolean)

  private fun parsePermit(
    candidate: AndroidEip712Json?,
    primary: String,
    types: AndroidEip712Json.ObjectValue,
    domain: AndroidEip712Json.ObjectValue,
    message: AndroidEip712Json.ObjectValue,
    admittedOwner: String,
  ): ParsedPermit? {
    val permit = candidate as? AndroidEip712Json.ObjectValue ?: return null
    val recognized = (permit.get("recognized") as? AndroidEip712Json.BooleanValue)?.value ?: return null
    val recognizedSchema = recognizedAuthorityShape(primary, types, domain)
    if (!recognized) {
      if (permit.keys() != UNRECOGNIZED_PERMIT_KEYS || recognizedSchema) return null
      return ParsedPermit(null)
    }

    val authority = permit.get("authority") as? AndroidEip712Json.ObjectValue ?: return null
    if (!recognizedSchema || permit.keys() != RECOGNIZED_PERMIT_KEYS) return null
    val parsed = when ((authority.get("kind") as? AndroidEip712Json.StringValue)?.value) {
      "eip2612-permit" -> parseEip2612(authority, primary, types, domain, message, admittedOwner)
      "dai-permit" -> parseDai(authority, primary, types, domain, message, admittedOwner)
      "permit2-allowance", "permit2-transfer" -> parsePermit2(authority, primary, types, domain, message)
      "erc3009-transfer", "erc3009-receive", "erc3009-cancel" ->
        parseErc3009(authority, primary, types, domain, message, admittedOwner)
      else -> null
    } ?: return null
    return ParsedPermit(parsed)
  }

  private fun parseEip2612(
    authority: AndroidEip712Json.ObjectValue,
    primary: String,
    types: AndroidEip712Json.ObjectValue,
    domain: AndroidEip712Json.ObjectValue,
    message: AndroidEip712Json.ObjectValue,
    admittedOwner: String,
  ): AndroidEip2612PermitAuthority? {
    if (
      primary != "Permit" || !matchesFields(types.get("Permit"), EIP2612_FIELDS) ||
      !standardTokenDomain(types) || authority.keys() != EIP2612_AUTHORITY_KEYS ||
      !versionOne(authority) || domain.keys() != TOKEN_DOMAIN_KEYS ||
      message.keys() != EIP2612_MESSAGE_KEYS || domain.get("name") !is AndroidEip712Json.StringValue ||
      domain.get("version") !is AndroidEip712Json.StringValue
    ) return null

    val owner = canonicalAddress(authority.get("owner")) ?: return null
    val spender = canonicalAddress(authority.get("spender")) ?: return null
    val value = canonicalUInt256(authority.get("value")) ?: return null
    val nonce = canonicalUInt256(authority.get("nonce")) ?: return null
    val deadline = canonicalUInt256(authority.get("deadline")) ?: return null
    val verifyingContract = canonicalAddress(authority.get("verifyingContract")) ?: return null
    val domainChainId = canonicalUInt256(authority.get("domainChainId")) ?: return null
    if (
      owner != admittedOwner || owner != canonicalAddress(message.get("owner")) ||
      spender != canonicalAddress(message.get("spender")) || value != canonicalUInt256(message.get("value")) ||
      nonce != canonicalUInt256(message.get("nonce")) || deadline != canonicalUInt256(message.get("deadline")) ||
      verifyingContract != canonicalAddress(domain.get("verifyingContract")) ||
      domainChainId != canonicalUInt256(domain.get("chainId"))
    ) return null

    val grantsAuthority = (authority.get("grantsAuthority") as? AndroidEip712Json.BooleanValue)?.value ?: return null
    val maximumAmount = (authority.get("maximumAmount") as? AndroidEip712Json.BooleanValue)?.value ?: return null
    val expectedGrants = value != "0"
    val expectedMaximum = value == MAX_UINT256
    val expectedRisks = buildList {
      if (expectedGrants) add(AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY)
      if (expectedMaximum) add(AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT)
      if (spender == ZERO_ADDRESS) add(AndroidEip712AuthorityRisk.ZERO_SPENDER)
    }
    val structuralRisks = structuralRisks(authority.get("structuralRisks"), expectedRisks) ?: return null
    if (grantsAuthority != expectedGrants || maximumAmount != expectedMaximum || structuralRisks != expectedRisks) return null
    return AndroidEip2612PermitAuthority(
      owner, spender, value, nonce, deadline, verifyingContract, domainChainId,
      grantsAuthority, maximumAmount, structuralRisks,
    )
  }

  private fun parseDai(
    authority: AndroidEip712Json.ObjectValue,
    primary: String,
    types: AndroidEip712Json.ObjectValue,
    domain: AndroidEip712Json.ObjectValue,
    message: AndroidEip712Json.ObjectValue,
    admittedOwner: String,
  ): AndroidDaiPermitAuthority? {
    if (
      primary != "Permit" || !matchesFields(types.get("Permit"), DAI_FIELDS) ||
      !standardTokenDomain(types) || authority.keys() != DAI_AUTHORITY_KEYS ||
      !versionOne(authority) || domain.keys() != TOKEN_DOMAIN_KEYS ||
      message.keys() != DAI_MESSAGE_KEYS || domain.get("name") !is AndroidEip712Json.StringValue ||
      domain.get("version") !is AndroidEip712Json.StringValue
    ) return null
    val holder = canonicalAddress(authority.get("holder")) ?: return null
    val spender = canonicalAddress(authority.get("spender")) ?: return null
    val nonce = canonicalUInt256(authority.get("nonce")) ?: return null
    val expiry = canonicalUInt256(authority.get("expiry")) ?: return null
    val verifyingContract = canonicalAddress(authority.get("verifyingContract")) ?: return null
    val domainChainId = canonicalUInt256(authority.get("domainChainId")) ?: return null
    val allowed = boolean(authority.get("allowed")) ?: return null
    val unboundedExpiry = boolean(authority.get("unboundedExpiry")) ?: return null
    val grantsAuthority = boolean(authority.get("grantsAuthority")) ?: return null
    val unlimitedAllowance = boolean(authority.get("unlimitedAllowance")) ?: return null
    if (
      holder != admittedOwner || holder != canonicalAddress(message.get("holder")) ||
      spender != canonicalAddress(message.get("spender")) || nonce != canonicalUInt256(message.get("nonce")) ||
      expiry != canonicalUInt256(message.get("expiry")) || allowed != boolean(message.get("allowed")) ||
      verifyingContract != canonicalAddress(domain.get("verifyingContract")) ||
      domainChainId != canonicalUInt256(domain.get("chainId")) || unboundedExpiry != (expiry == "0") ||
      grantsAuthority != allowed || unlimitedAllowance != allowed
    ) return null
    val expectedRisks = buildList {
      if (allowed) {
        add(AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY)
        add(AndroidEip712AuthorityRisk.UNLIMITED_ALLOWANCE)
      }
      if (spender == ZERO_ADDRESS) add(AndroidEip712AuthorityRisk.ZERO_SPENDER)
    }
    val structural = structuralRisks(authority.get("structuralRisks"), expectedRisks) ?: return null
    return AndroidDaiPermitAuthority(
      holder, spender, nonce, expiry, unboundedExpiry, allowed, verifyingContract, domainChainId,
      grantsAuthority, unlimitedAllowance, structural,
    )
  }

  private fun parsePermit2(
    authority: AndroidEip712Json.ObjectValue,
    primary: String,
    types: AndroidEip712Json.ObjectValue,
    domain: AndroidEip712Json.ObjectValue,
    message: AndroidEip712Json.ObjectValue,
  ): AndroidPermit2Authority? {
    val shape = permit2Shape(primary, types) ?: return null
    if (domain.keys() != PERMIT2_DOMAIN_KEYS || (domain.get("name") as? AndroidEip712Json.StringValue)?.value != "Permit2") return null
    val expectedKind = if (shape.allowance) "permit2-allowance" else "permit2-transfer"
    val expectedKeys = PERMIT2_AUTHORITY_KEYS +
      (if (shape.allowance) emptySet() else setOf("nonce")) +
      (if (shape.witness) setOf("witnessHash") else emptySet())
    if (
      authority.keys() != expectedKeys || !versionOne(authority) ||
      (authority.get("kind") as? AndroidEip712Json.StringValue)?.value != expectedKind ||
      (authority.get("primaryType") as? AndroidEip712Json.StringValue)?.value != primary
    ) return null
    val verifyingContract = canonicalAddress(authority.get("verifyingContract")) ?: return null
    val domainChainId = canonicalUInt256(authority.get("domainChainId")) ?: return null
    val spender = canonicalAddress(authority.get("spender")) ?: return null
    val deadline = canonicalUInt256(authority.get("deadline")) ?: return null
    val canonicalContract = boolean(authority.get("canonicalContract")) ?: return null
    val batch = boolean(authority.get("batch")) ?: return null
    val witness = boolean(authority.get("witness")) ?: return null
    val grantsAuthority = boolean(authority.get("grantsAuthority")) ?: return null
    val maximumAmount = boolean(authority.get("maximumAmount")) ?: return null
    if (
      verifyingContract != canonicalAddress(domain.get("verifyingContract")) ||
      domainChainId != canonicalUInt256(domain.get("chainId")) ||
      canonicalContract != (verifyingContract == PERMIT2_CONTRACT) || batch != shape.batch || witness != shape.witness ||
      spender != canonicalAddress(message.get("spender")) ||
      deadline != canonicalUInt256(message.get(if (shape.allowance) "sigDeadline" else "deadline"))
    ) return null
    val projected = (authority.get("permissions") as? AndroidEip712Json.ArrayValue)?.values ?: return null
    val messagePermissionsNode = message.get(if (shape.allowance) "details" else "permitted") ?: return null
    val messagePermissions = if (shape.batch) {
      (messagePermissionsNode as? AndroidEip712Json.ArrayValue)?.values ?: return null
    } else listOf(messagePermissionsNode)
    if (projected.size !in 1..256 || projected.size != messagePermissions.size) return null
    val permissions = projected.zip(messagePermissions).map { (projection, source) ->
      parsePermit2Permission(projection, source, shape.allowance) ?: return null
    }
    val nonce = if (shape.allowance) null else canonicalUInt256(authority.get("nonce")) ?: return null
    if (!shape.allowance && nonce != canonicalUInt256(message.get("nonce"))) return null
    val witnessHash = if (shape.witness) canonicalBytes32(authority.get("witnessHash")) ?: return null else null
    val expectedMessageKeys = if (shape.allowance) PERMIT2_ALLOWANCE_MESSAGE_KEYS else
      PERMIT2_TRANSFER_MESSAGE_KEYS + if (shape.witness) setOf("witness") else emptySet()
    if (message.keys() != expectedMessageKeys) return null
    val expectedGrants = permissions.any { it.amount != "0" }
    val maximum = if (shape.allowance) MAX_UINT160 else MAX_UINT256
    val expectedMaximum = permissions.any { it.amount == maximum }
    val expectedRisks = buildList {
      if (expectedGrants) add(if (shape.allowance) AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY else AndroidEip712AuthorityRisk.TOKEN_TRANSFER_AUTHORITY)
      if (expectedMaximum) add(AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT)
      if (!canonicalContract) add(AndroidEip712AuthorityRisk.NONCANONICAL_PERMIT2_CONTRACT)
      if (spender == ZERO_ADDRESS) add(AndroidEip712AuthorityRisk.ZERO_SPENDER)
    }
    val structural = structuralRisks(authority.get("structuralRisks"), expectedRisks) ?: return null
    if (grantsAuthority != expectedGrants || maximumAmount != expectedMaximum) return null
    return AndroidPermit2Authority(
      expectedKind, primary, verifyingContract, domainChainId, canonicalContract, spender, deadline,
      permissions, batch, witness, grantsAuthority, maximumAmount, structural, nonce, witnessHash,
    )
  }

  private fun parsePermit2Permission(
    projectionCandidate: AndroidEip712Json,
    sourceCandidate: AndroidEip712Json,
    allowance: Boolean,
  ): AndroidPermit2Permission? {
    val projection = projectionCandidate as? AndroidEip712Json.ObjectValue ?: return null
    val source = sourceCandidate as? AndroidEip712Json.ObjectValue ?: return null
    val keys = if (allowance) PERMIT2_ALLOWANCE_PERMISSION_KEYS else PERMIT2_TRANSFER_PERMISSION_KEYS
    if (projection.keys() != keys || source.keys() != keys) return null
    val token = canonicalAddress(projection.get("token")) ?: return null
    val amount = canonicalUInt(projection.get("amount"), if (allowance) UINT160_MAX else UINT256_MAX) ?: return null
    if (token != canonicalAddress(source.get("token")) || amount != canonicalUInt(source.get("amount"), if (allowance) UINT160_MAX else UINT256_MAX)) return null
    val expiration = if (allowance) canonicalUInt(projection.get("expiration"), UINT48_MAX) ?: return null else null
    val nonce = if (allowance) canonicalUInt(projection.get("nonce"), UINT48_MAX) ?: return null else null
    if (allowance && (expiration != canonicalUInt(source.get("expiration"), UINT48_MAX) || nonce != canonicalUInt(source.get("nonce"), UINT48_MAX))) return null
    return AndroidPermit2Permission(token, amount, expiration, nonce)
  }

  private fun parseErc3009(
    authority: AndroidEip712Json.ObjectValue,
    primary: String,
    types: AndroidEip712Json.ObjectValue,
    domain: AndroidEip712Json.ObjectValue,
    message: AndroidEip712Json.ObjectValue,
    admittedOwner: String,
  ): AndroidEip712V4Authority? {
    if (!standardTokenDomain(types) || domain.keys() != TOKEN_DOMAIN_KEYS || domain.get("name") !is AndroidEip712Json.StringValue || domain.get("version") !is AndroidEip712Json.StringValue) return null
    val verifyingContract = canonicalAddress(authority.get("verifyingContract")) ?: return null
    val domainChainId = canonicalUInt256(authority.get("domainChainId")) ?: return null
    if (verifyingContract != canonicalAddress(domain.get("verifyingContract")) || domainChainId != canonicalUInt256(domain.get("chainId")) || !versionOne(authority)) return null
    if (primary == "CancelAuthorization") {
      if (!matchesFields(types.get(primary), ERC3009_CANCEL_FIELDS) || authority.keys() != ERC3009_CANCEL_AUTHORITY_KEYS || message.keys() != ERC3009_CANCEL_MESSAGE_KEYS ||
        (authority.get("kind") as? AndroidEip712Json.StringValue)?.value != "erc3009-cancel" ||
        (authority.get("primaryType") as? AndroidEip712Json.StringValue)?.value != primary ||
        boolean(authority.get("grantsAuthority")) != false || boolean(authority.get("maximumAmount")) != false ||
        structuralRisks(authority.get("structuralRisks"), emptyList()) == null
      ) return null
      val authorizer = canonicalAddress(authority.get("authorizer")) ?: return null
      val nonce = canonicalBytes32(authority.get("nonce")) ?: return null
      if (authorizer != admittedOwner || authorizer != canonicalAddress(message.get("authorizer")) || nonce != canonicalBytes32(message.get("nonce"))) return null
      return AndroidErc3009CancelAuthority(primary, authorizer, nonce, verifyingContract, domainChainId)
    }
    val expectedKind = when (primary) {
      "TransferWithAuthorization" -> "erc3009-transfer"
      "ReceiveWithAuthorization" -> "erc3009-receive"
      else -> return null
    }
    if (!matchesFields(types.get(primary), ERC3009_TRANSFER_FIELDS) || authority.keys() != ERC3009_TRANSFER_AUTHORITY_KEYS || message.keys() != ERC3009_TRANSFER_MESSAGE_KEYS ||
      (authority.get("kind") as? AndroidEip712Json.StringValue)?.value != expectedKind ||
      (authority.get("primaryType") as? AndroidEip712Json.StringValue)?.value != primary
    ) return null
    val from = canonicalAddress(authority.get("from")) ?: return null
    val to = canonicalAddress(authority.get("to")) ?: return null
    val value = canonicalUInt256(authority.get("value")) ?: return null
    val validAfter = canonicalUInt256(authority.get("validAfter")) ?: return null
    val validBefore = canonicalUInt256(authority.get("validBefore")) ?: return null
    val nonce = canonicalBytes32(authority.get("nonce")) ?: return null
    if (
      from != admittedOwner || from != canonicalAddress(message.get("from")) || to != canonicalAddress(message.get("to")) ||
      value != canonicalUInt256(message.get("value")) || validAfter != canonicalUInt256(message.get("validAfter")) ||
      validBefore != canonicalUInt256(message.get("validBefore")) || nonce != canonicalBytes32(message.get("nonce"))
    ) return null
    val expectedGrants = value != "0"; val expectedMaximum = value == MAX_UINT256
    val expectedRisks = buildList {
      if (expectedGrants) add(AndroidEip712AuthorityRisk.TOKEN_TRANSFER_AUTHORITY)
      if (expectedMaximum) add(AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT)
    }
    if (boolean(authority.get("grantsAuthority")) != expectedGrants || boolean(authority.get("maximumAmount")) != expectedMaximum ||
      structuralRisks(authority.get("structuralRisks"), expectedRisks) == null
    ) return null
    return AndroidErc3009TransferAuthority(
      expectedKind, primary, from, to, value, validAfter, validBefore, nonce,
      verifyingContract, domainChainId, expectedGrants, expectedMaximum, expectedRisks,
    )
  }

  private fun recognizedAuthorityShape(
    primary: String,
    types: AndroidEip712Json.ObjectValue,
    domain: AndroidEip712Json.ObjectValue,
  ): Boolean = when {
    primary == "Permit" && standardTokenDomain(types) && (matchesFields(types.get("Permit"), EIP2612_FIELDS) || matchesFields(types.get("Permit"), DAI_FIELDS)) -> true
    permit2Shape(primary, types) != null && (domain.get("name") as? AndroidEip712Json.StringValue)?.value == "Permit2" -> true
    primary in setOf("TransferWithAuthorization", "ReceiveWithAuthorization") && standardTokenDomain(types) && matchesFields(types.get(primary), ERC3009_TRANSFER_FIELDS) -> true
    primary == "CancelAuthorization" && standardTokenDomain(types) && matchesFields(types.get(primary), ERC3009_CANCEL_FIELDS) -> true
    else -> false
  }

  private fun permit2Shape(primary: String, types: AndroidEip712Json.ObjectValue): Permit2Shape? {
    val shape = when (primary) {
      "PermitSingle" -> Permit2Shape(true, false, false)
      "PermitBatch" -> Permit2Shape(true, true, false)
      "PermitTransferFrom" -> Permit2Shape(false, false, false)
      "PermitBatchTransferFrom" -> Permit2Shape(false, true, false)
      "PermitWitnessTransferFrom" -> Permit2Shape(false, false, true)
      "PermitBatchWitnessTransferFrom" -> Permit2Shape(false, true, true)
      else -> return null
    }
    if (!standardPermit2Domain(types) || !matchesFields(types.get(if (shape.allowance) "PermitDetails" else "TokenPermissions"), if (shape.allowance) PERMIT2_DETAILS_FIELDS else PERMIT2_TOKEN_FIELDS)) return null
    val base = if (shape.allowance) {
      if (shape.batch) PERMIT2_ALLOWANCE_BATCH_FIELDS else PERMIT2_ALLOWANCE_SINGLE_FIELDS
    } else if (shape.batch) PERMIT2_TRANSFER_BATCH_FIELDS else PERMIT2_TRANSFER_SINGLE_FIELDS
    if (!shape.witness) return shape.takeIf { matchesFields(types.get(primary), base) }
    val fields = (types.get(primary) as? AndroidEip712Json.ArrayValue)?.values ?: return null
    if (fields.size != base.size + 1 || !matchesFieldPrefix(fields, base)) return null
    val witness = fields.last() as? AndroidEip712Json.ObjectValue ?: return null
    val witnessType = (witness.get("type") as? AndroidEip712Json.StringValue)?.value ?: return null
    return shape.takeIf {
      witness.keys() == FIELD_KEYS && (witness.get("name") as? AndroidEip712Json.StringValue)?.value == "witness" &&
        witnessType != "TokenPermissions" && !witnessType.contains('[') && types.get(witnessType) != null
    }
  }

  private fun matchesFieldPrefix(fields: List<AndroidEip712Json>, expected: List<Pair<String, String>>): Boolean =
    fields.take(expected.size).size == expected.size && fields.take(expected.size).zip(expected).all { (field, pair) ->
      val item = field as? AndroidEip712Json.ObjectValue
      item?.keys() == FIELD_KEYS && (item.get("name") as? AndroidEip712Json.StringValue)?.value == pair.first &&
        (item.get("type") as? AndroidEip712Json.StringValue)?.value == pair.second
    }

  private fun standardTokenDomain(types: AndroidEip712Json.ObjectValue): Boolean =
    matchesFields(types.get("EIP712Domain"), TOKEN_DOMAIN_FIELDS)

  private fun standardPermit2Domain(types: AndroidEip712Json.ObjectValue): Boolean =
    matchesFields(types.get("EIP712Domain"), PERMIT2_DOMAIN_FIELDS)

  private fun versionOne(authority: AndroidEip712Json.ObjectValue): Boolean =
    (authority.get("version") as? AndroidEip712Json.NumberValue)?.value == "1"

  private fun boolean(value: AndroidEip712Json?): Boolean? =
    (value as? AndroidEip712Json.BooleanValue)?.value

  private fun structuralRisks(
    candidate: AndroidEip712Json?,
    expected: List<AndroidEip712AuthorityRisk>,
  ): List<AndroidEip712AuthorityRisk>? {
    val values = (candidate as? AndroidEip712Json.ArrayValue)?.values ?: return null
    val parsed = values.map { item ->
      val wireName = (item as? AndroidEip712Json.StringValue)?.value ?: return null
      AndroidEip712AuthorityRisk.entries.firstOrNull { it.wireName == wireName } ?: return null
    }
    return parsed.takeIf { it == expected }
  }

  private fun matchesFields(candidate: AndroidEip712Json?, expected: List<Pair<String, String>>): Boolean {
    val fields = (candidate as? AndroidEip712Json.ArrayValue)?.values ?: return false
    return fields.size == expected.size && fields.zip(expected).all { (field, pair) ->
      val objectValue = field as? AndroidEip712Json.ObjectValue
      objectValue?.keys() == FIELD_KEYS &&
        (objectValue.get("name") as? AndroidEip712Json.StringValue)?.value == pair.first &&
        (objectValue.get("type") as? AndroidEip712Json.StringValue)?.value == pair.second
    }
  }

  private fun canonicalAddress(value: AndroidEip712Json?): String? =
    (value as? AndroidEip712Json.StringValue)?.value?.takeIf(ADDRESS::matches)

  private fun canonicalUInt256(value: AndroidEip712Json?): String? {
    return canonicalUInt(value, UINT256_MAX)
  }

  private fun canonicalUInt(value: AndroidEip712Json?, maximum: BigInteger): String? {
    val number = (value as? AndroidEip712Json.StringValue)?.value ?: return null
    if (!UINT256.matches(number)) return null
    return number.takeIf { BigInteger(it) <= maximum }
  }

  private fun canonicalBytes32(value: AndroidEip712Json?): String? =
    (value as? AndroidEip712Json.StringValue)?.value?.takeIf(BYTES32::matches)

  private fun validTypes(types: AndroidEip712Json.ObjectValue): Boolean = types.entries.all { (name, fields) ->
    name.isNotEmpty() && (fields as? AndroidEip712Json.ArrayValue)?.values?.all { field ->
      val item = field as? AndroidEip712Json.ObjectValue
      item?.keys() == FIELD_KEYS && (item.get("name") as? AndroidEip712Json.StringValue)?.value?.isNotEmpty() == true &&
        (item.get("type") as? AndroidEip712Json.StringValue)?.value?.isNotEmpty() == true
    } == true
  }

  private fun validTree(value: AndroidEip712Json, depth: Int = 0): Boolean = when (value) {
    is AndroidEip712Json.ObjectValue -> depth <= 16 && value.entries.all { it.first.isNotEmpty() && validTree(it.second, depth + 1) }
    is AndroidEip712Json.ArrayValue -> depth <= 16 && value.values.all { validTree(it, depth + 1) }
    else -> true
  }

  private val ROOT_KEYS = setOf("version", "primaryType", "types", "domain", "message", "permit")
  private val FIELD_KEYS = setOf("name", "type")
  private val UNRECOGNIZED_PERMIT_KEYS = setOf("recognized")
  private val RECOGNIZED_PERMIT_KEYS = setOf("recognized", "authority")
  private val EIP2612_AUTHORITY_KEYS = setOf(
    "kind", "version", "owner", "spender", "value", "nonce", "deadline", "verifyingContract",
    "domainChainId", "grantsAuthority", "maximumAmount", "structuralRisks",
  )
  private val DAI_AUTHORITY_KEYS = setOf(
    "kind", "version", "holder", "spender", "nonce", "expiry", "unboundedExpiry", "allowed",
    "verifyingContract", "domainChainId", "grantsAuthority", "unlimitedAllowance", "structuralRisks",
  )
  private val PERMIT2_AUTHORITY_KEYS = setOf(
    "kind", "version", "primaryType", "verifyingContract", "domainChainId", "canonicalContract",
    "spender", "deadline", "permissions", "batch", "witness", "grantsAuthority", "maximumAmount",
    "structuralRisks",
  )
  private val ERC3009_TRANSFER_AUTHORITY_KEYS = setOf(
    "kind", "version", "primaryType", "from", "to", "value", "validAfter", "validBefore", "nonce",
    "verifyingContract", "domainChainId", "grantsAuthority", "maximumAmount", "structuralRisks",
  )
  private val ERC3009_CANCEL_AUTHORITY_KEYS = setOf(
    "kind", "version", "primaryType", "authorizer", "nonce", "verifyingContract", "domainChainId",
    "grantsAuthority", "maximumAmount", "structuralRisks",
  )
  private val TOKEN_DOMAIN_KEYS = setOf("name", "version", "chainId", "verifyingContract")
  private val PERMIT2_DOMAIN_KEYS = setOf("name", "chainId", "verifyingContract")
  private val EIP2612_MESSAGE_KEYS = setOf("owner", "spender", "value", "nonce", "deadline")
  private val DAI_MESSAGE_KEYS = setOf("holder", "spender", "nonce", "expiry", "allowed")
  private val PERMIT2_ALLOWANCE_MESSAGE_KEYS = setOf("details", "spender", "sigDeadline")
  private val PERMIT2_TRANSFER_MESSAGE_KEYS = setOf("permitted", "spender", "nonce", "deadline")
  private val PERMIT2_ALLOWANCE_PERMISSION_KEYS = setOf("token", "amount", "expiration", "nonce")
  private val PERMIT2_TRANSFER_PERMISSION_KEYS = setOf("token", "amount")
  private val ERC3009_TRANSFER_MESSAGE_KEYS = setOf("from", "to", "value", "validAfter", "validBefore", "nonce")
  private val ERC3009_CANCEL_MESSAGE_KEYS = setOf("authorizer", "nonce")
  private val EIP2612_FIELDS = listOf(
    "owner" to "address", "spender" to "address", "value" to "uint256",
    "nonce" to "uint256", "deadline" to "uint256",
  )
  private val DAI_FIELDS = listOf(
    "holder" to "address", "spender" to "address", "nonce" to "uint256",
    "expiry" to "uint256", "allowed" to "bool",
  )
  private val TOKEN_DOMAIN_FIELDS = listOf(
    "name" to "string", "version" to "string", "chainId" to "uint256",
    "verifyingContract" to "address",
  )
  private val PERMIT2_DOMAIN_FIELDS = listOf(
    "name" to "string", "chainId" to "uint256", "verifyingContract" to "address",
  )
  private val PERMIT2_DETAILS_FIELDS = listOf(
    "token" to "address", "amount" to "uint160", "expiration" to "uint48", "nonce" to "uint48",
  )
  private val PERMIT2_TOKEN_FIELDS = listOf("token" to "address", "amount" to "uint256")
  private val PERMIT2_ALLOWANCE_SINGLE_FIELDS = listOf(
    "details" to "PermitDetails", "spender" to "address", "sigDeadline" to "uint256",
  )
  private val PERMIT2_ALLOWANCE_BATCH_FIELDS = listOf(
    "details" to "PermitDetails[]", "spender" to "address", "sigDeadline" to "uint256",
  )
  private val PERMIT2_TRANSFER_SINGLE_FIELDS = listOf(
    "permitted" to "TokenPermissions", "spender" to "address", "nonce" to "uint256", "deadline" to "uint256",
  )
  private val PERMIT2_TRANSFER_BATCH_FIELDS = listOf(
    "permitted" to "TokenPermissions[]", "spender" to "address", "nonce" to "uint256", "deadline" to "uint256",
  )
  private val ERC3009_TRANSFER_FIELDS = listOf(
    "from" to "address", "to" to "address", "value" to "uint256", "validAfter" to "uint256",
    "validBefore" to "uint256", "nonce" to "bytes32",
  )
  private val ERC3009_CANCEL_FIELDS = listOf("authorizer" to "address", "nonce" to "bytes32")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val BYTES32 = Regex("0x[0-9a-f]{64}")
  private val UINT256 = Regex("0|[1-9][0-9]{0,77}")
  private val UINT256_MAX = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val UINT160_MAX = BigInteger.ONE.shiftLeft(160).subtract(BigInteger.ONE)
  private val UINT48_MAX = BigInteger.ONE.shiftLeft(48).subtract(BigInteger.ONE)
  private val MAX_UINT256 = UINT256_MAX.toString()
  private val MAX_UINT160 = UINT160_MAX.toString()
  private const val PERMIT2_CONTRACT = "0x000000000022d473030f116ddee9f6b43ac78ba3"
  private const val ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

  private class Parser(private val source: String) {
    private var index = 0
    fun value(): AndroidEip712Json {
      white()
      return when (take()) {
        '{' -> objectValue()
        '[' -> arrayValue()
        '"' -> AndroidEip712Json.StringValue(string())
        't' -> literal("rue", AndroidEip712Json.BooleanValue(true))
        'f' -> literal("alse", AndroidEip712Json.BooleanValue(false))
        'n' -> literal("ull", AndroidEip712Json.NullValue)
        '-', in '0'..'9' -> { index--; AndroidEip712Json.NumberValue(number()) }
        else -> throw IllegalArgumentException()
      }
    }
    fun finished(): Boolean { white(); return index == source.length }
    private fun objectValue(): AndroidEip712Json.ObjectValue {
      white(); val output = mutableListOf<Pair<String, AndroidEip712Json>>()
      if (peek('}')) { index++; return AndroidEip712Json.ObjectValue(output) }
      while (true) {
        if (take() != '"') throw IllegalArgumentException()
        val key = string(); if (output.any { it.first == key }) throw IllegalArgumentException()
        white(); if (take() != ':') throw IllegalArgumentException()
        output += key to value(); white()
        when (take()) { '}' -> return AndroidEip712Json.ObjectValue(output); ',' -> Unit; else -> throw IllegalArgumentException() }
        white()
      }
    }
    private fun arrayValue(): AndroidEip712Json.ArrayValue {
      white(); val output = mutableListOf<AndroidEip712Json>()
      if (peek(']')) { index++; return AndroidEip712Json.ArrayValue(output) }
      while (true) { output += value(); white(); when (take()) { ']' -> return AndroidEip712Json.ArrayValue(output); ',' -> Unit; else -> throw IllegalArgumentException() }; white() }
    }
    private fun string(): String {
      val out = StringBuilder()
      while (index < source.length) {
        when (val c = take()) {
          '"' -> return out.toString()
          '\\' -> when (val escape = take()) {
            '"', '\\', '/' -> out.append(escape)
            'b' -> out.append('\b'); 'f' -> out.append('\u000c'); 'n' -> out.append('\n'); 'r' -> out.append('\r'); 't' -> out.append('\t')
            'u' -> { val unit = source.substring(index, index + 4).toInt(16); index += 4; out.append(unit.toChar()) }
            else -> throw IllegalArgumentException()
          }
          else -> if (c.code < 0x20) throw IllegalArgumentException() else out.append(c)
        }
      }
      throw IllegalArgumentException()
    }
    private fun number(): String { val start = index; if (peek('-')) index++; if (peek('0')) index++ else digits(); if (peek('.')) { index++; digits() }; if (peek('e') || peek('E')) { index++; if (peek('+') || peek('-')) index++; digits() }; return source.substring(start, index) }
    private fun digits() { val start = index; while (index < source.length && source[index].isDigit()) index++; if (start == index) throw IllegalArgumentException() }
    private fun <T> literal(rest: String, result: T): T { if (!source.startsWith(rest, index)) throw IllegalArgumentException(); index += rest.length; return result }
    private fun white() { while (index < source.length && source[index] in " \n\r\t") index++ }
    private fun take(): Char = source.getOrElse(index++) { throw IllegalArgumentException() }
    private fun peek(c: Char): Boolean = index < source.length && source[index] == c
  }
}
