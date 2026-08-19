package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.net.URI
import java.util.Locale

internal enum class AndroidPersonalSignRisk {
  UNVERIFIED_REQUESTER,
  OPAQUE_MESSAGE,
  NON_PRINTING_CHARACTERS,
  SIWE_ORIGIN_UNVERIFIED,
  SIWE_ORIGIN_MISMATCH,
  SIWE_ADDRESS_MISMATCH,
  SIWE_CHAIN_MISMATCH,
  SIWE_EXPIRED,
  SIWE_NOT_YET_VALID,
  SIWE_ISSUED_IN_FUTURE,
  SIWE_MALFORMED,
}

internal data class AndroidSiweClaims(
  val scheme: String?,
  val domain: String,
  val address: String,
  val statement: String?,
  val uri: String,
  val version: String,
  val chainId: String,
  val nonce: String,
  val issuedAt: String,
  val expirationTime: String?,
  val notBefore: String?,
  val requestId: String?,
  val resources: List<String>?,
)

internal sealed interface AndroidSiweReviewResult {
  data object NotSiwe : AndroidSiweReviewResult
  data object Malformed : AndroidSiweReviewResult
  data class Valid(
    val claims: AndroidSiweClaims,
    val risks: List<AndroidPersonalSignRisk>,
  ) : AndroidSiweReviewResult
}

/** Conservative, full-input EIP-4361 parsing over the native-decoded exact message bytes. */
internal object AndroidSiweReviewPolicy {
  /** Shared internal Keccak implementation for exact public-byte commitments. */
  fun keccak256(input: ByteArray): ByteArray = Keccak256.digest(input)

  fun review(
    message: String,
    selectedAddress: String,
    selectedChainId: String,
    requesterUrl: String?,
    nowSeconds: Long,
  ): AndroidSiweReviewResult = reviewAtMillis(
    message,
    selectedAddress,
    selectedChainId,
    requesterUrl,
    nowSeconds * 1_000L,
  )

  fun reviewAtMillis(
    message: String,
    selectedAddress: String,
    selectedChainId: String,
    requesterUrl: String?,
    nowMillis: Long,
  ): AndroidSiweReviewResult {
    if (!message.contains(SIWE_MARKER)) return AndroidSiweReviewResult.NotSiwe
    if (message.toByteArray(Charsets.UTF_8).size > MAX_MESSAGE_BYTES) {
      return AndroidSiweReviewResult.Malformed
    }
    val claims = parse(message) ?: return AndroidSiweReviewResult.Malformed
    val risks = mutableListOf(AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED)
    if (requesterUrl != null && !originMatches(requesterUrl, claims)) {
      risks += AndroidPersonalSignRisk.SIWE_ORIGIN_MISMATCH
    }
    if (claims.address.lowercase(Locale.ROOT) != selectedAddress) {
      risks += AndroidPersonalSignRisk.SIWE_ADDRESS_MISMATCH
    }
    if (claims.chainId != selectedChainId.removePrefix("eip155:")) {
      risks += AndroidPersonalSignRisk.SIWE_CHAIN_MISMATCH
    }
    parseDateTime(claims.expirationTime)?.let {
      if (it <= nowMillis) risks += AndroidPersonalSignRisk.SIWE_EXPIRED
    }
    parseDateTime(claims.notBefore)?.let {
      if (it > nowMillis) risks += AndroidPersonalSignRisk.SIWE_NOT_YET_VALID
    }
    parseDateTime(claims.issuedAt)?.let {
      if (it > nowMillis) risks += AndroidPersonalSignRisk.SIWE_ISSUED_IN_FUTURE
    }
    return AndroidSiweReviewResult.Valid(claims, risks.toList())
  }

  fun expirationTimeMillis(claims: AndroidSiweClaims): Long? =
    parseDateTime(claims.expirationTime)

