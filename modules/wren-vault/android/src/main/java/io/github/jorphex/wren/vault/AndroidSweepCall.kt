package io.github.jorphex.wren.vault

import java.math.BigInteger

/** Independent product gate; ordinary builds reject before reading a request field. */
internal object AndroidSweepCallLaunchGate {
  val enabled: Boolean = AndroidBuildCapabilities.sweepCallSigningEnabled
  fun rejectsBeforeParse(): Boolean = !enabled
}

internal object AndroidSweepCallCancellationPolicy {
  private val operation = Regex("txop:[0-9a-f]{32}")
  fun matches(activeOperationId: String, requestedOperationId: String): Boolean =
    operation.matches(requestedOperationId) && activeOperationId == requestedOperationId
}

internal object AndroidSweepCallReviewCopy {
  const val PARTIAL_COMPLETION =
    "A transfer that succeeds onchain cannot be undone. If a later transfer does not succeed, the Sweep is only partly complete."
  const val NO_AUTOMATIC_SUFFIX =
    "Signing this transfer does not approve, sign, or send the rest. Each remaining transfer needs a fresh Wren action and review."
  const val PRIOR_NATIVE_SESSION =
    "Prior transfers shown above were signed in this native session. Each transfer is reviewed and signed separately. Native Wren has not verified broadcast or receipt success."
}

internal data class AndroidSweepConfirmedCall(
  val index: Int,
  val operationId: String,
  val transactionHash: String,
)

internal data class AndroidSweepSimulation(
  val source: String,
  val blockNumber: BigInteger?,
  val blockHash: String?,
  val parentHash: String?,
  val gasUsed: BigInteger?,
  val returnData: String,
)

internal sealed interface AndroidSweepNativeSignResult {
  data class Signed(
    val rawTransaction: ByteArray,
    val transactionHash: ByteArray,
  ) : AndroidSweepNativeSignResult

  data object Expired : AndroidSweepNativeSignResult
  data class Failed(val reason: AndroidVaultCoordinatorFailure) : AndroidSweepNativeSignResult
}

internal data class AndroidSweepCallRequest(
  val operationId: String,
  val sweepId: String,
  val evidenceFingerprint: String,
  val recipient: String,
  val callIndex: Int,
  val callCount: Int,
  val continuationSessionId: String?,
  val profile: String,
  val signer: AndroidNativeTransferSigner,
  val chain: AndroidNativeTransferChain,
  val configFingerprint: String,
  val callKind: String,
  val callTo: String,
  val callData: String,
  val callValue: BigInteger,
  val anchorNumber: BigInteger,
  val anchorHash: String,
  val nonce: BigInteger,
  val anchoredNativeBalance: BigInteger,
  val pendingNativeBalance: BigInteger,
  val senderCodeHash: String,
  val targetCodeHash: String,
  val tokenAddress: String?,
  val tokenBalance: BigInteger?,
  val tokenDecimals: Int?,
  val gasEstimate: BigInteger,
  val gasLimit: BigInteger,
  val maxFeePerGas: BigInteger,
  val maxPriorityFeePerGas: BigInteger,
  val executionMaximumFee: BigInteger,
  val l1Fee: BigInteger,
  val simulation: AndroidSweepSimulation,
  val unsignedTransactionHex: String,
  val observedAtMs: Long,
  val expiresAtMs: Long,
  val reviewCreatedAtMs: Long,
  val reviewUpdatedAtMs: Long,
  val nativeTransfer: AndroidNativeTransferRequest?,
  val erc20Transfer: AndroidErc20TransferReviewRequest?,
) {
  val remainingCallCount: Int get() = callCount - callIndex - 1

  fun admittedSigner(): AndroidAdmittedSigner = AndroidAdmittedSigner(
    signer.vaultId,
    signer.accountType,
    signer.address.lowercase(),
    signer.derivationPath,
  )

  fun selectedChainAuthority(): AndroidSelectedChainAuthority =
    AndroidSelectedChainAuthority(chain.id, configFingerprint)

  fun clear() {
    nativeTransfer?.clear()
    erc20Transfer?.clear()
    signer.addressBytes.fill(0)
  }
}

/**
 * Parses the exact public-only Sweep wire, then constructs one existing
 * profile request. The selected vault kind/path comes from native admission,
 * never from JavaScript.
 */
