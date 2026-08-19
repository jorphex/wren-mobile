package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidContractCallPolicyTest {
  @Test
  fun `parser admits only exact request and reconstructs preflight policy`() {
    val parsed = AndroidContractCallRequestParser.parse(request(), NOW)
    requireNotNull(parsed)
    assertEquals(OPERATION_ID, parsed.operationId)
    assertEquals(BigInteger.valueOf(75_000), parsed.gasLimit)
    assertEquals(BigInteger.valueOf(2_265_625_000), parsed.maxFeePerGas)
    assertEquals("0x1234", parsed.calldataHex)
    assertEquals("0x6000", parsed.targetCodeHex)

    assertNull(AndroidContractCallRequestParser.parse(request() + ("digest" to hash('0')), NOW))
    assertNull(AndroidContractCallRequestParser.parse(request("profile" to "other"), NOW))
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("transaction" to (transaction() + ("gasLimit" to "75001"))), NOW,
      ),
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("transaction" to (transaction() + ("maxFeePerGas" to "2265625001"))), NOW,
      ),
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("intent" to (intent() + ("call" to (call() + ("data" to "0x12"))))), NOW,
      ),
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("reviewEvidence" to (evidence() + ("warnings" to emptyList<String>()))), NOW,
      ),
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("reviewEvidence" to evidence(simulation = simulation() + ("callCount" to 2))), NOW,
      ),
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("transaction" to (transaction() + ("data" to "0x${"00".repeat(769)}"))), NOW,
      ),
    )
    assertTrue(
      AndroidContractCallRequestParser.parse(
        request("reviewEvidence" to evidence(targetCode = "0x${"00".repeat(24_576)}")), NOW,
      ) != null,
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("reviewEvidence" to evidence(targetCode = "0x${"00".repeat(24_577)}")), NOW,
      ),
    )
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("reviewEvidence" to evidence(targetCode = "0x${"0".repeat(1_000_000)}")), NOW,
      ),
    )
    assertNull(AndroidContractCallRequestParser.parse(request("createdAtMs" to (NOW + 1)), NOW))
    assertNull(
      AndroidContractCallRequestParser.parse(
        request("intent" to (intent() + ("expiresAtMs" to 8_640_000_000_000_001L))), NOW,
      ),
    )
  }

  @Test
  fun `already expired evidence remains a typed terminal request`() {
    val parsed = AndroidContractCallRequestParser.parse(request(), NOW + 60_000)
    requireNotNull(parsed)
    assertTrue(parsed.evidenceExpiresAtMs <= NOW + 60_000)
  }

  @Test
  fun `analysis decoder validates every fixed ABI control and padded calldata`() {
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val wire = analysis(parsed)
    val decoded = AndroidContractCallAnalyzer.decode(wire, parsed)
    requireNotNull(decoded)
    assertEquals(BigInteger.ONE, decoded.chainId)
    assertEquals(parsed.destination.toList(), decoded.destination.toList())
    assertEquals(parsed.calldata.toList(), decoded.calldata.toList())
    assertEquals(1, decoded.riskFlags)
    assertEquals(1, decoded.targetClass)

    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf(1_115), parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[344] = 2 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[347] = 1 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[345] = 3 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[346] = 2 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[343] = 1 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[350] = 1 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { this[349] = 0 }, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf().apply { putWord(96, parsed.maxFeePerGas + BigInteger.ONE) }, parsed))

    val maximumData = parsed.copy(calldata = ByteArray(768), calldataHex = "0x${"00".repeat(768)}")
    assertTrue(AndroidContractCallAnalyzer.decode(analysis(maximumData), maximumData) != null)
  }

  @Test
  fun `native fingerprint exactly matches the TypeScript framed vector`() {
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(parsed), parsed))
    assertEquals(PREFLIGHT_FINGERPRINT, AndroidContractCallFingerprint.compute(parsed, decoded))
    assertTrue(AndroidContractCallFingerprint.matches(parsed, decoded))
    assertTrue(
      !AndroidContractCallFingerprint.matches(
        parsed.copy(simulationGasUsed = parsed.simulationGasUsed + BigInteger.ONE),
        decoded,
      ),
    )
  }

  @Test
  fun `review uses native risks exact arithmetic and stable warning order`() {
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(parsed), parsed))
    val review = requireNotNull(AndroidContractCallReviewPolicy.review(parsed, decoded, true))
    assertEquals("0 ETH", review.nativeValue)
    assertEquals("0.000169921875 ETH", review.maximumFee)
    assertEquals("0.000169921875 ETH", review.maximumTotal)
    assertEquals("0.999830078125 ETH", review.balanceAfter)
    assertEquals(
      listOf(
        "This is an opaque contract call. Wren cannot explain what the contract will do.",
        AndroidContractCallReviewPolicy.RPC_EVIDENCE_WARNING,
        "This wallet backup has not been verified.",
      ),
      review.warnings,
    )
    assertNull(
      AndroidContractCallReviewPolicy.review(
        parsed.copy(anchoredBalance = BigInteger.ZERO, pendingBalance = BigInteger.ZERO), decoded, false,
      ),
    )
  }

  @Test
  fun `risk flags are entirely reconstructed from bound evidence`() {
    val target = "0xef0100${"11".repeat(20)}"
    val custom = request(
      "chain" to chain(testnet = true),
      "intent" to intent(chainId = "eip155:11155111", value = "1", data = "0x", target = RECIPIENT),
      "transaction" to transaction(chainId = "11155111", value = "1", data = "0x"),
      "reviewEvidence" to evidence(targetCode = target),
    )
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(custom, NOW))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(parsed, risk = 31, targetClass = 2), parsed))
    val warnings = requireNotNull(AndroidContractCallReviewPolicy.review(parsed, decoded, false)).warnings
    assertEquals(6, warnings.size)
    assertTrue(warnings[0].contains("opaque"))
    assertEquals(AndroidContractCallReviewPolicy.RPC_EVIDENCE_WARNING, warnings[1])
    assertTrue(warnings[2].contains("native currency"))
    assertTrue(warnings[3].contains("empty calldata"))
    assertTrue(warnings[4].contains("test network"))
    assertTrue(warnings[5].contains("EIP-7702"))
  }

  private fun analysis(
    request: AndroidContractCallRequest,
    risk: Int = 1,
    targetClass: Int = 1,
  ) = ByteArray(1_116).apply {
    putWord(0, request.transactionChainId)
    putWord(32, request.nonce)
    putWord(64, request.maxPriorityFeePerGas)
    putWord(96, request.maxFeePerGas)
    putWord(128, request.gasLimit)
    putWord(160, request.value)
    request.destination.copyInto(this, 192)
    AndroidSiweReviewPolicy.keccak256(request.calldata).copyInto(this, 212)
    AndroidSiweReviewPolicy.keccak256(request.targetCode).copyInto(this, 244)
    ByteArray(32) { (it + 65).toByte() }.copyInto(this, 276)
    ByteArray(32) { (it + 97).toByte() }.copyInto(this, 308)
    this[340] = (request.calldata.size ushr 24).toByte()
    this[341] = (request.calldata.size ushr 16).toByte()
    this[342] = (request.calldata.size ushr 8).toByte()
    this[343] = request.calldata.size.toByte()
    this[344] = 1
    this[345] = risk.toByte()
    this[346] = targetClass.toByte()
    request.calldata.copyInto(this, 348)
  }

  private fun ByteArray.putWord(offset: Int, value: BigInteger) {
    val encoded = value.toByteArray().let {
      if (it.size == 33 && it[0].toInt() == 0) it.copyOfRange(1, 33) else it
    }
    require(encoded.size <= 32)
    encoded.copyInto(this, offset + 32 - encoded.size)
  }

  private fun request(vararg changes: Pair<String, Any?>): Map<String, Any?> = linkedMapOf<String, Any?>(
    "kind" to "contractCall",
    "phase" to "contract-call-signing-request",
    "profile" to "single-contract-call-type2-v1",
    "confirmable" to false,
    "operationId" to OPERATION_ID,
    "intent" to intent(),
    "signer" to signer(),
    "chain" to chain(),
    "transaction" to transaction(),
    "reviewEvidence" to evidence(),
    "preflightFingerprint" to PREFLIGHT_FINGERPRINT,
    "configFingerprint" to hash('2'),
    "observedAtMs" to NOW,
    "evaluatedAtMs" to NOW,
    "evidenceExpiresAtMs" to (NOW + 60_000),
    "createdAtMs" to NOW,
  ).apply { changes.forEach { this[it.first] = it.second } }

  private fun intent(
    chainId: String = "eip155:1",
    value: String = "0",
    data: String = "0x1234",
    target: String = RECIPIENT,
  ) = mapOf(
    "identity" to "contract-call-test",
    "fingerprint" to hash('3'),
    "expiresAtMs" to (NOW + 120_000),
    "account" to ADDRESS,
    "chainId" to chainId,
    "call" to call(target, value, data),
  )

  private fun call(target: String = RECIPIENT, value: String = "0", data: String = "0x1234") =
    mapOf("to" to target, "value" to value, "data" to data)

  private fun signer() = mapOf(
    "id" to "local:$VAULT_ID:${ADDRESS.lowercase()}",
    "type" to "seed",
    "address" to ADDRESS,
    "vaultId" to VAULT_ID,
    "derivationPath" to "m/44'/60'/0'/0/0",
  )

  private fun chain(testnet: Boolean = false) = mapOf(
    "id" to if (testnet) "eip155:11155111" else "eip155:1",
    "name" to if (testnet) "Sepolia" else "Mainnet",
    "testnet" to testnet,
    "currency" to mapOf("symbol" to if (testnet) "sepETH" else "ETH", "decimals" to 18),
  )

  private fun transaction(
    chainId: String = "1",
    value: String = "0",
    data: String = "0x1234",
  ) = mapOf(
    "type" to "eip1559",
    "chainId" to chainId,
    "nonce" to "7",
    "to" to RECIPIENT,
    "value" to value,
    "gasLimit" to "75000",
    "maxFeePerGas" to "2265625000",
    "maxPriorityFeePerGas" to "1000000000",
    "data" to data,
    "accessList" to emptyList<Any>(),
    "unsignedSerialized" to KAT_UNSIGNED,
  )

  private fun evidence(
    targetCode: String = "0x6000",
    simulation: Map<String, Any?> = simulation(),
  ) = mapOf(
    "anchor" to mapOf("number" to "100", "hash" to hash('4'), "gasLimit" to "30000000"),
    "balances" to mapOf("anchored" to "1000000000000000000", "pending" to "1000000000000000000"),
    "nonces" to mapOf("anchored" to "7", "pending" to "7"),
    "gasEstimated" to "50000",
    "nextBaseFeePerGas" to "1000000000",
    "code" to mapOf("sender" to "0x", "target" to targetCode),
    "simulation" to simulation,
  )

  private fun simulation() = mapOf<String, Any?>(
    "blockNumber" to "101",
    "blockHash" to hash('5'),
    "parentHash" to hash('4'),
    "gasUsed" to "50000",
    "callCount" to 1,
    "succeeded" to true,
  )

  private fun hash(character: Char) = "0x${character.toString().repeat(64)}"

  private companion object {
    const val NOW = 1_700_000_000_000L
    const val OPERATION_ID = "txop:0123456789abcdef0123456789abcdef"
    const val VAULT_ID = "abcdef0123456789abcdef0123456789"
    const val ADDRESS = "0x0123456789abcDEF0123456789abCDef01234567"
    const val RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    const val KAT_UNSIGNED = "0x02ea0107843b9aca0084870ab1a8830124f894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0"
    const val PREFLIGHT_FINGERPRINT = "0x789f8ea9ca5d1c4c56646229226aab1407fe7447656ff12db88546422ef1cd40"
  }
}
