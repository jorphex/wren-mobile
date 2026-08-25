package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidWalletCallSessionTest {
  @Test fun `review keeps the complete bounded calldata and exact human amount evidence`() {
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
    val review = source("AndroidWalletCallBundleReview.kt")
    assertTrue(review.contains("movePointLeft(18)"))
    assertTrue(review.contains("request.currencySymbol"))
    assertTrue(review.contains("\"Data\""))
    assertTrue(review.contains("\${(call.data.length - 2) / 2} bytes · \${call.data.take(10)}"))
    assertTrue(review.contains("\"Call \${index + 1} raw value\""))
    assertTrue(review.contains("\"Call \${index + 1} full calldata\""))
    assertTrue(review.contains("Show technical details"))
    assertTrue(review.contains("AndroidWrenSigningUi.fact"))
    assertTrue(review.contains("AndroidWrenSigningUi.root"))
    assertTrue(review.contains("WindowManager.LayoutParams.FLAG_SECURE"))
  }

  @Test fun `review expiry auto settles once and clears its lifecycle timer`() {
    val review = source("AndroidWalletCallBundleReview.kt")
    assertTrue(review.contains("Handler(Looper.getMainLooper())"))
    assertTrue(review.contains("private val settled = AtomicBoolean(false)"))
    assertTrue(review.contains("if (!settled.compareAndSet(false, true)) return"))
    assertTrue(review.contains("scheduleExpiry()"))
    assertTrue(review.contains("mainHandler.postDelayed(it, remainingMs)"))
    assertTrue(review.contains("expiryTask?.let(mainHandler::removeCallbacks)"))
    assertTrue(review.contains("activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)"))
    assertTrue(review.contains("Runnable {\n      expiryTask = null\n      settle(\"expired\")"))
  }

  @Test fun `sign next binds both call profiles to selected chain and always settles without an activity`() {
    val module = source("WrenVaultModule.kt")
    val bridge = module.substring(module.indexOf("AsyncFunction(\"signNextWalletCallAsync\")"))
      .substringBefore("AsyncFunction(\"cancelWalletCallSessionAsync\")")
    assertTrue(bridge.contains("parsed.selectedChainAuthority() == vaultSnapshots.current().selectedChainAuthority"))
    assertTrue(bridge.contains("AndroidSelectedChainAuthority(native.chain.id, native.configFingerprint) == vaultSnapshots.current().selectedChainAuthority"))
    assertEquals(2, Regex("activity == null").findAll(bridge).count())
    assertEquals(2, Regex("promise.resolve\\(mapOf\\(\"outcome\" to \"interrupted\"").findAll(bridge).count())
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

  private fun source(name: String): String {
    var current: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath()
    while (current != null) {
      val candidate = current.resolve(
        "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/$name",
      )
      if (Files.isRegularFile(candidate)) return String(Files.readAllBytes(candidate), Charsets.UTF_8)
      current = current.parent
    }
    error("repository source not found: $name")
  }
}
