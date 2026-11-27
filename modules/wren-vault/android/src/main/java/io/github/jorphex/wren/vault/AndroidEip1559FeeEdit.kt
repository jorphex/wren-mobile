package io.github.jorphex.wren.vault

import java.io.ByteArrayOutputStream
import java.math.BigInteger
import kotlin.math.abs

internal data class AndroidEip1559FeeEditTransaction(
  val chainId: String,
  val nonce: BigInteger,
  val to: String?,
  val value: BigInteger,
  val data: String,
  val gasLimit: BigInteger,
  val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val unsignedSerialized: String,
  val unsignedBytes: ByteArray,
  val fingerprint: String,
) {
  fun clear() = unsignedBytes.fill(0)
}

internal data class AndroidEip1559FeeEditProof(
  val sourceOperationId: String,
  val sourceProfile: String,
  val sourcePreflightFingerprint: String,
  val original: AndroidEip1559FeeEditTransaction,
  val edited: AndroidEip1559FeeEditTransaction,
  val maxBaseFeePerGas: BigInteger,
  val observedAtMs: Long,
  val expiresAtMs: Long,
  val fingerprint: String,
  private val sourceUnsignedBytes: ByteArray,
  private val sourceFingerprintBytes: ByteArray,
  private val preparationFingerprintBytes: ByteArray,
) {
  fun clear() {
    original.clear()
    edited.clear()
    sourceUnsignedBytes.fill(0)
    sourceFingerprintBytes.fill(0)
    preparationFingerprintBytes.fill(0)
  }
}

internal data class AndroidEip1559FeeEditExpectation(
  val profile: String,
  val operationId: String,
  val chainId: String,
  val configFingerprint: String,
  val signerId: String,
  val signerAddress: String,
  val nonce: BigInteger,
  val to: String?,
  val value: BigInteger,
  val data: String,
  val gasLimit: BigInteger,
  val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val unsignedSerialized: String,
  val evidenceExpiresAtMs: Long,
)

