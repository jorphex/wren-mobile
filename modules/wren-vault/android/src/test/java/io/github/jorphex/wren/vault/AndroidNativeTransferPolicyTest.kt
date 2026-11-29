package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidNativeTransferPolicyTest {
  @Test
  fun `request parser admits only the exact public nested shape`() {
    val parsed = AndroidNativeTransferRequestParser.parse(request(), NOW)
    requireNotNull(parsed)
    assertEquals(OPERATION_ID, parsed.operationId)
    assertEquals("eip155:1", parsed.chain.id)
    assertEquals(1_000_000_000_000_000_000L.toBigInteger(), parsed.value)
    assertEquals(1, parsed.contact?.let { 1 })

    assertNull(AndroidNativeTransferRequestParser.parse(request() + ("digest" to hash('0')), NOW))
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("signer" to (signer() + ("digest" to hash('0')))),
        NOW,
      ),
    )
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("transaction" to (transaction() + ("data" to "0x00"))),
        NOW,
      ),
    )
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("reviewEvidence" to (evidence() + ("risks" to emptyList<String>()))),
        NOW,
      ),
    )
    assertNull(AndroidNativeTransferRequestParser.parse(request("operationId" to "txop:ABC"), NOW))
    val badContact = (request()["recipient"] as Map<*, *>).toMutableMap().apply {
      val contact = (get("contact") as Map<*, *>).toMutableMap()
      contact["contactId"] = "contact:ABC"
      this["contact"] = contact
    }
    assertNull(AndroidNativeTransferRequestParser.parse(request("recipient" to badContact), NOW))
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("recipient" to mapOf("address" to RECIPIENT.lowercase())),
        NOW,
      ),
    )
    assertNull(AndroidNativeTransferRequestParser.parse(request("createdAtMs" to (NOW + 1)), NOW))
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("chain" to (chain() + ("currency" to mapOf("symbol" to "ETH", "decimals" to 30)))),
        NOW,
      ),
    )
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("transaction" to (transaction() + ("nonce" to "9007199254740992"))),
        NOW,
      ),
    )
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("evidenceExpiresAtMs" to (NOW + 60_001)),
        NOW,
      ),
    )
  }

  @Test
  fun `expired evidence remains a typed terminal instead of malformed input`() {
    val parsed = AndroidNativeTransferRequestParser.parse(request(), NOW + 60_000)
    assertTrue(parsed != null)
    assertTrue(parsed!!.evidenceExpiresAtMs <= NOW + 60_000)
  }

  @Test
  fun `Base requires exact transaction-bound L1 fee evidence`() {
    val transaction = transaction(chainId = "8453")
    val baseChain = mapOf(
      "id" to "eip155:8453",
      "name" to "Base",
      "testnet" to false,
      "currency" to mapOf("symbol" to "ETH", "decimals" to 18),
    )
    val additionalFee = mapOf(
      "kind" to "op-stack-l1-fee",
      "l1Fee" to "123",
      "oracle" to "0x420000000000000000000000000000000000000F",
      "unsignedTransaction" to transaction["unsignedSerialized"],
    )
    val baseEvidence = evidence() + ("additionalFee" to additionalFee)
    val candidate = request(
      "chain" to baseChain,
      "transaction" to transaction,
      "reviewEvidence" to baseEvidence,
    )
    val parsed = requireNotNull(AndroidNativeTransferRequestParser.parse(candidate, NOW))
    assertEquals(BigInteger.valueOf(123), parsed.additionalFee?.l1Fee)
    val decoded = requireNotNull(AndroidNativeTransferAnalyzer.decode(analysis(parsed), parsed))
    val review = requireNotNull(AndroidNativeTransferReviewPolicy.review(parsed, decoded, false))
    assertEquals("0.000630000000000123 ETH", review.maximumFee)

    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("chain" to baseChain, "transaction" to transaction),
        NOW,
      ),
    )
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        request("reviewEvidence" to baseEvidence),
        NOW,
      ),
    )
    assertNull(
      AndroidNativeTransferRequestParser.parse(
        candidate + (
          "reviewEvidence" to
            (baseEvidence +
              ("additionalFee" to (additionalFee + ("unsignedTransaction" to "0x02c1"))))
        ),
        NOW,
      ),
    )
  }

  @Test
  fun `empty input ETH payment previews a wrap only for the anchored Base wrapper`() {
    val wrapper = "0x4200000000000000000000000000000000000006"
    val codeHash = "0x8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c"
    val transaction = transaction(to = wrapper, chainId = "8453") + ("gasLimit" to "50000")
    val reviewEvidence = evidence("contract") + ("additionalFee" to mapOf(
      "kind" to "op-stack-l1-fee",
      "l1Fee" to "123",
      "oracle" to "0x420000000000000000000000000000000000000F",
      "unsignedTransaction" to transaction["unsignedSerialized"],
    ))
    val candidate = request(
      "chain" to (chain() + mapOf("id" to "eip155:8453", "name" to "Base")),
      "transaction" to transaction,
      "recipient" to mapOf("address" to wrapper),
      "reviewEvidence" to reviewEvidence,
      "recipientCodeHash" to codeHash,
    )
    fun review(candidate: Map<String, Any?>): AndroidNativeTransferReview {
      val parsed = requireNotNull(AndroidNativeTransferRequestParser.parse(candidate, NOW))
      val decoded = requireNotNull(AndroidNativeTransferAnalyzer.decode(analysis(parsed), parsed))
      return requireNotNull(AndroidNativeTransferReviewPolicy.review(parsed, decoded, false))
    }
    val wrapped = review(candidate)
    assertEquals(AndroidWrappedEtherMovement("Wrap ETH", "1 ETH", "1 WETH"), wrapped.wrappedEther)
    assertEquals("1.001500000000000123 ETH", wrapped.maximumTotal)
    assertTrue(wrapped.warnings.contains("The recipient contains contract code."))
    assertNull(review(candidate - "recipientCodeHash").wrappedEther)
    assertNull(review(candidate + ("recipientCodeHash" to hash('0'))).wrappedEther)
    assertNull(review(candidate + ("recipientCodeHash" to "0x12")).wrappedEther)
    assertNull(review(candidate + ("reviewEvidence" to (reviewEvidence + ("recipientCode" to "no-code")))).wrappedEther)
    assertNull(review(candidate + ("transaction" to (transaction + ("value" to "0")))).wrappedEther)
  }

  @Test
  fun `analysis decoder enforces all 248 byte schema fields and request provenance`() {
    val parsed = requireNotNull(AndroidNativeTransferRequestParser.parse(request(), NOW))
    val wire = analysis(parsed)
    val decoded = AndroidNativeTransferAnalyzer.decode(wire, parsed)
    requireNotNull(decoded)
    assertEquals(BigInteger.ONE, decoded.chainId)
    assertEquals(parsed.recipientBytes.toList(), decoded.destination.toList())
    assertEquals(32, decoded.digest.size)

    assertNull(AndroidNativeTransferAnalyzer.decode(wire.copyOf(247), parsed))
    assertNull(AndroidNativeTransferAnalyzer.decode(wire.copyOf().apply { this[244] = 2 }, parsed))
    assertNull(AndroidNativeTransferAnalyzer.decode(wire.copyOf().apply { this[245] = 1 }, parsed))
    assertNull(AndroidNativeTransferAnalyzer.decode(wire.copyOf().apply { this[31] = 2 }, parsed))
    assertNull(AndroidNativeTransferAnalyzer.decode(wire.copyOf().apply { this[192] = 0 }, parsed))
    assertNull(AndroidNativeTransferAnalyzer.decode(wire.copyOf().apply { putWord(64, parsed.maxFeePerGas + BigInteger.ONE) }, parsed))
  }

  @Test
  fun `review arithmetic is exact and warnings are derived natively`() {
    val base = requireNotNull(AndroidNativeTransferRequestParser.parse(request(), NOW))
    val decoded = requireNotNull(AndroidNativeTransferAnalyzer.decode(analysis(base), base))
    val review = requireNotNull(AndroidNativeTransferReviewPolicy.review(base, decoded, true))
    assertEquals("1 ETH", review.amount)
    assertEquals("0.00063 ETH", review.maximumFee)
    assertEquals("1.00063 ETH", review.maximumTotal)
    assertEquals("0.99937 ETH", review.balanceAfter)
    assertEquals(
      listOf(
        "Wallet backup not verified.",
      ),
      review.warnings,
    )

    assertEquals("0.000000000000000001 ETH", AndroidNativeTransferReviewPolicy.formatUnits(BigInteger.ONE, 18, "ETH"))
    assertEquals("100 UNIT", AndroidNativeTransferReviewPolicy.formatUnits(BigInteger.valueOf(100), 0, "UNIT"))
    val insufficient = base.copy(availableBalance = base.value)
    assertNull(AndroidNativeTransferReviewPolicy.review(insufficient, decoded, false))
  }

  @Test
  fun `zero value remains reviewable and explains that only the fee is spent`() {
    val candidate = request("transaction" to transaction(value = "0"))
    val parsed = requireNotNull(AndroidNativeTransferRequestParser.parse(candidate, NOW))
    val decoded = requireNotNull(AndroidNativeTransferAnalyzer.decode(analysis(parsed), parsed))
    val review = requireNotNull(AndroidNativeTransferReviewPolicy.review(parsed, decoded, false))

    assertEquals("0 ETH", review.amount)
    assertEquals("0.00063 ETH", review.maximumTotal)
    assertTrue(review.warnings.first().contains("only the network fee is spent"))
  }

  @Test
  fun `a no code self transfer spends only fees while funding the full value`() {
    val candidate = request(
      "recipient" to mapOf("address" to ADDRESS),
      "transaction" to transaction(to = ADDRESS),
    )
    val parsed = requireNotNull(AndroidNativeTransferRequestParser.parse(candidate, NOW))
    val decoded = requireNotNull(AndroidNativeTransferAnalyzer.decode(analysis(parsed), parsed))
    val review = requireNotNull(AndroidNativeTransferReviewPolicy.review(parsed, decoded, false))
    assertEquals("0.00063 ETH", review.maximumTotal)
    assertEquals("1.99937 ETH", review.balanceAfter)
    assertNull(AndroidNativeTransferReviewPolicy.review(parsed.copy(availableBalance = parsed.value), decoded, false))
  }

  @Test
  fun `self transfer testnet and recipient code warnings cannot be caller supplied`() {
    val recipient = ADDRESS
    val self = request(
      "recipient" to mapOf("address" to recipient),
      "signer" to signer(address = recipient),
      "chain" to chain(testnet = true),
      "transaction" to transaction(to = recipient, chainId = "11155111"),
      "reviewEvidence" to evidence(code = "contract"),
    )
    val parsed = requireNotNull(AndroidNativeTransferRequestParser.parse(self, NOW))
    val decoded = requireNotNull(AndroidNativeTransferAnalyzer.decode(analysis(parsed), parsed))
    val warnings = requireNotNull(AndroidNativeTransferReviewPolicy.review(parsed, decoded, false)).warnings
    assertEquals(3, warnings.size)
    assertTrue(warnings[0].contains("same account"))
    assertTrue(warnings[1].contains("test network"))
    assertTrue(warnings[2].contains("contract code"))
    assertFalse(warnings.any { it.contains("safe", ignoreCase = true) })
  }

  private fun analysis(request: AndroidNativeTransferRequest): ByteArray = ByteArray(248).apply {
    putWord(0, request.transactionChainId)
    putWord(32, request.nonce)
    putWord(64, request.maxPriorityFeePerGas)
    putWord(96, request.maxFeePerGas)
    putWord(128, request.gasLimit)
    putWord(160, request.value)
    request.recipientBytes.copyInto(this, 192)
    ByteArray(32) { (it + 1).toByte() }.copyInto(this, 212)
    this[244] = 1
  }

  private fun ByteArray.putWord(offset: Int, value: BigInteger) {
    val encoded = value.toByteArray().let { if (it.size == 33 && it[0].toInt() == 0) it.copyOfRange(1, 33) else it }
    require(encoded.size <= 32)
    encoded.copyInto(this, offset + 32 - encoded.size)
  }

  private fun request(vararg changes: Pair<String, Any?>): Map<String, Any?> {
    val value = linkedMapOf<String, Any?>(
      "kind" to "nativeTransfer",
      "phase" to "native-transfer-signing-request",
      "confirmable" to false,
      "operationId" to OPERATION_ID,
      "signer" to signer(),
      "chain" to chain(),
      "recipient" to mapOf(
        "address" to RECIPIENT,
        "contact" to mapOf(
          "contactId" to "contact:0123456789abcdef0123456789abcdef",
          "label" to "Treasury",
          "address" to RECIPIENT,
          "contactUpdatedAt" to (NOW - 1),
          "trust" to "local-unverified",
        ),
      ),
      "transaction" to transaction(),
      "reviewEvidence" to evidence(),
      "preflightFingerprint" to hash('1'),
      "configFingerprint" to hash('2'),
      "evidenceExpiresAtMs" to (NOW + 60_000),
      "createdAtMs" to NOW,
    )
    changes.forEach { value[it.first] = it.second }
    return value
  }

  private fun signer(address: String = ADDRESS): Map<String, Any?> = mapOf(
    "id" to "local:$VAULT_ID:${address.lowercase()}",
    "type" to "seed",
    "address" to address,
    "vaultId" to VAULT_ID,
    "derivationPath" to "m/44'/60'/0'/0/0",
  )

  private fun chain(testnet: Boolean = false): Map<String, Any?> = mapOf(
    "id" to if (testnet) "eip155:11155111" else "eip155:1",
    "name" to if (testnet) "Sepolia" else "Mainnet",
    "testnet" to testnet,
    "currency" to mapOf("symbol" to if (testnet) "sepETH" else "ETH", "decimals" to 18),
  )

  private fun transaction(
    to: String = RECIPIENT,
    chainId: String = "1",
    value: String = "1000000000000000000",
  ): Map<String, Any?> = mapOf(
    "type" to "eip1559",
    "chainId" to chainId,
    "nonce" to "0",
    "to" to to,
    "value" to value,
    "gasLimit" to "21000",
    "maxFeePerGas" to "30000000000",
    "maxPriorityFeePerGas" to "1000000000",
    "data" to "0x",
    "accessList" to emptyList<Any>(),
    "unsignedSerialized" to "0x02c0",
  )

  private fun evidence(code: String = "no-code"): Map<String, Any?> = mapOf(
    "availableBalance" to "2000000000000000000",
    "simulation" to mapOf("blockNumber" to "19000000", "gasUsed" to "21000", "succeeded" to true),
    "recipientCode" to code,
  )

  private fun hash(character: Char) = "0x${character.toString().repeat(64)}"

  private companion object {
    const val NOW = 1_700_000_000_000L
    const val OPERATION_ID = "txop:0123456789abcdef0123456789abcdef"
    const val VAULT_ID = "abcdef0123456789abcdef0123456789"
    const val ADDRESS = "0x0123456789abcDEF0123456789abCDef01234567"
    const val RECIPIENT = "0x89abCdef0123456789AbCDEf0123456789AbCDEF"
  }
}
