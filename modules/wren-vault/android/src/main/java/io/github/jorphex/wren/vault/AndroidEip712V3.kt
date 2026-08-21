package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import kotlin.math.abs

/**
 * Boundary validation for an exact eth_signTypedData V3 request. No caller digest, review, or
 * risk information crosses this boundary; V3 bytes never route through the V4 analyzer.
 */
internal data class AndroidEip712V3Request(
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
  val sourceCommitment: String,
  val sourceCommitmentBytes: ByteArray,
)

internal object AndroidEip712V3CancellationPolicy {
  private val identity = Regex("[A-Za-z0-9][A-Za-z0-9._:-]{0,255}")
  fun matches(activeIdentity: String, requestedIdentity: String): Boolean =
    identity.matches(requestedIdentity) && activeIdentity == requestedIdentity
}

internal object AndroidEip712V3RequestParser {
  fun parse(value: Map<String, Any?>, nowSeconds: Long): AndroidEip712V3Request? {
    if (value.keys != REQUEST_KEYS || value["kind"] != "eip712V3") return null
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
    val sourceCommitment = (value["sourceCommitment"] as? String)
      ?.takeIf(SOURCE_COMMITMENT::matches) ?: return null
    val sourceCommitmentBytes = decodeHex(sourceCommitment) ?: return null
    // Rust validates JSON semantics. Decode here too so malformed UTF-8 never reaches UI or JNI.
    if (!wellFormedUtf8(typedDataBytes)) return null
    return AndroidEip712V3Request(
      identity, vaultId, accountType, address, addressBytes, derivationPath as String?, chainId,
      expiresAt, requesterLabel, requesterUrl, typedDataHex, typedDataBytes,
      sourceCommitment, sourceCommitmentBytes,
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

  private val REQUEST_KEYS = setOf("kind", "identity", "vaultId", "accountType", "address", "derivationPath", "chainId", "expiresAt", "requesterLabel", "requesterUrl", "typedDataHex", "sourceCommitment")
  private val IDENTITY = Regex("[A-Za-z0-9][A-Za-z0-9._:-]*")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val SOURCE_COMMITMENT = Regex("0x[0-9a-f]{64}")
  private val CHAIN = Regex("eip155:([1-9][0-9]*)")
  private val SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private val MAX_CHAIN = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private const val MAX_PAYLOAD = 32 * 1024
  private const val MAX_TTL_SECONDS = 15 * 60L
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
}

internal sealed interface AndroidEip712V3AnalysisResult {
  data class Ready(val analysis: AndroidEip712V3Analysis) : AndroidEip712V3AnalysisResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidEip712V3AnalysisResult
}

internal data class AndroidEip712V3Analysis(
  val reviewJson: ByteArray,
  val review: AndroidEip712V3Json.ObjectValue,
  val permit: AndroidEip712V3PermitAuthority?,
  val analysisBytes: ByteArray,
  val digest: ByteArray,
  val inputCommitment: ByteArray,
  val risks: Int,
)

/** Strict JNI ABI adapter. Every output is independently schema-checked before it is rendered. */
internal object AndroidEip712V3Analyzer {
  fun analyze(request: AndroidEip712V3Request): AndroidEip712V3AnalysisResult {
    val payload = direct(request.typedDataBytes)
    val chain = direct(request.chainId.toByteArray(StandardCharsets.UTF_8))
    val reviewOut = ByteBuffer.allocateDirect(MAX_REVIEW)
    val analysisOut = ByteBuffer.allocateDirect(ANALYSIS_LENGTH)
    return try {
      val packed = WrenCoreNative.analyzeEip712V3(payload, request.typedDataBytes.size, chain, request.chainId.length, reviewOut, analysisOut)
      val status = (packed ushr 32).toInt()
      val written = (packed and 0xffff_ffffL).toInt()
      if (status != CORE_OK || written !in 1..MAX_REVIEW) return AndroidEip712V3AnalysisResult.Failed(AndroidNativeCoreFailure(if (status == CORE_OK) CORE_INVALID_ARGUMENT else status))
      val block = ByteArray(ANALYSIS_LENGTH)
      analysisOut.duplicate().apply { position(0); limit(ANALYSIS_LENGTH) }.get(block)
      val risk = block[130].toInt() and 0xff
      val inputCommitment = block.copyOfRange(96, 128)
      if (block[128].toInt() != REVIEW_SCHEMA || block[129].toInt() != ENCODING_MARKER ||
        block[131].toInt() != 0 || risk and RISK_MASK.inv() != 0 ||
        !inputCommitment.contentEquals(request.sourceCommitmentBytes)
      ) {
        inputCommitment.fill(0)
        block.fill(0)
        return AndroidEip712V3AnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      }
      val reviewBytes = ByteArray(written)
      reviewOut.duplicate().apply { position(0); limit(written) }.get(reviewBytes)
      val reviewString = try {
        StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
          .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(reviewBytes)).toString()
      } catch (_: Exception) { null }
      val review = reviewString?.let {
        AndroidEip712V3ReviewSchema.parse(it, request.sourceCommitment)
      } ?: run {
        reviewBytes.fill(0); block.fill(0)
        return AndroidEip712V3AnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      }
      val digest = block.copyOfRange(64, 96)
      AndroidEip712V3AnalysisResult.Ready(AndroidEip712V3Analysis(
        reviewBytes, review.root, review.permit, block, digest, inputCommitment, risk,
      ))
    } catch (_: RuntimeException) {
      AndroidEip712V3AnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally {
      wipe(payload); wipe(chain); wipe(reviewOut); wipe(analysisOut)
    }
  }

  fun same(first: AndroidEip712V3Analysis, second: AndroidEip712V3Analysis): Boolean =
    first.reviewJson.contentEquals(second.reviewJson) && first.analysisBytes.contentEquals(second.analysisBytes)

  fun clear(analysis: AndroidEip712V3Analysis) {
    analysis.reviewJson.fill(0); analysis.analysisBytes.fill(0); analysis.digest.fill(0)
    analysis.inputCommitment.fill(0)
  }

  private fun direct(bytes: ByteArray): ByteBuffer = ByteBuffer.allocateDirect(bytes.size.coerceAtLeast(1)).apply { put(bytes); flip() }
  private fun wipe(buffer: ByteBuffer) { for (i in 0 until buffer.capacity()) buffer.put(i, 0) }
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
  private const val ANALYSIS_LENGTH = 132
  private const val MAX_REVIEW = 256 * 1024
  private const val REVIEW_SCHEMA = 1
  private const val ENCODING_MARKER = 3
  private const val RISK_MASK = 0x1f
}

/** Minimal duplicate-key rejecting JSON parser used only for the Rust-produced review document. */
internal sealed interface AndroidEip712V3Json {
  data class ObjectValue(val entries: List<Pair<String, AndroidEip712V3Json>>) : AndroidEip712V3Json {
    fun get(name: String): AndroidEip712V3Json? = entries.firstOrNull { it.first == name }?.second
    fun keys(): Set<String> = entries.mapTo(linkedSetOf()) { it.first }
  }
  data class ArrayValue(val values: List<AndroidEip712V3Json>) : AndroidEip712V3Json
  data class StringValue(val value: String) : AndroidEip712V3Json
  data class NumberValue(val value: String) : AndroidEip712V3Json
  data class BooleanValue(val value: Boolean) : AndroidEip712V3Json
  data object NullValue : AndroidEip712V3Json
}

internal enum class AndroidEip712V3PermitRisk(val wireName: String) {
  TOKEN_SPEND_AUTHORITY("token-spend-authority"),
  MAXIMUM_AMOUNT("maximum-amount"),
  EXPIRED("expired"),
  ZERO_SPENDER("zero-spender"),
}

internal data class AndroidEip712V3PermitAuthority(
  val owner: String,
  val spender: String,
  val value: String,
  val nonce: String,
  val deadline: String,
  val verifyingContract: String,
  val domainChainId: String,
  val grantsAuthority: Boolean,
  val maximumAmount: Boolean,
  val structuralRisks: List<AndroidEip712V3PermitRisk>,
)

internal data class AndroidEip712V3PermitVerdict(
  val expired: Boolean,
  val risks: List<AndroidEip712V3PermitRisk>,
)

internal data class AndroidEip712V3ReviewDocument(
  val root: AndroidEip712V3Json.ObjectValue,
  val permit: AndroidEip712V3PermitAuthority?,
)

/** Android owns the time verdict. Rust owns the static permit projection and its risk evidence. */
internal object AndroidEip712V3PermitPolicy {
  fun evaluate(authority: AndroidEip712V3PermitAuthority, nowSeconds: BigInteger): AndroidEip712V3PermitVerdict {
    require(nowSeconds.signum() >= 0)
    val expired = nowSeconds > BigInteger(authority.deadline)
    val risks = buildList {
      if (authority.grantsAuthority) add(AndroidEip712V3PermitRisk.TOKEN_SPEND_AUTHORITY)
      if (authority.maximumAmount) add(AndroidEip712V3PermitRisk.MAXIMUM_AMOUNT)
      if (expired) add(AndroidEip712V3PermitRisk.EXPIRED)
      if (authority.spender == ZERO_ADDRESS) add(AndroidEip712V3PermitRisk.ZERO_SPENDER)
    }
    return AndroidEip712V3PermitVerdict(expired, risks)
  }

  fun approvalLabel(authority: AndroidEip712V3PermitAuthority?): String =
    if (authority == null) "Sign typed data" else "Sign permit"

  fun detailAcknowledgement(): String = "I reviewed every token permit detail above."

  fun reviewRows(authority: AndroidEip712V3PermitAuthority): List<Pair<String, String>> = listOf(
    "Contract" to authority.verifyingContract,
    "Owner" to authority.owner,
    "Spender" to authority.spender,
    "Amount (base units)" to authority.value,
    "Nonce" to authority.nonce,
    "Deadline" to authority.deadline,
    "Domain chain" to authority.domainChainId,
    "Effect" to if (authority.grantsAuthority) {
      "Allows the spender to spend up to the base-unit amount shown."
    } else {
      "Does not grant token spending authority."
    },
  )

  fun riskAcknowledgement(risk: AndroidEip712V3PermitRisk): String = when (risk) {
    AndroidEip712V3PermitRisk.TOKEN_SPEND_AUTHORITY -> "I understand this permit grants token spending authority."
    AndroidEip712V3PermitRisk.MAXIMUM_AMOUNT -> "I understand this permit authorizes the maximum possible amount."
    AndroidEip712V3PermitRisk.EXPIRED -> "I understand this permit deadline has passed."
    AndroidEip712V3PermitRisk.ZERO_SPENDER -> "I understand the spender is the all-zero address."
  }

  fun warning(risk: AndroidEip712V3PermitRisk): String = when (risk) {
    AndroidEip712V3PermitRisk.TOKEN_SPEND_AUTHORITY -> "Grants token spending authority"
    AndroidEip712V3PermitRisk.MAXIMUM_AMOUNT -> "This permit allows the maximum token amount."
    AndroidEip712V3PermitRisk.EXPIRED -> "Permit deadline has passed"
    AndroidEip712V3PermitRisk.ZERO_SPENDER -> "The spender is the zero address."
  }

  private const val ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
}

/** Stable wall time advanced by elapsed realtime so a wall-clock edit cannot change the review. */
internal class AndroidEip712V3PermitClock(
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

internal enum class AndroidEip712V3FinalValidationVerdict { ALLOWED, EXPIRED, REJECTED }

/** Pure final gate used immediately beside the secret signing primitive. */
internal object AndroidEip712V3FinalValidationPolicy {
  fun evaluate(
    operationCancelled: Boolean,
    expiresAt: Long,
    nowSeconds: Long,
    finalValidation: () -> Boolean,
  ): AndroidEip712V3FinalValidationVerdict {
    if (expiresAt <= nowSeconds) return AndroidEip712V3FinalValidationVerdict.EXPIRED
    if (operationCancelled) return AndroidEip712V3FinalValidationVerdict.REJECTED
    return if (runCatching(finalValidation).getOrDefault(false)) {
      AndroidEip712V3FinalValidationVerdict.ALLOWED
    } else {
      AndroidEip712V3FinalValidationVerdict.REJECTED
    }
  }
}

internal object AndroidEip712V3ReviewSchema {
  fun parse(input: String, expectedCommitment: String): AndroidEip712V3ReviewDocument? {
    return try {
    val parser = Parser(input)
    val root = parser.value()
    if (!parser.finished()) throw IllegalArgumentException()
    val objectValue = root as? AndroidEip712V3Json.ObjectValue ?: return null
    if (
      objectValue.keys() != ROOT_KEYS ||
      (objectValue.get("version") as? AndroidEip712V3Json.NumberValue)?.value != "1" ||
      (objectValue.get("encoding") as? AndroidEip712V3Json.StringValue)?.value != "V3" ||
      (objectValue.get("inputCommitment") as? AndroidEip712V3Json.StringValue)?.value != expectedCommitment
    ) return null
    val primary = (objectValue.get("primaryType") as? AndroidEip712V3Json.StringValue)?.value ?: return null
    val types = objectValue.get("types") as? AndroidEip712V3Json.ObjectValue ?: return null
    val domain = objectValue.get("domain") as? AndroidEip712V3Json.ObjectValue ?: return null
    val message = objectValue.get("message") as? AndroidEip712V3Json.ObjectValue ?: return null
    val omitted = (objectValue.get("omittedFields") as? AndroidEip712V3Json.ArrayValue)?.values
      ?: return null
    val permit = objectValue.get("permit") as? AndroidEip712V3Json.ObjectValue ?: return null
    if (primary !in types.keys() || "EIP712Domain" !in types.keys() || !validTypes(types) ||
      !validV3Tree(domain) || !validV3Tree(message) || omitted.size > 128 ||
      omitted.any { (it as? AndroidEip712V3Json.StringValue)?.value?.length !in 1..256 } ||
      permit.keys() != UNRECOGNIZED_PERMIT_KEYS ||
      (permit.get("recognized") as? AndroidEip712V3Json.BooleanValue)?.value != false
    ) return null
    AndroidEip712V3ReviewDocument(objectValue, null)
    } catch (_: Exception) { null }
  }

  private data class ParsedPermit(val authority: AndroidEip712V3PermitAuthority?)

  private fun parsePermit(
    candidate: AndroidEip712V3Json?,
    primary: String,
    types: AndroidEip712V3Json.ObjectValue,
    domain: AndroidEip712V3Json.ObjectValue,
    message: AndroidEip712V3Json.ObjectValue,
    admittedOwner: String,
  ): ParsedPermit? {
    val permit = candidate as? AndroidEip712V3Json.ObjectValue ?: return null
    val recognized = (permit.get("recognized") as? AndroidEip712V3Json.BooleanValue)?.value ?: return null
    val recognizedSchema = primary == "Permit" &&
      matchesFields(types.get("Permit"), PERMIT_FIELDS) &&
      matchesFields(types.get("EIP712Domain"), PERMIT_DOMAIN_FIELDS)
    if (!recognized) {
      if (permit.keys() != UNRECOGNIZED_PERMIT_KEYS || recognizedSchema) return null
      return ParsedPermit(null)
    }

    val authority = permit.get("authority") as? AndroidEip712V3Json.ObjectValue ?: return null
    if (
      !recognizedSchema || permit.keys() != RECOGNIZED_PERMIT_KEYS || authority.keys() != AUTHORITY_KEYS ||
      (authority.get("kind") as? AndroidEip712V3Json.StringValue)?.value != "eip2612-permit" ||
      (authority.get("version") as? AndroidEip712V3Json.NumberValue)?.value != "1" ||
      domain.keys() != PERMIT_DOMAIN_KEYS || message.keys() != PERMIT_MESSAGE_KEYS ||
      domain.get("name") !is AndroidEip712V3Json.StringValue || domain.get("version") !is AndroidEip712V3Json.StringValue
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

    val grantsAuthority = (authority.get("grantsAuthority") as? AndroidEip712V3Json.BooleanValue)?.value ?: return null
    val maximumAmount = (authority.get("maximumAmount") as? AndroidEip712V3Json.BooleanValue)?.value ?: return null
    val riskArray = (authority.get("structuralRisks") as? AndroidEip712V3Json.ArrayValue)?.values ?: return null
    val expectedGrants = value != "0"
    val expectedMaximum = value == MAX_UINT256
    val expectedRisks = buildList {
      if (expectedGrants) add(AndroidEip712V3PermitRisk.TOKEN_SPEND_AUTHORITY)
      if (expectedMaximum) add(AndroidEip712V3PermitRisk.MAXIMUM_AMOUNT)
      if (spender == ZERO_ADDRESS) add(AndroidEip712V3PermitRisk.ZERO_SPENDER)
    }
    val structuralRisks = riskArray.map { item ->
      val wireName = (item as? AndroidEip712V3Json.StringValue)?.value ?: return null
      AndroidEip712V3PermitRisk.entries.firstOrNull { it.wireName == wireName } ?: return null
    }
    if (grantsAuthority != expectedGrants || maximumAmount != expectedMaximum || structuralRisks != expectedRisks) return null
    return ParsedPermit(AndroidEip712V3PermitAuthority(
      owner, spender, value, nonce, deadline, verifyingContract, domainChainId,
      grantsAuthority, maximumAmount, structuralRisks,
    ))
  }

  private fun matchesFields(candidate: AndroidEip712V3Json?, expected: List<Pair<String, String>>): Boolean {
    val fields = (candidate as? AndroidEip712V3Json.ArrayValue)?.values ?: return false
    return fields.size == expected.size && fields.zip(expected).all { (field, pair) ->
      val objectValue = field as? AndroidEip712V3Json.ObjectValue
      objectValue?.keys() == FIELD_KEYS &&
        (objectValue.get("name") as? AndroidEip712V3Json.StringValue)?.value == pair.first &&
        (objectValue.get("type") as? AndroidEip712V3Json.StringValue)?.value == pair.second
    }
  }

  private fun canonicalAddress(value: AndroidEip712V3Json?): String? =
    (value as? AndroidEip712V3Json.StringValue)?.value?.takeIf(ADDRESS::matches)

  private fun canonicalUInt256(value: AndroidEip712V3Json?): String? {
    val number = (value as? AndroidEip712V3Json.StringValue)?.value ?: return null
    if (!UINT256.matches(number)) return null
    return number.takeIf { BigInteger(it) <= UINT256_MAX }
  }

  private fun validTypes(types: AndroidEip712V3Json.ObjectValue): Boolean = types.entries.all { (name, fields) ->
    name.isNotEmpty() && (fields as? AndroidEip712V3Json.ArrayValue)?.values?.all { field ->
      val item = field as? AndroidEip712V3Json.ObjectValue
      item?.keys() == FIELD_KEYS && (item.get("name") as? AndroidEip712V3Json.StringValue)?.value?.isNotEmpty() == true &&
        (item.get("type") as? AndroidEip712V3Json.StringValue)?.value?.isNotEmpty() == true
    } == true
  }

  private fun validTree(value: AndroidEip712V3Json, depth: Int = 0): Boolean = when (value) {
    is AndroidEip712V3Json.ObjectValue -> depth <= 16 && value.entries.all { it.first.isNotEmpty() && validTree(it.second, depth + 1) }
    is AndroidEip712V3Json.ArrayValue -> depth <= 16 && value.values.all { validTree(it, depth + 1) }
    else -> true
  }

  /** V3 core rejects array fields; an array in the rendered domain/message is never admissible. */
  private fun validV3Tree(value: AndroidEip712V3Json, depth: Int = 0): Boolean = when (value) {
    is AndroidEip712V3Json.ObjectValue -> depth <= 16 && value.entries.all {
      it.first.isNotEmpty() && validV3Tree(it.second, depth + 1)
    }
    is AndroidEip712V3Json.ArrayValue -> false
    else -> true
  }

  private val ROOT_KEYS = setOf(
    "version", "encoding", "inputCommitment", "primaryType", "types", "domain", "message",
    "omittedFields", "permit",
  )
  private val FIELD_KEYS = setOf("name", "type")
  private val UNRECOGNIZED_PERMIT_KEYS = setOf("recognized")
  private val RECOGNIZED_PERMIT_KEYS = setOf("recognized", "authority")
  private val AUTHORITY_KEYS = setOf(
    "kind", "version", "owner", "spender", "value", "nonce", "deadline", "verifyingContract",
    "domainChainId", "grantsAuthority", "maximumAmount", "structuralRisks",
  )
  private val PERMIT_DOMAIN_KEYS = setOf("name", "version", "chainId", "verifyingContract")
  private val PERMIT_MESSAGE_KEYS = setOf("owner", "spender", "value", "nonce", "deadline")
  private val PERMIT_FIELDS = listOf(
    "owner" to "address", "spender" to "address", "value" to "uint256",
    "nonce" to "uint256", "deadline" to "uint256",
  )
  private val PERMIT_DOMAIN_FIELDS = listOf(
    "name" to "string", "version" to "string", "chainId" to "uint256",
    "verifyingContract" to "address",
  )
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val UINT256 = Regex("0|[1-9][0-9]{0,77}")
  private val UINT256_MAX = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_UINT256 = UINT256_MAX.toString()
  private const val ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

  private class Parser(private val source: String) {
    private var index = 0
    fun value(): AndroidEip712V3Json {
      white()
      return when (take()) {
        '{' -> objectValue()
        '[' -> arrayValue()
        '"' -> AndroidEip712V3Json.StringValue(string())
        't' -> literal("rue", AndroidEip712V3Json.BooleanValue(true))
        'f' -> literal("alse", AndroidEip712V3Json.BooleanValue(false))
        'n' -> literal("ull", AndroidEip712V3Json.NullValue)
        '-', in '0'..'9' -> { index--; AndroidEip712V3Json.NumberValue(number()) }
        else -> throw IllegalArgumentException()
      }
    }
    fun finished(): Boolean { white(); return index == source.length }
    private fun objectValue(): AndroidEip712V3Json.ObjectValue {
      white(); val output = mutableListOf<Pair<String, AndroidEip712V3Json>>()
      if (peek('}')) { index++; return AndroidEip712V3Json.ObjectValue(output) }
      while (true) {
        if (take() != '"') throw IllegalArgumentException()
        val key = string(); if (output.any { it.first == key }) throw IllegalArgumentException()
        white(); if (take() != ':') throw IllegalArgumentException()
        output += key to value(); white()
        when (take()) { '}' -> return AndroidEip712V3Json.ObjectValue(output); ',' -> Unit; else -> throw IllegalArgumentException() }
        white()
      }
    }
    private fun arrayValue(): AndroidEip712V3Json.ArrayValue {
      white(); val output = mutableListOf<AndroidEip712V3Json>()
      if (peek(']')) { index++; return AndroidEip712V3Json.ArrayValue(output) }
      while (true) { output += value(); white(); when (take()) { ']' -> return AndroidEip712V3Json.ArrayValue(output); ',' -> Unit; else -> throw IllegalArgumentException() }; white() }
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
