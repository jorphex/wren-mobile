package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidSweepCallPolicyTest {
  @Test fun `ordinary build gate is independent and precedes parsing`() {
    assertFalse(AndroidBuildCapabilities.DISTRIBUTION_SWEEP_CALL_SIGNING_ENABLED)
    assertEquals(!AndroidBuildCapabilities.qualificationBuild, AndroidSweepCallLaunchGate.rejectsBeforeParse())
    assertNull(AndroidSweepCallRequestParser.parse(mapOf("kind" to "sweepCall"), signer(), NOW))
  }

  @Test fun `native call parser binds exact parent call preflight txop and authority`() {
    val request = nativeRequest()
    val parsed = AndroidSweepCallRequestParser.parse(request, signer(), NOW)
    assertNotNull(parsed)
    assertEquals("native-transfer-type2-v1", parsed!!.profile)
    assertNull(parsed.continuationSessionId)
    assertEquals(BigInteger.valueOf(7), parsed.nonce)
    assertNotNull(parsed.nativeTransfer)
    assertNull(parsed.erc20Transfer)
    parsed.clear()

    assertNull(AndroidSweepCallRequestParser.parse(request + ("extra" to true), signer(), NOW))
    assertNull(AndroidSweepCallRequestParser.parse(
      request + ("remainingCallsAutoRun" to true), signer(), NOW,
    ))
    val changedReview = (request["review"] as Map<*, *>) + ("unsignedTransaction" to "0x02bb")
    assertNull(AndroidSweepCallRequestParser.parse(request + ("review" to changedReview), signer(), NOW))
  }

  @Test fun `token call reuses exact erc20 profile and rejects amount mutation`() {
    val request = erc20Request()
    val parsed = AndroidSweepCallRequestParser.parse(request, signer(), NOW)
    assertNotNull(parsed)
    assertNotNull(parsed!!.erc20Transfer)
    assertEquals(BigInteger.valueOf(42), parsed.tokenBalance)
    parsed.clear()

    val token = request["preflight"] as Map<*, *>
    val changedToken = (token["token"] as Map<*, *>) + ("balance" to "43")
    assertNull(AndroidSweepCallRequestParser.parse(
      request + ("preflight" to (token + ("token" to changedToken))), signer(), NOW,
    ))
  }

  @Test fun `native continuation rejects fabricated replay and cross sweep state`() {
    AndroidSweepContinuationRegistry.clear()
    val current = "txop:${"a".repeat(32)}"
    val firstRequest = nativeRequest() + mapOf(
      "callCount" to 2,
    )
    val first = AndroidSweepCallRequestParser.parse(firstRequest, signer(), NOW)!!
    assertNotNull(AndroidSweepContinuationRegistry.admit(first, NOW))
    val advanced = AndroidSweepContinuationRegistry.advance(first, "0x${"c".repeat(64)}", NOW)
      as AndroidSweepContinuationRegistry.AdvanceResult.Accepted
    val sessionId = advanced.continuationSessionId!!

    val nextOperation = "txop:${"b".repeat(32)}"
    val nextReview = (nativeRequest()["review"] as Map<*, *>) + ("operationId" to nextOperation)
    val nextRequest = nativeRequest() + mapOf(
      "operationId" to nextOperation,
      "callIndex" to 1,
      "callCount" to 2,
      "continuationSessionId" to sessionId,
      "call" to ((nativeRequest()["call"] as Map<*, *>) + ("index" to 1)),
      "preflight" to ((nativeRequest()["preflight"] as Map<*, *>) + ("callIndex" to 1)),
      "review" to nextReview,
    )
    val next = AndroidSweepCallRequestParser.parse(nextRequest, signer(), NOW)!!
    assertNotNull(AndroidSweepContinuationRegistry.admit(next, NOW))
    assertNull(AndroidSweepContinuationRegistry.admit(next.copy(
      continuationSessionId = "00000000-0000-4000-8000-000000000000",
    ), NOW))
    assertNull(AndroidSweepContinuationRegistry.admit(
      next.copy(sweepId = "sweep:${"9".repeat(32)}"), NOW,
    ))
    assertFalse(AndroidSweepContinuationRegistry.cancelSession(
      "00000000-0000-4000-8000-000000000000",
    ))
    assertTrue(AndroidSweepContinuationRegistry.cancelSession(sessionId))
    assertNull(AndroidSweepContinuationRegistry.admit(next, NOW))
    first.clear()
    next.clear()

    assertTrue(AndroidSweepCallCancellationPolicy.matches(current, current))
    assertFalse(AndroidSweepCallCancellationPolicy.matches(current, "txop:${"b".repeat(32)}"))
    assertFalse(AndroidSweepCallCancellationPolicy.matches(current, "bad"))
  }

  @Test fun `expired abandoned native continuation self clears for a fresh sweep`() {
    AndroidSweepContinuationRegistry.clear()
    val first = AndroidSweepCallRequestParser.parse(
      nativeRequest() + ("callCount" to 2), signer(), NOW,
    )!!
    val advanced = AndroidSweepContinuationRegistry.advance(
      first, "0x${"c".repeat(64)}", NOW,
    ) as AndroidSweepContinuationRegistry.AdvanceResult.Accepted
    assertNotNull(advanced.continuationSessionId)

    val freshWire = nativeRequest() + mapOf(
      "operationId" to "txop:${"d".repeat(32)}",
      "sweepId" to "sweep:${"e".repeat(32)}",
      "review" to ((nativeRequest()["review"] as Map<*, *>) +
        ("operationId" to "txop:${"d".repeat(32)}")),
    )
    val fresh = AndroidSweepCallRequestParser.parse(freshWire, signer(), NOW)!!
    assertNull(AndroidSweepContinuationRegistry.admit(fresh, NOW + 60_000))

    val futureBase = nativeRequest(NOW + 60_000, NOW + 120_000)
    val futureWire = futureBase + mapOf(
      "operationId" to "txop:${"f".repeat(32)}",
      "sweepId" to "sweep:${"0".repeat(32)}",
      "review" to ((futureBase["review"] as Map<*, *>) +
        ("operationId" to "txop:${"f".repeat(32)}")),
    )
    val future = AndroidSweepCallRequestParser.parse(futureWire, signer(), NOW + 60_000)!!
    assertNotNull(AndroidSweepContinuationRegistry.admit(future, NOW + 60_000))
    first.clear(); fresh.clear(); future.clear()
  }

  @Test fun `simulation evidence is source specific and parent bound`() {
    val request = nativeRequest()
    val preflight = request["preflight"] as Map<*, *>
    val fallback = preflight["simulation"] as Map<*, *>
    assertNull(AndroidSweepCallRequestParser.parse(
      request + ("preflight" to (preflight +
        ("simulation" to (fallback + ("blockHash" to "0x${"9".repeat(64)}"))))),
      signer(),
      NOW,
    ))

    val simulated = mapOf(
      "source" to "eth-simulate-v1",
      "blockNumber" to "11",
      "blockHash" to "0x${"8".repeat(64)}",
      "parentHash" to "0x${"4".repeat(64)}",
      "gasUsed" to "21000",
      "succeeded" to true,
      "returnData" to "0x",
    )
    val simulatedRequest = request +
      ("preflight" to (preflight + ("simulation" to simulated)))
    val parsed = AndroidSweepCallRequestParser.parse(simulatedRequest, signer(), NOW)
    assertEquals("eth-simulate-v1", parsed?.simulation?.source)
    parsed?.clear()

    assertNull(AndroidSweepCallRequestParser.parse(
      request + ("preflight" to (preflight + ("simulation" to
        (simulated + ("parentHash" to "0x${"7".repeat(64)}"))))),
      signer(),
      NOW,
    ))
  }

  @Test fun `review copy is explicit about partial completion and fresh suffix action`() {
    assertTrue(AndroidSweepCallReviewCopy.PARTIAL_COMPLETION.contains("partly complete"))
    assertTrue(AndroidSweepCallReviewCopy.NO_AUTOMATIC_SUFFIX.contains("does not approve, sign, or send"))
    assertTrue(AndroidSweepCallReviewCopy.NO_AUTOMATIC_SUFFIX.contains("fresh Wren action"))
    assertTrue(AndroidSweepCallReviewCopy.PRIOR_NATIVE_SESSION.contains("signed in this native session"))
    assertTrue(AndroidSweepCallReviewCopy.PRIOR_NATIVE_SESSION.contains("has not verified"))
  }

  private fun nativeRequest(
    nowMs: Long = NOW,
    expiresAtMs: Long = nowMs + 60_000,
  ): Map<String, Any?> {
    val signerAddress = "0x000000000000000000000000000000000000dEaD"
    val recipient = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val operation = "txop:${"a".repeat(32)}"
    val evidence = "0x${"1".repeat(64)}"
    val config = "0x${"2".repeat(64)}"
    val unsigned = "0x02aa"
    return mapOf(
      "kind" to "sweepCall", "phase" to "sweep-call-signing-request", "confirmable" to false,
      "operationId" to operation, "sweepId" to "sweep:${"3".repeat(32)}",
      "evidenceFingerprint" to evidence, "recipient" to recipient,
      "callIndex" to 0, "callCount" to 1, "continuationSessionId" to null,
      "profile" to "native-transfer-type2-v1",
      "signer" to mapOf("id" to "local:${VAULT_ID}:${signerAddress.lowercase()}", "address" to signerAddress),
      "chain" to mapOf("id" to "eip155:1", "configFingerprint" to config),
      "call" to mapOf("index" to 0, "kind" to "native-transfer", "to" to recipient, "data" to "0x", "value" to "1"),
      "preflight" to mapOf(
        "kind" to "sweep-call-preflight-v1", "evidenceFingerprint" to evidence,
        "configFingerprint" to config, "callIndex" to 0, "profile" to "native-transfer-type2-v1",
        "anchor" to mapOf("number" to "10", "hash" to "0x${"4".repeat(64)}"),
        "nonce" to "7", "nativeBalance" to mapOf("anchored" to "100000", "pending" to "100000"),
        "code" to mapOf(
          "senderHash" to EMPTY_HASH,
          "targetHash" to EMPTY_HASH,
        ),
        "token" to null,
        "fee" to mapOf(
          "gasEstimate" to "21000", "gasLimit" to "21000", "maxFeePerGas" to "2",
          "maxPriorityFeePerGas" to "1", "executionMaximumFee" to "42000", "l1Fee" to "0",
        ),
        "simulation" to mapOf(
          "source" to "eth-call-fallback", "blockNumber" to null, "blockHash" to null,
          "parentHash" to null, "gasUsed" to null, "succeeded" to true, "returnData" to "0x",
        ),
        "unsignedTransaction" to unsigned, "observedAtMs" to nowMs,
        "expiresAtMs" to expiresAtMs,
      ),
      "review" to mapOf(
        "operationId" to operation, "profile" to "native-transfer-type2-v1",
        "chainId" to "eip155:1", "configFingerprint" to config,
        "preflightFingerprint" to evidence,
        "signerId" to "local:${VAULT_ID}:${signerAddress.lowercase()}",
        "signerAddress" to signerAddress, "unsignedTransaction" to unsigned,
        "state" to "reviewing", "rawTransaction" to null, "hash" to null,
        "createdAt" to nowMs, "updatedAt" to nowMs,
      ),
      "evidenceExpiresAtMs" to expiresAtMs,
      "execution" to "sequential-non-atomic", "nonAtomicWarning" to true,
      "remainingCallsAutoRun" to false,
    )
  }

  private fun erc20Request(): Map<String, Any?> {
    val base = nativeRequest()
    val recipient = base["recipient"] as String
    val token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
    val amount = BigInteger.valueOf(42)
    val calldata = "0xa9059cbb${"0".repeat(24)}${recipient.substring(2).lowercase()}${amount.toString(16).padStart(64, '0')}"
    return base + mapOf(
      "profile" to "erc20-transfer-type2-v1",
      "call" to mapOf("index" to 0, "kind" to "erc20-transfer", "to" to token, "data" to calldata, "value" to "0"),
      "preflight" to ((base["preflight"] as Map<*, *>) + mapOf(
        "profile" to "erc20-transfer-type2-v1",
        "code" to mapOf("senderHash" to EMPTY_HASH, "targetHash" to "0x${"5".repeat(64)}"),
        "token" to mapOf(
          "address" to token, "balance" to amount.toString(), "decimals" to 6,
          "allowance" to "not-applicable-direct-transfer",
        ),
      )),
      "review" to ((base["review"] as Map<*, *>) + ("profile" to "erc20-transfer-type2-v1")),
    )
  }

  private fun signer() = AndroidAdmittedSigner(
    VAULT_ID,
    "private-key",
    "0x000000000000000000000000000000000000dead",
    null,
  )

  private companion object {
    const val NOW = 1_700_000_000_000L
    const val VAULT_ID = "11111111111111111111111111111111"
    const val EMPTY_HASH = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
  }
}
