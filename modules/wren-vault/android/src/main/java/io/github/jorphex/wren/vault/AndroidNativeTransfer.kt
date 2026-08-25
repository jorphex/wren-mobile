package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.nio.ByteBuffer
import java.text.Normalizer
import kotlin.math.abs

internal data class AndroidNativeTransferSigner(
  val id: String,
  val vaultId: String,
  val accountType: String,
  val address: String,
  val addressBytes: ByteArray,
  val derivationPath: String?,
)

internal data class AndroidNativeTransferChain(
  val id: String,
  val name: String,
  val testnet: Boolean,
  val currencySymbol: String,
  val currencyDecimals: Int,
)

internal data class AndroidNativeTransferContact(
  val label: String,
  val address: String,
)

internal data class AndroidNativeTransferRequest(
  val operationId: String,
  val signer: AndroidNativeTransferSigner,
  val chain: AndroidNativeTransferChain,
  val recipientAddress: String,
  val recipientBytes: ByteArray,
  val contact: AndroidNativeTransferContact?,
  val transactionChainId: BigInteger,
  val nonce: BigInteger,
  val value: BigInteger,
  val gasLimit: BigInteger,
  val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val unsignedTransactionHex: String,
  val unsignedTransaction: ByteArray,
  val availableBalance: BigInteger,
  val simulationBlockNumber: BigInteger,
  val simulationGasUsed: BigInteger,
  val recipientCode: String,
  val additionalFee: AndroidContractCallAdditionalFee.OpStack? = null,
  val feeEdit: AndroidEip1559FeeEditProof?,
  val preflightFingerprint: String,
  val configFingerprint: String,
  val evidenceExpiresAtMs: Long,
  val createdAtMs: Long,
) {
  fun admittedSigner(): AndroidAdmittedSigner = AndroidAdmittedSigner(
    signer.vaultId,
    signer.accountType,
    signer.address.lowercase(),
    signer.derivationPath,
  )

  fun clear() {
    signer.addressBytes.fill(0)
    recipientBytes.fill(0)
    unsignedTransaction.fill(0)
    feeEdit?.clear()
  }
}