internal object AndroidSweepCallRequestParser {
  fun parse(
    value: Map<String, Any?>,
    selectedSigner: AndroidAdmittedSigner,
    nowMs: Long,
  ): AndroidSweepCallRequest? {
    if (value.keys != ROOT_KEYS || value["kind"] != "sweepCall" ||
      value["phase"] != "sweep-call-signing-request" || value["confirmable"] != false ||
      value["execution"] != "sequential-non-atomic" || value["nonAtomicWarning"] != true ||
      value["remainingCallsAutoRun"] != false
    ) return null
    val operationId = (value["operationId"] as? String)?.takeIf(OPERATION_ID::matches) ?: return null
    val sweepId = (value["sweepId"] as? String)?.takeIf(SWEEP_ID::matches) ?: return null
    val evidenceFingerprint = hash(value["evidenceFingerprint"]) ?: return null
    val recipient = (value["recipient"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val callIndex = safeInt(value["callIndex"] as? Number)?.takeIf { it in 0 until MAX_CALLS } ?: return null
    val callCount = safeInt(value["callCount"] as? Number)?.takeIf { it in 1..MAX_CALLS } ?: return null
    if (callIndex >= callCount) return null
    val continuationSessionId = when (val candidate = value["continuationSessionId"]) {
      null -> null
      is String -> candidate.takeIf(CONTINUATION_SESSION_ID::matches) ?: return null
      else -> return null
    }
    if ((callIndex == 0) != (continuationSessionId == null)) return null

    val profile = (value["profile"] as? String)?.takeIf {
      it == NATIVE_PROFILE || it == ERC20_PROFILE
    } ?: return null
    val signerRecord = record(value["signer"], SIGNER_KEYS) ?: return null
    val signerAddress = (signerRecord["address"] as? String)?.takeIf(::canonicalAddress) ?: return null
    val signerId = signerRecord["id"] as? String ?: return null
    if (selectedSigner.address != signerAddress.lowercase() ||
      signerId != "local:${selectedSigner.vaultId}:${selectedSigner.address}" ||
      selectedSigner.accountType !in setOf("seed", "private-key")
    ) return null
    val signer = AndroidNativeTransferSigner(
      signerId,
      selectedSigner.vaultId,
      selectedSigner.accountType,
      signerAddress,
      decodeHex(signerAddress) ?: return null,
      selectedSigner.derivationPath,
    )

    val chainRecord = record(value["chain"], CHAIN_KEYS) ?: return clear(signer)
    val chainId = chainRecord["id"] as? String ?: return clear(signer)
    val configFingerprint = hash(chainRecord["configFingerprint"]) ?: return clear(signer)
    val chain = chain(chainId) ?: return clear(signer)
    val call = record(value["call"], CALL_KEYS) ?: return clear(signer)
    val callRecordIndex = safeInt(call["index"] as? Number)
    val callKind = call["kind"] as? String
    val callTo = (call["to"] as? String)?.takeIf(::canonicalAddress)
    val callData = data(call["data"], MAX_RETURN_DATA_BYTES)
    val callValue = decimal(call["value"], 78)
    if (callRecordIndex != callIndex || callTo == null || callData == null || callValue == null ||
      (profile == NATIVE_PROFILE && (callKind != "native-transfer" || callData != "0x" ||
        callValue.signum() <= 0 || callTo != recipient)) ||
      (profile == ERC20_PROFILE && (callKind != "erc20-transfer" || callValue != BigInteger.ZERO ||
        !exactTransferData(callData, recipient)))
    ) return clear(signer)

    val preflight = record(value["preflight"], PREFLIGHT_KEYS) ?: return clear(signer)
    if (preflight["kind"] != "sweep-call-preflight-v1" ||
      preflight["evidenceFingerprint"] != evidenceFingerprint ||
      preflight["configFingerprint"] != configFingerprint ||
      safeInt(preflight["callIndex"] as? Number) != callIndex || preflight["profile"] != profile
    ) return clear(signer)
    val anchor = record(preflight["anchor"], ANCHOR_KEYS) ?: return clear(signer)
    val anchorNumber = decimal(anchor["number"], 78) ?: return clear(signer)
    val anchorHash = hash(anchor["hash"]) ?: return clear(signer)
    val nonce = decimal(preflight["nonce"], 16)?.takeIf { it <= MAX_SAFE_INTEGER_BIG } ?: return clear(signer)
    val balances = record(preflight["nativeBalance"], BALANCE_KEYS) ?: return clear(signer)
    val anchoredBalance = decimal(balances["anchored"], 78) ?: return clear(signer)
    val pendingBalance = decimal(balances["pending"], 78) ?: return clear(signer)
    val code = record(preflight["code"], CODE_KEYS) ?: return clear(signer)
    val senderCodeHash = hash(code["senderHash"]) ?: return clear(signer)
    val targetCodeHash = hash(code["targetHash"]) ?: return clear(signer)

    val token = if (preflight["token"] == null) null else
      record(preflight["token"], TOKEN_KEYS) ?: return clear(signer)
    val tokenAddress = token?.get("address")?.let { (it as? String)?.takeIf(::canonicalAddress) }
    val tokenBalance = token?.get("balance")?.let { decimal(it, 78) }
    val tokenDecimals = token?.get("decimals")?.let {
      safeInt(it as? Number)?.takeIf { decimals -> decimals in 0..255 }
    }
    if ((profile == NATIVE_PROFILE && token != null) ||
      (profile == ERC20_PROFILE && (token == null || tokenAddress != callTo ||
        tokenBalance == null || tokenBalance.signum() <= 0 || tokenDecimals == null ||
        token["allowance"] != "not-applicable-direct-transfer"))
    ) return clear(signer)

    val fee = record(preflight["fee"], FEE_KEYS) ?: return clear(signer)
    val gasEstimate = decimal(fee["gasEstimate"], 8)?.takeIf { it.signum() > 0 } ?: return clear(signer)
    val gasLimit = decimal(fee["gasLimit"], 8)?.takeIf { it.signum() > 0 && it <= MAX_GAS_LIMIT } ?: return clear(signer)
    val maxFee = decimal(fee["maxFeePerGas"], 78)?.takeIf { it <= MAX_FEE_PER_GAS } ?: return clear(signer)
    val priority = decimal(fee["maxPriorityFeePerGas"], 78)?.takeIf { it <= maxFee } ?: return clear(signer)
    val executionFee = decimal(fee["executionMaximumFee"], 78) ?: return clear(signer)
    val l1Fee = decimal(fee["l1Fee"], 78) ?: return clear(signer)
    if (gasEstimate > gasLimit || gasLimit.multiply(maxFee) != executionFee || l1Fee != BigInteger.ZERO ||
      pendingBalance < callValue.add(executionFee).add(l1Fee)
    ) return clear(signer)

    val simulation = parseSimulation(preflight["simulation"], anchorNumber, anchorHash, gasLimit, callKind)
      ?: return clear(signer)
    val unsigned = (preflight["unsignedTransaction"] as? String)?.takeIf(::type2) ?: return clear(signer)
    val observedAt = safeLong(preflight["observedAtMs"] as? Number) ?: return clear(signer)
    val expiresAt = safeLong(preflight["expiresAtMs"] as? Number) ?: return clear(signer)
    val rootExpiresAt = safeLong(value["evidenceExpiresAtMs"] as? Number) ?: return clear(signer)
    if (nowMs <= 0 || observedAt <= 0 || observedAt > nowMs || expiresAt != rootExpiresAt ||
      expiresAt <= observedAt || expiresAt - observedAt > MAX_TTL_MS
    ) return clear(signer)

    val review = record(value["review"], REVIEW_KEYS) ?: return clear(signer)
    val createdAt = safeLong(review["createdAt"] as? Number) ?: return clear(signer)
    val updatedAt = safeLong(review["updatedAt"] as? Number) ?: return clear(signer)
    if (review["operationId"] != operationId || review["profile"] != profile ||
      review["chainId"] != chainId || review["configFingerprint"] != configFingerprint ||
      review["preflightFingerprint"] != evidenceFingerprint || review["signerId"] != signerId ||
      review["signerAddress"] != signerAddress || review["unsignedTransaction"] != unsigned ||
      review["state"] != "reviewing" || review["rawTransaction"] != null || review["hash"] != null ||
      createdAt < observedAt || createdAt > nowMs || updatedAt < createdAt || updatedAt > nowMs
    ) return clear(signer)

    val profileRequest = if (profile == NATIVE_PROFILE) {
      nativeRequest(
        operationId, signer, chain, callTo, callValue, nonce, gasLimit, maxFee, priority,
        unsigned, pendingBalance, simulation, targetCodeHash, evidenceFingerprint,
        configFingerprint, expiresAt, createdAt,
      ) ?: return clear(signer)
    } else {
      erc20Request(
        operationId, signer, chain, tokenAddress!!, tokenBalance!!, tokenDecimals!!,
        recipient, callData, nonce, gasLimit, maxFee, priority, unsigned, executionFee,
        pendingBalance.subtract(executionFee), evidenceFingerprint, configFingerprint,
        expiresAt, createdAt,
      ) ?: return clear(signer)
    }
    val native = profileRequest as? AndroidNativeTransferRequest
    val erc20 = profileRequest as? AndroidErc20TransferReviewRequest
    if ((native == null) == (erc20 == null)) return clear(signer)

    return AndroidSweepCallRequest(
      operationId, sweepId, evidenceFingerprint, recipient, callIndex, callCount,
      continuationSessionId,
      profile, signer, chain, configFingerprint, callKind!!, callTo, callData, callValue,
      anchorNumber, anchorHash, nonce, anchoredBalance, pendingBalance, senderCodeHash,
      targetCodeHash, tokenAddress, tokenBalance, tokenDecimals, gasEstimate, gasLimit,
      maxFee, priority, executionFee, l1Fee, simulation, unsigned, observedAt, expiresAt,
      createdAt, updatedAt, native, erc20,
    )
  }

  private fun nativeRequest(
    operationId: String,
    signer: AndroidNativeTransferSigner,
    chain: AndroidNativeTransferChain,
    recipient: String,
    value: BigInteger,
    nonce: BigInteger,
    gasLimit: BigInteger,
    maximum: BigInteger,
    priority: BigInteger,
    unsigned: String,
    pendingBalance: BigInteger,
    simulation: AndroidSweepSimulation,
    targetCodeHash: String,
    evidenceFingerprint: String,
    configFingerprint: String,
    expiresAt: Long,
    createdAt: Long,
  ): AndroidNativeTransferRequest? {
    val request = mapOf<String, Any?>(
      "kind" to "nativeTransfer", "phase" to "native-transfer-signing-request",
      "confirmable" to false, "operationId" to operationId,
      "signer" to signerMap(signer), "chain" to chainMap(chain),
      "recipient" to mapOf("address" to recipient),
      "transaction" to mapOf(
        "type" to "eip1559", "chainId" to chain.id.substringAfter(':'),
        "nonce" to nonce.toString(), "to" to recipient, "value" to value.toString(),
        "gasLimit" to gasLimit.toString(), "maxFeePerGas" to maximum.toString(),
        "maxPriorityFeePerGas" to priority.toString(), "data" to "0x",
        "accessList" to emptyList<Any>(), "unsignedSerialized" to unsigned,
      ),
      "reviewEvidence" to mapOf(
        "availableBalance" to pendingBalance.toString(),
        "simulation" to mapOf(
          "blockNumber" to (simulation.blockNumber ?: BigInteger.ZERO).toString(),
          "gasUsed" to (simulation.gasUsed ?: gasLimit).toString(), "succeeded" to true,
        ),
        "recipientCode" to if (targetCodeHash == EMPTY_CODE_HASH) "no-code" else "contract",
      ),
      "preflightFingerprint" to evidenceFingerprint,
      "configFingerprint" to configFingerprint,
      "evidenceExpiresAtMs" to expiresAt, "createdAtMs" to createdAt,
    )
    return AndroidNativeTransferRequestParser.parse(request, createdAt)
  }

  private fun erc20Request(
    operationId: String,
    signer: AndroidNativeTransferSigner,
    chain: AndroidNativeTransferChain,
    token: String,
    amount: BigInteger,
    decimals: Int,
    recipient: String,
    calldata: String,
    nonce: BigInteger,
    gasLimit: BigInteger,
    maximum: BigInteger,
    priority: BigInteger,
    unsigned: String,
    executionFee: BigInteger,
    nativeAfter: BigInteger,
    evidenceFingerprint: String,
    configFingerprint: String,
    expiresAt: Long,
    createdAt: Long,
  ): AndroidErc20TransferReviewRequest? {
    val warnings = buildList {
      if (chain.testnet) add("testnet")
      add("unverified-recipient")
      add("custom-token")
    }
    val request = mapOf<String, Any?>(
      "kind" to "erc20Transfer", "phase" to "erc20-transfer-signing-request",
      "profile" to ERC20_PROFILE, "confirmable" to false, "operationId" to operationId,
      "signer" to signerMap(signer), "chain" to chainMap(chain),
      "token" to mapOf(
        "contractAddress" to token, "decimals" to decimals,
        "provenanceFingerprint" to evidenceFingerprint,
      ),
      "transfer" to mapOf("recipient" to recipient, "amount" to amount.toString()),
      "transaction" to mapOf(
        "chainId" to chain.id.substringAfter(':'), "nonce" to nonce.toString(),
        "to" to token, "value" to "0", "data" to calldata,
        "gasLimit" to gasLimit.toString(), "maxFeePerGas" to maximum.toString(),
        "maxPriorityFeePerGas" to priority.toString(), "unsignedSerialized" to unsigned,
      ),
      "reviewEvidence" to mapOf(
        "maximumNativeFee" to executionFee.toString(), "tokenBalanceAfter" to "0",
        "nativeBalanceAfter" to nativeAfter.toString(), "provenance" to "custom",
        "warnings" to warnings,
      ),
      "configFingerprint" to configFingerprint,
      "preflightReviewFingerprint" to evidenceFingerprint,
      "evidenceExpiresAtMs" to expiresAt, "createdAtMs" to createdAt,
    )
    return AndroidErc20TransferRequestParser.parse(request, createdAt)
  }

  private fun parseSimulation(
    value: Any?,
    anchorNumber: BigInteger,
    anchorHash: String,
    gasLimit: BigInteger,
    callKind: String?,
  ): AndroidSweepSimulation? {
    val record = record(value, SIMULATION_KEYS) ?: return null
    if (record["succeeded"] != true) return null
    val source = record["source"] as? String ?: return null
    val returnData = data(record["returnData"], MAX_RETURN_DATA_BYTES) ?: return null
    return when (source) {
      "eth-simulate-v1" -> {
        val number = decimal(record["blockNumber"], 78) ?: return null
        val blockHash = hash(record["blockHash"]) ?: return null
        val parentHash = hash(record["parentHash"]) ?: return null
        val gasUsed = decimal(record["gasUsed"], 8)?.takeIf { it.signum() > 0 && it <= gasLimit }
          ?: return null
        if (number != anchorNumber.add(BigInteger.ONE) || parentHash != anchorHash ||
          (callKind == "erc20-transfer" && returnData != "0x" && returnData != TRUE_WORD)
        ) return null
        AndroidSweepSimulation(source, number, blockHash, parentHash, gasUsed, returnData)
      }
      "eth-call-fallback" -> {
        if (record["blockNumber"] != null || record["blockHash"] != null ||
          record["parentHash"] != null || record["gasUsed"] != null ||
          (callKind == "erc20-transfer" && returnData != "0x" && returnData != TRUE_WORD)
        ) return null
        AndroidSweepSimulation(source, null, null, null, null, returnData)
      }
      else -> null
    }
  }

  private fun signerMap(signer: AndroidNativeTransferSigner) = buildMap<String, Any> {
    put("id", signer.id)
    put("type", signer.accountType)
    put("address", signer.address)
    put("vaultId", signer.vaultId)
    signer.derivationPath?.let { put("derivationPath", it) }
  }

  private fun chainMap(chain: AndroidNativeTransferChain) = mapOf(
    "id" to chain.id, "name" to chain.name, "testnet" to chain.testnet,
    "currency" to mapOf("symbol" to chain.currencySymbol, "decimals" to chain.currencyDecimals),
  )

  private fun chain(id: String): AndroidNativeTransferChain? = when (id) {
    "eip155:1" -> AndroidNativeTransferChain(id, "Mainnet", false, "ETH", 18)
    "eip155:11155111" -> AndroidNativeTransferChain(id, "Sepolia", true, "sepETH", 18)
    else -> null
  }

  private fun exactTransferData(value: String, recipient: String): Boolean =
    value.length == 138 && value.startsWith("0xa9059cbb") &&
      value.substring(10, 34).all { it == '0' } &&
      value.substring(34, 74) == recipient.substring(2).lowercase() &&
      value.substring(74).any { it != '0' }

  private fun canonicalAddress(value: String): Boolean =
    AndroidSiweReviewPolicy.isCanonicalEip55Address(value) && value.substring(2).any { it != '0' }

  private fun type2(value: String): Boolean = value.length in 4..(2 + 1_024 * 2) &&
    value.length % 2 == 0 && value.startsWith("0x02") && value.substring(2).all(::lowerHex)

  private fun data(value: Any?, maximumBytes: Int): String? = (value as? String)?.takeIf {
    it.startsWith("0x") && it.length % 2 == 0 && (it.length - 2) / 2 <= maximumBytes &&
      it.substring(2).all(::lowerHex)
  }

  private fun hash(value: Any?): String? = (value as? String)?.takeIf(HASH::matches)

  private fun decimal(value: Any?, maximumDigits: Int): BigInteger? {
    val text = value as? String ?: return null
    if (text.length !in 1..maximumDigits || !DECIMAL.matches(text)) return null
    return try { BigInteger(text).takeIf { it <= MAX_UINT256 } } catch (_: NumberFormatException) { null }
  }

  private fun record(value: Any?, keys: Set<String>): Map<String, Any?>? {
    val raw = value as? Map<*, *> ?: return null
    if (raw.keys.any { it !is String } || raw.keys != keys) return null
    @Suppress("UNCHECKED_CAST") return raw as Map<String, Any?>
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
      it.isFinite() && kotlin.math.abs(it) <= MAX_SAFE_INTEGER.toDouble() &&
        it == it.toLong().toDouble()
    }?.toLong()
    else -> null
  }

  private fun safeInt(value: Number?): Int? = safeLong(value)
    ?.takeIf { it in Int.MIN_VALUE..Int.MAX_VALUE }?.toInt()

  private fun clear(signer: AndroidNativeTransferSigner): Nothing? {
    signer.addressBytes.fill(0)
    return null
  }

  private fun lowerHex(value: Char): Boolean = value in '0'..'9' || value in 'a'..'f'

  private val ROOT_KEYS = setOf(
    "kind", "phase", "confirmable", "operationId", "sweepId", "evidenceFingerprint", "recipient",
    "callIndex", "callCount", "continuationSessionId", "profile", "signer", "chain", "call",
    "preflight", "review", "evidenceExpiresAtMs", "execution", "nonAtomicWarning",
    "remainingCallsAutoRun",
  )
  private val SIGNER_KEYS = setOf("id", "address")
  private val CHAIN_KEYS = setOf("id", "configFingerprint")
  private val CALL_KEYS = setOf("index", "kind", "to", "data", "value")
  private val PREFLIGHT_KEYS = setOf(
    "kind", "evidenceFingerprint", "configFingerprint", "callIndex", "profile", "anchor",
    "nonce", "nativeBalance", "code", "token", "fee", "simulation", "unsignedTransaction",
    "observedAtMs", "expiresAtMs",
  )
  private val ANCHOR_KEYS = setOf("number", "hash")
  private val BALANCE_KEYS = setOf("anchored", "pending")
  private val CODE_KEYS = setOf("senderHash", "targetHash")
  private val TOKEN_KEYS = setOf("address", "balance", "decimals", "allowance")
  private val FEE_KEYS = setOf(
    "gasEstimate", "gasLimit", "maxFeePerGas", "maxPriorityFeePerGas",
    "executionMaximumFee", "l1Fee",
  )
  private val SIMULATION_KEYS = setOf(
    "source", "blockNumber", "blockHash", "parentHash", "gasUsed", "succeeded", "returnData",
  )
  private val REVIEW_KEYS = setOf(
    "operationId", "profile", "chainId", "configFingerprint", "preflightFingerprint",
    "signerId", "signerAddress", "unsignedTransaction", "state", "rawTransaction", "hash",
    "createdAt", "updatedAt",
  )
  private val OPERATION_ID = Regex("txop:[0-9a-f]{32}")
  private val SWEEP_ID = Regex("sweep:[0-9a-f]{32}")
  private val CONTINUATION_SESSION_ID =
    Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DECIMAL = Regex("0|[1-9][0-9]*")
  private val MAX_UINT256 = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)
  private val MAX_SAFE_INTEGER_BIG = BigInteger.valueOf(9_007_199_254_740_991L)
  private val MAX_GAS_LIMIT = BigInteger.valueOf(12_500_000L)
  private val MAX_FEE_PER_GAS = BigInteger.valueOf(9_999_000_000_000L)
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
  private const val MAX_TTL_MS = 60_000L
  private const val MAX_CALLS = 4
  private const val MAX_RETURN_DATA_BYTES = 8 * 1_024
  private const val NATIVE_PROFILE = "native-transfer-type2-v1"
  private const val ERC20_PROFILE = "erc20-transfer-type2-v1"
  private const val EMPTY_CODE_HASH =
    "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
  private const val TRUE_WORD =
    "0x0000000000000000000000000000000000000000000000000000000000000001"
}

