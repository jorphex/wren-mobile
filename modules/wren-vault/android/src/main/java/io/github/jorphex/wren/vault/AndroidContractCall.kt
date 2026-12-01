package io.github.jorphex.wren.vault

import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.nio.ByteBuffer
import kotlin.math.abs

internal const val MAX_CONTRACT_CALL_DATA_BYTES = 49_152
internal const val MAX_CONTRACT_CALL_TRANSACTION_BYTES = MAX_CONTRACT_CALL_DATA_BYTES + 256

internal data class AndroidContractCallRequest(
  val operationId: String,
  val intentIdentity: String,
  val intentFingerprint: String,
  val intentExpiresAtMs: Long,
  val signer: AndroidNativeTransferSigner,
  val chain: AndroidNativeTransferChain,
  val transactionChainId: BigInteger,
  val nonce: BigInteger,
  val destinationAddress: String?,
  val destination: ByteArray,
  val value: BigInteger,
  val gasLimit: BigInteger,
  val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val calldataHex: String,
  val calldata: ByteArray,
  val unsignedTransaction: ByteArray,
  val anchorNumber: BigInteger,
  val anchorHash: String,
  val anchorGasLimit: BigInteger,
  val anchoredBalance: BigInteger,
  val pendingBalance: BigInteger,
  val gasEstimated: BigInteger,
  val nextBaseFeePerGas: BigInteger,
  val senderCode: ByteArray,
  val targetCodeHex: String,
  val targetCode: ByteArray,
  val executionEvidence: AndroidContractExecutionEvidence,
  val additionalFee: AndroidContractCallAdditionalFee?,
  val feeEdit: AndroidEip1559FeeEditProof?,
  val preflightFingerprint: String,
  val configFingerprint: String,
  val observedAtMs: Long,
  val evaluatedAtMs: Long,
  val evidenceExpiresAtMs: Long,
  val createdAtMs: Long,
  val requestedGasLimit: BigInteger? = null,
  val usesCatalogAdmission: Boolean = false,
  val simulatedBalanceChanges: AndroidSimulatedBalanceChanges? = null,
) {
  fun admittedSigner() = AndroidAdmittedSigner(
    signer.vaultId,
    signer.accountType,
    signer.address.lowercase(),
    signer.derivationPath,
  )

  fun selectedChainAuthority() = AndroidSelectedChainAuthority(chain.id, configFingerprint)

  fun clear() {
    signer.addressBytes.fill(0)
    destination.fill(0)
    calldata.fill(0)
    unsignedTransaction.fill(0)
    senderCode.fill(0)
    targetCode.fill(0)
    feeEdit?.clear()
  }
}

internal sealed interface AndroidContractExecutionEvidence {
  data class Simulation(
    val blockNumber: BigInteger,
    val blockHash: String,
    val parentHash: String,
    val gasUsed: BigInteger,
  ) : AndroidContractExecutionEvidence

  data class AnchoredCall(val returnDataHash: String) : AndroidContractExecutionEvidence
}

internal sealed interface AndroidContractCallAdditionalFee {
  val l1Fee: BigInteger
  val total: BigInteger get() = l1Fee

  companion object {
    const val OP_STACK_ESTIMATE_NOTICE = "L1 data and operator fees are estimates and can change before confirmation."

    fun hasCurrentQuote(fee: AndroidContractCallAdditionalFee?): Boolean =
      fee !is OpStack || fee.operatorFee != null
  }

  data object None : AndroidContractCallAdditionalFee {
    override val l1Fee: BigInteger = BigInteger.ZERO
  }

  data class OpStack(
    override val l1Fee: BigInteger,
    val oracle: String,
    val unsignedTransaction: String,
    val operatorFee: BigInteger? = null,
  ) : AndroidContractCallAdditionalFee {
    override val total: BigInteger get() = l1Fee.add(operatorFee ?: BigInteger.ZERO)

    companion object {
      fun parse(value: Any?, chainId: String, unsigned: String): OpStack? {
        if (!AndroidChainSigningProfiles.usesOpStackFees(chainId)) return null
        val fields = value as? Map<*, *> ?: return null
        val hasOperatorFee = fields.containsKey("operatorFee")
        val keys = setOf("kind", "l1Fee", "oracle", "unsignedTransaction")
        if (fields.keys != (if (hasOperatorFee) keys + "operatorFee" else keys) ||
          fields["kind"] != "op-stack-l1-fee" ||
          fields["oracle"] != OP_STACK_GAS_PRICE_ORACLE ||
          fields["unsignedTransaction"] != unsigned
        ) return null
        val l1Fee = parseAmount(fields["l1Fee"]) ?: return null
        val operatorFee = if (hasOperatorFee) parseAmount(fields["operatorFee"]) ?: return null else null
        return OpStack(l1Fee, OP_STACK_GAS_PRICE_ORACLE, unsigned, operatorFee)
      }

      private fun parseAmount(value: Any?): BigInteger? =
        (value as? String)?.takeIf { it.length in 1..78 && DECIMAL_AMOUNT.matches(it) }
          ?.toBigIntegerOrNull()?.takeIf { it.bitLength() <= 256 }

      private const val OP_STACK_GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F"
      private val DECIMAL_AMOUNT = Regex("0|[1-9][0-9]*")
    }
  }
}

private enum class AndroidContractCallParserRail { GENERIC, FIXED_EARN }

internal data class AndroidSimulatedTokenChange(val token: String, val delta: BigInteger)

internal data class AndroidSimulatedBalanceChanges(
  val tokens: List<AndroidSimulatedTokenChange>,
  val nativeDelta: BigInteger?,
  val omittedTokenChanges: Int = 0,
)

/** Exact, fail-closed parser for the public ContractCallSigningRequest bridge record. */
internal object AndroidContractCallRequestParser {
  fun parse(
    value: Map<String, Any?>,
    nowMs: Long,
    allowWalletConnectTransaction: Boolean = false,
  ): AndroidContractCallRequest? =
    parse(value, nowMs, AndroidContractCallParserRail.GENERIC, allowWalletConnectTransaction)

  /** The fixed-policy rail additionally admits Katana and fixed-Earn fee evidence. */
  fun parseFixedEarn(value: Map<String, Any?>, nowMs: Long): AndroidContractCallRequest? =
    parse(value, nowMs, AndroidContractCallParserRail.FIXED_EARN, false)

