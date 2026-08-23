package io.github.jorphex.wren.vault

import java.nio.ByteBuffer
import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidSigningFlowPolicyTest {
  @Test fun `parser accepts only the exact canonical public request`() {
    val parsed = AndroidPersonalSignRequestParser.parse(request(), NOW)
    requireNotNull(parsed)
    assertEquals("personalSign", request()["kind"])
    assertEquals("m/44'/60'/0'/0/0", parsed.derivationPath)
    assertEquals("hello", String(parsed.messageBytes, Charsets.UTF_8))

    assertNull(AndroidPersonalSignRequestParser.parse(request() + ("extra" to "field"), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("messageHex" to "0xAA"), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("address" to "0x${"AB".repeat(20)}"), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("expiresAt" to (NOW + 0.5)), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("expiresAt" to (NOW + 901)), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("expiresAt" to Long.MIN_VALUE), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("expiresAt" to 0L), NOW))
  }

  @Test fun `parser binds vault type to canonical derivation path rules`() {
    assertNull(AndroidPersonalSignRequestParser.parse(request("derivationPath" to null), NOW))
    assertEquals(
      "m/44'/60'/0'/0/7",
      AndroidPersonalSignRequestParser.parse(
        request("derivationPath" to "m/44'/60'/0'/0/7"),
        NOW,
      )?.derivationPath,
    )
    assertNull(AndroidPersonalSignRequestParser.parse(request("derivationPath" to "m/00/1"), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("derivationPath" to "m/2147483648"),
      NOW,
    ))
    val privateKey = request(
      "accountType" to "private-key",
      "derivationPath" to null,
    )
    assertEquals(
      "private-key",
      AndroidPersonalSignRequestParser.parse(privateKey, NOW)?.accountType,
    )
    assertNull(AndroidPersonalSignRequestParser.parse(
      privateKey + ("derivationPath" to "m/44'/60'/0'/0/0"),
      NOW,
    ))
  }

  @Test fun `parser bounds chain requester identity and message bytes`() {
    val tooLargeChain = "eip155:${java.math.BigInteger.ONE.shiftLeft(256)}"
    assertNull(AndroidPersonalSignRequestParser.parse(request("chainId" to "eip155:01"), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("chainId" to tooLargeChain), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(request("identity" to "bad identity"), NOW))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterLabel" to "x".repeat(81)),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterLabel" to "Trusted\nrequester"),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterLabel" to "Trusted\u202Erequester"),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterLabel" to "Trusted\u0000requester"),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterUrl" to "https://user:password@example.com"),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterUrl" to "https://EXAMPLE.com/"),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("requesterUrl" to "https://example.com"),
      NOW,
    ))
    assertNull(AndroidPersonalSignRequestParser.parse(
      request("messageHex" to "0x${"00".repeat(8 * 1024 + 1)}"),
      NOW,
    ))
  }

  @Test fun `review recomputes text hex and nonprinting risks from exact bytes`() {
    val safe = review("0x68656c6c6f")
    assertEquals(AndroidPersonalSignFormat.TEXT, safe.format)
    assertEquals("hello", safe.display)
    assertEquals(listOf(AndroidPersonalSignRisk.UNVERIFIED_REQUESTER), safe.risks)

    val hidden = review("0x617070726f76650074686973")
    assertEquals("approve\\u{0}this", hidden.display)
    assertTrue(AndroidPersonalSignRisk.NON_PRINTING_CHARACTERS in hidden.risks)

    val invalidUtf8 = review("0xff")
    assertEquals(AndroidPersonalSignFormat.HEX, invalidUtf8.format)
    assertTrue(AndroidPersonalSignRisk.OPAQUE_MESSAGE in invalidUtf8.risks)
  }

  @Test fun `review always treats exactly 32 bytes as opaque`() {
    val review = review("0x${"61".repeat(32)}")
    assertEquals(AndroidPersonalSignFormat.HEX, review.format)
    assertEquals("0x${"61".repeat(32)}", review.rawHex)
    assertTrue(AndroidPersonalSignRisk.OPAQUE_MESSAGE in review.risks)
    assertFalse(review.siweLooking)
  }

  @Test fun `review derives SIWE only from native decoded exact bytes`() {
    val message = """example.com wants you to sign in with your Ethereum account:
0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2

I accept the Example Terms.

URI: https://example.com/login
Version: 1
Chain ID: 1
Nonce: 32891756
Issued At: 2025-01-01T00:00:00Z"""
    val siwe = review(message.toByteArray().toHex(), NOW)
    assertEquals("example.com", siwe.siweClaims?.domain)
    assertEquals(
      listOf(
        AndroidPersonalSignRisk.UNVERIFIED_REQUESTER,
        AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED,
        AndroidPersonalSignRisk.SIWE_ADDRESS_MISMATCH,
      ),
      siwe.risks,
    )

    val malformedUtf8 = message.toByteArray() + 0xff.toByte()
    val opaque = review(malformedUtf8.toHex(), NOW)
    assertFalse(opaque.siweLooking)
    assertTrue(AndroidPersonalSignRisk.OPAQUE_MESSAGE in opaque.risks)
  }

  @Test fun `signature conversion emits only canonical RPC v bytes`() {
    val parityZero = ByteBuffer.allocateDirect(65).apply {
      repeat(64) { put(0x11.toByte()) }
      put(0.toByte())
      flip()
    }
    assertEquals(
      "0x${"11".repeat(64)}1b",
      AndroidPersonalSignSignaturePolicy.toRpc(parityZero),
    )
    val parityOne = ByteBuffer.allocateDirect(65).apply {
      repeat(64) { put(0x22.toByte()) }
      put(1.toByte())
      flip()
    }
    assertEquals(
      "0x${"22".repeat(64)}1c",
      AndroidPersonalSignSignaturePolicy.toRpc(parityOne),
    )
    parityOne.put(64, 2.toByte())
    assertNull(AndroidPersonalSignSignaturePolicy.toRpc(parityOne))
    assertNull(AndroidPersonalSignSignaturePolicy.toRpc(ByteBuffer.allocate(65)))
  }

  @Test fun `personal sign preserves review after biometric cancellation and announces expiry accessibly`() {
    val flow = source("AndroidSigningFlow.kt")
    val presentation = source("AndroidWrenSigningUi.kt")
    val authenticationError = flow.substring(flow.indexOf("override fun onAuthenticationError"))
      .substringBefore("private fun showHex")

    assertTrue(flow.contains("BiometricPrompt.ERROR_CANCELED"))
    assertTrue(flow.contains("BiometricPrompt.ERROR_USER_CANCELED"))
    assertTrue(flow.contains("BiometricPrompt.ERROR_NEGATIVE_BUTTON"))
    assertTrue(authenticationError.contains("cancelAuthorizationAfterAuthenticationCancellation(operation)"))
    assertFalse(authenticationError.contains("settleOutcome(\"interrupted\")"))
    assertTrue(flow.contains("coordinator.cancel(operation)"))
    assertTrue(flow.contains("openAuthorization = null"))
    assertTrue(flow.contains("approveButton?.isEnabled = approvalReady()"))
    assertTrue(flow.contains("Authentication was cancelled. You can try again."))
    assertTrue(flow.contains("EXPIRY_WARNING_LEAD_MILLIS = 30_000L"))
    assertTrue(flow.contains("This signing request expires in about 30 seconds."))
    assertTrue(flow.contains("This signing request expired."))
    assertTrue(flow.contains("reviewRoot?.announceForAccessibility(message)"))
    assertTrue(flow.contains("ACCESSIBILITY_ANNOUNCEMENT_MILLIS = 1_000L"))
    assertTrue(flow.contains("performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS"))
    assertTrue(presentation.contains("ColorStateList("))
    assertTrue(presentation.contains("-android.R.attr.state_enabled"))
    assertTrue(presentation.contains("tactileShape(context, elevated, border)"))
  }

  private fun review(
    messageHex: String,
    nowSeconds: Long = NOW,
  ): AndroidPersonalSignReview {
    val parsed = AndroidPersonalSignRequestParser.parse(request("messageHex" to messageHex), NOW)
    return AndroidPersonalSignReviewPolicy.review(requireNotNull(parsed), nowSeconds)
  }

  private fun ByteArray.toHex(): String = joinToString(prefix = "0x", separator = "") {
    (it.toInt() and 0xff).toString(16).padStart(2, '0')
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

  private fun request(vararg changes: Pair<String, Any?>): Map<String, Any?> =
    mutableMapOf<String, Any?>(
      "kind" to "personalSign",
      "identity" to "topic:7",
      "vaultId" to "01".repeat(16),
      "accountType" to "seed",
      "address" to "0x${"ab".repeat(20)}",
      "derivationPath" to "m/44'/60'/0'/0/0",
      "chainId" to "eip155:1",
      "expiresAt" to NOW + 60,
      "requesterLabel" to "Example",
      "requesterUrl" to "https://example.com/",
      "messageHex" to "0x68656c6c6f",
    ).apply { putAll(changes) }

  private companion object {
    const val NOW = 1_800_000_000L
  }
}