/** Strict wire parser/rebuilder for `eip1559-user-fee-edit-preparation-v1`. */
internal object AndroidEip1559FeeEditParser {
  fun parse(
    value: Any?,
    expected: AndroidEip1559FeeEditExpectation,
    nowMs: Long,
  ): AndroidEip1559FeeEditProof? {
    val root = record(value, ROOT_KEYS) ?: return null
    if (root["kind"] != "eip1559-fee-edit-preparation" ||
      root["phase"] != "user-fees-prepared" || safeLong(root["schemaVersion"] as? Number) != 1L ||
      root["profile"] != "eip1559-user-fee-edit-preparation-v1" ||
      root["confirmable"] != false || root["signable"] != false || root["broadcastable"] != false
    ) return null
    val source = record(root["source"], SOURCE_KEYS) ?: return null
    if (source["state"] != "reviewing" || source["profile"] != expected.profile ||
      source["operationId"] == expected.operationId || source["chainId"] != expected.chainId ||
      source["configFingerprint"] != expected.configFingerprint || source["signerId"] != expected.signerId ||
      source["signerAddress"] != expected.signerAddress
    ) return null
    val sourceOperationId = (source["operationId"] as? String)?.takeIf(OPERATION_ID::matches) ?: return null
    val sourceProfile = source["profile"] as? String ?: return null
    val operation = SOURCE_OPERATIONS[sourceProfile] ?: return null
    val sourceChainId = expected.chainId
    if (AndroidChainSigningProfiles.find(sourceChainId, operation) == null) return null
    val sourceConfig = hash(source["configFingerprint"]) ?: return null
    val sourcePreflight = hash(source["preflightFingerprint"]) ?: return null
    val sourceSignerId = (source["signerId"] as? String)?.takeIf(SIGNER_ID::matches) ?: return null
    val sourceSignerAddress = (source["signerAddress"] as? String)?.takeIf(::canonicalAddress) ?: return null
    if (sourceSignerId.substringAfterLast(':') != sourceSignerAddress.lowercase()) return null
    val sourceUnsigned = unsigned(source["unsignedTransaction"]) ?: return null
    val sourceCreatedAt = safeTime(source["createdAt"] as? Number) ?: return null
    val sourceUpdatedAt = safeTime(source["updatedAt"] as? Number) ?: return null
    if (sourceUpdatedAt < sourceCreatedAt) return null

    val original = parseTransaction(root["original"], sourceChainId) ?: run { sourceUnsigned.second.fill(0); return null }
    val edited = parseTransaction(root["edited"], sourceChainId) ?: run {
      sourceUnsigned.second.fill(0); original.clear(); return null
    }
    fun invalid(): AndroidEip1559FeeEditProof? {
      sourceUnsigned.second.fill(0); original.clear(); edited.clear(); return null
    }
    if (sourceUnsigned.first != original.unsignedSerialized ||
      original.chainId != sourceChainId || original.chainId != edited.chainId ||
      original.nonce != edited.nonce || original.to != edited.to || original.value != edited.value ||
      original.data != edited.data || original.gasLimit != edited.gasLimit ||
      original.unsignedSerialized == edited.unsignedSerialized || original.fingerprint == edited.fingerprint ||
      (original.maxFeePerGas == edited.maxFeePerGas &&
        original.maxPriorityFeePerGas == edited.maxPriorityFeePerGas)
    ) return invalid()
    if ((original.to == null && sourceProfile != "single-contract-call-type2-v1") ||
      (sourceProfile == "native-transfer-type2-v1" && original.data != "0x") ||
      (sourceProfile == "erc20-transfer-type2-v1" &&
        (original.value.signum() != 0 || !ERC20_TRANSFER_DATA.matches(original.data)))
    ) return invalid()

    val fees = record(root["fees"], FEE_KEYS) ?: return invalid()
    val maxBase = uint(fees["maxBaseFeePerGas"]) ?: return invalid()
    val maxPriority = uint(fees["maxPriorityFeePerGas"]) ?: return invalid()
    val maxFee = uint(fees["maxFeePerGas"]) ?: return invalid()
    if (fees["policy"] != "user-override" || maxFee.signum() == 0 || maxPriority > maxFee ||
      maxBase != maxFee.subtract(maxPriority) || edited.maxFeePerGas != maxFee ||
      edited.maxPriorityFeePerGas != maxPriority
    ) return invalid()
    val observedAt = safeTime(root["observedAtMs"] as? Number) ?: return invalid()
    val expiresAt = safeTime(root["expiresAtMs"] as? Number) ?: return invalid()
    if (nowMs < 0 || observedAt < sourceUpdatedAt || expiresAt <= observedAt ||
      expiresAt - observedAt > MAX_TTL_MS || nowMs >= expiresAt ||
      expected.evidenceExpiresAtMs > expiresAt
    ) return invalid()

    val expectedSourceFingerprint = framed(
      listOf(
        "wren.eip1559-fee-edit.source.v1", sourceOperationId, sourceProfile, sourceChainId,
        sourceConfig, sourcePreflight, sourceSignerId, sourceSignerAddress, sourceUnsigned.first,
        "reviewing", sourceCreatedAt.toString(), sourceUpdatedAt.toString(),
      ),
    )
    val suppliedSourceFingerprint = hash(root["sourceFingerprint"]) ?: return invalid()
    val suppliedFingerprint = hash(root["fingerprint"]) ?: return invalid()
    val expectedFingerprint = framed(
      listOf(
        "wren.eip1559-fee-edit.preparation.v1", "eip1559-user-fee-edit-preparation-v1",
        expectedSourceFingerprint, original.fingerprint, edited.fingerprint, maxBase.toString(),
        maxPriority.toString(), maxFee.toString(), observedAt.toString(), expiresAt.toString(),
      ),
    )
    if (suppliedSourceFingerprint != expectedSourceFingerprint || suppliedFingerprint != expectedFingerprint ||
      edited.chainId != expected.chainId || edited.nonce != expected.nonce || edited.to != expected.to ||
      edited.value != expected.value || edited.data != expected.data || edited.gasLimit != expected.gasLimit ||
      edited.maxFeePerGas != expected.maxFeePerGas ||
      edited.maxPriorityFeePerGas != expected.maxPriorityFeePerGas ||
      edited.unsignedSerialized != expected.unsignedSerialized
    ) return invalid()
    return AndroidEip1559FeeEditProof(
      sourceOperationId, sourceProfile, sourcePreflight, original, edited, maxBase,
      observedAt, expiresAt, suppliedFingerprint, sourceUnsigned.second,
      decodeHex(suppliedSourceFingerprint) ?: return invalid(),
      decodeHex(suppliedFingerprint) ?: return invalid(),
    )
  }