  private fun parse(
    value: Map<String, Any?>,
    nowMs: Long,
    rail: AndroidContractCallParserRail,
    allowWalletConnectTransaction: Boolean,
  ): AndroidContractCallRequest? {
    val hasPreview = value.containsKey("simulatedBalanceChanges")
    if (hasPreview && rail != AndroidContractCallParserRail.GENERIC) return null
    val expectedKeys = if (hasPreview) ROOT_KEYS + "simulatedBalanceChanges" else ROOT_KEYS
    if (value.keys != expectedKeys || value["kind"] != "contractCall" ||
      value["phase"] != "contract-call-signing-request" ||
      value["profile"] != "single-contract-call-type2-v1" || value["confirmable"] != false
    ) return null
    val operationId = string(value["operationId"], 37)?.takeIf(OPERATION_ID::matches) ?: return null
    val intent = record(value["intent"], INTENT_KEYS) ?: return null
    val intentCall = record(intent["call"], CALL_KEYS) ?: return null
    val identity = string(intent["identity"], 256)?.takeIf(IDENTITY::matches) ?: return null
    val intentFingerprint = hash(intent["fingerprint"]) ?: return null
    val intentExpires = safeTime(intent["expiresAtMs"] as? Number) ?: return null
    val intentAccount = address(intent["account"]) ?: return null
    val intentChain = intent["chainId"] as? String ?: return null
    val walletConnect = allowWalletConnectTransaction && WALLETCONNECT_TRANSACTION_IDENTITY.matches(identity)
    val creation = intentCall["to"] == ""
    if (creation && !walletConnect) return null
    val intentTo = if (creation) null else address(intentCall["to"]) ?: return null
    val intentValue = decimal(intentCall["value"], 78, MAX_UINT256) ?: return null
    val dataLimit = if (walletConnect) MAX_CONTRACT_CALL_DATA_BYTES else 768
    val intentDataHex = data(intentCall["data"], dataLimit, !creation) ?: return null

    val signerValue = value["signer"] as? Map<*, *> ?: return null
    val signerKeys = if (signerValue["type"] == "seed") SIGNER_SEED_KEYS else SIGNER_PRIVATE_KEY_KEYS
    val signer = parseSigner(record(signerValue, signerKeys) ?: return null) ?: return null
    val operation = if (rail == AndroidContractCallParserRail.FIXED_EARN) "fixed-earn" else "contract-call"
    val chain = AndroidChainSigningProfiles.chainMetadata(value["chain"], operation) ?: return null
    if (signer.address != intentAccount || chain.id != intentChain) return null

    val transaction = record(value["transaction"], TRANSACTION_KEYS) ?: return null
    if (transaction["type"] != "eip1559") return null
    val chainId = decimal(transaction["chainId"], 78, MAX_UINT256) ?: return null
    val nonce = decimal(transaction["nonce"], 16, BigInteger.valueOf(MAX_SAFE)) ?: return null
    val to = if (transaction["to"] == "") null else address(transaction["to"]) ?: return null
    val amount = decimal(transaction["value"], 78, MAX_UINT256) ?: return null
    val gas = decimal(transaction["gasLimit"], 8, MAX_GAS) ?: return null
    val maximum = decimal(transaction["maxFeePerGas"], 78, MAX_FEE) ?: return null
    val priority = decimal(transaction["maxPriorityFeePerGas"], 78, MAX_FEE) ?: return null
    val calldataHex = data(transaction["data"], dataLimit, true) ?: return null
    val accessList = transaction["accessList"] as? List<*> ?: return null
    if (accessList.isNotEmpty()) return null
    val unsignedHex = data(transaction["unsignedSerialized"], MAX_CONTRACT_CALL_TRANSACTION_BYTES, false)
      ?.takeIf { it.startsWith("0x02") } ?: return null
    val unsigned = decodeHex(unsignedHex) ?: return null
    if (chainId.toString() != chain.id.substringAfter(':') || to != intentTo ||
      amount != intentValue || calldataHex != intentDataHex || priority > maximum
    ) return null

    val evidenceRaw = value["reviewEvidence"] as? Map<*, *> ?: return null
    if (evidenceRaw.keys.any { it !is String }) return null
    @Suppress("UNCHECKED_CAST") val evidenceCandidate = evidenceRaw as Map<String, Any?>
    val hasFeeEdit = evidenceCandidate.containsKey("feeEdit")
    val hasAdditionalFee = evidenceCandidate.containsKey("additionalFee")
    val hasRequestedGasLimit = evidenceCandidate.containsKey("requestedGasLimit")
    val expectsAdditionalFee = rail == AndroidContractCallParserRail.FIXED_EARN ||
      AndroidChainSigningProfiles.usesOpStackFees(chain.id)
    if (hasAdditionalFee != expectsAdditionalFee ||
      (rail == AndroidContractCallParserRail.FIXED_EARN && hasFeeEdit) ||
      (hasRequestedGasLimit && (!walletConnect || calldataHex == "0x"))
    ) return null
    val evidence = record(
      evidenceCandidate,
      EVIDENCE_KEYS + (if (hasFeeEdit) setOf("feeEdit") else emptySet()) +
        (if (hasAdditionalFee) setOf("additionalFee") else emptySet()) +
        (if (hasRequestedGasLimit) setOf("requestedGasLimit") else emptySet()),
    ) ?: return null
    val anchor = record(evidence["anchor"], ANCHOR_KEYS) ?: return null
    val balances = record(evidence["balances"], BALANCE_KEYS) ?: return null
    val nonces = record(evidence["nonces"], NONCE_KEYS) ?: return null
    val code = record(evidence["code"], CODE_KEYS) ?: return null
    val anchorNumber = decimal(anchor["number"], 20, MAX_UINT64) ?: return null
    val anchorHash = hash(anchor["hash"]) ?: return null
    val anchorGas = decimal(anchor["gasLimit"], 20, MAX_UINT64) ?: return null
    val anchoredBalance = decimal(balances["anchored"], 78, MAX_UINT256) ?: return null
    val pendingBalance = decimal(balances["pending"], 78, MAX_UINT256) ?: return null
    val anchoredNonce = decimal(nonces["anchored"], 20, MAX_UINT64) ?: return null
    val pendingNonce = decimal(nonces["pending"], 20, MAX_UINT64) ?: return null
    val estimated = decimal(evidence["gasEstimated"], 20, MAX_UINT64) ?: return null
    val nextBase = decimal(evidence["nextBaseFeePerGas"], 78, MAX_UINT256) ?: return null
    if (!AndroidChainSigningProfiles.validatesFees(chain.id, priority, nextBase) || code["sender"] != "0x") return null
    val targetCodeHex = data(code["target"], MAX_CODE_BYTES, creation) ?: return null
    if (creation && targetCodeHex != "0x") return null
    val targetCode = decodeHex(targetCodeHex) ?: return null
    val executionEvidence = parseExecutionEvidence(
      evidence["simulation"], anchorNumber, anchorHash, gas,
      walletConnect && !creation && calldataHex != "0x" && !hasPreview,
    ) ?: return null

    val additionalFee = if (hasAdditionalFee) {
      parseAdditionalFee(evidence["additionalFee"], chain.id, unsignedHex)
        ?: return null
    } else null

    val cap = anchorGas.min(MAX_GAS)
    if (anchorGas == BigInteger.ZERO || anchoredNonce != pendingNonce || nonce != pendingNonce ||
      estimated == BigInteger.ZERO || estimated > cap || nextBase > MAX_FEE
    ) return null
    val automaticGas = estimated.multiply(THREE).add(BigInteger.ONE).divide(TWO).min(cap)
    val requestedGas = if (hasRequestedGasLimit) {
      decimal(evidence["requestedGasLimit"], 8, MAX_GAS)
        ?.takeIf { it.signum() > 0 } ?: return null
    } else null
    val reviewGas = requestedGas?.takeIf { it >= estimated && it <= automaticGas } ?: automaticGas
    val maxBase = nextBase.multiply(EIGHTY_ONE).add(SIXTY_THREE).divide(SIXTY_FOUR)
    if (gas != reviewGas || maximum > MAX_FEE) return null
    val preflightFingerprint = hash(value["preflightFingerprint"]) ?: return null
    val configFingerprint = hash(value["configFingerprint"]) ?: return null
    val observedAt = safeTime(value["observedAtMs"] as? Number) ?: return null
    val evaluatedAt = safeTime(value["evaluatedAtMs"] as? Number) ?: return null
    val evidenceExpires = safeTime(value["evidenceExpiresAtMs"] as? Number) ?: return null
    val createdAt = safeTime(value["createdAtMs"] as? Number) ?: return null
    if (nowMs < 0 || intentExpires < 0 || observedAt < 0 || observedAt > evaluatedAt ||
      evaluatedAt > createdAt || createdAt > nowMs || createdAt >= evidenceExpires ||
      evidenceExpires > intentExpires || evidenceExpires - observedAt > MAX_TTL_MS
    ) return null

    val feeEdit = if (hasFeeEdit) AndroidEip1559FeeEditParser.parse(
      evidence["feeEdit"],
      AndroidEip1559FeeEditExpectation(
        "single-contract-call-type2-v1", operationId, chain.id, configFingerprint,
        signer.id, signer.address, nonce, to, amount, calldataHex, gas, maximum,
        priority, unsignedHex, evidenceExpires,
      ),
      nowMs,
    ) ?: return null else null
    val admittedMaxBase = feeEdit?.maxBaseFeePerGas ?: maxBase
    if (maximum != admittedMaxBase.add(priority)) return null
    val maximumFee = gas.multiply(maximum)
    val maximumCost = amount.add(maximumFee).add(additionalFee?.total ?: BigInteger.ZERO)
    if (maximumFee > MAX_UINT256 || maximumCost > MAX_UINT256 ||
      maximumCost > anchoredBalance.min(pendingBalance)
    ) {
      feeEdit?.clear()
      return null
    }

    return AndroidContractCallRequest(
      operationId, identity, intentFingerprint, intentExpires, signer, chain, chainId, nonce, to,
      if (to == null) ByteArray(20) else decodeHex(to) ?: return null, amount, gas, maximum, priority, calldataHex,
      decodeHex(calldataHex) ?: return null, unsigned, anchorNumber, anchorHash, anchorGas,
      anchoredBalance, pendingBalance, estimated, nextBase, ByteArray(0), targetCodeHex, targetCode,
      executionEvidence, additionalFee, feeEdit, preflightFingerprint,
      configFingerprint, observedAt, evaluatedAt, evidenceExpires, createdAt, requestedGas,
      usesCatalogAdmission = allowWalletConnectTransaction ||
        (rail == AndroidContractCallParserRail.FIXED_EARN &&
          AndroidChainSigningProfiles.find(chain.id, "contract-call") != null),
      simulatedBalanceChanges = parseBalanceChanges(value["simulatedBalanceChanges"]),
    )
  }

