package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.nio.ByteBuffer
import kotlin.math.abs

/** Public request boundary for the dedicated, qualification-only EIP-7702 self-revocation flow. */
internal data class AndroidEip7702RevocationRequest(
  val operationId: String,
  val signer: AndroidEip7702RevocationSigner,
  val chainId: String,
  val nonce: BigInteger,
  val authorizationNonce: BigInteger,
  val expectedFinalNonce: BigInteger,
  val gasLimit: BigInteger,
  val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val template: ByteArray,
  val currentDelegate: String,
  val delegateCodeHash: String,
  val maximumNativeFee: BigInteger,
  val nativeBalanceAfter: BigInteger,
  val warnings: List<String>,
  val preflightFingerprint: String,
  val configFingerprint: String,
  val evidenceExpiresAtMs: Long,
  val createdAtMs: Long,
) {
  fun clear() {
    signer.addressBytes.fill(0)
    template.fill(0)
  }
}

internal data class AndroidEip7702RevocationSigner(
  val id: String,
  val vaultId: String,
  val accountType: String,
  val address: String,
  val addressBytes: ByteArray,
  val derivationPath: String?,
) {
  fun admittedSigner() = AndroidAdmittedSigner(vaultId, accountType, address.lowercase(), derivationPath)
}

/** Independent fail-closed parser; no digest, signature, or approval state is accepted from TS. */
internal object AndroidEip7702RevocationRequestParser {
  fun parse(value: Map<String, Any?>, nowMs: Long): AndroidEip7702RevocationRequest? {
    if (value.keys != ROOT_KEYS || value["kind"] != "eip7702Revocation" ||
      value["phase"] != "eip7702-revocation-signing-request" ||
      value["profile"] != "eip7702-self-revocation-type4-v1" || value["confirmable"] != false
    ) return null
    val operationId = string(value["operationId"], 37)?.takeIf(OPERATION_ID::matches) ?: return null
    val signerValue = value["signer"] as? Map<*, *> ?: return null
    val signerKeys = if (signerValue["type"] == "seed") SIGNER_SEED_KEYS else SIGNER_PRIVATE_KEY_KEYS
    val signer = parseSigner(record(signerValue, signerKeys) ?: return null) ?: return null
    val chain = (value["chain"] as? Map<*, *>) ?: return null
    if (chain.keys != CHAIN_KEYS || chain["id"] !is String || !CAIP_CHAIN.matches(chain["id"] as String)) return null
    val chainId = chain["id"] as String
    if (chainId != "eip155:1" && chainId != "eip155:11155111") return null
    val chainName = chain["name"] as? String ?: return null
    if (chainName.isEmpty() || chainName.length > 96) return null
    val testnet = chain["testnet"] as? Boolean ?: return null
    val currency = chain["currency"] as? Map<*, *> ?: return null
    if (currency.keys != CURRENCY_KEYS) return null
    val symbol = currency["symbol"] as? String ?: return null
    val decimals = safeLong(currency["decimals"] as? Number) ?: return null
    if (symbol.isEmpty() || symbol.length > 16 || decimals !in 0..36) return null
    val transaction = record(value["transaction"], TRANSACTION_KEYS) ?: return null
    val txChain = string(transaction["chainId"], 78) ?: return null
    if (txChain != chainId.substringAfter(':')) return null
    val nonce = decimal(transaction["nonce"], 16, MAX_SAFE) ?: return null
    val authorizationNonce = decimal(transaction["authorizationNonce"], 16, MAX_SAFE) ?: return null
    val expectedFinalNonce = decimal(transaction["expectedFinalNonce"], 16, MAX_SAFE) ?: return null
    if (authorizationNonce != nonce + ONE || expectedFinalNonce != nonce + TWO) return null
    val to = (transaction["to"] as? String)?.takeIf(::canonicalAddress) ?: return null
    if (to != signer.address) return null
    if (transaction["authorizationAddress"] != ZERO_ADDRESS || transaction["value"] != "0" || transaction["data"] != "0x") return null
    val gas = decimal(transaction["gasLimit"], 16, MAX_GAS) ?: return null
    if (gas < INTRINSIC_GAS) return null
    val maxFee = decimal(transaction["maxFeePerGas"], 78, MAX_FEE) ?: return null
    val priority = decimal(transaction["maxPriorityFeePerGas"], 78, MAX_FEE) ?: return null
    if (maxFee == ZERO || priority > maxFee) return null
    val templateHex = (transaction["templateSerialized"] as? String)?.takeIf { canonicalHex(it, MAX_TEMPLATE_BYTES) } ?: return null
    val template = decodeHex(templateHex) ?: return null
    if (template.firstOrNull()?.toInt() != TYPE_4) return null

    val evidence = record(value["reviewEvidence"], EVIDENCE_KEYS) ?: return null
    val delegate = (evidence["currentDelegate"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val codeHash = (evidence["delegateCodeHash"] as? String)?.takeIf(::hash) ?: return null
    val maximumNativeFee = decimal(evidence["maximumNativeFee"], 78, MAX_UINT256) ?: return null
    val nativeBalanceAfter = decimal(evidence["nativeBalanceAfter"], 78, MAX_UINT256) ?: return null
    if (gas.multiply(maxFee) != maximumNativeFee) return null
    if (evidence["simulationSucceeded"] != true) return null
    val warnings = (evidence["warnings"] as? List<*>)?.map { it as? String ?: return null } ?: return null
    val expectedWarnings = if (testnet) listOf("testnet", "delegated-account") else listOf("delegated-account")
    if (warnings != expectedWarnings) return null
    val preflight = (value["preflightFingerprint"] as? String)?.takeIf(::hash) ?: return null
    val config = (value["configFingerprint"] as? String)?.takeIf(::hash) ?: return null
    val createdAt = safeLong(value["createdAtMs"] as? Number) ?: return null
    val expiresAt = safeLong(value["evidenceExpiresAtMs"] as? Number) ?: return null
    if (nowMs < 0 || createdAt < 0 || createdAt > nowMs || expiresAt <= createdAt || expiresAt - createdAt > MAX_TTL_MS) return null
    return AndroidEip7702RevocationRequest(
      operationId, signer, chainId, nonce, authorizationNonce, expectedFinalNonce, gas,
      maxFee, priority, template, delegate, codeHash, maximumNativeFee, nativeBalanceAfter,
      warnings, preflight, config, expiresAt, createdAt,
    )
  }

  private fun parseSigner(value: Map<String, Any?>): AndroidEip7702RevocationSigner? {
    val id = string(value["id"], 256) ?: return null
    val type = (value["type"] as? String)?.takeIf { it == "seed" || it == "private-key" } ?: return null
    val address = (value["address"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val vaultId = (value["vaultId"] as? String)?.takeIf { VAULT_ID.matches(it) } ?: return null
    val path = value["derivationPath"]
    if (type == "seed" && (path !is String || !PATH.matches(path))) return null
    if (type == "private-key" && value.containsKey("derivationPath")) return null
    return AndroidEip7702RevocationSigner(id, vaultId, type, address, decodeHex(address) ?: return null, path as String?)
  }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val map = value as? Map<*, *> ?: return null
    if (map.keys.any { it !is String } || map.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return map as Map<String, Any?>
  }

  private fun string(value: Any?, max: Int): String? = (value as? String)?.takeIf { it.isNotEmpty() && it.length <= max }
  private fun decimal(value: Any?, maxDigits: Int, max: BigInteger): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..maxDigits || !DECIMAL.matches(text)) return null
    return runCatching { BigInteger(text) }.getOrNull()?.takeIf { it <= max }
  }
  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { abs(it) <= MAX_SAFE_LONG }
    is Float, is Double -> value.toDouble().takeIf { it.isFinite() && abs(it) <= MAX_SAFE_LONG.toDouble() && it == it.toLong().toDouble() }?.toLong()
    else -> null
  }
  private fun canonicalAddress(value: String): Boolean =
    AndroidSiweReviewPolicy.isCanonicalEip55Address(value) && value.substring(2).any { it != '0' }
  private fun canonicalHex(value: String, maxBytes: Int): Boolean = value.startsWith("0x") && value.length % 2 == 0 && value.length <= 2 + maxBytes * 2 && value.substring(2).all(::hexDigit)
  private fun hash(value: String): Boolean = HASH.matches(value)
  private fun hexDigit(value: Char) = value in '0'..'9' || value in 'a'..'f'
  private fun decodeHex(value: String): ByteArray? {
    if (value.length < 2 || !value.startsWith("0x") || value.length % 2 != 0) return null
    val output = ByteArray((value.length - 2) / 2)
    for (i in output.indices) {
      val high = value[i * 2 + 2].digitToIntOrNull(16) ?: return null
      val low = value[i * 2 + 3].digitToIntOrNull(16) ?: return null
      output[i] = (high * 16 + low).toByte()
    }
    return output
  }

  private val ROOT_KEYS = setOf("kind", "phase", "profile", "confirmable", "operationId", "signer", "chain", "transaction", "reviewEvidence", "preflightFingerprint", "configFingerprint", "evidenceExpiresAtMs", "createdAtMs")
  private val SIGNER_SEED_KEYS = setOf("id", "type", "address", "vaultId", "derivationPath")
  private val SIGNER_PRIVATE_KEY_KEYS = setOf("id", "type", "address", "vaultId")
  private val CHAIN_KEYS = setOf("id", "name", "testnet", "currency")
  private val CURRENCY_KEYS = setOf("symbol", "decimals")
  private val TRANSACTION_KEYS = setOf("chainId", "nonce", "authorizationNonce", "expectedFinalNonce", "to", "value", "data", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "authorizationAddress", "templateSerialized")
  private val EVIDENCE_KEYS = setOf("currentDelegate", "delegateCodeHash", "maximumNativeFee", "nativeBalanceAfter", "simulationSucceeded", "warnings")
  private val OPERATION_ID = Regex("txop:[0-9a-f]{32}")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val CAIP_CHAIN = Regex("eip155:[1-9][0-9]{0,77}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val PATH = Regex("m/(0|[1-9][0-9]*)('?)(/(0|[1-9][0-9]*)('?))*")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_SAFE = BigInteger.valueOf(9_007_199_254_740_991L)
  private const val MAX_SAFE_LONG = 9_007_199_254_740_991L
  private const val MAX_TEMPLATE_BYTES = 2_048
  private const val MAX_TTL_MS = 60_000L
  private val MAX_GAS = BigInteger.valueOf(12_500_000L)
  private val MAX_FEE = BigInteger.valueOf(9_999_000_000_000L)
  private val INTRINSIC_GAS = BigInteger.valueOf(46_000)
  private val ZERO = BigInteger.ZERO
  private val ONE = BigInteger.ONE
  private val TWO = BigInteger.valueOf(2)
  private const val TYPE_4 = 4
  private const val ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
}

internal data class AndroidEip7702RevocationAnalysis(
  val chainId: BigInteger,
  val nonce: BigInteger,
  val authorizationNonce: BigInteger,
  val expectedFinalNonce: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val maxFeePerGas: BigInteger,
  val gasLimit: BigInteger,
  val authority: ByteArray,
  val templateDigest: ByteArray,
  val authorizationDigest: ByteArray,
)

internal sealed interface AndroidEip7702RevocationAnalysisResult {
  data class Ready(val analysis: AndroidEip7702RevocationAnalysis) : AndroidEip7702RevocationAnalysisResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidEip7702RevocationAnalysisResult
}

internal object AndroidEip7702RevocationAnalyzer {
  fun analyze(request: AndroidEip7702RevocationRequest): AndroidEip7702RevocationAnalysisResult {
    val template = direct(request.template)
    val authority = direct(request.signer.addressBytes)
    val output = ByteBuffer.allocateDirect(ANALYSIS_LENGTH)
    return try {
      val status = WrenCoreNative.analyzeEip7702Revoke(template, request.template.size, authority, output)
      if (status != CORE_OK) return AndroidEip7702RevocationAnalysisResult.Failed(AndroidNativeCoreFailure(status))
      val bytes = ByteArray(ANALYSIS_LENGTH)
      output.duplicate().apply { position(0); limit(ANALYSIS_LENGTH) }.get(bytes)
      AndroidEip7702RevocationAnalysisResult.Ready(AndroidEip7702RevocationAnalysis(
        word(bytes, 0), word(bytes, 32), word(bytes, 64), word(bytes, 96), word(bytes, 128),
        word(bytes, 160), word(bytes, 192), bytes.copyOfRange(224, 244), bytes.copyOfRange(244, 276), bytes.copyOfRange(276, 308),
      ).also { bytes.fill(0) })
    } catch (_: RuntimeException) {
      AndroidEip7702RevocationAnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally { wipe(template); wipe(authority); wipe(output) }
  }

  fun clear(value: AndroidEip7702RevocationAnalysis) { value.authority.fill(0); value.templateDigest.fill(0); value.authorizationDigest.fill(0) }
  fun matches(request: AndroidEip7702RevocationRequest, value: AndroidEip7702RevocationAnalysis): Boolean =
    value.chainId == BigInteger(request.chainId.substringAfter(':')) &&
      value.nonce == request.nonce && value.authorizationNonce == request.authorizationNonce &&
      value.expectedFinalNonce == request.expectedFinalNonce &&
      value.maxPriorityFeePerGas == request.maxPriorityFeePerGas &&
      value.maxFeePerGas == request.maxFeePerGas && value.gasLimit == request.gasLimit &&
      value.authority.contentEquals(request.signer.addressBytes)
  fun same(left: AndroidEip7702RevocationAnalysis, right: AndroidEip7702RevocationAnalysis): Boolean =
    left.chainId == right.chainId && left.nonce == right.nonce &&
      left.authorizationNonce == right.authorizationNonce &&
      left.expectedFinalNonce == right.expectedFinalNonce &&
      left.maxPriorityFeePerGas == right.maxPriorityFeePerGas &&
      left.maxFeePerGas == right.maxFeePerGas && left.gasLimit == right.gasLimit &&
      left.authority.contentEquals(right.authority) &&
      left.templateDigest.contentEquals(right.templateDigest) &&
      left.authorizationDigest.contentEquals(right.authorizationDigest)
  private fun word(value: ByteArray, offset: Int) = BigInteger(1, value.copyOfRange(offset, offset + 32))
  private fun direct(value: ByteArray) = ByteBuffer.allocateDirect(value.size).apply { put(value); flip() }
  private fun wipe(value: ByteBuffer) { for (i in 0 until value.capacity()) value.put(i, 0) }
  private const val ANALYSIS_LENGTH = 312
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
}

internal sealed interface AndroidEip7702RevocationFinalizationResult {
  data class Ready(val signed: AndroidFinalizedEip7702Revocation) : AndroidEip7702RevocationFinalizationResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidEip7702RevocationFinalizationResult
}

internal data class AndroidFinalizedEip7702Revocation(
  val rawTransaction: ByteArray,
  val transactionHash: ByteArray,
  val recoveredSigner: ByteArray,
  val recoveredAuthorization: ByteArray,
)

internal object AndroidEip7702RevocationFinalizer {
  fun outerDigest(request: AndroidEip7702RevocationRequest, authorizationSignature: ByteArray): ByteArray? {
    if (authorizationSignature.size != SIGNATURE_LENGTH) return null
    val template = direct(request.template)
    val authority = direct(request.signer.addressBytes)
    val signature = direct(authorizationSignature)
    val output = ByteBuffer.allocateDirect(DIGEST_LENGTH)
    return try {
      if (WrenCoreNative.eip7702RevokeOuterDigest(template, request.template.size, authority, signature, output) != CORE_OK) return null
      ByteArray(DIGEST_LENGTH).also { output.duplicate().apply { position(0); limit(DIGEST_LENGTH) }.get(it) }
    } finally { wipe(template); wipe(authority); wipe(signature); wipe(output) }
  }