/** Exact parser for the public TypeScript [NativeTransferSigningRequest] record. */
internal object AndroidNativeTransferRequestParser {
  fun parse(value: Map<String, Any?>, nowMs: Long): AndroidNativeTransferRequest? {
    if (value.keys != ROOT_KEYS || value["kind"] != "nativeTransfer" ||
      value["phase"] != "native-transfer-signing-request" || value["confirmable"] != false
    ) return null
    val operationId = (value["operationId"] as? String)?.takeIf(OPERATION_ID::matches) ?: return null
    val signerValue = value["signer"] as? Map<*, *> ?: return null
    val signerKeys = if (signerValue["type"] == "seed") SIGNER_SEED_KEYS else SIGNER_PRIVATE_KEY_KEYS
    val signer = parseSigner(record(signerValue, signerKeys) ?: return null) ?: return null
    val chain = parseChain(record(value["chain"], CHAIN_KEYS) ?: return null) ?: return null
    val recipientRecord = value["recipient"] as? Map<*, *> ?: return null
    if (recipientRecord.keys.any { it !is String }) return null
    @Suppress("UNCHECKED_CAST")
    val recipient = recipientRecord as Map<String, Any?>
    val hasContact = recipient.containsKey("contact")
    if (recipient.keys != if (hasContact) RECIPIENT_WITH_CONTACT_KEYS else RECIPIENT_KEYS) return null
    val recipientAddress = (recipient["address"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val recipientBytes = decodeAddress(recipientAddress) ?: return null
    val contact = if (hasContact) parseContact(
      record(recipient["contact"], CONTACT_KEYS) ?: return null,
      recipientAddress,
    ) ?: return null else null
    val transaction = record(value["transaction"], TRANSACTION_KEYS) ?: return null
    val transactionFields = parseTransaction(transaction, chain, recipientAddress) ?: return null
    val evidenceRaw = value["reviewEvidence"] as? Map<*, *> ?: return null
    if (evidenceRaw.keys.any { it !is String }) return null
    @Suppress("UNCHECKED_CAST")
    val evidenceCandidate = evidenceRaw as Map<String, Any?>
    val hasFeeEdit = evidenceCandidate.containsKey("feeEdit")
    val hasAdditionalFee = evidenceCandidate.containsKey("additionalFee")
    val evidence = record(
      evidenceCandidate,
      EVIDENCE_KEYS +
        (if (hasFeeEdit) setOf("feeEdit") else emptySet()) +
        (if (hasAdditionalFee) setOf("additionalFee") else emptySet()),
    ) ?: return null
    val simulation = record(evidence["simulation"], SIMULATION_KEYS) ?: return null
    val availableBalance = decimal(evidence["availableBalance"], 78) ?: return null
    val block = decimal(simulation["blockNumber"], 20) ?: return null
    val gasUsed = decimal(simulation["gasUsed"], 8) ?: return null
    if (simulation["succeeded"] != true || gasUsed == BigInteger.ZERO ||
      block > MAX_UINT64 || gasUsed > MAX_GAS_LIMIT
    ) return null
    val code = (evidence["recipientCode"] as? String)?.takeIf {
      it == "no-code" || it == "contract" || it == "eip-7702-delegation"
    } ?: return null
    val additionalFee = if (hasAdditionalFee) {
      val additional = record(
        evidence["additionalFee"],
        setOf("kind", "l1Fee", "oracle", "unsignedTransaction"),
      ) ?: return null
      val l1Fee = decimal(additional["l1Fee"], 78) ?: return null
      if (chain.id != "eip155:8453" || additional["kind"] != "op-stack-l1-fee" ||
        additional["oracle"] != OP_STACK_GAS_PRICE_ORACLE ||
        additional["unsignedTransaction"] != transactionFields.hex
      ) return null
      AndroidContractCallAdditionalFee.OpStack(
        l1Fee,
        OP_STACK_GAS_PRICE_ORACLE,
        transactionFields.hex,
      )
    } else null
    if ((chain.id == "eip155:8453") != (additionalFee != null)) return null
    val preflightFingerprint = (value["preflightFingerprint"] as? String)
      ?.takeIf { it.isHash() } ?: return null
    val configFingerprint = (value["configFingerprint"] as? String)
      ?.takeIf { it.isHash() } ?: return null
    val createdAt = safeLong(value["createdAtMs"] as? Number) ?: return null
    val expiresAt = safeLong(value["evidenceExpiresAtMs"] as? Number) ?: return null
    if (nowMs < 0 || createdAt < 0 || createdAt > nowMs ||
      expiresAt <= createdAt || expiresAt - createdAt > MAX_EVIDENCE_TTL_MILLIS
    ) return null
    val feeEdit = if (hasFeeEdit) AndroidEip1559FeeEditParser.parse(
      evidence["feeEdit"],
      AndroidEip1559FeeEditExpectation(
        "native-transfer-type2-v1", operationId, chain.id, configFingerprint,
        signer.id, signer.address, transactionFields.nonce, recipientAddress,
        transactionFields.value, "0x", transactionFields.gasLimit,
        transactionFields.maxFeePerGas, transactionFields.maxPriorityFeePerGas,
        transactionFields.hex, expiresAt,
      ),
      nowMs,
    ) ?: return null else null
    return AndroidNativeTransferRequest(
      operationId,
      signer,
      chain,
      recipientAddress,
      recipientBytes,
      contact,
      transactionFields.chainId,
      transactionFields.nonce,
      transactionFields.value,
      transactionFields.gasLimit,
      transactionFields.maxFeePerGas,
      transactionFields.maxPriorityFeePerGas,
      transactionFields.hex,
      transactionFields.bytes,
      availableBalance,
      block,
      gasUsed,
      code,
      additionalFee,
      feeEdit,
      preflightFingerprint,
      configFingerprint,
      expiresAt,
      createdAt,
    )
  }

  private fun parseSigner(value: Map<String, Any?>): AndroidNativeTransferSigner? {
    val vaultId = (value["vaultId"] as? String)?.takeIf(VAULT_ID::matches) ?: return null
    val type = (value["type"] as? String)?.takeIf { it == "seed" || it == "private-key" }
      ?: return null
    val address = (value["address"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val addressBytes = decodeAddress(address) ?: return null
    val path = value["derivationPath"]
    if ((type == "seed" && (path !is String || !canonicalPath(path))) ||
      (type == "private-key" && value.containsKey("derivationPath"))
    ) return null
    val expectedId = "local:$vaultId:${address.lowercase()}"
    if (value["id"] != expectedId) return null
    return AndroidNativeTransferSigner(expectedId, vaultId, type, address, addressBytes, path as String?)
  }

  private fun parseChain(value: Map<String, Any?>): AndroidNativeTransferChain? {
    val id = (value["id"] as? String)?.takeIf(CAIP_CHAIN::matches) ?: return null
    val chainNumber = decimal(id.substringAfter(':'), 78) ?: return null
    if (chainNumber == BigInteger.ZERO || chainNumber > MAX_UINT256) return null
    val name = (value["name"] as? String)?.takeIf { canonicalText(it, 128) } ?: return null
    val testnet = value["testnet"] as? Boolean ?: return null
    val currency = record(value["currency"], CURRENCY_KEYS) ?: return null
    val symbol = (currency["symbol"] as? String)?.takeIf { canonicalText(it, 32) } ?: return null
    val decimals = safeInt(currency["decimals"] as? Number)?.takeIf { it in 0..255 } ?: return null
    val expectedMetadata = when (id) {
      "eip155:1" -> Triple("Mainnet", "ETH", false)
      "eip155:11155111" -> Triple("Sepolia", "sepETH", true)
      "eip155:8453" -> Triple("Base", "ETH", false)
      else -> return null
    }
    if (name != expectedMetadata.first || symbol != expectedMetadata.second ||
      testnet != expectedMetadata.third || decimals != 18
    ) return null
    return AndroidNativeTransferChain(id, name, testnet, symbol, decimals)
  }

  private fun parseContact(value: Map<String, Any?>, recipient: String): AndroidNativeTransferContact? {
    val address = (value["address"] as? String)?.takeIf(::canonicalAddress) ?: return null
    if (address != recipient || value["trust"] != "local-unverified") return null
    val id = (value["contactId"] as? String)?.takeIf { CONTACT_ID.matches(it) } ?: return null
    if (id.isEmpty()) return null
    val label = (value["label"] as? String)?.takeIf(::canonicalContactLabel) ?: return null
    val updated = safeLong(value["contactUpdatedAt"] as? Number) ?: return null
    if (updated <= 0) return null
    return AndroidNativeTransferContact(label, address)
  }

  private data class TransactionFields(
    val chainId: BigInteger,
    val nonce: BigInteger,
    val value: BigInteger,
    val gasLimit: BigInteger,
    val maxFeePerGas: BigInteger,
    val maxPriorityFeePerGas: BigInteger,
    val hex: String,
    val bytes: ByteArray,
  )

  private fun parseTransaction(
    value: Map<String, Any?>,
    chain: AndroidNativeTransferChain,
    recipient: String,
  ): TransactionFields? {
    if (value["type"] != "eip1559" || value["chainId"] != chain.id.substringAfter(':') ||
      value["to"] != recipient || value["data"] != "0x"
    ) return null
    val accessList = value["accessList"] as? List<*> ?: return null
    if (accessList.isNotEmpty()) return null
    val chainId = decimal(value["chainId"], 78) ?: return null
    val nonce = decimal(value["nonce"], 16) ?: return null
    val amount = decimal(value["value"], 78) ?: return null
    val gasLimit = decimal(value["gasLimit"], 8) ?: return null
    val maximum = decimal(value["maxFeePerGas"], 78) ?: return null
    val priority = decimal(value["maxPriorityFeePerGas"], 78) ?: return null
    if (nonce > BigInteger.valueOf(MAX_SAFE_INTEGER)) return null
    val hex = (value["unsignedSerialized"] as? String)?.takeIf {
      it.length in 4..(2 + MAX_TRANSACTION_BYTES * 2) && it.length % 2 == 0 &&
        it.startsWith("0x02") && it.substring(2).all(::lowerHex)
    } ?: return null
    return TransactionFields(
      chainId,
      nonce,
      amount,
      gasLimit,
      maximum,
      priority,
      hex,
      decodeHex(hex) ?: return null,
    )
  }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST")
    return raw as Map<String, Any?>
  }

  private fun decimal(value: Any?, maxDigits: Int): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..maxDigits || !DECIMAL.matches(text)) return null
    return try { BigInteger(text).takeIf { it <= MAX_UINT256 } } catch (_: NumberFormatException) { null }
  }

  private fun canonicalPath(value: String): Boolean =
    value.length in 3..128 && value.startsWith("m/") && value.substring(2).split('/').all {
      val match = PATH_SEGMENT.matchEntire(it) ?: return@all false
      (match.groupValues[1].toLongOrNull() ?: return@all false) <= 0x7fff_ffffL
    }

  private fun canonicalText(value: String, maximum: Int): Boolean {
    if (!wellFormedUnicode(value) || value.codePointCount(0, value.length) !in 1..maximum) return false
    val first = value.codePointAt(0)
    val last = value.codePointBefore(value.length)
    if (Character.isWhitespace(first) || Character.isSpaceChar(first) ||
      Character.isWhitespace(last) || Character.isSpaceChar(last)
    ) return false
    return value.codePoints().allMatch { point ->
      val type = Character.getType(point)
      type != Character.CONTROL.toInt() && type != Character.FORMAT.toInt() &&
        type != Character.SURROGATE.toInt() && type != Character.LINE_SEPARATOR.toInt() &&
        type != Character.PARAGRAPH_SEPARATOR.toInt() && !isNoncharacter(point)
    }
  }

  private fun canonicalContactLabel(value: String): Boolean {
    if (!canonicalText(value, 80) || Normalizer.normalize(value, Normalizer.Form.NFC) != value) return false
    var previousSpace = false
    return value.codePoints().allMatch { point ->
      val isSpace = point == 0x20
      val valid = (!Character.isWhitespace(point) && !Character.isSpaceChar(point)) || isSpace
      val canonical = valid && !(isSpace && previousSpace)
      previousSpace = isSpace
      canonical
    }
  }

  private fun isNoncharacter(point: Int): Boolean =
    point in 0xfdd0..0xfdef || point and 0xffff == 0xfffe || point and 0xffff == 0xffff

  private fun wellFormedUnicode(value: String): Boolean {
    var index = 0
    while (index < value.length) {
      when {
        Character.isHighSurrogate(value[index]) -> {
          if (index + 1 >= value.length || !Character.isLowSurrogate(value[index + 1])) return false
          index += 2
        }
        Character.isLowSurrogate(value[index]) -> return false
        else -> index++
      }
    }
    return true
  }

  private fun canonicalAddress(value: String): Boolean =
    AndroidSiweReviewPolicy.isCanonicalEip55Address(value) &&
      value.substring(2).any { it != '0' }

  private fun decodeAddress(value: String): ByteArray? = decodeHex(value)

  private fun decodeHex(value: String): ByteArray? = ByteArray((value.length - 2) / 2).also { output ->
    for (index in output.indices) {
      val high = value[index * 2 + 2].digitToIntOrNull(16) ?: return null
      val low = value[index * 2 + 3].digitToIntOrNull(16) ?: return null
      output[index] = ((high shl 4) or low).toByte()
    }
  }

  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { abs(it) <= MAX_SAFE_INTEGER }
    is Float, is Double -> value.toDouble().takeIf {
      it.isFinite() && abs(it) <= MAX_SAFE_INTEGER.toDouble() && it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }

  private fun safeInt(value: Number?): Int? = safeLong(value)?.takeIf { it in Int.MIN_VALUE..Int.MAX_VALUE }?.toInt()
  private fun String?.isHash(): Boolean = this != null && HASH.matches(this)
  private fun lowerHex(value: Char) = value in '0'..'9' || value in 'a'..'f'

  private val ROOT_KEYS = setOf("kind", "phase", "confirmable", "operationId", "signer", "chain", "recipient", "transaction", "reviewEvidence", "preflightFingerprint", "configFingerprint", "evidenceExpiresAtMs", "createdAtMs")
  private val SIGNER_SEED_KEYS = setOf("id", "type", "address", "vaultId", "derivationPath")
  private val SIGNER_PRIVATE_KEY_KEYS = setOf("id", "type", "address", "vaultId")
  private val CHAIN_KEYS = setOf("id", "name", "testnet", "currency")
  private val CURRENCY_KEYS = setOf("symbol", "decimals")
  private val RECIPIENT_KEYS = setOf("address")
  private val RECIPIENT_WITH_CONTACT_KEYS = setOf("address", "contact")
  private val CONTACT_KEYS = setOf("contactId", "label", "address", "contactUpdatedAt", "trust")
  private val TRANSACTION_KEYS = setOf("type", "chainId", "nonce", "to", "value", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "data", "accessList", "unsignedSerialized")
  private val EVIDENCE_KEYS = setOf("availableBalance", "simulation", "recipientCode")
  private const val OP_STACK_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F"
  private val SIMULATION_KEYS = setOf("blockNumber", "gasUsed", "succeeded")
  private val OPERATION_ID = Regex("txop:[0-9a-f]{32}")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val CONTACT_ID = Regex("contact:[0-9a-f]{32}")
  private val CAIP_CHAIN = Regex("eip155:[1-9][0-9]{0,77}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val PATH_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_UINT64 = BigInteger.ONE.shiftLeft(64).subtract(BigInteger.ONE)
  private val MAX_GAS_LIMIT = BigInteger.valueOf(12_500_000L)
  private const val MAX_TRANSACTION_BYTES = 1_024
  private const val MAX_EVIDENCE_TTL_MILLIS = 60_000L
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
}

internal data class AndroidNativeTransferAnalysis(
  val wireBytes: ByteArray,
  val chainId: BigInteger,
  val nonce: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val maxFeePerGas: BigInteger,
  val gasLimit: BigInteger,
  val value: BigInteger,
  val destination: ByteArray,
  val digest: ByteArray,
)

internal sealed interface AndroidNativeTransferAnalysisResult {
  data class Ready(val analysis: AndroidNativeTransferAnalysis) : AndroidNativeTransferAnalysisResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidNativeTransferAnalysisResult
}

internal object AndroidNativeTransferAnalyzer {
  fun analyze(request: AndroidNativeTransferRequest): AndroidNativeTransferAnalysisResult {
    val transaction = direct(request.unsignedTransaction)
    val output = ByteBuffer.allocateDirect(ANALYSIS_LENGTH)
    return try {
      val status = WrenCoreNative.analyzeNativeTransfer(
        transaction,
        request.unsignedTransaction.size,
        output,
      )
      if (status != CORE_OK) return AndroidNativeTransferAnalysisResult.Failed(AndroidNativeCoreFailure(status))
      val bytes = ByteArray(ANALYSIS_LENGTH)
      output.duplicate().apply { position(0); limit(ANALYSIS_LENGTH) }.get(bytes)
      decode(bytes, request)?.let(AndroidNativeTransferAnalysisResult::Ready) ?: run {
        bytes.fill(0)
        AndroidNativeTransferAnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      }
    } catch (_: RuntimeException) {
      AndroidNativeTransferAnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally {
      wipe(transaction)
      wipe(output)
    }
  }

  fun decode(bytes: ByteArray, request: AndroidNativeTransferRequest): AndroidNativeTransferAnalysis? {
    if (bytes.size != ANALYSIS_LENGTH || bytes[244].toInt() != SCHEMA_VERSION ||
      bytes[245].toInt() != 0 || bytes[246].toInt() != 0 || bytes[247].toInt() != 0
    ) return null
    val chainId = word(bytes, 0)
    val nonce = word(bytes, 32)
    val priority = word(bytes, 64)
    val maximum = word(bytes, 96)
    val gas = word(bytes, 128)
    val value = word(bytes, 160)
    val destination = bytes.copyOfRange(192, 212)
    val digest = bytes.copyOfRange(212, 244)
    val transaction = listOf(
      request.transactionChainId,
      request.nonce,
      request.value,
      request.gasLimit,
      request.maxFeePerGas,
      request.maxPriorityFeePerGas,
    )
    if (chainId == BigInteger.ZERO || chainId > MAX_UINT256 || nonce > MAX_UINT64 ||
      gas == BigInteger.ZERO || gas > MAX_GAS_LIMIT || priority > maximum ||
      maximum > MAX_FEE_PER_GAS ||
      chainId != transaction[0] || nonce != transaction[1] || value != transaction[2] ||
      gas != transaction[3] || maximum != transaction[4] || priority != transaction[5] ||
      chainId.toString() != request.chain.id.substringAfter(':') ||
      !destination.contentEquals(request.recipientBytes)
    ) {
      destination.fill(0)
      digest.fill(0)
      return null
    }
    return AndroidNativeTransferAnalysis(
      bytes,
      chainId,
      nonce,
      priority,
      maximum,
      gas,
      value,
      destination,
      digest,
    )
  }

  fun same(first: AndroidNativeTransferAnalysis, second: AndroidNativeTransferAnalysis): Boolean =
    first.wireBytes.contentEquals(second.wireBytes)

  /** Re-runs core over the proof's source envelope and compares every non-fee field. */
  fun validatesFeeEditSource(
    request: AndroidNativeTransferRequest,
    edited: AndroidNativeTransferAnalysis,
  ): Boolean {
    val proof = request.feeEdit ?: return true
    val originalRequest = request.copy(
      transactionChainId = BigInteger(proof.original.chainId.substringAfter(':')),
      nonce = proof.original.nonce,
      value = proof.original.value,
      gasLimit = proof.original.gasLimit,
      maxFeePerGas = proof.original.maxFeePerGas,
      maxPriorityFeePerGas = proof.original.maxPriorityFeePerGas,
      unsignedTransactionHex = proof.original.unsignedSerialized,
      unsignedTransaction = proof.original.unsignedBytes,
    )
    return when (val original = analyze(originalRequest)) {
      is AndroidNativeTransferAnalysisResult.Failed -> false
      is AndroidNativeTransferAnalysisResult.Ready -> try {
        original.analysis.chainId == edited.chainId && original.analysis.nonce == edited.nonce &&
          original.analysis.gasLimit == edited.gasLimit && original.analysis.value == edited.value &&
          original.analysis.destination.contentEquals(edited.destination) &&
          original.analysis.maxFeePerGas == proof.original.maxFeePerGas &&
          original.analysis.maxPriorityFeePerGas == proof.original.maxPriorityFeePerGas
      } finally {
        clear(original.analysis)
      }
    }
  }

  fun clear(analysis: AndroidNativeTransferAnalysis) {
    analysis.wireBytes.fill(0)
    analysis.destination.fill(0)
    analysis.digest.fill(0)
  }

  private fun word(bytes: ByteArray, offset: Int) = BigInteger(1, bytes.copyOfRange(offset, offset + 32))
  private fun direct(bytes: ByteArray) = ByteBuffer.allocateDirect(bytes.size).apply { put(bytes); flip() }
  private fun wipe(buffer: ByteBuffer) = AndroidByteBufferWiper.wipe(buffer)
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_UINT64 = BigInteger.ONE.shiftLeft(64).subtract(BigInteger.ONE)
  private val MAX_GAS_LIMIT = BigInteger.valueOf(12_500_000L)
  private val MAX_FEE_PER_GAS = BigInteger.valueOf(9_999_000_000_000L)
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
  private const val ANALYSIS_LENGTH = 248
  private const val SCHEMA_VERSION = 1
}

internal data class AndroidNativeTransferReview(
  val amount: String,
  val maximumFee: String,
  val maximumTotal: String,
  val balanceAfter: String,
  val additionalL1Fee: String?,
  val feeEdit: AndroidEip1559FeeEditReview?,
  val warnings: List<String>,
)

internal data class AndroidEip1559FeeEditReview(
  val originalMaxBaseFeePerGas: String,
  val newMaxBaseFeePerGas: String,
  val originalMaxPriorityFeePerGas: String,
  val newMaxPriorityFeePerGas: String,
  val originalMaxFeePerGas: String,
  val newMaxFeePerGas: String,
  val originalMaximumNetworkFee: String,
  val newMaximumNetworkFee: String,
  val originalMaximumTotal: String,
  val newMaximumTotal: String,
)

internal object AndroidNativeTransferReviewPolicy {
  fun review(
    request: AndroidNativeTransferRequest,
    analysis: AndroidNativeTransferAnalysis,
    pendingBackup: Boolean,
  ): AndroidNativeTransferReview? {
    val maximumExecutionFee = analysis.gasLimit.multiply(analysis.maxFeePerGas)
    val maximumFee = maximumExecutionFee.add(request.additionalFee?.l1Fee ?: BigInteger.ZERO)
    val maximumTotal = analysis.value.add(maximumFee)
    if (maximumTotal > MAX_UINT256 || request.availableBalance < maximumTotal ||
      request.simulationGasUsed > analysis.gasLimit
    ) return null
    val warnings = buildList {
      if (request.feeEdit != null) {
        add("I understand these user-selected fees replace Wren's automatic pricing for this signature only. If submitted, low fees may delay or prevent confirmation; network cost can reach the new maximum shown.")
      }
      val zeroValue = analysis.value == BigInteger.ZERO
      val selfTransfer = request.signer.addressBytes.contentEquals(request.recipientBytes)
      when {
        zeroValue && selfTransfer -> add("Self-transfer: no currency moves; only the network fee is spent.")
        zeroValue -> add("No currency moves; only the network fee is spent.")
        selfTransfer -> add("This sends currency back to the same account.")
      }
      if (request.chain.testnet) add("This transfer is on a test network.")
      if (request.contact != null) add("The saved recipient label is local and not verified.")
      if (request.recipientCode == "contract") add("The recipient contains contract code.")
      if (request.recipientCode == "eip-7702-delegation") add("The recipient uses an EIP-7702 delegation marker.")
      if (pendingBackup) add("This wallet backup has not been verified.")
    }
    return AndroidNativeTransferReview(
      formatUnits(analysis.value, request.chain.currencyDecimals, request.chain.currencySymbol),
      formatUnits(maximumFee, request.chain.currencyDecimals, request.chain.currencySymbol),
      formatUnits(maximumTotal, request.chain.currencyDecimals, request.chain.currencySymbol),
      formatUnits(request.availableBalance.subtract(maximumTotal), request.chain.currencyDecimals, request.chain.currencySymbol),
      request.additionalFee?.let {
        formatUnits(it.l1Fee, request.chain.currencyDecimals, request.chain.currencySymbol)
      },
      request.feeEdit?.let { proof ->
        val originalNetworkFee = proof.original.gasLimit.multiply(proof.original.maxFeePerGas)
        AndroidEip1559FeeEditReview(
          proof.original.maxFeePerGas.subtract(proof.original.maxPriorityFeePerGas).toString(),
          proof.maxBaseFeePerGas.toString(),
          proof.original.maxPriorityFeePerGas.toString(),
          proof.edited.maxPriorityFeePerGas.toString(),
          proof.original.maxFeePerGas.toString(),
          proof.edited.maxFeePerGas.toString(),
          formatUnits(originalNetworkFee, request.chain.currencyDecimals, request.chain.currencySymbol),
          formatUnits(maximumExecutionFee, request.chain.currencyDecimals, request.chain.currencySymbol),
          formatUnits(proof.original.value.add(originalNetworkFee), request.chain.currencyDecimals, request.chain.currencySymbol),
          formatUnits(proof.original.value.add(maximumExecutionFee), request.chain.currencyDecimals, request.chain.currencySymbol),
        )
      },
      warnings,
    )
  }

  fun formatUnits(value: BigInteger, decimals: Int, symbol: String): String {
    require(value.signum() >= 0 && decimals in 0..255)
    val digits = value.toString().padStart(decimals + 1, '0')
    if (decimals == 0) return "$digits $symbol"
    val whole = digits.dropLast(decimals)
    val fraction = digits.takeLast(decimals).trimEnd('0')
    return if (fraction.isEmpty()) "$whole $symbol" else "$whole.$fraction $symbol"
  }

  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
}

internal data class AndroidFinalizedNativeTransfer(
  val rawTransaction: ByteArray,
  val transactionHash: ByteArray,
  val recoveredSigner: ByteArray,
)

internal sealed interface AndroidNativeTransferFinalizationResult {
  data class Ready(val finalized: AndroidFinalizedNativeTransfer) : AndroidNativeTransferFinalizationResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidNativeTransferFinalizationResult
}

internal object AndroidNativeTransferFinalizer {
  fun finalize(unsignedTransaction: ByteArray, signature: ByteBuffer): AndroidNativeTransferFinalizationResult {
    if (!signature.isDirect || signature.remaining() != SIGNATURE_LENGTH) {
      return AndroidNativeTransferFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    }
    val unsigned = ByteBuffer.allocateDirect(unsignedTransaction.size).apply { put(unsignedTransaction); flip() }
    val rawOut = ByteBuffer.allocateDirect(MAX_TRANSACTION_BYTES)
    val hashOut = ByteBuffer.allocateDirect(32)
    val signerOut = ByteBuffer.allocateDirect(20)
    return try {
      val packed = WrenCoreNative.finalizeNativeTransfer(
        unsigned,
        unsignedTransaction.size,
        signature.duplicate(),
        rawOut,
        hashOut,
        signerOut,
      )
      val status = (packed ushr 32).toInt()
      val written = (packed and 0xffff_ffffL).toInt()
      if (status != CORE_OK || written !in 1..MAX_TRANSACTION_BYTES) {
        return AndroidNativeTransferFinalizationResult.Failed(
          AndroidNativeCoreFailure(if (status == CORE_OK) CORE_INVALID_ARGUMENT else status),
        )
      }
      val raw = ByteArray(written)
      val hash = ByteArray(32)
      val signer = ByteArray(20)
      rawOut.duplicate().apply { position(0); limit(written) }.get(raw)
      hashOut.duplicate().apply { position(0); limit(32) }.get(hash)
      signerOut.duplicate().apply { position(0); limit(20) }.get(signer)
      if (raw.firstOrNull()?.toInt() != 2) {
        raw.fill(0); hash.fill(0); signer.fill(0)
        AndroidNativeTransferFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      } else {
        AndroidNativeTransferFinalizationResult.Ready(AndroidFinalizedNativeTransfer(raw, hash, signer))
      }
    } catch (_: RuntimeException) {
      AndroidNativeTransferFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally {
      wipe(unsigned); wipe(rawOut); wipe(hashOut); wipe(signerOut)
    }
  }

  fun clear(value: AndroidFinalizedNativeTransfer) {
    value.rawTransaction.fill(0); value.transactionHash.fill(0); value.recoveredSigner.fill(0)
  }

  private fun wipe(buffer: ByteBuffer) = AndroidByteBufferWiper.wipe(buffer)
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
  private const val SIGNATURE_LENGTH = 65
  private const val MAX_TRANSACTION_BYTES = 1_024
}