  private fun parseExecutionEvidence(
    value: Any?,
    anchorNumber: BigInteger,
    anchorHash: String,
    gas: BigInteger,
    allowAnchoredCall: Boolean,
  ): AndroidContractExecutionEvidence? {
    if (value is Map<*, *> && value.containsKey("method")) {
      if (!allowAnchoredCall) return null
      val call = record(value, setOf("method", "returnDataHash")) ?: return null
      if (call["method"] != "eth_call") return null
      return AndroidContractExecutionEvidence.AnchoredCall(hash(call["returnDataHash"]) ?: return null)
    }
    val simulation = record(value, SIMULATION_KEYS) ?: return null
    val block = decimal(simulation["blockNumber"], 20, MAX_UINT64) ?: return null
    val blockHash = hash(simulation["blockHash"]) ?: return null
    val parentHash = hash(simulation["parentHash"]) ?: return null
    val used = decimal(simulation["gasUsed"], 20, MAX_UINT64) ?: return null
    if (safeLong(simulation["callCount"] as? Number) != 1L || simulation["succeeded"] != true ||
      anchorNumber == MAX_UINT64 || block != anchorNumber.add(BigInteger.ONE) ||
      parentHash != anchorHash || used == BigInteger.ZERO || used > gas
    ) return null
    return AndroidContractExecutionEvidence.Simulation(block, blockHash, parentHash, used)
  }

  private fun parseBalanceChanges(value: Any?): AndroidSimulatedBalanceChanges? {
    val fields = value as? Map<*, *> ?: return null
    if (!fields.containsKey("tokens") || fields.keys.any { it !in PREVIEW_KEYS }) return null
    val tokens = parseTokenChanges(fields["tokens"])
    val nativeDelta = if (fields["nativeDelta"] == "0") BigInteger.ZERO else parseSimulatedDelta(fields["nativeDelta"])
    if (tokens.isEmpty() && nativeDelta == null) return null
    val omittedTokenChanges = safeLong(fields["omittedTokenChanges"] as? Number)
      ?.takeIf { tokens.size == 8 && it in 1..248 }?.toInt() ?: 0
    return AndroidSimulatedBalanceChanges(tokens, nativeDelta, omittedTokenChanges)
  }