  fun finalize(request: AndroidEip7702RevocationRequest, authorizationSignature: ByteArray, outerSignature: ByteArray): AndroidEip7702RevocationFinalizationResult {
    if (authorizationSignature.size != SIGNATURE_LENGTH || outerSignature.size != SIGNATURE_LENGTH) return AndroidEip7702RevocationFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    val template = direct(request.template); val authority = direct(request.signer.addressBytes)
    val auth = direct(authorizationSignature); val outer = direct(outerSignature)
    val raw = ByteBuffer.allocateDirect(MAX_SIGNED_BYTES); val hash = ByteBuffer.allocateDirect(DIGEST_LENGTH)
    val signer = ByteBuffer.allocateDirect(ADDRESS_LENGTH); val recoveredAuth = ByteBuffer.allocateDirect(ADDRESS_LENGTH)
    return try {
      val packed = WrenCoreNative.finalizeEip7702Revoke(template, request.template.size, authority, auth, outer, raw, hash, signer, recoveredAuth)
      val status = (packed ushr 32).toInt(); val written = (packed and 0xffff_ffffL).toInt()
      if (status != CORE_OK || written !in 1..MAX_SIGNED_BYTES) return AndroidEip7702RevocationFinalizationResult.Failed(AndroidNativeCoreFailure(if (status == CORE_OK) CORE_INVALID_ARGUMENT else status))
      val rawBytes = ByteArray(written); val hashBytes = ByteArray(DIGEST_LENGTH); val signerBytes = ByteArray(ADDRESS_LENGTH); val authBytes = ByteArray(ADDRESS_LENGTH)
      raw.duplicate().apply { position(0); limit(written) }.get(rawBytes); hash.duplicate().apply { position(0); limit(DIGEST_LENGTH) }.get(hashBytes); signer.duplicate().apply { position(0); limit(ADDRESS_LENGTH) }.get(signerBytes); recoveredAuth.duplicate().apply { position(0); limit(ADDRESS_LENGTH) }.get(authBytes)
      if (rawBytes.firstOrNull()?.toInt() != TYPE_4) { rawBytes.fill(0); hashBytes.fill(0); signerBytes.fill(0); authBytes.fill(0); AndroidEip7702RevocationFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT)) }
      else AndroidEip7702RevocationFinalizationResult.Ready(AndroidFinalizedEip7702Revocation(rawBytes, hashBytes, signerBytes, authBytes))
    } catch (_: RuntimeException) { AndroidEip7702RevocationFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT)) }
    finally { listOf(template, authority, auth, outer, raw, hash, signer, recoveredAuth).forEach(::wipe) }
  }

  fun clear(value: AndroidFinalizedEip7702Revocation) { value.rawTransaction.fill(0); value.transactionHash.fill(0); value.recoveredSigner.fill(0); value.recoveredAuthorization.fill(0) }
  private fun direct(value: ByteArray) = ByteBuffer.allocateDirect(value.size).apply { put(value); flip() }
  private fun wipe(value: ByteBuffer) { for (i in 0 until value.capacity()) value.put(i, 0) }
  private const val ANALYSIS_LENGTH = 312
  private const val DIGEST_LENGTH = 32
  private const val ADDRESS_LENGTH = 20
  private const val SIGNATURE_LENGTH = 65
  private const val MAX_SIGNED_BYTES = 3072
  private const val TYPE_4 = 4
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
}