  private fun parse(message: String): AndroidSiweClaims? {
    if (message.contains('\r')) return null
    val lines = splitLines(message)
    if (lines.size < MINIMUM_LINE_COUNT) return null

    val header = lines[0]
    if (!header.endsWith(HEADER_SUFFIX)) return null
    val authorityPrefix = header.removeSuffix(HEADER_SUFFIX)
    val separator = authorityPrefix.indexOf("://")
    val scheme: String?
    val domain: String
    if (separator >= 0) {
      scheme = authorityPrefix.substring(0, separator)
      domain = authorityPrefix.substring(separator + 3)
      if (!SCHEME.matches(scheme)) return null
    } else {
      scheme = null
      domain = authorityPrefix
    }
    if (!isAuthority(domain, scheme ?: "https")) return null

    val address = lines[1]
    if (!isCanonicalEip55Address(address)) return null
    if (lines[2].isNotEmpty()) return null

    var index: Int
    val statement: String?
    when {
      lines.getOrNull(3)?.isNotEmpty() == true -> {
        statement = lines[3].takeIf(::isStatement) ?: return null
        if (lines.getOrNull(4) != "") return null
        index = 5
      }
      lines.getOrNull(4)?.startsWith(URI_PREFIX) == true -> {
        statement = null
        index = 4
      }
      lines.getOrNull(3) == "" && lines.getOrNull(4) == "" -> {
        statement = ""
        index = 5
      }
      else -> return null
    }

    val uri = takeField(lines, index++, URI_PREFIX)?.takeIf(::isUri) ?: return null
    val version = takeField(lines, index++, VERSION_PREFIX)?.takeIf { it == "1" } ?: return null
    val chainId = takeField(lines, index++, CHAIN_PREFIX)
      ?.takeIf {
        it.isNotEmpty() &&
          it.all { character -> character in '0'..'9' } &&
          BigInteger(it).toDouble().isFinite()
      }
      ?: return null
    val nonce = takeField(lines, index++, NONCE_PREFIX)?.takeIf(NONCE::matches) ?: return null
    val issuedAt = takeField(lines, index++, ISSUED_PREFIX)?.takeIf { parseDateTimeSyntax(it) }
      ?: return null

    var expirationTime: String? = null
    var notBefore: String? = null
    var requestId: String? = null
    var resources: List<String>? = null
    if (lines.getOrNull(index)?.startsWith(EXPIRATION_PREFIX) == true) {
      expirationTime = takeField(lines, index++, EXPIRATION_PREFIX)
        ?.takeIf { parseDateTimeSyntax(it) }
        ?: return null
    }
    if (lines.getOrNull(index)?.startsWith(NOT_BEFORE_PREFIX) == true) {
      notBefore = takeField(lines, index++, NOT_BEFORE_PREFIX)
        ?.takeIf { parseDateTimeSyntax(it) }
        ?: return null
    }
    if (lines.getOrNull(index)?.startsWith(REQUEST_ID_PREFIX) == true) {
      requestId = takeField(lines, index++, REQUEST_ID_PREFIX)?.takeIf(::isPathCharacters)
        ?: return null
    }
    if (lines.getOrNull(index) == RESOURCES_TITLE) {
      index += 1
      val parsedResources = mutableListOf<String>()
      while (index < lines.size) {
        val resource = lines[index].takeIf { it.startsWith(RESOURCE_PREFIX) }
          ?.removePrefix(RESOURCE_PREFIX)
          ?.takeIf(::isUri)
          ?: return null
        parsedResources += resource
        index += 1
      }
      resources = parsedResources.toList()
    }
    if (index != lines.size) return null

    return AndroidSiweClaims(
      scheme,
      domain,
      address,
      statement,
      uri,
      version,
      chainId,
      nonce,
      issuedAt,
      expirationTime,
      notBefore,
      requestId,
      resources,
    )
  }

