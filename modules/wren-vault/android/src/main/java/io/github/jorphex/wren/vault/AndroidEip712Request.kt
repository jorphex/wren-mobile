package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import kotlin.math.abs

internal val EIP712_REQUEST_IDENTITY = Regex("[A-Za-z0-9][A-Za-z0-9._:-]{0,255}")

/** Shared bridge fields for native EIP-712 request admission. */
internal data class AndroidEip712Request(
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

internal data class AndroidEip712V3Request(
  val request: AndroidEip712Request,
  val sourceCommitment: String,
  val sourceCommitmentBytes: ByteArray,
)

internal object AndroidEip712RequestParser {
  fun parseV4(value: Map<String, Any?>, nowSeconds: Long): AndroidEip712Request? {
    if (value.keys != REQUEST_KEYS || value["kind"] != "eip712V4") return null
    return parse(value, nowSeconds)
  }

  fun parseV3(value: Map<String, Any?>, nowSeconds: Long): AndroidEip712V3Request? {
    if (value.keys != V3_REQUEST_KEYS || value["kind"] != "eip712V3") return null
    val sourceCommitment = (value["sourceCommitment"] as? String)
      ?.takeIf(SOURCE_COMMITMENT::matches) ?: return null
    val sourceCommitmentBytes = decodeHex(sourceCommitment) ?: return null
    val request = parse(value, nowSeconds) ?: return null
    return AndroidEip712V3Request(request, sourceCommitment, sourceCommitmentBytes)
  }

  private fun parse(value: Map<String, Any?>, nowSeconds: Long): AndroidEip712Request? {
    val identity = (value["identity"] as? String)?.takeIf(EIP712_REQUEST_IDENTITY::matches)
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
    return AndroidEip712Request(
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
  private val V3_REQUEST_KEYS = REQUEST_KEYS + "sourceCommitment"
  private val SOURCE_COMMITMENT = Regex("0x[0-9a-f]{64}")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val CHAIN = Regex("eip155:([1-9][0-9]*)")
  private val SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private val MAX_CHAIN = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private const val MAX_PAYLOAD = 32 * 1024
  private const val MAX_TTL_SECONDS = 15 * 60L
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
}

/** Stable wall time advanced by monotonic elapsed time for the duration of a review. */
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
