package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidSiweReviewPolicyTest {
  @Test fun `parses exact SIWE claims independently and keeps origin unverified`() {
    val result = valid(siwe())

    assertEquals("example.com", result.claims.domain)
    assertEquals(ACCOUNT, result.claims.address)
    assertEquals("I accept the Example Terms.", result.claims.statement)
    assertEquals("https://example.com/login", result.claims.uri)
    assertEquals("1", result.claims.chainId)
    assertEquals("32891756", result.claims.nonce)
    assertEquals("2025-01-01T00:00:00Z", result.claims.issuedAt)
    assertEquals(listOf(AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED), result.risks)
  }

  @Test fun `retains ordered optional fields empty values and resources`() {
    val message = siwe(
      optional = "\nExpiration Time: 2031-01-01T00:00:00Z" +
        "\nNot Before: 2025-01-01T00:00:00Z" +
        "\nRequest ID: request%2F7" +
        "\nResources:\n- https://example.com/a\n- urn:example:wallet",
    )
    val claims = valid(message).claims

    assertEquals("2031-01-01T00:00:00Z", claims.expirationTime)
    assertEquals("2025-01-01T00:00:00Z", claims.notBefore)
    assertEquals("request%2F7", claims.requestId)
    assertEquals(listOf("https://example.com/a", "urn:example:wallet"), claims.resources)

    val empty = valid(siwe(statement = "", optional = "\nRequest ID: \nResources:")).claims
    assertEquals("", empty.statement)
    assertEquals("", empty.requestId)
    assertTrue(requireNotNull(empty.resources).isEmpty())
    assertNull(valid(siwe(statement = null)).claims.statement)
  }

  @Test fun `reports mismatch and time risks in shared order`() {
    val result = valid(
      siwe(
        domain = "evil.example:444",
        address = OTHER_ACCOUNT,
        chainId = "000000000000000000000000000000000000000000000000000000000000000005",
        issuedAt = "2030-01-01T00:00:00Z",
        optional = "\nExpiration Time: 2020-01-01T00:00:00Z" +
          "\nNot Before: 2030-01-01T00:00:00Z",
      ),
    )

    assertEquals(
      listOf(
        AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED,
        AndroidPersonalSignRisk.SIWE_ORIGIN_MISMATCH,
        AndroidPersonalSignRisk.SIWE_ADDRESS_MISMATCH,
        AndroidPersonalSignRisk.SIWE_CHAIN_MISMATCH,
        AndroidPersonalSignRisk.SIWE_EXPIRED,
        AndroidPersonalSignRisk.SIWE_NOT_YET_VALID,
        AndroidPersonalSignRisk.SIWE_ISSUED_IN_FUTURE,
      ),
      result.risks,
    )
  }

  @Test fun `origin comparison ignores scheme and path but compares nondefault port`() {
    val scheme = valid(
      siwe(domain = "https://EXAMPLE.com"),
      requesterUrl = "http://example.com/some/path",
    )
    assertEquals(listOf(AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED), scheme.risks)

    val defaultPort = valid(siwe(domain = "example.com:443"))
    assertEquals(listOf(AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED), defaultPort.risks)

    val port = valid(siwe(domain = "example.com:8443"))
    assertTrue(AndroidPersonalSignRisk.SIWE_ORIGIN_MISMATCH in port.risks)
    val absentMetadata = valid(siwe(domain = "evil.example"), requesterUrl = null)
    assertEquals(listOf(AndroidPersonalSignRisk.SIWE_ORIGIN_UNVERIFIED), absentMetadata.risks)
  }

  @Test fun `uses exact shared equality edges for SIWE times`() {
    val equal = valid(
      siwe(
        issuedAt = NOW_TEXT,
        optional = "\nExpiration Time: $NOW_TEXT\nNot Before: $NOW_TEXT",
      ),
    )
    assertTrue(AndroidPersonalSignRisk.SIWE_EXPIRED in equal.risks)
    assertTrue(AndroidPersonalSignRisk.SIWE_NOT_YET_VALID !in equal.risks)
    assertTrue(AndroidPersonalSignRisk.SIWE_ISSUED_IN_FUTURE !in equal.risks)

    val justAfter = valid(
      siwe(
        issuedAt = NOW_TEXT.replace("Z", ".001Z"),
        optional = "\nExpiration Time: ${NOW_TEXT.replace("Z", ".001Z")}" +
          "\nNot Before: ${NOW_TEXT.replace("Z", ".001Z")}",
      ),
    )
    assertTrue(AndroidPersonalSignRisk.SIWE_EXPIRED !in justAfter.risks)
    assertTrue(AndroidPersonalSignRisk.SIWE_NOT_YET_VALID in justAfter.risks)
    assertTrue(AndroidPersonalSignRisk.SIWE_ISSUED_IN_FUTURE in justAfter.risks)
  }

  @Test fun `marks malformed full input and checksum failures without claims`() {
    val lowerAddress = siwe(address = ACCOUNT.lowercase())
    assertSame(AndroidSiweReviewResult.Malformed, review(lowerAddress))
    assertSame(AndroidSiweReviewResult.Malformed, review(siwe(domain = "trusted.example@example.com")))
    assertSame(AndroidSiweReviewResult.Malformed, review(siwe().replace("\n", "\r\n")))
    assertSame(
      AndroidSiweReviewResult.Malformed,
      review(siwe(optional = "\nExpiration Time: 2016-12-31T23:59:60Z")),
    )
    assertSame(AndroidSiweReviewResult.Malformed, review(siwe() + "\ntrailing"))
    assertSame(AndroidSiweReviewResult.Malformed, review(siwe(chainId = "9".repeat(400))))
    assertSame(
      AndroidSiweReviewResult.Malformed,
      review(siwe(optional = "\nNot Before: 2030-01-01T00:00:00Z\nExpiration Time: 2031-01-01T00:00:00Z")),
    )
    assertSame(
      AndroidSiweReviewResult.Malformed,
      review("example.com wants you to sign in with your Ethereum account: malformed"),
    )
  }

  @Test fun `does not classify ordinary text as SIWE`() {
    assertSame(
      AndroidSiweReviewResult.NotSiwe,
      review("ordinary wallet message"),
    )
  }

  private fun valid(
    message: String,
    requesterUrl: String? = "https://example.com/",
  ): AndroidSiweReviewResult.Valid =
    review(message, requesterUrl) as AndroidSiweReviewResult.Valid

  private fun review(
    message: String,
    requesterUrl: String? = "https://example.com/",
  ): AndroidSiweReviewResult = AndroidSiweReviewPolicy.review(
    message,
    ACCOUNT.lowercase(),
    "eip155:1",
    requesterUrl,
    NOW,
  )

  private fun siwe(
    domain: String = "example.com",
    address: String = ACCOUNT,
    chainId: String = "1",
    issuedAt: String = "2025-01-01T00:00:00Z",
    statement: String? = "I accept the Example Terms.",
    optional: String = "",
  ): String {
    val statementBlock = when (statement) {
      null -> "\n"
      "" -> "\n\n"
      else -> "\n$statement\n"
    }
    return "$domain wants you to sign in with your Ethereum account:\n" +
      "$address\n$statementBlock\n" +
      "URI: https://example.com/login\n" +
      "Version: 1\n" +
      "Chain ID: $chainId\n" +
      "Nonce: 32891756\n" +
      "Issued At: $issuedAt$optional"
  }

  private companion object {
    const val ACCOUNT = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
    const val OTHER_ACCOUNT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    const val NOW = 1_800_000_000L
    const val NOW_TEXT = "2027-01-15T08:00:00Z"
  }
}