  private fun originMatches(requesterUrl: String, claims: AndroidSiweClaims): Boolean = try {
    val requester = URI(requesterUrl)
    val claimedScheme = claims.scheme ?: "https"
    val claimed = URI("$claimedScheme://${claims.domain}")
    !requester.host.isNullOrEmpty() &&
      !claimed.host.isNullOrEmpty() &&
      requester.host.equals(claimed.host, ignoreCase = true) &&
      effectivePort(requester) == effectivePort(claimed)
  } catch (_: Exception) {
    false
  }

  private fun effectivePort(uri: URI): Int = when {
    uri.port < 0 -> -1
    uri.scheme.equals("https", ignoreCase = true) && uri.port == 443 -> -1
    uri.scheme.equals("http", ignoreCase = true) && uri.port == 80 -> -1
    uri.port >= 0 -> uri.port
    else -> -1
  }

  private fun isAuthority(value: String, scheme: String): Boolean {
    if (value.isEmpty() || value.any { it.code !in 0x21..0x7e }) return false
    return try {
      val uri = URI("$scheme://$value")
      uri.rawAuthority == value &&
        uri.userInfo == null &&
        !uri.host.isNullOrEmpty() &&
        uri.rawPath.isEmpty() &&
        uri.rawQuery == null &&
        uri.rawFragment == null
    } catch (_: Exception) {
      false
    }
  }

  private fun isUri(value: String): Boolean {
    if (value.isEmpty() || value.any { it.code !in 0x21..0x7e }) return false
    return try {
      val uri = URI(value)
      uri.isAbsolute && SCHEME.matches(uri.scheme) && uri.toASCIIString() == value
    } catch (_: Exception) {
      false
    }
  }

  private fun isStatement(value: String): Boolean =
    value.isNotEmpty() && value.all { character -> character.code in STATEMENT_CHARACTERS }

  private fun isPathCharacters(value: String): Boolean {
    var index = 0
    while (index < value.length) {
      val character = value[index]
      if (character == '%') {
        if (
          index + 2 >= value.length ||
          !value[index + 1].isAsciiHex() ||
          !value[index + 2].isAsciiHex()
        ) return false
        index += 3
        continue
      }
      val valid =
        character.isAsciiAlphaNumeric() ||
          character in "-._~!$&'()*+,;=:@"
      if (!valid) return false
      index += 1
    }
    return true
  }

  private fun Char.isAsciiAlphaNumeric(): Boolean =
    this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9'

  private fun Char.isAsciiHex(): Boolean =
    this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'

  private fun takeField(lines: List<String>, index: Int, prefix: String): String? =
    lines.getOrNull(index)?.takeIf { it.startsWith(prefix) }?.removePrefix(prefix)

  private fun splitLines(value: String): List<String> {
    val result = mutableListOf<String>()
    var start = 0
    while (true) {
      val end = value.indexOf('\n', start)
      if (end < 0) {
        result += value.substring(start)
        return result
      }
      result += value.substring(start, end)
      start = end + 1
    }
  }

  private fun parseDateTimeSyntax(value: String): Boolean = parseDateTimeParts(value) != null

  private fun parseDateTime(value: String?): Long? {
    if (value == null) return null
    val parts = parseDateTimeParts(value) ?: return null
    if (parts.second == 60) return null
    val days = daysFromCivil(parts.year, parts.month, parts.day)
    return (
      days * 86_400L +
        parts.hour * 3_600L +
        parts.minute * 60L +
        parts.second -
        parts.offsetSeconds
      ) * 1_000L + parts.fractionMillis
  }