  private fun parseTokenChanges(value: Any?): List<AndroidSimulatedTokenChange> {
    val entries = (value as? List<*>)?.takeIf { it.size <= 8 } ?: return emptyList()
    val tokens = mutableSetOf<String>()
    return entries.map { entry ->
      val fields = entry as? Map<*, *> ?: return emptyList()
      if (fields.keys != setOf("token", "delta")) return emptyList()
      val token = string(fields["token"], 42)
        ?.takeIf { SIMULATED_TOKEN.matches(it) && it.substring(2).any { digit -> digit != '0' } }
        ?: return emptyList()
      val delta = parseSimulatedDelta(fields["delta"]) ?: return emptyList()
      if (!tokens.add(token)) return emptyList()
      AndroidSimulatedTokenChange(token, delta)
    }
  }

  private fun parseSimulatedDelta(value: Any?): BigInteger? = string(value, 79)
    ?.takeIf(SIMULATED_DELTA::matches)?.toBigIntegerOrNull()?.takeIf { it.abs() <= MAX_UINT256 }

  private val PREVIEW_KEYS = setOf("tokens", "nativeDelta", "omittedTokenChanges")
  private val SIMULATED_TOKEN = Regex("0x[0-9a-f]{40}")
  private val SIMULATED_DELTA = Regex("-?[1-9][0-9]{0,77}")