/**
 * Volatile native authority for one sequential non-atomic Sweep.
 *
 * JavaScript may report receipt success, but it cannot reconstruct this state. Losing it is a
 * deliberate fail-closed boundary: remaining assets require a new Sweep and fresh evidence.
 */
internal object AndroidSweepContinuationRegistry {
  private data class Header(
    val sweepId: String,
    val evidenceFingerprint: String,
    val signerId: String,
    val signerVaultId: String,
    val signerAccountType: String,
    val signerAddress: String,
    val signerDerivationPath: String?,
    val chainId: String,
    val configFingerprint: String,
    val callCount: Int,
    val recipient: String,
    val expiresAtMs: Long,
  )

  private data class State(
    val sessionId: String,
    val header: Header,
    val completed: List<AndroidSweepConfirmedCall>,
  )

  data class Admission(
    val priorSignedCalls: List<AndroidSweepConfirmedCall>,
  )

  sealed interface AdvanceResult {
    data class Accepted(val continuationSessionId: String?) : AdvanceResult
    data object Rejected : AdvanceResult
  }

  private var state: State? = null

  @Synchronized
  fun admit(
    request: AndroidSweepCallRequest,
    nowMs: Long = System.currentTimeMillis(),
  ): Admission? {
    if (state?.header?.expiresAtMs?.let { nowMs >= it } == true) state = null
    if (nowMs >= request.expiresAtMs) return null
    if (request.callIndex == 0) {
      return if (request.continuationSessionId == null && state == null) Admission(emptyList()) else null
    }
    val active = state ?: return null
    return if (request.continuationSessionId == active.sessionId &&
      active.header == header(request) &&
      request.callIndex == active.completed.size &&
      active.completed.none { it.operationId == request.operationId }
    ) Admission(active.completed.toList()) else null
  }