  private fun parseTransaction(value: Any?, chainId: String): AndroidEip1559FeeEditTransaction? {
    val transaction = record(value, TRANSACTION_KEYS) ?: return null
    if (transaction["type"] != "eip1559") return null
    if (transaction["chainId"] != chainId) return null
    val nonce = uint(transaction["nonce"], MAX_SAFE_NONCE) ?: return null
    val to = if (transaction["to"] == "") null else
      (transaction["to"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val amount = uint(transaction["value"]) ?: return null
    val data = (transaction["data"] as? String)?.takeIf {
      it.length in 2..(2 + MAX_DATA_BYTES * 2) && it.length % 2 == 0 && HEX_DATA.matches(it)
    } ?: return null
    if (to == null && data == "0x") return null
    val gas = uint(transaction["gasLimit"], MAX_GAS) ?: return null
    val maximum = uint(transaction["maxFeePerGas"], MAX_FEE)?.takeIf { it.signum() > 0 } ?: return null
    val priority = uint(transaction["maxPriorityFeePerGas"], MAX_FEE) ?: return null
    if (!AndroidChainSigningProfiles.validatesFees(chainId, priority) || gas.signum() == 0 || priority > maximum || gas.multiply(maximum) > MAX_UINT256 ||
      amount.add(gas.multiply(maximum)) > MAX_UINT256
    ) return null
    val accessList = transaction["accessList"] as? List<*> ?: return null
    if (accessList.isNotEmpty()) return null
    val encoded = unsigned(transaction["unsignedSerialized"]) ?: return null
    val base = listOf(
      "wren.eip1559-fee-edit.transaction.v1", chainId, nonce.toString(), to.orEmpty(), amount.toString(), data,
      gas.toString(), maximum.toString(), priority.toString(), "access-list:empty", encoded.first,
    )
    val expectedFingerprint = framed(base)
    val suppliedFingerprint = hash(transaction["fingerprint"]) ?: run { encoded.second.fill(0); return null }
    if (expectedFingerprint != suppliedFingerprint) { encoded.second.fill(0); return null }
    return AndroidEip1559FeeEditTransaction(
      chainId, nonce, to, amount, data, gas, maximum, priority,
      encoded.first, encoded.second, suppliedFingerprint,
    )
  }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.size != keys.size || raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return raw as Map<String, Any?>
  }

  /** The Expo bridge converts the domain bigint members to canonical decimal strings. */
  private fun uint(value: Any?, maximum: BigInteger = MAX_UINT256): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..78 || !DECIMAL.matches(text)) return null
    return try { BigInteger(text).takeIf { it <= maximum } } catch (_: NumberFormatException) { null }
  }

  private fun unsigned(value: Any?): Pair<String, ByteArray>? {
    val text = value as? String ?: return null
    if (text.length !in 4..(2 + MAX_UNSIGNED_BYTES * 2) || text.length % 2 != 0 ||
      !text.startsWith("0x02") || text.substring(2).any { it !in '0'..'9' && it !in 'a'..'f' }
    ) return null
    return text to (decodeHex(text) ?: return null)
  }

  private fun hash(value: Any?): String? = (value as? String)?.takeIf(HASH::matches)
  private fun safeTime(value: Number?): Long? = safeLong(value)?.takeIf { it in 1..MAX_DATE_MS }
  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { abs(it) <= MAX_SAFE }
    is Float, is Double -> value.toDouble().takeIf {
      it.isFinite() && abs(it) <= MAX_SAFE.toDouble() && it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }

  private fun canonicalAddress(value: String): Boolean =
    AndroidSiweReviewPolicy.isCanonicalEip55Address(value) && value.substring(2).any { it != '0' }

  private fun framed(fields: List<String>): String {
    val output = ByteArrayOutputStream()
    fields.forEach { field ->
      val bytes = field.toByteArray(Charsets.UTF_8)
      output.write((bytes.size ushr 24) and 0xff)
      output.write((bytes.size ushr 16) and 0xff)
      output.write((bytes.size ushr 8) and 0xff)
      output.write(bytes.size and 0xff)
      output.write(bytes)
    }
    val bytes = output.toByteArray()
    return try { hex(AndroidSiweReviewPolicy.keccak256(bytes)) } finally { bytes.fill(0) }
  }

  private fun decodeHex(value: String): ByteArray? {
    if (!value.startsWith("0x") || value.length % 2 != 0) return null
    return ByteArray((value.length - 2) / 2).also { output ->
      for (index in output.indices) {
        val high = value[index * 2 + 2].digitToIntOrNull(16) ?: return null
        val low = value[index * 2 + 3].digitToIntOrNull(16) ?: return null
        output[index] = ((high shl 4) or low).toByte()
      }
    }
  }

  private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) {
    append("0x")
    bytes.forEach { byte ->
      val value = byte.toInt() and 0xff
      append(HEX[value ushr 4]); append(HEX[value and 0x0f])
    }
  }

  private val ROOT_KEYS = setOf(
    "kind", "phase", "schemaVersion", "profile", "confirmable", "signable", "broadcastable",
    "source", "sourceFingerprint", "original", "edited", "fees", "observedAtMs", "expiresAtMs",
    "fingerprint",
  )
  private val SOURCE_KEYS = setOf(
    "operationId", "profile", "chainId", "configFingerprint", "preflightFingerprint", "signerId",
    "signerAddress", "unsignedTransaction", "state", "createdAt", "updatedAt",
  )
  private val TRANSACTION_KEYS = setOf(
    "type", "chainId", "nonce", "to", "value", "data", "gasLimit", "maxFeePerGas",
    "maxPriorityFeePerGas", "accessList", "unsignedSerialized", "fingerprint",
  )
  private val FEE_KEYS = setOf("policy", "maxBaseFeePerGas", "maxPriorityFeePerGas", "maxFeePerGas")
  private val SOURCE_OPERATIONS = mapOf(
    "native-transfer-type2-v1" to "native-transfer",
    "single-contract-call-type2-v1" to "contract-call",
    "erc20-transfer-type2-v1" to "erc20-transfer",
  )
  private val OPERATION_ID = Regex("txop:[0-9a-f]{32}")
  private val SIGNER_ID = Regex("local:[0-9a-f]{32}:0x[0-9a-f]{40}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val HEX_DATA = Regex("0x[0-9a-f]*")
  private val ERC20_TRANSFER_DATA = Regex(
    "0xa9059cbb000000000000000000000000(?!0000000000000000000000000000000000000000)[0-9a-f]{40}[0-9a-f]{64}",
  )
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_SAFE_NONCE = BigInteger.valueOf(9_007_199_254_740_991L)
  private val MAX_GAS = BigInteger.valueOf(12_500_000L)
  private val MAX_FEE = BigInteger.valueOf(9_999_000_000_000L)
  private const val MAX_DATA_BYTES = MAX_CONTRACT_CALL_DATA_BYTES
  private const val MAX_UNSIGNED_BYTES = MAX_CONTRACT_CALL_TRANSACTION_BYTES
  private const val MAX_TTL_MS = 60_000L
  private const val MAX_DATE_MS = 8_640_000_000_000_000L
  private const val MAX_SAFE = 9_007_199_254_740_991L
  private const val HEX = "0123456789abcdef"
}