  private fun parseAdditionalFee(
    value: Any?,
    chainId: String,
    unsignedTransaction: String,
  ): AndroidContractCallAdditionalFee? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.keys.any { it !is String }) return null
    @Suppress("UNCHECKED_CAST") val candidate = raw as Map<String, Any?>
    if (!AndroidChainSigningProfiles.usesOpStackFees(chainId)) {
      val exact = record(candidate, ADDITIONAL_FEE_NONE_KEYS) ?: return null
      return if (exact["kind"] == "none" && exact["l1Fee"] == "0") AndroidContractCallAdditionalFee.None else null
    }
    return AndroidContractCallAdditionalFee.OpStack.parse(candidate, chainId, unsignedTransaction)
  }

  private fun parseSigner(value: Map<String, Any?>): AndroidNativeTransferSigner? {
    val vaultId = string(value["vaultId"], 32)?.takeIf(VAULT_ID::matches) ?: return null
    val type = (value["type"] as? String)?.takeIf { it == "seed" || it == "private-key" } ?: return null
    val address = address(value["address"]) ?: return null
    val path = value["derivationPath"]
    if ((type == "seed" && (path !is String || !canonicalPath(path))) ||
      (type == "private-key" && value.containsKey("derivationPath"))
    ) return null
    val id = "local:$vaultId:${address.lowercase()}"
    if (value["id"] != id) return null
    return AndroidNativeTransferSigner(id, vaultId, type, address, decodeHex(address) ?: return null, path as String?)
  }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.size != keys.size || raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return raw as Map<String, Any?>
  }

  private fun string(value: Any?, maxLength: Int): String? =
    (value as? String)?.takeIf { it.length in 1..maxLength }

  private fun hash(value: Any?): String? = string(value, 66)?.takeIf(HASH::matches)

  private fun address(value: Any?): String? = string(value, 42)?.takeIf {
    AndroidSiweReviewPolicy.isCanonicalEip55Address(it) && it.substring(2).any { digit -> digit != '0' }
  }

  private fun data(value: Any?, maxBytes: Int, allowEmpty: Boolean): String? {
    val text = value as? String ?: return null
    if (text.length !in 2..(2 + maxBytes * 2) || text.length % 2 != 0 || !text.startsWith("0x") ||
      text.substring(2).any { it !in '0'..'9' && it !in 'a'..'f' } || (!allowEmpty && text.length == 2)
    ) return null
    return text
  }

  private fun decimal(value: Any?, maxDigits: Int, maximum: BigInteger): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..maxDigits || !DECIMAL.matches(text)) return null
    return try { BigInteger(text).takeIf { it <= maximum } } catch (_: NumberFormatException) { null }
  }

  private fun safeLong(value: Number?): Long? = when (value) {
    is Byte, is Short, is Int -> value.toLong()
    is Long -> value.takeIf { abs(it) <= MAX_SAFE }
    is Float, is Double -> value.toDouble().takeIf {
      it.isFinite() && abs(it) <= MAX_SAFE.toDouble() && it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }

  private fun safeTime(value: Number?): Long? = safeLong(value)?.takeIf { it in 0..MAX_DATE_MS }

  private fun canonicalPath(value: String): Boolean = value.length in 3..128 &&
    value.startsWith("m/") && value.substring(2).split('/').all {
      val match = PATH_SEGMENT.matchEntire(it) ?: return@all false
      (match.groupValues[1].toLongOrNull() ?: return@all false) <= 0x7fff_ffffL
    }

  private fun decodeHex(value: String): ByteArray? = ByteArray((value.length - 2) / 2).also { output ->
    for (index in output.indices) {
      val high = value[index * 2 + 2].digitToIntOrNull(16) ?: return null
      val low = value[index * 2 + 3].digitToIntOrNull(16) ?: return null
      output[index] = ((high shl 4) or low).toByte()
    }
  }

  private val ROOT_KEYS = setOf("kind", "phase", "profile", "confirmable", "operationId", "intent", "signer", "chain", "transaction", "reviewEvidence", "preflightFingerprint", "configFingerprint", "observedAtMs", "evaluatedAtMs", "evidenceExpiresAtMs", "createdAtMs")
  private val INTENT_KEYS = setOf("identity", "fingerprint", "expiresAtMs", "account", "chainId", "call")
  private val CALL_KEYS = setOf("to", "value", "data")
  private val SIGNER_SEED_KEYS = setOf("id", "type", "address", "vaultId", "derivationPath")
  private val SIGNER_PRIVATE_KEY_KEYS = setOf("id", "type", "address", "vaultId")
  private val TRANSACTION_KEYS = setOf("type", "chainId", "nonce", "to", "value", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas", "data", "accessList", "unsignedSerialized")
  private val EVIDENCE_KEYS = setOf("anchor", "balances", "nonces", "gasEstimated", "nextBaseFeePerGas", "code", "simulation")
  private val ANCHOR_KEYS = setOf("number", "hash", "gasLimit")
  private val BALANCE_KEYS = setOf("anchored", "pending")
  private val NONCE_KEYS = setOf("anchored", "pending")
  private val CODE_KEYS = setOf("sender", "target")
  private val SIMULATION_KEYS = setOf("blockNumber", "blockHash", "parentHash", "gasUsed", "callCount", "succeeded")
  private val ADDITIONAL_FEE_NONE_KEYS = setOf("kind", "l1Fee")
  private val OPERATION_ID = Regex("txop:[0-9a-f]{32}")
  private val IDENTITY = Regex("[A-Za-z0-9][A-Za-z0-9._:-]{0,255}")
  private val WALLETCONNECT_TRANSACTION_IDENTITY = Regex("wc:[0-9a-f]{32}:[0-9]+")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val PATH_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_UINT64 = BigInteger.ONE.shiftLeft(64).subtract(BigInteger.ONE)
  private val MAX_GAS = BigInteger.valueOf(12_500_000)
  private val MAX_FEE = BigInteger.valueOf(9_999_000_000_000)
  private val MAX_SAFE = 9_007_199_254_740_991L
  private const val MAX_DATE_MS = 8_640_000_000_000_000L
  private val TWO = BigInteger.valueOf(2)
  private val THREE = BigInteger.valueOf(3)
  private val SIXTY_THREE = BigInteger.valueOf(63)
  private val SIXTY_FOUR = BigInteger.valueOf(64)
  private val EIGHTY_ONE = BigInteger.valueOf(81)
  private const val MAX_CODE_BYTES = 24_576
  private const val MAX_TTL_MS = 60_000L
}

internal data class AndroidContractCallAnalysis(
  val wireBytes: ByteArray,
  val chainId: BigInteger,
  val nonce: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val maxFeePerGas: BigInteger,
  val gasLimit: BigInteger,
  val value: BigInteger,
  val destination: ByteArray,
  val calldataHash: ByteArray,
  val targetCodeHash: ByteArray,
  val digest: ByteArray,
  val reviewCommitment: ByteArray,
  val calldata: ByteArray,
  val riskFlags: Int,
  val targetClass: Int,
)

internal sealed interface AndroidContractCallAnalysisResult {
  data class Ready(val analysis: AndroidContractCallAnalysis) : AndroidContractCallAnalysisResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidContractCallAnalysisResult
}

internal fun AndroidContractCallRequest.coreAdmission(): ByteBuffer? {
  if (!usesCatalogAdmission) return null
  val encoded = chain.id.substringAfter(':').toBigInteger().toByteArray()
  val start = if (encoded.size == 33) 1 else 0
  val bytes = ByteArray(33)
  encoded.copyInto(bytes, 32 - (encoded.size - start), start)
  bytes[32] = if (chain.testnet) 1 else 0
  return ByteBuffer.allocateDirect(bytes.size).apply { put(bytes); flip() }
}

internal object AndroidContractCallAnalyzer {
  fun analyze(
    request: AndroidContractCallRequest,
    verifyPreflightFingerprint: Boolean = true,
  ): AndroidContractCallAnalysisResult {
    val unsigned = direct(request.unsignedTransaction)
    val sender = direct(request.senderCode)
    val target = direct(request.targetCode)
    val admission = request.coreAdmission()
    val output = ByteBuffer.allocateDirect(ANALYSIS_HEADER_BYTES + request.calldata.size)
    return try {
      val status = WrenCoreNative.analyzeContractCall(
        unsigned, request.unsignedTransaction.size, sender, request.senderCode.size,
        target, request.targetCode.size, admission, output,
      )
      if (status != CORE_OK) return AndroidContractCallAnalysisResult.Failed(AndroidNativeCoreFailure(status))
      val bytes = ByteArray(output.capacity())
      output.duplicate().apply { position(0); limit(bytes.size) }.get(bytes)
      decode(bytes, request)?.takeIf {
        !verifyPreflightFingerprint || AndroidContractCallFingerprint.matches(request, it)
      }
        ?.let(AndroidContractCallAnalysisResult::Ready) ?: run {
        bytes.fill(0)
        AndroidContractCallAnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      }
    } catch (_: RuntimeException) {
      AndroidContractCallAnalysisResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally {
      wipe(unsigned); wipe(sender); wipe(target); wipe(output)
      admission?.let(::wipe)
    }
  }

  fun decode(bytes: ByteArray, request: AndroidContractCallRequest): AndroidContractCallAnalysis? {
    if (bytes.size !in ANALYSIS_HEADER_BYTES..(ANALYSIS_HEADER_BYTES + MAX_CONTRACT_CALL_DATA_BYTES) ||
      bytes[344].toInt() != SCHEMA_VERSION || bytes[347].toInt() != 0) return null
    val calldataLength = ((bytes[340].toInt() and 0xff) shl 24) or
      ((bytes[341].toInt() and 0xff) shl 16) or ((bytes[342].toInt() and 0xff) shl 8) or
      (bytes[343].toInt() and 0xff)
    if (calldataLength != request.calldata.size ||
      calldataLength !in 0..(bytes.size - ANALYSIS_HEADER_BYTES) ||
      bytes.copyOfRange(ANALYSIS_HEADER_BYTES + calldataLength, bytes.size).any { it.toInt() != 0 }
    ) return null
    val chainId = word(bytes, 0)
    val nonce = word(bytes, 32)
    val priority = word(bytes, 64)
    val maximum = word(bytes, 96)
    val gas = word(bytes, 128)
    val value = word(bytes, 160)
    val destination = bytes.copyOfRange(192, 212)
    val calldata = bytes.copyOfRange(ANALYSIS_HEADER_BYTES, ANALYSIS_HEADER_BYTES + calldataLength)
    val targetClass = bytes[346].toInt() and 0xff
    val creation = request.destinationAddress == null
    val expectedClass = if (creation) 3 else if (isDelegation(request.targetCode)) 2 else 1
    val expectedRisk = 1 or (if (value.signum() > 0) 2 else 0) or
      (if (calldata.isEmpty()) 4 else 0) or (if (request.chain.testnet) 8 else 0) or
      (if (expectedClass == 2) 16 else 0) or
      (if (creation) 0 else AndroidTokenAuthorization.parse(calldata)?.riskFlag ?: 0)
    if (chainId != request.transactionChainId || nonce != request.nonce ||
      priority != request.maxPriorityFeePerGas || maximum != request.maxFeePerGas ||
      gas != request.gasLimit || value != request.value ||
      !destination.contentEquals(request.destination) || !calldata.contentEquals(request.calldata) ||
      (bytes[345].toInt() and 0xff) != expectedRisk || targetClass != expectedClass
    ) {
      destination.fill(0); calldata.fill(0)
      return null
    }
    return AndroidContractCallAnalysis(
      bytes, chainId, nonce, priority, maximum, gas, value, destination,
      bytes.copyOfRange(212, 244), bytes.copyOfRange(244, 276),
      bytes.copyOfRange(276, 308), bytes.copyOfRange(308, 340), calldata,
      expectedRisk, expectedClass,
    )
  }

  fun same(first: AndroidContractCallAnalysis, second: AndroidContractCallAnalysis) =
    first.wireBytes.contentEquals(second.wireBytes)

  fun validatesFeeEditSource(
    request: AndroidContractCallRequest,
    edited: AndroidContractCallAnalysis,
  ): Boolean {
    val proof = request.feeEdit ?: return true
    val originalRequest = request.copy(
      transactionChainId = BigInteger(proof.original.chainId.substringAfter(':')),
      nonce = proof.original.nonce,
      value = proof.original.value,
      gasLimit = proof.original.gasLimit,
      maxFeePerGas = proof.original.maxFeePerGas,
      maxPriorityFeePerGas = proof.original.maxPriorityFeePerGas,
      unsignedTransaction = proof.original.unsignedBytes,
    )
    return when (val original = analyze(originalRequest, verifyPreflightFingerprint = false)) {
      is AndroidContractCallAnalysisResult.Failed -> false
      is AndroidContractCallAnalysisResult.Ready -> try {
        original.analysis.chainId == edited.chainId && original.analysis.nonce == edited.nonce &&
          original.analysis.gasLimit == edited.gasLimit && original.analysis.value == edited.value &&
          original.analysis.destination.contentEquals(edited.destination) &&
          original.analysis.calldata.contentEquals(edited.calldata) &&
          original.analysis.maxFeePerGas == proof.original.maxFeePerGas &&
          original.analysis.maxPriorityFeePerGas == proof.original.maxPriorityFeePerGas
      } finally {
        clear(original.analysis)
      }
    }
  }

  fun clear(value: AndroidContractCallAnalysis) {
    value.wireBytes.fill(0); value.destination.fill(0); value.calldataHash.fill(0)
    value.targetCodeHash.fill(0); value.digest.fill(0); value.reviewCommitment.fill(0); value.calldata.fill(0)
  }

  private fun isDelegation(code: ByteArray) = code.size == 23 && code[0] == 0xef.toByte() &&
    code[1] == 0x01.toByte() && code[2] == 0x00.toByte()
  private fun word(bytes: ByteArray, offset: Int) = BigInteger(1, bytes.copyOfRange(offset, offset + 32))
  private fun direct(bytes: ByteArray) = ByteBuffer.allocateDirect(bytes.size.coerceAtLeast(1)).apply { put(bytes); flip() }
  private fun wipe(buffer: ByteBuffer) = AndroidByteBufferWiper.wipe(buffer)
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
  private const val ANALYSIS_HEADER_BYTES = 348
  private const val SCHEMA_VERSION = 1
}

/**
 * Reproduces the TypeScript preflight fingerprint from native-owned parsed
 * fields and Rust analysis. Each UTF-8 field is prefixed by a 32-bit
 * big-endian byte length; the versioned domain is the first field.
 */
internal object AndroidContractCallFingerprint {
  fun matches(request: AndroidContractCallRequest, analysis: AndroidContractCallAnalysis): Boolean =
    compute(request, analysis) == request.preflightFingerprint

  fun compute(request: AndroidContractCallRequest, analysis: AndroidContractCallAnalysis): String {
    val maxBaseFee = request.feeEdit?.maxBaseFeePerGas
      ?: request.nextBaseFeePerGas.multiply(EIGHTY_ONE).add(SIXTY_THREE).divide(SIXTY_FOUR)
    val maximumFee = request.gasLimit.multiply(request.maxFeePerGas)
    val maximumCost = request.value.add(maximumFee)
      .add(request.additionalFee?.total ?: BigInteger.ZERO)
    val targetClassification = when (analysis.targetClass) {
      2 -> "eip-7702-delegation"
      3 -> "no-code"
      else -> "contract"
    }
    val preparation = digest(
      listOf(
        PREPARATION_DOMAIN,
        request.intentIdentity,
        request.intentFingerprint,
        request.intentExpiresAtMs.toString(),
        request.signer.address,
        request.chain.id.substringAfter(':'),
        request.destinationAddress.orEmpty(),
        request.value.toString(),
        request.calldataHex,
        request.signer.id,
        request.signer.accountType,
        request.signer.address,
        request.signer.vaultId,
        if (request.signer.derivationPath == null) "1" else "0",
        request.signer.derivationPath ?: "",
        request.chain.id.substringAfter(':'),
        request.chain.name,
        if (request.chain.testnet) "1" else "0",
        request.chain.currencySymbol,
        request.chain.currencyDecimals.toString(),
        *(request.chain.signingProfileHash?.let { arrayOf("signing-profile", it) } ?: emptyArray()),
        request.destinationAddress.orEmpty(),
        request.value.toString(),
        request.calldataHex,
        request.configFingerprint,
        request.anchorNumber.toString(),
        request.anchorHash,
        request.anchorGasLimit.toString(),
        request.anchoredBalance.toString(),
        request.pendingBalance.toString(),
        request.nonce.toString(),
        request.nonce.toString(),
        hex(AndroidSiweReviewPolicy.keccak256(ByteArray(0))),
        "no-code",
        hex(analysis.targetCodeHash),
        targetClassification,
        request.gasEstimated.toString(),
        request.gasLimit.toString(),
        request.nextBaseFeePerGas.toString(),
        maxBaseFee.toString(),
        request.maxPriorityFeePerGas.toString(),
        request.maxFeePerGas.toString(),
        maximumFee.toString(),
        maximumCost.toString(),
        hex(request.unsignedTransaction),
        *(when (val additional = request.additionalFee) {
          is AndroidContractCallAdditionalFee.None ->
            arrayOf("additional-fee", "none", "0")
          is AndroidContractCallAdditionalFee.OpStack -> arrayOf(
            "additional-fee",
            "op-stack-l1-fee",
            additional.l1Fee.toString(),
            additional.oracle,
            additional.unsignedTransaction,
            *(additional.operatorFee?.let { arrayOf("operator-fee", it.toString()) } ?: emptyArray()),
          )
          null -> emptyArray()
        }),
        *(request.feeEdit?.let {
          arrayOf("fee-policy", "user-override", it.fingerprint)
        } ?: emptyArray()),
        *(request.requestedGasLimit?.let {
          arrayOf("requested-gas-limit", it.toString())
        } ?: emptyArray()),
        request.observedAtMs.toString(),
        request.evidenceExpiresAtMs.toString(),
      ),
    )
    val risks = buildList {
      add("opaque-contract-call")
      if (analysis.riskFlags and 2 != 0) add("native-value")
      if (analysis.riskFlags and 4 != 0) add("empty-calldata")
      if (analysis.riskFlags and 8 != 0) add("testnet")
      if (analysis.riskFlags and 16 != 0) add("target-eip-7702-delegation")
      if (analysis.riskFlags and 32 != 0) add("maximum-token-approval")
      if (analysis.riskFlags and 64 != 0) add("token-operator-approval")
    }
    val execution = when (val evidence = request.executionEvidence) {
      is AndroidContractExecutionEvidence.AnchoredCall -> listOf("eth_call", evidence.returnDataHash)
      is AndroidContractExecutionEvidence.Simulation -> listOf(
        evidence.blockNumber.toString(),
        evidence.blockHash,
        evidence.parentHash,
        evidence.gasUsed.toString(),
        "1",
        "1",
      )
    }
    return digest(
      listOf(EVIDENCE_DOMAIN, preparation) + execution +
        listOf(request.evaluatedAtMs.toString(), risks.size.toString()) + risks,
    )
  }

  private fun digest(fields: List<String>): String {
    val framed = ByteArrayOutputStream()
    for (field in fields) {
      val bytes = field.toByteArray(Charsets.UTF_8)
      framed.write((bytes.size ushr 24) and 0xff)
      framed.write((bytes.size ushr 16) and 0xff)
      framed.write((bytes.size ushr 8) and 0xff)
      framed.write(bytes.size and 0xff)
      framed.write(bytes)
    }
    return hex(AndroidSiweReviewPolicy.keccak256(framed.toByteArray()))
  }

  private fun hex(bytes: ByteArray): String = buildString(2 + bytes.size * 2) {
    append("0x")
    bytes.forEach {
      val value = it.toInt() and 0xff
      append(HEX[value ushr 4])
      append(HEX[value and 0x0f])
    }
  }

  private const val PREPARATION_DOMAIN =
    "wren.contract-call-preflight.preparation.framed.v1"
  private const val EVIDENCE_DOMAIN =
    "wren.contract-call-preflight.evidence.framed.v1"
  private val EIGHTY_ONE = BigInteger.valueOf(81)
  private val SIXTY_FOUR = BigInteger.valueOf(64)
  private val SIXTY_THREE = BigInteger.valueOf(63)
  private const val HEX = "0123456789abcdef"
}

internal data class AndroidContractCallReview(
  val nativeValue: String,
  val maximumFee: String,
  val maximumTotal: String,
  val balanceAfter: String,
  val feeEdit: AndroidEip1559FeeEditReview?,
  val wrappedEther: AndroidWrappedEtherMovement?,
  val nftApprovalRevocation: AndroidNftApprovalRevocation?,
  val gasAdjustment: String?,
  val warnings: List<String>,
)

internal data class AndroidWrappedEtherMovement(
  val title: String,
  val sent: String,
  val received: String,
)

internal object AndroidContractCallReviewPolicy {
  fun review(request: AndroidContractCallRequest, analysis: AndroidContractCallAnalysis, pendingBackup: Boolean): AndroidContractCallReview? {
    val maximumExecutionFee = analysis.gasLimit.multiply(analysis.maxFeePerGas)
    val maximumFee = maximumExecutionFee.add(request.additionalFee?.total ?: BigInteger.ZERO)
    val maximumTotal = analysis.value.add(maximumFee)
    val balance = request.anchoredBalance.min(request.pendingBalance)
    if (maximumFee > MAX_UINT256 || maximumTotal > MAX_UINT256 || maximumTotal > balance ||
      (request.executionEvidence as? AndroidContractExecutionEvidence.Simulation)?.let {
        it.gasUsed > analysis.gasLimit
      } == true
    ) return null
    val wrappedEther = AndroidWrappedEtherReviewPolicy.review(
      request.chain.id,
      request.destinationAddress,
      BigInteger(1, analysis.targetCodeHash),
      analysis.calldata,
      analysis.value,
    )
    val nftApprovalRevocation = request.destinationAddress?.let {
      AndroidNftApprovalRevocation.fromCall(request.intentIdentity, analysis.calldata, analysis.value)
    }
    val warnings = buildList {
      if (request.feeEdit != null) {
        add("Custom fees can delay confirmation.")
      }
      if (request.additionalFee is AndroidContractCallAdditionalFee.OpStack) {
        add(AndroidContractCallAdditionalFee.OP_STACK_ESTIMATE_NOTICE)
      }
      if (request.destinationAddress == null) {
        add("The initialization code can move funds or call other contracts during deployment.")
      } else if (wrappedEther == null) {
        add("This is an opaque contract call. The simulation can miss changes and approvals.")
      }
      if (analysis.riskFlags and 32 != 0 && nftApprovalRevocation == null) {
        add("This request encodes the maximum approval argument. For ERC-20 tokens this is an unlimited allowance.")
      }
      if (analysis.riskFlags and 64 != 0) add("This request encodes operator access to all assets in this contract.")
      if (wrappedEther == null && request.destinationAddress != null && analysis.riskFlags and 2 != 0) add("This call also transfers native currency.")
      if (analysis.riskFlags and 4 != 0) add("This call has empty calldata.")
      if (analysis.riskFlags and 8 != 0) add("This call is on a test network.")
      if (analysis.riskFlags and 16 != 0) add("The target uses an EIP-7702 delegation marker.")
      if (pendingBackup) add("Wallet backup not verified.")
    }
    return AndroidContractCallReview(
      AndroidNativeTransferReviewPolicy.formatUnits(analysis.value, 18, request.chain.currencySymbol),
      AndroidNativeTransferReviewPolicy.formatUnits(maximumFee, 18, request.chain.currencySymbol),
      AndroidNativeTransferReviewPolicy.formatUnits(maximumTotal, 18, request.chain.currencySymbol),
      AndroidNativeTransferReviewPolicy.formatUnits(balance.subtract(maximumTotal), 18, request.chain.currencySymbol),
      request.feeEdit?.let { proof ->
        val originalNetworkFee = proof.original.gasLimit.multiply(proof.original.maxFeePerGas)
        AndroidEip1559FeeEditReview(
          proof.original.maxFeePerGas.subtract(proof.original.maxPriorityFeePerGas).toString(),
          proof.maxBaseFeePerGas.toString(),
          proof.original.maxPriorityFeePerGas.toString(),
          proof.edited.maxPriorityFeePerGas.toString(),
          proof.original.maxFeePerGas.toString(),
          proof.edited.maxFeePerGas.toString(),
          AndroidNativeTransferReviewPolicy.formatUnits(originalNetworkFee, 18, request.chain.currencySymbol),
          AndroidNativeTransferReviewPolicy.formatUnits(maximumExecutionFee, 18, request.chain.currencySymbol),
          AndroidNativeTransferReviewPolicy.formatUnits(proof.original.value.add(originalNetworkFee), 18, request.chain.currencySymbol),
          AndroidNativeTransferReviewPolicy.formatUnits(analysis.value.add(maximumExecutionFee), 18, request.chain.currencySymbol),
        )
      },
      wrappedEther,
      nftApprovalRevocation,
      request.requestedGasLimit?.takeIf { it != analysis.gasLimit }?.let {
        "The app suggested $it gas. Wren will use ${analysis.gasLimit} gas."
      },
      warnings,
    )
  }

  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
}

internal object AndroidWrappedEtherReviewPolicy {
  // An address or selector alone cannot identify a wrapper's behavior.
  fun review(
    chainId: String,
    destination: String?,
    codeHash: BigInteger?,
    data: ByteArray,
    value: BigInteger,
  ): AndroidWrappedEtherMovement? {
    val (address, runtimeHash) = wrappedEtherContracts[chainId] ?: return null
    if (!destination.equals(address, ignoreCase = true) || codeHash != runtimeHash) return null
    val selector = if (data.size == 4 || data.size == 36) {
      BigInteger(1, data.copyOfRange(0, 4)).toString(16)
    } else null
    fun amount(value: BigInteger, symbol: String) =
      AndroidNativeTransferReviewPolicy.formatUnits(value, 18, symbol)
    if (value.signum() > 0 && (data.isEmpty() || data.size == 4 && selector == "d0e30db0")) {
      return AndroidWrappedEtherMovement("Wrap ETH", amount(value, "ETH"), amount(value, "WETH"))
    }
    if (data.size == 36 && selector == "2e1a7d4d" && value == BigInteger.ZERO) {
      val withdrawal = BigInteger(1, data.copyOfRange(4, 36))
      if (withdrawal.signum() > 0) {
        return AndroidWrappedEtherMovement("Unwrap WETH", amount(withdrawal, "WETH"), amount(withdrawal, "ETH"))
      }
    }
    return null
  }

  private val wrappedEtherContracts = mapOf(
    "eip155:1" to (
      "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2" to
        BigInteger("d0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23", 16)
      ),
    "eip155:8453" to (
      "0x4200000000000000000000000000000000000006" to
        BigInteger("8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c", 16)
      ),
  )
}

internal data class AndroidFinalizedContractCall(
  val rawTransaction: ByteArray,
  val transactionHash: ByteArray,
  val recoveredSigner: ByteArray,
)

internal sealed interface AndroidContractCallFinalizationResult {
  data class Ready(val finalized: AndroidFinalizedContractCall) : AndroidContractCallFinalizationResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidContractCallFinalizationResult
}

internal object AndroidContractCallFinalizer {
  fun finalize(request: AndroidContractCallRequest, reviewedCommitment: ByteArray, signature: ByteBuffer): AndroidContractCallFinalizationResult {
    if (reviewedCommitment.size != 32 || !signature.isDirect || signature.remaining() != 65) {
      return AndroidContractCallFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    }
    val unsigned = direct(request.unsignedTransaction)
    val sender = direct(request.senderCode)
    val target = direct(request.targetCode)
    val admission = request.coreAdmission()
    val commitment = direct(reviewedCommitment)
    val rawOut = ByteBuffer.allocateDirect(
      (request.unsignedTransaction.size + 80).coerceAtMost(MAX_CONTRACT_CALL_TRANSACTION_BYTES),
    )
    val hashOut = ByteBuffer.allocateDirect(32)
    val signerOut = ByteBuffer.allocateDirect(20)
    return try {
      val packed = WrenCoreNative.finalizeContractCall(
        unsigned, request.unsignedTransaction.size, sender, request.senderCode.size,
        target, request.targetCode.size, admission, commitment, signature.duplicate(), rawOut, hashOut, signerOut,
      )
      val status = (packed ushr 32).toInt()
      val written = (packed and 0xffff_ffffL).toInt()
      if (status != CORE_OK || written !in 1..rawOut.capacity()) {
        return AndroidContractCallFinalizationResult.Failed(AndroidNativeCoreFailure(if (status == CORE_OK) CORE_INVALID_ARGUMENT else status))
      }
      val raw = ByteArray(written)
      val hash = ByteArray(32)
      val signer = ByteArray(20)
      rawOut.duplicate().apply { position(0); limit(written) }.get(raw)
      hashOut.duplicate().apply { position(0); limit(32) }.get(hash)
      signerOut.duplicate().apply { position(0); limit(20) }.get(signer)
      if (raw.firstOrNull()?.toInt() != 2) {
        raw.fill(0); hash.fill(0); signer.fill(0)
        AndroidContractCallFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
      } else AndroidContractCallFinalizationResult.Ready(AndroidFinalizedContractCall(raw, hash, signer))
    } catch (_: RuntimeException) {
      AndroidContractCallFinalizationResult.Failed(AndroidNativeCoreFailure(CORE_INVALID_ARGUMENT))
    } finally {
      wipe(unsigned); wipe(sender); wipe(target); wipe(commitment); wipe(rawOut); wipe(hashOut); wipe(signerOut)
      admission?.let(::wipe)
    }
  }

  fun clear(value: AndroidFinalizedContractCall) {
    value.rawTransaction.fill(0); value.transactionHash.fill(0); value.recoveredSigner.fill(0)
  }
  private fun direct(bytes: ByteArray) = ByteBuffer.allocateDirect(bytes.size.coerceAtLeast(1)).apply { put(bytes); flip() }
  private fun wipe(buffer: ByteBuffer) = AndroidByteBufferWiper.wipe(buffer)
  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
}
