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
  val operationId: String,
  val signer: AndroidNativeTransferSigner,
  val chain: AndroidNativeTransferChain,
  val unsignedTransaction: ByteArray,
  val admission: AndroidErc20TransferAdmission,
  val recipient: ByteArray,
  val amount: BigInteger,
  val transactionNonce: BigInteger,
  val transactionGasLimit: BigInteger,
  val transactionMaxFeePerGas: BigInteger,
  val transactionMaxPriorityFeePerGas: BigInteger,
  val transactionData: String,
  val preflightReviewFingerprint: ByteArray,
  val maximumNativeFee: BigInteger,
  val additionalFee: AndroidContractCallAdditionalFee.OpStack? = null,
  val tokenBalanceAfter: BigInteger,
  val nativeBalanceAfter: BigInteger,
  val expiresAtMs: Long,
  val provenance: AndroidErc20TokenProvenance,
  val warnings: Set<AndroidErc20TransferWarning>,
  val feeEdit: AndroidEip1559FeeEditProof?,
) {
  fun admittedSigner(): AndroidAdmittedSigner = AndroidAdmittedSigner(
    signer.vaultId,
    signer.accountType,
    signer.address.lowercase(),
    signer.derivationPath,
  )

  fun selectedChainAuthority(): AndroidSelectedChainAuthority = AndroidSelectedChainAuthority(
    chain.id,
    "0x${admission.configFingerprint.joinToString("") { "%02x".format(it.toInt() and 0xff) }}",
  )

  fun clear() {
    signer.addressBytes.fill(0)
    recipient.fill(0)
    unsignedTransaction.fill(0)
    admission.signer.fill(0)
    admission.configFingerprint.fill(0)
    admission.tokenContract.fill(0)
    admission.erc20TokenIdentityFingerprint.fill(0)
    admission.preflightReviewFingerprint.fill(0)
    feeEdit?.clear()
  }
}

internal enum class AndroidErc20TransferWarning { TESTNET, STALE_EVIDENCE, UNVERIFIED_RECIPIENT, CUSTOM_TOKEN }
internal enum class AndroidErc20TokenProvenance { CUSTOM, REVIEWED_CATALOG }

/** Public authority captured before the review controller securely clears request buffers. */
internal data class AndroidErc20TransferAuthority(
  val signer: AndroidAdmittedSigner,
  val chain: AndroidSelectedChainAuthority,
) {
  fun matches(
    selectedSigner: AndroidAdmittedSigner?,
    selectedChain: AndroidSelectedChainAuthority?,
  ): Boolean = signer == selectedSigner && chain == selectedChain
}

internal fun AndroidErc20TransferReviewRequest.captureAuthority() =
  AndroidErc20TransferAuthority(admittedSigner(), selectedChainAuthority())

