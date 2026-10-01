package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidEip1559ReplacementGateTest {
  @Test fun `ordinary distribution remains closed before replacement request parsing`() {
    assertFalse(AndroidBuildCapabilities.DISTRIBUTION_EIP1559_REPLACEMENT_SIGNING_ENABLED)
    assertEquals(!AndroidBuildCapabilities.qualificationBuild, AndroidEip1559ReplacementLaunchGate.rejectsBeforeParse())
    assertNull(AndroidEip1559ReplacementRequestParser.parse(mapOf("kind" to "eip1559Replacement"), 1))
  }

  @Test fun `expiry and lifecycle interrupt before finalization and signed evidence is never broadcastable`() {
    val request = AndroidEip1559ReplacementRequest(
      "txra:${"0".repeat(32)}", AndroidEip1559ReplacementKind.CANCEL,
      signer(), byteArrayOf(2), ByteArray(32), byteArrayOf(2), byteArrayOf(1, 0, 1, 2),
      AndroidEip1559ReplacementAdmission(ByteArray(20) { 1 }, BigInteger.ONE, ByteArray(32) { 2 }, ByteArray(32) { 3 }),
      "0x${"2".repeat(64)}", null, 1, 2,
    )
    val expired = AndroidEip1559ReplacementReviewController(request) { true }
    assertEquals(AndroidEip1559ReplacementTerminal.Expired, expired.finalize(2, ByteArray(65) { 7 }))

    val interrupted = AndroidEip1559ReplacementReviewController(
      AndroidEip1559ReplacementRequest(
        "txra:${"1".repeat(32)}", AndroidEip1559ReplacementKind.CANCEL,
        signer(), byteArrayOf(2), ByteArray(32), byteArrayOf(2), byteArrayOf(1, 0, 1, 2),
        AndroidEip1559ReplacementAdmission(ByteArray(20) { 1 }, BigInteger.ONE, ByteArray(32) { 2 }, ByteArray(32) { 3 }),
        "0x${"2".repeat(64)}", null, 1, 3,
      ),
    ) { true }
    assertEquals(AndroidEip1559ReplacementTerminal.Interrupted, interrupted.interruptForLifecycle())

    val signed = AndroidEip1559ReplacementTerminal.Signed(ByteArray(1) { 2 }, ByteArray(32), ByteArray(20))
    assertFalse(signed.broadcastable)
  }

  @Test fun `bridge rejects any caller supplied candidate fingerprint`() {
    val valid = validBridgeRequest(mapOf("unsignedSerialized" to PARENT_UNSIGNED))
    assertNotNull(AndroidEip1559ReplacementRequestParser.parse(valid, 1))
    val withUntrustedFingerprint = validBridgeRequest(
      mapOf("unsignedSerialized" to PARENT_UNSIGNED, "fingerprint" to "0x${"0".repeat(64)}"),
    )
    // Candidate ordering/identity is Keccak(raw bytes) in Rust; the bridge must not accept a
    // different application/domain fingerprint beside those bytes.
    assertNull(AndroidEip1559ReplacementRequestParser.parse(withUntrustedFingerprint, 1))
  }

  @Test fun `replacement binds canonical wallet IDs for both account types`() {
    val valid = validBridgeRequest(mapOf("unsignedSerialized" to PARENT_UNSIGNED))
    val originalSigner = valid["signer"] as Map<*, *>
    val parsed = AndroidEip1559ReplacementRequestParser.parse(valid, 1)
    assertNotNull(parsed)
    assertEquals("0".repeat(32), parsed?.signer?.admittedSigner()?.vaultId)
    val seed = originalSigner + mapOf("type" to "seed", "derivationPath" to "m/44'/60'/0'/0/0")
    assertNotNull(AndroidEip1559ReplacementRequestParser.parse(valid + ("signer" to seed), 1))
    val prefixed = "vault:${"0".repeat(32)}"
    val invalid = originalSigner + mapOf(
      "vaultId" to prefixed, "id" to "local:$prefixed:${originalSigner["address"]}",
    )
    assertNull(AndroidEip1559ReplacementRequestParser.parse(valid + ("signer" to invalid), 1))
  }

  @Test fun `Base bridge binds exact candidate and replacement L1 fee evidence`() {
    val base = validBridgeRequest(mapOf("unsignedSerialized" to PARENT_UNSIGNED)).toMutableMap()
    base["chain"] = mapOf("id" to "eip155:8453", "name" to "Base", "testnet" to false)
    base["additionalFee"] = mapOf(
      "kind" to "op-stack-l1-fee",
      "oracle" to "0x420000000000000000000000000000000000000F",
      "candidates" to listOf(mapOf("unsignedTransaction" to PARENT_UNSIGNED, "l1Fee" to "7")),
      "replacement" to mapOf("unsignedTransaction" to REPLACEMENT_UNSIGNED, "l1Fee" to "9"),
    )
    val parsed = AndroidEip1559ReplacementRequestParser.parse(base, 1)
    assertEquals(BigInteger.valueOf(9), parsed?.additionalL1Fee)
    val changed = base + ("additionalFee" to ((base["additionalFee"] as Map<*, *>) +
      ("replacement" to mapOf("unsignedTransaction" to PARENT_UNSIGNED, "l1Fee" to "9"))))
    assertNull(AndroidEip1559ReplacementRequestParser.parse(changed, 1))
  }

  @Test fun `application cancellation is exact operation scoped and idempotent`() {
    val active = "txra:${"1".repeat(32)}"
    assertTrue(AndroidEip1559ReplacementCancellationPolicy.matches(active, active))
    assertFalse(AndroidEip1559ReplacementCancellationPolicy.matches(
      active, "txra:${"2".repeat(32)}",
    ))
    assertFalse(AndroidEip1559ReplacementCancellationPolicy.matches(active, "not-an-operation"))
  }

  @Test fun `presentation facts survive controller owned analysis replacement`() {
    val controllerOwned = AndroidEip1559ReplacementReviewFacts(
      AndroidEip1559ReplacementKind.SPEED_UP,
      "0x", "0x", "1", "2", "3", "0x${"1".repeat(40)}", "4",
      "5", "6", "7", "0x${"2".repeat(40)}", "8",
      ByteArray(32) { 9 }, ByteArray(32) { 10 }, ByteArray(32) { 11 },
      ByteArray(32) { 12 }, 1,
    )
    val presented = controllerOwned.presentationCopy()

    controllerOwned.clear()

    assertTrue(presented.parentHash.all { it == 9.toByte() })
    assertTrue(presented.replacementDigest.all { it == 10.toByte() })
    assertTrue(presented.reviewCommitment.all { it == 11.toByte() })
    assertTrue(presented.candidateCommitment.all { it == 12.toByte() })
    presented.clear()
  }

  private fun signer() = AndroidEip1559ReplacementSigner(
    "0".repeat(32), "private-key", "0x${"1".repeat(40)}", null,
  )

  private fun validBridgeRequest(candidate: Map<String, String>): Map<String, Any?> {
    val address = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266"
    val vaultId = "0".repeat(32)
    return mapOf(
      "kind" to "eip1559Replacement",
      "phase" to "eip1559-replacement-signing-request",
      "profile" to "eip1559-replacement-type2-v1",
      "confirmable" to false,
      "operationId" to "txra:${"1".repeat(32)}",
      "replacementKind" to "speed-up",
      "signer" to mapOf("id" to "local:$vaultId:$address", "type" to "private-key", "address" to address, "vaultId" to vaultId),
      "chain" to mapOf("id" to "eip155:1", "name" to "Mainnet", "testnet" to false),
      "parent" to mapOf("signedSerialized" to PARENT_SIGNED, "hash" to "0x36829c4ba1564880e2a34c3a9a055e38bb30fac0b34e6ee15c79a982f926229c"),
      "replacement" to mapOf("unsignedSerialized" to REPLACEMENT_UNSIGNED),
      "candidates" to listOf(candidate),
      "additionalFee" to mapOf("kind" to "none"),
      "configFingerprint" to "0x${"1".repeat(64)}",
      "intentFingerprint" to "0x${"2".repeat(64)}",
      "observedAtMs" to 1,
      "evidenceExpiresAtMs" to 2,
    )
  }

  private companion object {
    const val PARENT_UNSIGNED = "0x02f001078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c0"
    const val PARENT_SIGNED = "0x02f87301078459682f008506fc23ac008252089411111111111111111111111111111111111111118801b69b4ba574920080c080a0b80911fd313de07a6f7cf6685987bbeb6030e41a9d27f127957b02b286914d15a04d082d0b35b3d1a2cfa014aab075e55ec614b7c74088973c1b0daf92279cff3f"
    const val REPLACEMENT_UNSIGNED = "0x02f0010784625900808507aef40a008252089411111111111111111111111111111111111111118801b69b4ba574920080c0"
  }
}