  /** Advances only after exact raw/hash evidence exists. Final calls consume the registry. */
  @Synchronized
  fun advance(
    request: AndroidSweepCallRequest,
    transactionHash: String,
    nowMs: Long = System.currentTimeMillis(),
  ): AdvanceResult {
    val admission = admit(request, nowMs)
    if (!HASH.matches(transactionHash) || admission == null) return AdvanceResult.Rejected
    val completed = admission.priorSignedCalls + AndroidSweepConfirmedCall(
      request.callIndex,
      request.operationId,
      transactionHash,
    )
    if (completed.size == request.callCount) {
      state = null
      return AdvanceResult.Accepted(null)
    }
    val sessionId = request.continuationSessionId ?: java.util.UUID.randomUUID().toString()
    state = State(sessionId, header(request), completed)
    return AdvanceResult.Accepted(sessionId)
  }

  @Synchronized
  fun cancel(operationId: String): Boolean {
    val active = state ?: return false
    if (active.completed.lastOrNull()?.operationId != operationId) return false
    state = null
    return true
  }

  @Synchronized
  fun cancelSession(continuationSessionId: String): Boolean {
    val active = state ?: return false
    if (!CONTINUATION_SESSION_ID.matches(continuationSessionId) ||
      active.sessionId != continuationSessionId
    ) return false
    state = null
    return true
  }

  @Synchronized
  fun drop(request: AndroidSweepCallRequest) {
    val active = state ?: return
    if (active.header == header(request)) state = null
  }

  @Synchronized
  fun clear() { state = null }

  private fun header(request: AndroidSweepCallRequest) = Header(
    request.sweepId,
    request.evidenceFingerprint,
    request.signer.id,
    request.signer.vaultId,
    request.signer.accountType,
    request.signer.address,
    request.signer.derivationPath,
    request.chain.id,
    request.configFingerprint,
    request.callCount,
    request.recipient,
    request.expiresAtMs,
  )

  private val HASH = Regex("0x[0-9a-f]{64}")
  private val CONTINUATION_SESSION_ID =
    Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
}