  private fun parseDateTimeParts(value: String): DateTimeParts? {
    val match = DATE_TIME.matchEntire(value) ?: return null
    val year = match.groupValues[1].toInt()
    val month = match.groupValues[2].toInt()
    val day = match.groupValues[3].toInt()
    val hour = match.groupValues[4].toInt()
    val minute = match.groupValues[5].toInt()
    val second = match.groupValues[6].toInt()
    // Foundation's native parser rejects leap-second text, so keep the two
    // platforms fail-closed instead of accepting a timestamp we cannot rank.
    if (second == 60) return null
    val fraction = match.groupValues[7].removePrefix(".")
    val fractionMillis = fraction.take(3).padEnd(3, '0').toIntOrNull() ?: 0
    if (day !in 1..daysInMonth(year, month)) return null
    val zone = match.groupValues[8]
    val offsetSeconds = if (zone.equals("z", ignoreCase = true)) {
      0L
    } else {
      val sign = if (zone[0] == '-') -1L else 1L
      val offsetHour = zone.substring(1, 3).toLong()
      val offsetMinute = zone.substring(4, 6).toLong()
      sign * (offsetHour * 3_600L + offsetMinute * 60L)
    }
    return DateTimeParts(year, month, day, hour, minute, second, fractionMillis, offsetSeconds)
  }

  // Proleptic Gregorian days since 1970-01-01, valid for the four-digit SIWE year range.
  private fun daysFromCivil(year: Int, month: Int, day: Int): Long {
    val adjustedYear = year - if (month <= 2) 1 else 0
    val era = Math.floorDiv(adjustedYear, 400)
    val yearOfEra = adjustedYear - era * 400
    val shiftedMonth = month + if (month > 2) -3 else 9
    val dayOfYear = (153 * shiftedMonth + 2) / 5 + day - 1
    val dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
    return era * 146_097L + dayOfEra - 719_468L
  }

  private fun daysInMonth(year: Int, month: Int): Int = when (month) {
    1, 3, 5, 7, 8, 10, 12 -> 31
    4, 6, 9, 11 -> 30
    2 -> if (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) 29 else 28
    else -> 0
  }

  /** Exact spelling emitted by ethers `getAddress`, shared by native request boundaries. */
  fun isCanonicalEip55Address(address: String): Boolean {
    if (!ADDRESS.matches(address)) return false
    val lower = address.substring(2).lowercase(Locale.ROOT)
    val hash = Keccak256.digest(lower.toByteArray(Charsets.US_ASCII))
    for (index in lower.indices) {
      val character = lower[index]
      if (character !in 'a'..'f') continue
      val nibble = if (index % 2 == 0) {
        (hash[index / 2].toInt() ushr 4) and 0x0f
      } else {
        hash[index / 2].toInt() and 0x0f
      }
      val expected = if (nibble >= 8) character.uppercaseChar() else character
      if (address[index + 2] != expected) return false
    }
    return true
  }

  private data class DateTimeParts(
    val year: Int,
    val month: Int,
    val day: Int,
    val hour: Int,
    val minute: Int,
    val second: Int,
    val fractionMillis: Int,
    val offsetSeconds: Long,
  )

  private object Keccak256 {
    fun digest(input: ByteArray): ByteArray {
      val state = LongArray(25)
      var offset = 0
      while (input.size - offset >= RATE_BYTES) {
        absorb(state, input, offset)
        permute(state)
        offset += RATE_BYTES
      }
      val block = ByteArray(RATE_BYTES)
      input.copyInto(block, 0, offset, input.size)
      val remaining = input.size - offset
      block[remaining] = 0x01
      block[RATE_BYTES - 1] = (block[RATE_BYTES - 1].toInt() or 0x80).toByte()
      absorb(state, block, 0)
      permute(state)
      return ByteArray(32) { index ->
        ((state[index / 8] ushr ((index % 8) * 8)) and 0xffL).toByte()
      }
    }

    private fun absorb(state: LongArray, input: ByteArray, offset: Int) {
      for (index in 0 until RATE_BYTES) {
        state[index / 8] = state[index / 8] xor
          ((input[offset + index].toLong() and 0xffL) shl ((index % 8) * 8))
      }
    }

