package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidEip712V3PolicyTest {
  @Test fun `ordinary gate is independent while qualification may exercise complete path`() {
    assertFalse(AndroidBuildCapabilities.DISTRIBUTION_EIP712_V3_SIGNING_ENABLED)
    assertEquals(
      AndroidBuildCapabilities.qualificationBuild,
      AndroidBuildCapabilities.eip712V3SigningEnabled,
    )
  }

  @Test fun `parser admits only exact public source bytes and commitment`() {
    val parsed = AndroidEip712V3RequestParser.parse(request(), NOW)
    assertNotNull(parsed)
    assertEquals("eip712V3", request()["kind"])
    assertEquals(32, parsed!!.sourceCommitmentBytes.size)
    parsed.typedDataBytes.fill(0)
    parsed.addressBytes.fill(0)
    parsed.sourceCommitmentBytes.fill(0)

    assertNull(AndroidEip712V3RequestParser.parse(request() + ("digest" to HASH), NOW))
    assertNull(AndroidEip712V3RequestParser.parse(
      request("sourceCommitment" to "0X${"0".repeat(64)}"), NOW,
    ))
    assertNull(AndroidEip712V3RequestParser.parse(
      request("typedDataHex" to "0xff"), NOW,
    ))
    assertNull(AndroidEip712V3RequestParser.parse(
      request("expiresAt" to (NOW + 901)), NOW,
    ))
    assertNull(AndroidEip712V3RequestParser.parse(
      request("typedDataHex" to "0x${"61".repeat(32 * 1_024 + 1)}"), NOW,
    ))
  }

  @Test fun `strict V3 review binds source and rejects arrays and loose permits`() {
    val commitment = HASH
    val accepted = """{"version":1,"encoding":"V3","inputCommitment":"$commitment","primaryType":"Mail","types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string"}]},"domain":{},"message":{"contents":"hello"},"omittedFields":[],"permit":{"recognized":false}}"""
    assertNotNull(AndroidEip712V3ReviewSchema.parse(accepted, commitment))
    assertNull(AndroidEip712V3ReviewSchema.parse(accepted, "0x${"1".repeat(64)}"))
    assertNull(AndroidEip712V3ReviewSchema.parse(
      accepted.replace("\"hello\"", "[\"hello\"]"), commitment,
    ))
    assertNull(AndroidEip712V3ReviewSchema.parse(
      accepted.replace("\"recognized\":false", "\"recognized\":true"), commitment,
    ))
    assertNull(AndroidEip712V3ReviewSchema.parse(
      accepted.replaceFirst("\"version\":1", "\"version\":1,\"version\":1"), commitment,
    ))
  }

  @Test fun `cancellation is exact identity scoped`() {
    assertTrue(AndroidEip712V3CancellationPolicy.matches("wc:request-1", "wc:request-1"))
    assertFalse(AndroidEip712V3CancellationPolicy.matches("wc:request-1", "wc:request-2"))
    assertFalse(AndroidEip712V3CancellationPolicy.matches("wc:request-1", "bad identity"))
  }

  private fun request(vararg replacements: Pair<String, Any?>): Map<String, Any?> =
    (mapOf<String, Any?>(
      "kind" to "eip712V3",
      "identity" to "wc:request-1",
      "vaultId" to "0".repeat(32),
      "accountType" to "private-key",
      "address" to "0x000000000000000000000000000000000000dead",
      "derivationPath" to null,
      "chainId" to "eip155:1",
      "expiresAt" to (NOW + 60),
      "requesterLabel" to "Example",
      "requesterUrl" to "https://example.com/",
      "typedDataHex" to "0x7b7d",
      "sourceCommitment" to HASH,
    ) + replacements).toMap()

  private companion object {
    const val NOW = 1_800_000_000L
    val HASH = "0x${"0".repeat(64)}"
  }
}
