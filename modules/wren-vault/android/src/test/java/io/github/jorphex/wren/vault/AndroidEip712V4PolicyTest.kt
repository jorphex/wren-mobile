package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidEip712V4PolicyTest {
  @Test fun `request parser admits only the exact no-caller-analysis shape`() {
    val parsed = AndroidEip712V4RequestParser.parse(request(), NOW)
    requireNotNull(parsed)
    assertEquals("eip712V4", request()["kind"])
    assertEquals("m/44'/60'/0'/0/0", parsed.derivationPath)
    assertEquals(TYPED_DATA, String(parsed.typedDataBytes, Charsets.UTF_8))

    assertNull(AndroidEip712V4RequestParser.parse(request() + ("digest" to "0x${"00".repeat(32)}"), NOW))
    assertNull(AndroidEip712V4RequestParser.parse(request("typedDataHex" to "0X00"), NOW))
    assertNull(AndroidEip712V4RequestParser.parse(request("typedDataHex" to "0x0"), NOW))
    assertNull(AndroidEip712V4RequestParser.parse(request("typedDataHex" to "0xff"), NOW))
    assertNull(AndroidEip712V4RequestParser.parse(request("chainId" to "eip155:01"), NOW))
    assertNull(AndroidEip712V4RequestParser.parse(request("expiresAt" to (NOW + 901)), NOW))
  }

  @Test fun `schema v2 requires an exact root and exact unrecognized projection`() {
    val valid = genericReview()
    val parsed = AndroidEip712ReviewSchema.parse(valid, OWNER)
    requireNotNull(parsed)
    assertNull(parsed.permit)

    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("\"version\":2", "\"version\":1"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace(",\"permit\":{\"recognized\":false}", ""), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.dropLast(1) + ",\"extra\":true}", OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("\"domain\":{}", "\"domain\":{},\"domain\":{}"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("{\"recognized\":false}", "{\"recognized\":false,\"authority\":{}}"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid, OWNER.uppercase()))
  }

  @Test fun `recognized projection exactly matches normalized permit authority`() {
    val parsed = AndroidEip712ReviewSchema.parse(recognizedReview(), OWNER)
    val permit = requireNotNull(parsed?.permit)
    assertEquals(OWNER, permit.owner)
    assertEquals(SPENDER, permit.spender)
    assertEquals("42", permit.value)
    assertEquals("7", permit.nonce)
    assertEquals(DEADLINE, permit.deadline)
    assertEquals(CONTRACT, permit.verifyingContract)
    assertEquals("1", permit.domainChainId)
    assertTrue(permit.grantsAuthority)
    assertFalse(permit.maximumAmount)
    assertEquals(listOf(AndroidEip2612PermitRisk.TOKEN_SPEND_AUTHORITY), permit.structuralRisks)
  }

  @Test fun `recognized projection rejects owner and normalized field drift`() {
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(), OTHER_OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(messageOwner = OTHER_OWNER), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authoritySpender = ZERO_ADDRESS), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityValue = "43"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityNonce = "8"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityDeadline = "1800000061"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityContract = ZERO_ADDRESS), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityChain = "2"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityOwner = OWNER.uppercase()), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityValue = "042", messageValue = "042"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(authorityValue = UINT256_OVERFLOW, messageValue = UINT256_OVERFLOW), OWNER))
  }

  @Test fun `recognized projection rejects boolean risk and structural schema spoofing`() {
    val valid = recognizedReview()
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("\"grantsAuthority\":true", "\"grantsAuthority\":false"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("\"maximumAmount\":false", "\"maximumAmount\":true"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("[\"token-spend-authority\"]", "[]"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("token-spend-authority", "expired"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("\"structuralRisks\"", "\"unexpected\":0,\"structuralRisks\""), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("{\"authority\":", "{\"extra\":true,\"authority\":"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(recognizedReview(permitProjection = "{\"recognized\":false}"), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(valid.replace("{\"name\":\"owner\",\"type\":\"address\"},{\"name\":\"spender\"", "{\"name\":\"spender\",\"type\":\"address\"},{\"name\":\"owner\""), OWNER))
  }

  @Test fun `near matches DAI and Permit2 style reviews remain generic`() {
    val reordered = recognizedReview(
      permitFields = """[{"name":"spender","type":"address"},{"name":"owner","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]""",
      permitProjection = "{\"recognized\":false}",
    )
    assertNull(AndroidEip712ReviewSchema.parse(reordered, OWNER)?.permit)

    val dai = recognizedReview(
      permitFields = """[{"name":"holder","type":"address"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"expiry","type":"uint256"},{"name":"allowed","type":"bool"}]""",
      message = """{"allowed":true,"expiry":"$DEADLINE","holder":"$OWNER","nonce":"7","spender":"$SPENDER"}""",
      permitProjection = "{\"recognized\":false}",
    )
    assertNull(AndroidEip712ReviewSchema.parse(dai, OWNER)?.permit)

    val permit2 = genericReview(primary = "PermitSingle")
    assertNull(AndroidEip712ReviewSchema.parse(permit2, OWNER)?.permit)
  }

  @Test fun `permit risks are ordered and deadline equality remains valid`() {
    val authority = requireNotNull(
      AndroidEip712ReviewSchema.parse(
        recognizedReview(
          authorityValue = MAX_UINT256,
          messageValue = MAX_UINT256,
          authoritySpender = ZERO_ADDRESS,
          messageSpender = ZERO_ADDRESS,
          risks = listOf("token-spend-authority", "maximum-amount", "zero-spender"),
          maximumAmount = true,
        ),
        OWNER,
      )?.permit,
    )
    val atDeadline = AndroidEip2612PermitPolicy.evaluate(authority, BigInteger(DEADLINE))
    assertFalse(atDeadline.expired)
    assertEquals(
      listOf(
        AndroidEip2612PermitRisk.TOKEN_SPEND_AUTHORITY,
        AndroidEip2612PermitRisk.MAXIMUM_AMOUNT,
        AndroidEip2612PermitRisk.ZERO_SPENDER,
      ),
      atDeadline.risks,
    )
    val afterDeadline = AndroidEip2612PermitPolicy.evaluate(authority, BigInteger(DEADLINE).add(BigInteger.ONE))
    assertTrue(afterDeadline.expired)
    assertEquals(
      listOf(
        AndroidEip2612PermitRisk.TOKEN_SPEND_AUTHORITY,
        AndroidEip2612PermitRisk.MAXIMUM_AMOUNT,
        AndroidEip2612PermitRisk.EXPIRED,
        AndroidEip2612PermitRisk.ZERO_SPENDER,
      ),
      afterDeadline.risks,
    )
    assertTrue(atDeadline != afterDeadline)
  }

  @Test fun `permit clock advances wall snapshot only with monotonic elapsed time`() {
    var elapsed = 10_000L
    val clock = AndroidEip712PermitClock(DEADLINE.toLong() * 1_000, elapsed) { elapsed }
    assertEquals(BigInteger(DEADLINE), clock.nowSeconds())
    elapsed += 999
    assertEquals(BigInteger(DEADLINE), clock.nowSeconds())
    elapsed += 1
    assertEquals(BigInteger(DEADLINE).add(BigInteger.ONE), clock.nowSeconds())
    elapsed = 0
    assertEquals(BigInteger(DEADLINE), clock.nowSeconds())
  }

  @Test fun `permit presentation is exact explicit and independently acknowledged`() {
    val permit = requireNotNull(AndroidEip712ReviewSchema.parse(recognizedReview(), OWNER)?.permit)
    assertEquals(
      listOf("Contract", "Owner", "Spender", "Amount (base units)", "Nonce", "Deadline", "Domain chain", "Effect"),
      AndroidEip2612PermitPolicy.reviewRows(permit).map { it.first },
    )
    assertEquals(CONTRACT, AndroidEip2612PermitPolicy.reviewRows(permit).first().second)
    assertEquals("Sign permit", AndroidEip2612PermitPolicy.approvalLabel(permit))
    assertEquals("Sign typed data", AndroidEip2612PermitPolicy.approvalLabel(null))
    assertEquals("I reviewed every token permit detail above.", AndroidEip2612PermitPolicy.detailAcknowledgement())
    AndroidEip2612PermitRisk.entries.forEach { risk ->
      assertTrue(AndroidEip2612PermitPolicy.riskAcknowledgement(risk).startsWith("I understand"))
      assertTrue(AndroidEip2612PermitPolicy.warning(risk).isNotEmpty())
    }
  }

  @Test fun `deadline crossing during derivation is rejected at the final signing gate`() {
    val expiresAt = 1_800_000_000L
    assertEquals(
      AndroidEip712FinalValidationVerdict.ALLOWED,
      AndroidEip712FinalValidationPolicy.evaluate(false, expiresAt, expiresAt - 1) { true },
    )

    var signingPrimitiveCalled = false
    val afterDerivation = AndroidEip712FinalValidationPolicy.evaluate(
      operationCancelled = false,
      expiresAt = expiresAt,
      nowSeconds = expiresAt,
    ) {
      true
    }
    if (afterDerivation == AndroidEip712FinalValidationVerdict.ALLOWED) {
      signingPrimitiveCalled = true
    }
    assertEquals(AndroidEip712FinalValidationVerdict.EXPIRED, afterDerivation)
    assertFalse(signingPrimitiveCalled)
    assertEquals(
      AndroidEip712FinalValidationVerdict.REJECTED,
      AndroidEip712FinalValidationPolicy.evaluate(false, expiresAt, expiresAt - 1) { false },
    )
    assertEquals(
      AndroidEip712FinalValidationVerdict.REJECTED,
      AndroidEip712FinalValidationPolicy.evaluate(false, expiresAt, expiresAt - 1) { error("capture changed") },
    )
  }

  @Test fun `terminal cleanup is exact once and isolates throwing actions`() {
    val terminal = AndroidEip712TerminalOnce()
    val calls = mutableListOf<String>()
    assertTrue(
      terminal.deliver(
        { calls += "capture"; error("unregister failed") },
        { calls += "biometric"; error("cancel failed") },
        { calls += "coordinator"; error("lock failed") },
        { calls += "bytes" },
        { calls += "registry" },
        { calls += "callback"; error("callback failed") },
        { calls += "promise" },
      ),
    )
    assertEquals(
      listOf("capture", "biometric", "coordinator", "bytes", "registry", "callback", "promise"),
      calls,
    )
    assertTrue(terminal.isDelivered())
    assertFalse(terminal.deliver({ calls += "late" }))
    assertFalse(calls.contains("late"))
  }

  private fun request(change: Pair<String, Any?>? = null): Map<String, Any?> = linkedMapOf<String, Any?>(
    "kind" to "eip712V4",
    "identity" to "request-1",
    "vaultId" to "0123456789abcdef0123456789abcdef",
    "accountType" to "seed",
    "address" to OWNER,
    "derivationPath" to "m/44'/60'/0'/0/0",
    "chainId" to "eip155:1",
    "expiresAt" to (NOW + 60),
    "requesterLabel" to "Example app",
    "requesterUrl" to "https://example.com/",
    "typedDataHex" to hex(TYPED_DATA),
  ).also { if (change != null) it[change.first] = change.second }

  private fun genericReview(primary: String = "Mail"): String =
    """{"domain":{},"message":{},"permit":{"recognized":false},"primaryType":"$primary","types":{"EIP712Domain":[],"$primary":[]},"version":2}"""

  private fun recognizedReview(
    authorityOwner: String = OWNER,
    messageOwner: String = OWNER,
    authoritySpender: String = SPENDER,
    messageSpender: String = SPENDER,
    authorityValue: String = "42",
    messageValue: String = "42",
    authorityNonce: String = "7",
    messageNonce: String = "7",
    authorityDeadline: String = DEADLINE,
    messageDeadline: String = DEADLINE,
    authorityContract: String = CONTRACT,
    domainContract: String = CONTRACT,
    authorityChain: String = "1",
    domainChain: String = "1",
    risks: List<String> = listOf("token-spend-authority"),
    maximumAmount: Boolean = false,
    permitFields: String = PERMIT_FIELDS,
    message: String = """{"deadline":"$messageDeadline","nonce":"$messageNonce","owner":"$messageOwner","spender":"$messageSpender","value":"$messageValue"}""",
    permitProjection: String? = null,
  ): String {
    val riskJson = risks.joinToString(prefix = "[", postfix = "]") { "\"$it\"" }
    val projection = permitProjection ?: """{"authority":{"deadline":"$authorityDeadline","domainChainId":"$authorityChain","grantsAuthority":${authorityValue != "0"},"kind":"eip2612-permit","maximumAmount":$maximumAmount,"nonce":"$authorityNonce","owner":"$authorityOwner","spender":"$authoritySpender","structuralRisks":$riskJson,"value":"$authorityValue","verifyingContract":"$authorityContract","version":1},"recognized":true}"""
    return """{"domain":{"chainId":"$domainChain","name":"Example","verifyingContract":"$domainContract","version":"1"},"message":$message,"permit":$projection,"primaryType":"Permit","types":{"EIP712Domain":$DOMAIN_FIELDS,"Permit":$permitFields},"version":2}"""
  }

  private fun hex(value: String) = buildString {
    append("0x")
    value.toByteArray(Charsets.UTF_8).forEach { append("%02x".format(it.toInt() and 0xff)) }
  }

  private companion object {
    const val NOW = 1_700_000_000L
    const val OWNER = "0x0123456789abcdef0123456789abcdef01234567"
    const val OTHER_OWNER = "0x1111111111111111111111111111111111111111"
    const val SPENDER = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045"
    const val CONTRACT = "0xcccccccccccccccccccccccccccccccccccccccc"
    const val ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
    const val DEADLINE = "1800000060"
    const val MAX_UINT256 = "115792089237316195423570985008687907853269984665640564039457584007913129639935"
    const val UINT256_OVERFLOW = "115792089237316195423570985008687907853269984665640564039457584007913129639936"
    const val DOMAIN_FIELDS = """[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"""
    const val PERMIT_FIELDS = """[{"name":"owner","type":"address"},{"name":"spender","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]"""
    const val TYPED_DATA = """{"types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string"}]},"primaryType":"Mail","domain":{},"message":{"contents":"hello"}}"""
  }
}
