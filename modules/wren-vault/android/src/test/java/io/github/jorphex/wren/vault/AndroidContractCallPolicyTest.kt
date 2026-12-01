package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidContractCallPolicyTest {
  @Test
  fun `only standalone requests admit an empty destination with initcode`() {
    val candidate = request(
      "intent" to (intent() + ("identity" to "wc:${"a".repeat(32)}:42") + ("call" to (call() + ("to" to "")))),
      "transaction" to (transaction() + ("to" to "")),
      "reviewEvidence" to evidence(targetCode = "0x"),
    )
    assertNull(AndroidContractCallRequestParser.parse(candidate, NOW))
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(candidate, NOW, allowWalletConnectTransaction = true))
    assertNull(parsed.destinationAddress)
    val wire = analysis(parsed, targetClass = 3)
    assertNotNull(AndroidContractCallAnalyzer.decode(wire, parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.apply { this[346] = 1 }, parsed))
  }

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
  fun `generic and fixed Earn rails isolate chains and exact additional fees`() {
    val mainnetFixed = request(
      "reviewEvidence" to (evidence() +
        ("additionalFee" to mapOf("kind" to "none", "l1Fee" to "0"))),
    )
    assertNull(AndroidContractCallRequestParser.parse(mainnetFixed, NOW))
    assertTrue(AndroidContractCallRequestParser.parseFixedEarn(mainnetFixed, NOW) != null)
    assertNull(AndroidContractCallRequestParser.parseFixedEarn(request(), NOW))
    assertNull(AndroidContractCallRequestParser.parseFixedEarn(
      mainnetFixed + ("reviewEvidence" to
        ((mainnetFixed["reviewEvidence"] as Map<String, Any?>) + ("feeEdit" to emptyMap<String, Any?>()))),
      NOW,
    ))

    val base = fixedRequest(
      chainId = "eip155:8453",
      chainName = "Base",
      transactionChainId = "8453",
      additionalFee = mapOf(
        "kind" to "op-stack-l1-fee",
        "l1Fee" to "123",
        "oracle" to "0x420000000000000000000000000000000000000F",
        "unsignedTransaction" to KAT_UNSIGNED,
      ),
    )
    val parsedBase = requireNotNull(AndroidContractCallRequestParser.parseFixedEarn(base, NOW))
    assertEquals(BigInteger.valueOf(123), parsedBase.additionalFee?.l1Fee)
    val baseAdmission = ByteArray(33)
    requireNotNull(parsedBase.coreAdmission()).get(baseAdmission)
    assertEquals(BigInteger.valueOf(8453), BigInteger(1, baseAdmission.copyOf(32)))
    assertEquals(0, baseAdmission[32].toInt())
    val parsedGenericBase = requireNotNull(AndroidContractCallRequestParser.parse(base, NOW))
    assertEquals(BigInteger.valueOf(123), parsedGenericBase.additionalFee?.l1Fee)
    assertNull(parsedGenericBase.coreAdmission())
    assertNull(AndroidContractCallRequestParser.parseFixedEarn(
      fixedRequest("eip155:8453", "Base", "8453", (base["reviewEvidence"] as Map<String, Any?>).let {
        (it["additionalFee"] as Map<String, Any?>) + ("oracle" to RECIPIENT)
      }),
      NOW,
    ))
    assertNull(AndroidContractCallRequestParser.parseFixedEarn(
      fixedRequest("eip155:8453", "Base", "8453", mapOf(
        "kind" to "op-stack-l1-fee", "l1Fee" to "123",
        "oracle" to "0x420000000000000000000000000000000000000F",
        "unsignedTransaction" to "0x02aa",
      )),
      NOW,
    ))

    val katana = fixedRequest(
      "eip155:747474", "Katana", "747474",
      mapOf("kind" to "none", "l1Fee" to "0"),
    )
    val parsedKatana = requireNotNull(AndroidContractCallRequestParser.parseFixedEarn(katana, NOW))
    assertNull(parsedKatana.coreAdmission())
    assertNull(AndroidContractCallRequestParser.parse(katana, NOW))
  }

  @Test
  fun `OP Stack fees change fingerprint displayed maximum and balance after`() {
    val parsed = requireNotNull(AndroidContractCallRequestParser.parseFixedEarn(
      fixedRequest(
        "eip155:8453", "Base", "8453",
        mapOf(
          "kind" to "op-stack-l1-fee", "l1Fee" to "123", "operatorFee" to "7",
          "oracle" to "0x420000000000000000000000000000000000000F",
          "unsignedTransaction" to KAT_UNSIGNED,
        ),
      ),
      NOW,
    ))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(parsed), parsed))
    val fingerprint = AndroidContractCallFingerprint.compute(parsed, decoded)
    val mutated = parsed.copy(
      additionalFee = AndroidContractCallAdditionalFee.OpStack(
        BigInteger.valueOf(123),
        "0x420000000000000000000000000000000000000F",
        KAT_UNSIGNED,
        BigInteger.valueOf(8),
      ),
    )
    assertTrue(fingerprint != AndroidContractCallFingerprint.compute(mutated, decoded))
    val review = requireNotNull(AndroidContractCallReviewPolicy.review(parsed, decoded, false))
    assertEquals("0.00016992187500013 ETH", review.maximumFee)
    assertEquals("0.00016992187500013 ETH", review.maximumTotal)
    assertEquals("0.99983007812499987 ETH", review.balanceAfter)
  }

  @Test
  fun `outer fixed Earn admission binds workflow authority anchor and exact catalog call`() {
    val amount = BigInteger.valueOf(7)
    val target = "0x182863131F9a4630fF9E27830d945B1413e347E8"
    val calldata = "0x6e553f65${word(amount)}${addressWord(ADDRESS)}"
    val nested = request(
      "intent" to intent(target = target, data = calldata),
      "transaction" to transaction(data = calldata, target = target),
      "reviewEvidence" to (evidence() +
        ("additionalFee" to mapOf("kind" to "none", "l1Fee" to "0"))),
    )
    val exact = earnRequest(nested)
    val parsed = requireNotNull(AndroidEarnWorkflowRequestParser.parse(exact, NOW))
    assertEquals("ethereum-yvusds-1", parsed.policy.vaultId)
    assertEquals(ADDRESS, parsed.authority.accountAddress)

    val workflow = exact["workflow"] as Map<String, Any?>
    val authority = workflow["authority"] as Map<String, Any?>
    assertNull(AndroidEarnWorkflowRequestParser.parse(
      exact + ("workflow" to (workflow + ("authority" to
        (authority + ("accountAddress" to RECIPIENT))))),
      NOW,
    ))
    assertNull(AndroidEarnWorkflowRequestParser.parse(
      exact + ("workflow" to (workflow + ("anchor" to
        mapOf("number" to "101", "hash" to hash('4'))))),
      NOW,
    ))
    assertNull(AndroidEarnWorkflowRequestParser.parse(
      exact + ("contractCall" to (nested + ("transaction" to
        transaction(data = "0x1234", target = target)))),
      NOW,
    ))
  }

  @Test
  fun `analysis decoder validates the ABI header and exact calldata bounds`() {
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val wire = analysis(parsed)
    val decoded = AndroidContractCallAnalyzer.decode(wire, parsed)
    requireNotNull(decoded)
    assertEquals(BigInteger.ONE, decoded.chainId)
    assertEquals(parsed.destination.toList(), decoded.destination.toList())
    assertEquals(parsed.calldata.toList(), decoded.calldata.toList())
    assertEquals(1, decoded.riskFlags)
    assertEquals(1, decoded.targetClass)

    assertNotNull(AndroidContractCallAnalyzer.decode(wire.copyOf(350), parsed))
    assertNull(AndroidContractCallAnalyzer.decode(wire.copyOf(349), parsed))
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
    val simulation = parsed.executionEvidence as AndroidContractExecutionEvidence.Simulation
    assertTrue(
      !AndroidContractCallFingerprint.matches(
        parsed.copy(executionEvidence = simulation.copy(gasUsed = simulation.gasUsed + BigInteger.ONE)),
        decoded,
      ),
    )
  }

  @Test
  fun `the anchored call proof is distinct and only admitted for standalone requests`() {
    val proof = mapOf("method" to "eth_call", "returnDataHash" to hash('b'))
    val input = request(
      "intent" to (intent() + ("identity" to "wc:${"1".repeat(32)}:42")),
      "reviewEvidence" to evidence(simulation = proof),
    )
    assertNull(AndroidContractCallRequestParser.parse(input, NOW))
    assertNull(AndroidContractCallRequestParser.parseFixedEarn(input, NOW))
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(input, NOW, true))
    assertEquals(AndroidContractExecutionEvidence.AnchoredCall(hash('b')), parsed.executionEvidence)
    assertNull(AndroidContractCallRequestParser.parse(
      input + ("simulatedBalanceChanges" to mapOf("tokens" to emptyList<Any>())), NOW, true,
    ))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(parsed), parsed))
    val fingerprint = AndroidContractCallFingerprint.compute(parsed, decoded)
    assertTrue(AndroidContractCallFingerprint.matches(parsed.copy(preflightFingerprint = fingerprint), decoded))
    assertTrue(!AndroidContractCallFingerprint.matches(parsed.copy(
      preflightFingerprint = fingerprint,
      executionEvidence = AndroidContractExecutionEvidence.AnchoredCall(hash('c')),
    ), decoded))
  }

  @Test
  fun `binds requested gas only on standalone WalletConnect reviews`() {
    val requested = request(
      "intent" to (intent() + ("identity" to "wc:${"1".repeat(32)}:42")),
      "transaction" to (transaction() + mapOf(
        "gasLimit" to "55000",
        "unsignedSerialized" to
          "0x02e90107843b9aca0084870ab1a882d6d894d8da6bf26964af9d7eed9e03e53415d37aa9604580821234c0",
      )),
      "reviewEvidence" to (evidence() + ("requestedGasLimit" to "55000")),
      "preflightFingerprint" to "0x7247b8e7a30d05ff42a23e10df90a4951ea70f4b86fbc4acf8757f29291ac993",
    )
    assertNull(AndroidContractCallRequestParser.parse(requested, NOW))
    assertNull(AndroidContractCallRequestParser.parseFixedEarn(requested, NOW))
    val parsed = requireNotNull(AndroidContractCallRequestParser.parse(requested, NOW, allowWalletConnectTransaction = true))
    assertEquals(BigInteger.valueOf(55_000), parsed.requestedGasLimit)
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(parsed), parsed))
    assertTrue(AndroidContractCallFingerprint.matches(parsed, decoded))

    for (gas in listOf("0", "49999", "55001", "75001", "055000", "12500001", null)) {
      val invalid = requested + ("reviewEvidence" to (evidence() + ("requestedGasLimit" to gas)))
      assertNull(AndroidContractCallRequestParser.parse(invalid, NOW, allowWalletConnectTransaction = true))
    }
    for (gas in listOf("49999", "75001")) {
      val adjusted = requested + mapOf(
        "transaction" to transaction(),
        "reviewEvidence" to (evidence() + ("requestedGasLimit" to gas)),
      )
      val adjustedRequest = requireNotNull(
        AndroidContractCallRequestParser.parse(adjusted, NOW, allowWalletConnectTransaction = true),
      )
      assertEquals(BigInteger(gas), adjustedRequest.requestedGasLimit)
      assertEquals(BigInteger.valueOf(75_000), adjustedRequest.gasLimit)
    }
    val aboveAutomatic = requested + mapOf(
      "transaction" to (transaction() + ("gasLimit" to "75001")),
      "reviewEvidence" to (evidence() + ("requestedGasLimit" to "75001")),
    )
    assertNull(AndroidContractCallRequestParser.parse(aboveAutomatic, NOW, allowWalletConnectTransaction = true))
    assertNull(AndroidContractCallRequestParser.parse(
      requested + ("intent" to intent()),
      NOW,
      allowWalletConnectTransaction = true,
    ))
  }

  @Test
  fun `contract review accepts advisory native and token changes without changing signing evidence`() {
    val proof = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val token = RECIPIENT.lowercase()
    for ((raw, expected) in listOf("17" to BigInteger.valueOf(17), "0" to BigInteger.ZERO, "-0" to null)) {
      val preview = mapOf("tokens" to listOf(mapOf("token" to token, "delta" to "-3")), "nativeDelta" to raw)
      val parsed = requireNotNull(AndroidContractCallRequestParser.parse(
        request("simulatedBalanceChanges" to preview),
        NOW,
      ))
      assertEquals(
        AndroidSimulatedBalanceChanges(listOf(AndroidSimulatedTokenChange(token, BigInteger.valueOf(-3))), expected),
        parsed.simulatedBalanceChanges,
      )
      assertEquals(proof.preflightFingerprint, parsed.preflightFingerprint)
      assertTrue(proof.unsignedTransaction.contentEquals(parsed.unsignedTransaction))
    }
    val tokens = (1..8).map { mapOf("token" to "0x" + it.toString(16).padStart(40, '0'), "delta" to "-1") }
    for ((raw, expected) in listOf(1.0 to 1, 1.5 to 0, 249.0 to 0)) {
      val parsed = requireNotNull(AndroidContractCallRequestParser.parse(
        request("simulatedBalanceChanges" to mapOf("tokens" to tokens, "omittedTokenChanges" to raw)),
        NOW,
      ))
      assertEquals(expected, parsed.simulatedBalanceChanges?.omittedTokenChanges)
      assertEquals(proof.preflightFingerprint, parsed.preflightFingerprint)
    }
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
    assertNull(review.gasAdjustment)
    assertNull(AndroidContractCallReviewPolicy.review(parsed.copy(requestedGasLimit = decoded.gasLimit), decoded, false)?.gasAdjustment)
    assertEquals(
      "The app suggested 1 gas. Wren will use ${decoded.gasLimit} gas.",
      AndroidContractCallReviewPolicy.review(parsed.copy(requestedGasLimit = BigInteger.ONE), decoded, false)?.gasAdjustment,
    )
    assertEquals(
      listOf(
        "This is an opaque contract call. The simulation can miss changes and approvals.",
        "Wallet backup not verified.",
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
  fun `review does not call the maximum ERC721 token ID an unlimited approval`() {
    val original = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(original), original))
    val approved = "0x${"12".repeat(20)}"
    val identity = "token-approval-revoke:erc721:${approved.drop(2)}:${"ab".repeat(32)}"
    val parsed = original.copy(intentIdentity = identity)
    assertFalse(AndroidContractCallFingerprint.matches(parsed, decoded))
    val revoke = decoded.copy(
      calldata = bytes("095ea7b3${"00".repeat(32)}${"ff".repeat(32)}"),
      riskFlags = decoded.riskFlags or 32,
    )
    val review = requireNotNull(AndroidContractCallReviewPolicy.review(parsed, revoke, false))
    assertEquals(approved, review.nftApprovalRevocation?.approvedAddress)
    assertEquals(BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE), review.nftApprovalRevocation?.tokenId)
    assertFalse(review.warnings.any { it.contains("unlimited allowance") })

    val grant = revoke.copy(calldata = bytes("095ea7b3${"00".repeat(12)}${approved.drop(2)}${"ff".repeat(32)}"))
    for ((request, call) in listOf(original to revoke, parsed to grant)) {
      val ordinary = requireNotNull(AndroidContractCallReviewPolicy.review(request, call, false))
      assertNull(ordinary.nftApprovalRevocation)
      assertTrue(ordinary.warnings.any { it.contains("unlimited allowance") })
    }
  }

  @Test
  fun `review previews exact WETH deposits and withdrawals with a matching wrapper code hash`() {
    val request = requireNotNull(AndroidContractCallRequestParser.parse(request(), NOW))
    val decoded = requireNotNull(AndroidContractCallAnalyzer.decode(analysis(request), request))
    val wrappers = listOf(
      Triple("eip155:1", "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "d0a06b12ac47863b5c7be4185c2deaad1c61557033f56c7d4ea74429cbb25e23"),
      Triple("eip155:8453", "0x4200000000000000000000000000000000000006", "8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c"),
    )
    val amount = BigInteger.TEN.pow(16)
    for ((chainId, address, hash) in wrappers) {
      val wrap = request.copy(chain = request.chain.copy(id = chainId), destinationAddress = address)
      val deposit = decoded.copy(calldata = bytes("d0e30db0"), value = amount, targetCodeHash = bytes(hash), riskFlags = 3)
      val depositReview = requireNotNull(AndroidContractCallReviewPolicy.review(wrap, deposit, false))
      assertEquals(AndroidWrappedEtherMovement("Wrap ETH", "0.01 ETH", "0.01 WETH"), depositReview.wrappedEther)
      assertTrue(depositReview.warnings.none { it.contains("opaque") })

      val withdraw = deposit.copy(calldata = bytes("2e1a7d4d${word(amount)}"), value = BigInteger.ZERO, riskFlags = 1)
      val withdrawReview = requireNotNull(AndroidContractCallReviewPolicy.review(wrap, withdraw, false))
      assertEquals(AndroidWrappedEtherMovement("Unwrap WETH", "0.01 WETH", "0.01 ETH"), withdrawReview.wrappedEther)

      for (unknown in listOf(
        deposit.copy(targetCodeHash = ByteArray(32)),
        deposit.copy(calldata = bytes("d0e30db000")),
        withdraw.copy(value = BigInteger.ONE),
      )) {
        val review = requireNotNull(AndroidContractCallReviewPolicy.review(wrap, unknown, false))
        assertNull(review.wrappedEther)
        assertTrue(review.warnings.any { it.contains("opaque") })
      }
      assertNull(AndroidContractCallReviewPolicy.review(wrap.copy(destinationAddress = RECIPIENT), deposit, false)?.wrappedEther)
      assertNull(AndroidContractCallReviewPolicy.review(wrap.copy(chain = wrap.chain.copy(id = "eip155:10")), deposit, false)?.wrappedEther)
    }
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
    assertEquals(5, warnings.size)
    assertTrue(warnings[0].contains("opaque"))
    assertTrue(warnings[1].contains("native currency"))
    assertTrue(warnings[2].contains("empty calldata"))
    assertTrue(warnings[3].contains("test network"))
    assertTrue(warnings[4].contains("EIP-7702"))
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

  private fun fixedRequest(
    chainId: String,
    chainName: String,
    transactionChainId: String,
    additionalFee: Map<String, Any?>,
  ) = request(
    "intent" to intent(chainId = chainId),
    "chain" to mapOf(
      "id" to chainId,
      "name" to chainName,
      "testnet" to false,
      "currency" to mapOf("symbol" to "ETH", "decimals" to 18),
    ),
    "transaction" to transaction(chainId = transactionChainId),
    "reviewEvidence" to (evidence() + ("additionalFee" to additionalFee)),
  )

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
    target: String = RECIPIENT,
  ) = mapOf(
    "type" to "eip1559",
    "chainId" to chainId,
    "nonce" to "7",
    "to" to target,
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

  private fun earnRequest(contractCall: Map<String, Any?>) = mapOf(
    "kind" to "earnWorkflow",
    "phase" to "earn-workflow-signing-request",
    "workflow" to mapOf(
      "workflowId" to "earnwf:${"a".repeat(32)}",
      "stepIndex" to 0,
      "stepProfile" to "action",
      "policyVersion" to 1,
      "request" to mapOf(
        "vaultId" to "ethereum-yvusds-1",
        "variantId" to "direct",
        "action" to "deposit",
        "stage" to "single",
        "amountBaseUnits" to "7",
      ),
      "authority" to mapOf(
        "accountId" to "local:$VAULT_ID:${ADDRESS.lowercase()}",
        "accountAddress" to ADDRESS,
        "chainId" to "eip155:1",
        "rpcConfigFingerprint" to hash('2'),
      ),
      "anchor" to mapOf("number" to "100", "hash" to hash('4')),
    ),
    "contractCall" to contractCall,
  )

  private fun addressWord(value: String) = value.substring(2).lowercase().padStart(64, '0')
  private fun bytes(hex: String) = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

  private fun word(value: BigInteger) = value.toString(16).padStart(64, '0')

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
