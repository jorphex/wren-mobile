package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidWalletCallSessionTest {
  @Test fun `bundle parser preserves complete bounded calldata`() {
    val calldata = "0x" + "ab".repeat(768)
    val parsed = AndroidWalletCallBundleReviewParser.parse(
      mapOf(
        "kind" to "walletCallBundle", "phase" to "wallet-call-bundle-review-request",
        "profile" to "eip5792-sequential-v1", "confirmable" to false, "atomic" to false,
        "identity" to "fixture", "intentFingerprint" to "0x" + "1".repeat(64),
        "requesterLabel" to "Example", "requesterUrl" to null, "expiresAtMs" to 2_000L,
        "signer" to mapOf("id" to "signer", "address" to "0x000000000000000000000000000000000000dEaD"),
        "chain" to mapOf("id" to "eip155:1", "currency" to mapOf("symbol" to "ETH", "decimals" to 18)),
        "calls" to listOf(mapOf("to" to "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB", "value" to "0xde0b6b3a7640000", "data" to calldata)),
      ),
      1_000L,
    )
    assertEquals(calldata, requireNotNull(parsed).calls.single().data)
  }

  @Test fun `keeps one opaque ordered session and advances only after its exact index`() {
    val registry = AndroidWalletCallSessionRegistry()
    val session = requireNotNull(registry.create(
      identity = "a".repeat(64) + ":7", intentFingerprint = "0x" + "1".repeat(64),
      requesterLabel = "Example", requesterUrl = null, signerId = "local:0123456789abcdef0123456789abcdef:0x000000000000000000000000000000000000dead",
      signerAddress = "0x000000000000000000000000000000000000dEaD", chainId = "eip155:1",
      expiresAtMs = 200, calls = listOf(AndroidApprovedWalletCall("0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB", "0x0", "0x")), nowMs = 100,
    ))
    assertEquals(36, session.id.length)
    assertTrue(session.id.matches(Regex("wcs:[0-9a-f]{32}")))
    assertNotNull(registry.current(session.id, 0, 101))
    assertNull(registry.current(session.id, 1, 101))
    assertFalse(registry.advanceSigned(session.id, 1))
    assertTrue(registry.advanceSigned(session.id, 0))
    assertNull(registry.current(session.id, 0, 101))
  }

  @Test fun `expires and clears session state`() {
    val registry = AndroidWalletCallSessionRegistry()
    val session = requireNotNull(registry.create(
      identity = "a", intentFingerprint = "0x" + "1".repeat(64), requesterLabel = "Wren",
      requesterUrl = null, signerId = "signer", signerAddress = "address", chainId = "eip155:1",
      expiresAtMs = 11, calls = listOf(AndroidApprovedWalletCall("to", "0x0", "0x")), nowMs = 10,
    ))
    assertNull(registry.current(session.id, 0, 11))
  }
}