/** Exact public bridge parser. Rust re-analyzes all transaction semantics before review/signing. */
internal object AndroidErc20TransferRequestParser {
  fun parse(value: Map<String, Any?>, nowMs: Long): AndroidErc20TransferReviewRequest? {
    if (value.keys != ROOT_KEYS || value["kind"] != "erc20Transfer" ||
      value["phase"] != "erc20-transfer-signing-request" ||
      value["profile"] != "erc20-transfer-type2-v1" || value["confirmable"] != false
    ) return null
    val operationId = (value["operationId"] as? String)?.takeIf(OPERATION_ID::matches) ?: return null
    val signerValue = value["signer"] as? Map<*, *> ?: return null
    val signerKeys = if (signerValue["type"] == "seed") SIGNER_SEED_KEYS else SIGNER_PRIVATE_KEY_KEYS
    val signer = parseSigner(record(signerValue, signerKeys) ?: return null) ?: return null
    val chain = parseChain(record(value["chain"], CHAIN_KEYS) ?: return null) ?: return null
    val token = record(value["token"], TOKEN_KEYS) ?: return null
    val tokenAddress = (token["contractAddress"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val tokenBytes = decodeHex(tokenAddress) ?: return null
    val decimals = safeInt(token["decimals"] as? Number)?.takeIf { it in 0..255 } ?: return null
    val provenanceFingerprint = (token["provenanceFingerprint"] as? String)
      ?.takeIf(HASH::matches)?.let(::decodeHex) ?: return null
    val transfer = record(value["transfer"], TRANSFER_KEYS) ?: return null
    val recipientAddress = (transfer["recipient"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val recipient = decodeHex(recipientAddress) ?: return null
    val amount = decimal(transfer["amount"], 78) ?: return null
    val transaction = record(value["transaction"], TRANSACTION_KEYS) ?: return null
    if (transaction["to"] != tokenAddress || transaction["value"] != "0" ||
      transaction["chainId"] != chain.id.substringAfter(':')
    ) return null
    val nonce = decimal(transaction["nonce"], 16) ?: return null
    val gasLimit = decimal(transaction["gasLimit"], 8)?.takeIf { it.signum() > 0 } ?: return null
    val maximum = decimal(transaction["maxFeePerGas"], 78) ?: return null
    val priority = decimal(transaction["maxPriorityFeePerGas"], 78) ?: return null
    if (priority > maximum || nonce > BigInteger.valueOf(MAX_SAFE_INTEGER)) return null
    val calldata = transaction["data"] as? String ?: return null
    if (!exactTransferCalldata(calldata, recipientAddress, amount)) return null
    val unsignedHex = (transaction["unsignedSerialized"] as? String)?.takeIf {
      it.length in 4..(2 + MAX_TRANSACTION_BYTES * 2) && it.length % 2 == 0 &&
        it.startsWith("0x02") && it.substring(2).all { character -> character in '0'..'9' || character in 'a'..'f' }
    } ?: return null
    val unsigned = decodeHex(unsignedHex) ?: return null
    val evidenceRaw = value["reviewEvidence"] as? Map<*, *> ?: return null
    if (evidenceRaw.keys.any { it !is String }) return null
    @Suppress("UNCHECKED_CAST") val evidenceCandidate = evidenceRaw as Map<String, Any?>
    val hasFeeEdit = evidenceCandidate.containsKey("feeEdit")
    val hasAdditionalFee = evidenceCandidate.containsKey("additionalFee")
    val evidence = record(
      evidenceCandidate,
      EVIDENCE_KEYS +
        (if (hasFeeEdit) setOf("feeEdit") else emptySet()) +
        (if (hasAdditionalFee) setOf("additionalFee") else emptySet()),
    ) ?: return null
    val maximumNativeFee = decimal(evidence["maximumNativeFee"], 78) ?: return null
    val tokenAfter = decimal(evidence["tokenBalanceAfter"], 78) ?: return null
    val nativeAfter = decimal(evidence["nativeBalanceAfter"], 78) ?: return null
    val additionalFee = if (hasAdditionalFee) {
      val additional = record(
        evidence["additionalFee"],
        setOf("kind", "l1Fee", "oracle", "unsignedTransaction"),
      ) ?: return null
      val l1Fee = decimal(additional["l1Fee"], 78) ?: return null
      if (chain.id != "eip155:8453" || additional["kind"] != "op-stack-l1-fee" ||
        additional["oracle"] != OP_STACK_GAS_PRICE_ORACLE ||
        additional["unsignedTransaction"] != unsignedHex
      ) return null
      AndroidContractCallAdditionalFee.OpStack(l1Fee, OP_STACK_GAS_PRICE_ORACLE, unsignedHex)
    } else null
    if ((chain.id == "eip155:8453") != (additionalFee != null) ||
      gasLimit.multiply(maximum).add(additionalFee?.l1Fee ?: BigInteger.ZERO) != maximumNativeFee
    ) return null
    val provenance = when (evidence["provenance"]) {
      "custom" -> AndroidErc20TokenProvenance.CUSTOM
      "reviewed-catalog" -> AndroidErc20TokenProvenance.REVIEWED_CATALOG
      else -> return null
    }
    val warningValues = evidence["warnings"] as? List<*> ?: return null
    if (warningValues.size > 3 || warningValues.distinct().size != warningValues.size) return null
    val warnings = LinkedHashSet<AndroidErc20TransferWarning>()
    for (warning in warningValues) warnings += when (warning) {
      "testnet" -> AndroidErc20TransferWarning.TESTNET
      "unverified-recipient" -> AndroidErc20TransferWarning.UNVERIFIED_RECIPIENT
      "custom-token" -> AndroidErc20TransferWarning.CUSTOM_TOKEN
      else -> return null
    }
    val expectedWarnings = buildList {
      if (chain.testnet) add(AndroidErc20TransferWarning.TESTNET)
      add(AndroidErc20TransferWarning.UNVERIFIED_RECIPIENT)
      if (provenance == AndroidErc20TokenProvenance.CUSTOM) add(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    }
    if (warnings.toList() != expectedWarnings) return null
    val configFingerprintHex = (value["configFingerprint"] as? String)?.takeIf(HASH::matches) ?: return null
    val configFingerprint = decodeHex(configFingerprintHex) ?: return null
    val reviewFingerprintHex = (value["preflightReviewFingerprint"] as? String)?.takeIf(HASH::matches) ?: return null
    val reviewFingerprint = decodeHex(reviewFingerprintHex) ?: return null
    val createdAt = safeLong(value["createdAtMs"] as? Number) ?: return null
    val expiresAt = safeLong(value["evidenceExpiresAtMs"] as? Number) ?: return null
    if (nowMs < 0 || createdAt < 0 || createdAt > nowMs || expiresAt <= createdAt ||
      expiresAt - createdAt > MAX_EVIDENCE_TTL_MILLIS
    ) return null
    val feeEdit = if (hasFeeEdit) AndroidEip1559FeeEditParser.parse(
      evidence["feeEdit"],
      AndroidEip1559FeeEditExpectation(
        "erc20-transfer-type2-v1", operationId, chain.id, configFingerprintHex,
        signer.id, signer.address, nonce, tokenAddress, BigInteger.ZERO, calldata,
        gasLimit, maximum, priority, unsignedHex, expiresAt,
      ),
      nowMs,
    ) ?: return null else null
    val admission = AndroidErc20TransferAdmission(
      signer.addressBytes.copyOf(),
      BigInteger(chain.id.substringAfter(':')),
      configFingerprint,
      tokenBytes,
      provenanceFingerprint,
      decimals,
      reviewFingerprint.copyOf(),
    )
    return AndroidErc20TransferReviewRequest(
      operationId, signer, chain, unsigned, admission, recipient, amount, nonce, gasLimit,
      maximum, priority, calldata, reviewFingerprint, maximumNativeFee, additionalFee, tokenAfter,
      nativeAfter, expiresAt, provenance, warnings, feeEdit,
    )
  }

  private fun parseSigner(value: Map<String, Any?>): AndroidNativeTransferSigner? {
    val vaultId = (value["vaultId"] as? String)?.takeIf(VAULT_ID::matches) ?: return null
    val type = (value["type"] as? String)?.takeIf { it == "seed" || it == "private-key" } ?: return null
    val address = (value["address"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val addressBytes = decodeHex(address) ?: return null
    val path = value["derivationPath"]
    if ((type == "seed" && (path !is String || !canonicalPath(path))) ||
      (type == "private-key" && value.containsKey("derivationPath"))
    ) return null
    val id = "local:$vaultId:${address.lowercase()}"
    if (value["id"] != id) return null
    return AndroidNativeTransferSigner(id, vaultId, type, address, addressBytes, path as String?)
  }

  private fun parseChain(value: Map<String, Any?>): AndroidNativeTransferChain? {
    val id = value["id"] as? String ?: return null
    val expected = when (id) {
      "eip155:1" -> Triple("Mainnet", false, "ETH")
      "eip155:11155111" -> Triple("Sepolia", true, "sepETH")
      "eip155:8453" -> Triple("Base", false, "ETH")
      else -> return null
    }
    val currency = record(value["currency"], CURRENCY_KEYS) ?: return null
    if (value["name"] != expected.first || value["testnet"] != expected.second ||
      currency["symbol"] != expected.third || safeInt(currency["decimals"] as? Number) != 18
    ) return null
    return AndroidNativeTransferChain(id, expected.first, expected.second, expected.third, 18)
  }

  private fun exactTransferCalldata(value: String, recipient: String, amount: BigInteger): Boolean =
    value.length == 138 && value.startsWith("0xa9059cbb") &&
      value.substring(10, 34).all { it == '0' } &&
      value.substring(34, 74) == recipient.substring(2).lowercase() &&
      value.substring(74) == amount.toString(16).padStart(64, '0')

  private fun canonicalAddress(value: String): Boolean =
    AndroidSiweReviewPolicy.isCanonicalEip55Address(value) && value.substring(2).any { it != '0' }

  private fun canonicalPath(value: String): Boolean = value.length in 3..128 && value.startsWith("m/") &&
    value.substring(2).split('/').all { PATH_SEGMENT.matches(it) }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return raw as Map<String, Any?>
  }

  private fun decimal(value: Any?, maxDigits: Int): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..maxDigits || !DECIMAL.matches(text)) return null
    return try { BigInteger(text).takeIf { it <= MAX_UINT256 } } catch (_: NumberFormatException) { null }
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

  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { kotlin.math.abs(it) <= MAX_SAFE_INTEGER }
    is Float, is Double -> value.toDouble().takeIf {
      it.isFinite() && kotlin.math.abs(it) <= MAX_SAFE_INTEGER.toDouble() && it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }
  private fun safeInt(value: Number?): Int? = safeLong(value)?.takeIf { it in Int.MIN_VALUE..Int.MAX_VALUE }?.toInt()

  private val ROOT_KEYS = setOf("kind", "phase", "profile", "confirmable", "operationId", "signer", "chain", "token", "transfer", "transaction", "reviewEvidence", "configFingerprint", "preflightReviewFingerprint", "evidenceExpiresAtMs", "createdAtMs")
  private val SIGNER_SEED_KEYS = setOf("id", "type", "address", "vaultId", "derivationPath")
  private val SIGNER_PRIVATE_KEY_KEYS = setOf("id", "type", "address", "vaultId")
  private val CHAIN_KEYS = setOf("id", "name", "testnet", "currency")
  private val CURRENCY_KEYS = setOf("symbol", "decimals")
  private val TOKEN_KEYS = setOf("contractAddress", "decimals", "provenanceFingerprint")
  private val TRANSFER_KEYS = setOf("recipient", "amount")
  private val TRANSACTION_KEYS = setOf("chainId", "nonce", "to", "value", "data", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "unsignedSerialized")
  private val EVIDENCE_KEYS = setOf("maximumNativeFee", "tokenBalanceAfter", "nativeBalanceAfter", "provenance", "warnings")
  private const val OP_STACK_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F"
  private val OPERATION_ID = Regex("txop:[0-9a-f]{32}")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val PATH_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private const val MAX_TRANSACTION_BYTES = 1_024
  private const val MAX_EVIDENCE_TTL_MILLIS = 60_000L
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
}

internal data class AndroidErc20TransferReviewFacts(
  val nonce: BigInteger, val gasLimit: BigInteger, val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val tokenContract: ByteArray, val recipient: ByteArray, val amount: BigInteger,
  val tokenDecimals: Int, val maximumNativeFee: BigInteger, val tokenBalanceAfter: BigInteger,
  val nativeBalanceAfter: BigInteger, val expiresAtMs: Long, val provenance: AndroidErc20TokenProvenance,
  val warnings: Set<AndroidErc20TransferWarning>, val digest: ByteArray,
  val reviewCommitment: ByteArray,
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
    val decoded = analyze(
      request.unsignedTransaction, request.admission, request.transactionNonce,
      request.transactionGasLimit, request.transactionMaxFeePerGas,
      request.transactionMaxPriorityFeePerGas, request.maximumNativeFee,
      request.additionalFee?.l1Fee ?: BigInteger.ZERO,
    )
      ?: run { settle(AndroidErc20TransferTerminal.Invalid); return null }
    if (!validatesFeeEditSource(decoded)) {
      clearFacts(decoded)
      settle(AndroidErc20TransferTerminal.Invalid)
      return null
    }
    facts = decoded
    return decoded
  }

  fun acknowledge(warning: AndroidErc20TransferWarning) { if (warning in request.warnings) acknowledgements += warning }

  /** Fresh post-auth core pass; the retained review commitment cannot substitute for it. */
  fun revalidate(nowMs: Long): AndroidErc20TransferReviewFacts? {
    val reviewed = facts ?: return null
    if (terminal != null || nowMs >= request.expiresAtMs || !admissionIsCurrent()) return null
    val rerun = analyze(
      request.unsignedTransaction, request.admission, request.transactionNonce,
      request.transactionGasLimit, request.transactionMaxFeePerGas,
      request.transactionMaxPriorityFeePerGas, request.maximumNativeFee,
      request.additionalFee?.l1Fee ?: BigInteger.ZERO,
    ) ?: return null
    if (!validatesFeeEditSource(rerun) || !sameFacts(reviewed, rerun)) {
      clearFacts(rerun)
      return null
    }
    return rerun
  }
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
  private fun clear() {
    facts?.digest?.fill(0)
    facts?.reviewCommitment?.fill(0)
    facts = null
    acknowledgements.clear()
    request.clear()
  }

  private fun analyze(
    unsignedTransaction: ByteArray,
    admissionValue: AndroidErc20TransferAdmission,
    expectedNonce: BigInteger,
    expectedGasLimit: BigInteger,
    expectedMaxFeePerGas: BigInteger,
    expectedMaxPriorityFeePerGas: BigInteger,
    maximumNativeFee: BigInteger,
    additionalL1Fee: BigInteger,
  ): AndroidErc20TransferReviewFacts? {
    val encodedAdmission = admissionValue.encode() ?: return null
    val transaction = direct(unsignedTransaction)
    val admission = direct(encodedAdmission)
    val output = ByteBuffer.allocateDirect(344)
    return try {
      val status = WrenCoreNative.analyzeErc20Transfer(
        transaction, unsignedTransaction.size, admission, output,
      )
      if (status != 0) null else decode(
        outputBytes(output, 344), admissionValue, expectedNonce, expectedGasLimit,
        expectedMaxFeePerGas, expectedMaxPriorityFeePerGas, maximumNativeFee,
        additionalL1Fee,
      )
    } finally {
      encodedAdmission.fill(0); wipe(transaction); wipe(admission); wipe(output)
    }
  }

  private fun validatesFeeEditSource(edited: AndroidErc20TransferReviewFacts): Boolean {
    val proof = request.feeEdit ?: return true
    val sourceFingerprint = decodeHash(proof.sourcePreflightFingerprint) ?: return false
    val sourceAdmission = request.admission.copy(
      signer = request.admission.signer.copyOf(),
      configFingerprint = request.admission.configFingerprint.copyOf(),
      tokenContract = request.admission.tokenContract.copyOf(),
      erc20TokenIdentityFingerprint = request.admission.erc20TokenIdentityFingerprint.copyOf(),
      preflightReviewFingerprint = sourceFingerprint,
    )
    val originalMaximum = proof.original.gasLimit.multiply(proof.original.maxFeePerGas)
    val original = analyze(
      proof.original.unsignedBytes, sourceAdmission, proof.original.nonce,
      proof.original.gasLimit, proof.original.maxFeePerGas,
      proof.original.maxPriorityFeePerGas, originalMaximum,
      BigInteger.ZERO,
    )
    val valid = original != null &&
      original.tokenContract.contentEquals(edited.tokenContract) &&
      original.recipient.contentEquals(edited.recipient) && original.amount == edited.amount &&
      original.tokenDecimals == edited.tokenDecimals &&
      proof.original.gasLimit == request.transactionGasLimit &&
      proof.original.nonce == request.transactionNonce &&
      proof.original.data == request.transactionData
    original?.let(::clearFacts)
    sourceAdmission.signer.fill(0); sourceAdmission.configFingerprint.fill(0)
    sourceAdmission.tokenContract.fill(0); sourceAdmission.erc20TokenIdentityFingerprint.fill(0)
    sourceAdmission.preflightReviewFingerprint.fill(0)
    return valid
  }

  private fun decode(
    bytes: ByteArray,
    admissionValue: AndroidErc20TransferAdmission,
    expectedNonce: BigInteger,
    expectedGasLimit: BigInteger,
    expectedMaxFeePerGas: BigInteger,
    expectedMaxPriorityFeePerGas: BigInteger,
    maximumNativeFee: BigInteger,
    additionalL1Fee: BigInteger,
  ): AndroidErc20TransferReviewFacts? {
    if (bytes.size != 344 || bytes[296].toInt() != 1 || bytes.copyOfRange(297, 344).any { it != 0.toByte() }) return null
    val chain = word(bytes, 0); val nonce = word(bytes, 32); val priority = word(bytes, 64)
    val maximum = word(bytes, 96); val gas = word(bytes, 128)
    val token = bytes.copyOfRange(160, 180); val recipient = bytes.copyOfRange(180, 200); val amount = word(bytes, 200)
    val commitment = bytes.copyOfRange(264, 296)
    if (chain != admissionValue.chainId || nonce != expectedNonce || priority != expectedMaxPriorityFeePerGas ||
      maximum != expectedMaxFeePerGas || gas != expectedGasLimit || priority > maximum || gas.signum() <= 0 ||
      !token.contentEquals(admissionValue.tokenContract) ||
      !recipient.contentEquals(request.recipient) || amount != request.amount || amount.signum() < 0 || request.admission.tokenDecimals !in 0..255 ||
      gas.multiply(maximum).add(additionalL1Fee) != maximumNativeFee || maximumNativeFee.signum() < 0 ||
      request.tokenBalanceAfter.signum() < 0 || request.nativeBalanceAfter.signum() < 0 || commitment.all { it == 0.toByte() }
    ) return null
    return AndroidErc20TransferReviewFacts(nonce, gas, maximum, priority, token, recipient, amount, admissionValue.tokenDecimals, maximumNativeFee,
      request.tokenBalanceAfter, request.nativeBalanceAfter, request.expiresAtMs, request.provenance, request.warnings,
      bytes.copyOfRange(232, 264), commitment)
  }

  private fun clearFacts(value: AndroidErc20TransferReviewFacts) {
    value.tokenContract.fill(0); value.recipient.fill(0); value.digest.fill(0)
    value.reviewCommitment.fill(0)
  }

  fun clearRevalidation(value: AndroidErc20TransferReviewFacts) = clearFacts(value)

  private fun sameFacts(
    first: AndroidErc20TransferReviewFacts,
    second: AndroidErc20TransferReviewFacts,
  ): Boolean = first.nonce == second.nonce && first.gasLimit == second.gasLimit &&
    first.maxFeePerGas == second.maxFeePerGas &&
    first.maxPriorityFeePerGas == second.maxPriorityFeePerGas &&
    first.tokenContract.contentEquals(second.tokenContract) &&
    first.recipient.contentEquals(second.recipient) && first.amount == second.amount &&
    first.tokenDecimals == second.tokenDecimals && first.maximumNativeFee == second.maximumNativeFee &&
    first.digest.contentEquals(second.digest) &&
    first.reviewCommitment.contentEquals(second.reviewCommitment)

  private fun decodeHash(value: String): ByteArray? {
    if (!Regex("0x[0-9a-f]{64}").matches(value)) return null
    return ByteArray(32).also { output ->
      for (index in output.indices) {
        val high = value[index * 2 + 2].digitToIntOrNull(16) ?: return null
        val low = value[index * 2 + 3].digitToIntOrNull(16) ?: return null
        output[index] = ((high shl 4) or low).toByte()
      }
    }
  }

  internal fun decodeAnalysisForTest(bytes: ByteArray): AndroidErc20TransferReviewFacts? = decode(
    bytes,
    request.admission,
    request.transactionNonce,
    request.transactionGasLimit,
    request.transactionMaxFeePerGas,
    request.transactionMaxPriorityFeePerGas,
    request.maximumNativeFee,
    request.additionalFee?.l1Fee ?: BigInteger.ZERO,
  )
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