    private fun permute(state: LongArray) {
      val columns = LongArray(5)
      val mixed = LongArray(25)
      for (round in ROUND_CONSTANTS) {
        for (x in 0 until 5) {
          columns[x] = state[x] xor state[x + 5] xor state[x + 10] xor state[x + 15] xor state[x + 20]
        }
        for (x in 0 until 5) {
          val delta = columns[(x + 4) % 5] xor java.lang.Long.rotateLeft(columns[(x + 1) % 5], 1)
          for (y in 0 until 5) state[x + 5 * y] = state[x + 5 * y] xor delta
        }
        for (x in 0 until 5) for (y in 0 until 5) {
          mixed[y + 5 * ((2 * x + 3 * y) % 5)] =
            java.lang.Long.rotateLeft(state[x + 5 * y], ROTATIONS[x + 5 * y])
        }
        for (x in 0 until 5) for (y in 0 until 5) {
          state[x + 5 * y] = mixed[x + 5 * y] xor
            (mixed[(x + 1) % 5 + 5 * y].inv() and mixed[(x + 2) % 5 + 5 * y])
        }
        state[0] = state[0] xor round
      }
    }

    private const val RATE_BYTES = 136
    private val ROTATIONS = intArrayOf(
      0, 1, 62, 28, 27,
      36, 44, 6, 55, 20,
      3, 10, 43, 25, 39,
      41, 45, 15, 21, 8,
      18, 2, 61, 56, 14,
    )
    private val ROUND_CONSTANTS = longArrayOf(
      0x0000000000000001L, 0x0000000000008082L, -0x7fffffffffff7f76L,
      -0x7fffffff7fff8000L, 0x000000000000808bL, 0x0000000080000001L,
      -0x7fffffff7fff7f7fL, -0x7fffffffffff7ff7L, 0x000000000000008aL,
      0x0000000000000088L, 0x0000000080008009L, 0x000000008000000aL,
      0x000000008000808bL, -0x7fffffffffffff75L, -0x7fffffffffff7f77L,
      -0x7fffffffffff7ffdL, -0x7fffffffffff7ffeL, -0x7fffffffffffff80L,
      0x000000000000800aL, -0x7fffffff7ffffff6L, -0x7fffffff7fff7f7fL,
      -0x7fffffffffff7f80L, 0x0000000080000001L, -0x7fffffff7fff7ff8L,
    )
  }

  private const val SIWE_MARKER = "wants you to sign in with your Ethereum account"
  private const val HEADER_SUFFIX = " wants you to sign in with your Ethereum account:"
  private const val URI_PREFIX = "URI: "
  private const val VERSION_PREFIX = "Version: "
  private const val CHAIN_PREFIX = "Chain ID: "
  private const val NONCE_PREFIX = "Nonce: "
  private const val ISSUED_PREFIX = "Issued At: "
  private const val EXPIRATION_PREFIX = "Expiration Time: "
  private const val NOT_BEFORE_PREFIX = "Not Before: "
  private const val REQUEST_ID_PREFIX = "Request ID: "
  private const val RESOURCES_TITLE = "Resources:"
  private const val RESOURCE_PREFIX = "- "
  private const val MINIMUM_LINE_COUNT = 9
  private const val MAX_MESSAGE_BYTES = 8 * 1024
  private val SCHEME = Regex("[A-Za-z][A-Za-z0-9+.-]*")
  private val ADDRESS = Regex("0x[0-9A-Fa-f]{40}")
  private val NONCE = Regex("[A-Za-z0-9]{8,}")
  private val DATE_TIME = Regex(
    "([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])[Tt]" +
      "([01][0-9]|2[0-3]):([0-5][0-9]):([0-5][0-9]|60)(\\.[0-9]+)?" +
      "([Zz]|[+-]([01][0-9]|2[0-3]):[0-5][0-9])",
  )
  private val STATEMENT_CHARACTERS =
    (0x61..0x7a) + (0x41..0x5a) + (0x30..0x39) +
      (0x20..0x21) + (0x23..0x24) + (0x26..0x3b) +
      listOf(0x3d) + (0x3f..0x40) + listOf(0x5b, 0x5d, 0x5f, 0x7e)
}
