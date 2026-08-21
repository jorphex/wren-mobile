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
    val permit = requireNotNull(parsed?.permit) as AndroidEip2612PermitAuthority
    assertEquals(OWNER, permit.owner)
    assertEquals(SPENDER, permit.spender)
    assertEquals("42", permit.value)
    assertEquals("7", permit.nonce)
    assertEquals(DEADLINE, permit.deadline)
    assertEquals(CONTRACT, permit.verifyingContract)
    assertEquals("1", permit.domainChainId)
    assertTrue(permit.grantsAuthority)
    assertFalse(permit.maximumAmount)
    assertEquals(listOf(AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY), permit.structuralRisks)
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

  @Test fun `reordered schemas stay generic while exact DAI and Permit2 cannot downgrade`() {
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
    ) as AndroidEip2612PermitAuthority
    val atDeadline = AndroidEip712AuthorityPolicy.evaluate(authority, BigInteger(DEADLINE))
    assertFalse(atDeadline.expired)
    assertEquals(
      listOf(
        AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY,
        AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT,
        AndroidEip712AuthorityRisk.ZERO_SPENDER,
      ),
      atDeadline.risks,
    )
    val afterDeadline = AndroidEip712AuthorityPolicy.evaluate(authority, BigInteger(DEADLINE).add(BigInteger.ONE))
    assertTrue(afterDeadline.expired)
    assertEquals(
      listOf(
        AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY,
        AndroidEip712AuthorityRisk.MAXIMUM_AMOUNT,
        AndroidEip712AuthorityRisk.EXPIRED,
        AndroidEip712AuthorityRisk.ZERO_SPENDER,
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
    val permit = requireNotNull(AndroidEip712ReviewSchema.parse(recognizedReview(), OWNER)?.permit) as AndroidEip2612PermitAuthority
    assertEquals(
      listOf("Effect", "Contract", "Owner", "Spender", "Amount (base units)", "Deadline", "Nonce", "Domain chain"),
      AndroidEip712AuthorityPolicy.reviewRows(permit).map { it.first },
    )
    assertEquals(CONTRACT, AndroidEip712AuthorityPolicy.reviewRows(permit)[1].second)
    assertEquals("Sign authorization", AndroidEip712AuthorityPolicy.approvalLabel(permit))
    assertEquals("Sign typed data", AndroidEip712AuthorityPolicy.approvalLabel(null))
    assertEquals("I reviewed every recognized authority detail above.", AndroidEip712AuthorityPolicy.detailAcknowledgement())
    AndroidEip712AuthorityRisk.entries.forEach { risk ->
      assertTrue(AndroidEip712AuthorityPolicy.riskAcknowledgement(risk).startsWith("I understand"))
      assertTrue(AndroidEip712AuthorityPolicy.warning(risk).isNotEmpty())
    }
  }

  @Test fun `DAI authority binds holder expiry and unlimited allowance`() {
    val parsed = requireNotNull(AndroidEip712ReviewSchema.parse(daiReview(), OWNER)?.permit)
    val dai = parsed as AndroidDaiPermitAuthority
    assertEquals(OWNER, dai.holder)
    assertEquals("7", dai.nonce)
    assertTrue(dai.allowed)
    assertTrue(dai.unlimitedAllowance)
    assertEquals(
      listOf(AndroidEip712AuthorityRisk.TOKEN_SPEND_AUTHORITY, AndroidEip712AuthorityRisk.UNLIMITED_ALLOWANCE),
      dai.structuralRisks,
    )
    assertTrue(dai.admitsSigner(OWNER))
    assertFalse(dai.admitsSigner(OTHER_OWNER))
    assertFalse(AndroidEip712AuthorityPolicy.evaluate(dai, BigInteger(DEADLINE)).expired)
    assertTrue(AndroidEip712AuthorityPolicy.evaluate(dai, BigInteger(DEADLINE).add(BigInteger.ONE)).expired)
    assertNull(AndroidEip712ReviewSchema.parse(daiReview(holder = OTHER_OWNER), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(daiReview(recognized = false), OWNER))
  }

  @Test fun `all six Permit2 forms bind exact permission and witness projections`() {
    val forms = listOf(
      Triple("PermitSingle", false, false), Triple("PermitBatch", true, false),
      Triple("PermitTransferFrom", false, false), Triple("PermitBatchTransferFrom", true, false),
      Triple("PermitWitnessTransferFrom", false, true), Triple("PermitBatchWitnessTransferFrom", true, true),
    )
    forms.forEach { (primary, batch, witness) ->
      val parsed = requireNotNull(AndroidEip712ReviewSchema.parse(permit2Review(primary), OWNER)?.permit)
      val permit2 = parsed as AndroidPermit2Authority
      assertEquals(primary, permit2.primaryType)
      assertEquals(batch, permit2.batch)
      assertEquals(witness, permit2.witness)
      assertEquals(if (batch) 2 else 1, permit2.permissions.size)
      assertEquals(TOKEN, permit2.permissions.first().token)
      assertEquals("42", permit2.permissions.first().amount)
      assertEquals(witness, permit2.witnessHash != null)
      assertEquals(primary.contains("Transfer"), permit2.nonce != null)
      assertTrue(permit2.admitsSigner(OWNER))
      val rows = AndroidEip712AuthorityPolicy.reviewRows(permit2).toMap()
      assertTrue(rows.containsKey("Permission 1 token")); assertTrue(rows.containsKey("Permission 1 amount (base units)"))
      if (witness) {
        assertEquals("present (content hidden)", rows.getValue("Witness"))
        assertTrue(rows.containsKey("Witness hash (only; witness content is hidden)"))
      }
    }
    assertNull(AndroidEip712ReviewSchema.parse(permit2Review("PermitSingle", recognized = false), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(permit2Review("PermitSingle").replaceFirst("\"amount\":\"42\"", "\"amount\":\"43\""), OWNER))
  }

  @Test fun `Permit2 deadlines and every allowance expiration are native clock gates`() {
    val permit2 = requireNotNull(AndroidEip712ReviewSchema.parse(permit2Review("PermitBatch"), OWNER)?.permit) as AndroidPermit2Authority
    assertFalse(AndroidEip712AuthorityPolicy.evaluate(permit2, BigInteger(DEADLINE)).expired)
    assertTrue(AndroidEip712AuthorityPolicy.evaluate(permit2, BigInteger(DEADLINE).add(BigInteger.ONE)).expired)
    assertEquals(BigInteger(DEADLINE).add(BigInteger.ONE), AndroidEip712AuthorityPolicy.expiryBoundary(permit2))
  }

  @Test fun `ERC3009 transfer receive and cancel bind selected signer and windows`() {
    for (primary in listOf("TransferWithAuthorization", "ReceiveWithAuthorization")) {
      val authority = requireNotNull(AndroidEip712ReviewSchema.parse(erc3009Review(primary), OWNER)?.permit) as AndroidErc3009TransferAuthority
      assertEquals(OWNER, authority.from); assertEquals(OTHER_OWNER, authority.to)
      assertEquals(NONCE32, authority.nonce)
      assertTrue(authority.admitsSigner(OWNER)); assertFalse(authority.admitsSigner(OTHER_OWNER))
      val notYet = AndroidEip712AuthorityPolicy.evaluate(authority, BigInteger(DEADLINE))
      assertFalse(notYet.expired); assertTrue(notYet.risks.contains(AndroidEip712AuthorityRisk.NOT_YET_VALID))
      val active = AndroidEip712AuthorityPolicy.evaluate(authority, BigInteger(DEADLINE).add(BigInteger.ONE))
      assertFalse(active.expired); assertFalse(active.risks.contains(AndroidEip712AuthorityRisk.NOT_YET_VALID))
      assertTrue(AndroidEip712AuthorityPolicy.evaluate(authority, BigInteger(DEADLINE).add(BigInteger.TEN)).expired)
    }
    val cancel = requireNotNull(AndroidEip712ReviewSchema.parse(erc3009Review("CancelAuthorization"), OWNER)?.permit) as AndroidErc3009CancelAuthority
    assertEquals(OWNER, cancel.authorizer); assertEquals(NONCE32, cancel.nonce)
    assertNull(AndroidEip712ReviewSchema.parse(erc3009Review("CancelAuthorization", signer = OTHER_OWNER), OWNER))
    assertNull(AndroidEip712ReviewSchema.parse(erc3009Review("TransferWithAuthorization", signer = OTHER_OWNER), OWNER))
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

  private fun daiReview(holder: String = OWNER, recognized: Boolean = true): String {
    val projection = if (!recognized) "{\"recognized\":false}" else """{"authority":{"allowed":true,"domainChainId":"1","expiry":"$DEADLINE","grantsAuthority":true,"holder":"$holder","kind":"dai-permit","nonce":"7","spender":"$SPENDER","structuralRisks":["token-spend-authority","unlimited-allowance"],"unboundedExpiry":false,"unlimitedAllowance":true,"verifyingContract":"$CONTRACT","version":1},"recognized":true}"""
    return """{"domain":{"chainId":"1","name":"Dai Stablecoin","verifyingContract":"$CONTRACT","version":"1"},"message":{"allowed":true,"expiry":"$DEADLINE","holder":"$holder","nonce":"7","spender":"$SPENDER"},"permit":$projection,"primaryType":"Permit","types":{"EIP712Domain":$DOMAIN_FIELDS,"Permit":[{"name":"holder","type":"address"},{"name":"spender","type":"address"},{"name":"nonce","type":"uint256"},{"name":"expiry","type":"uint256"},{"name":"allowed","type":"bool"}]},"version":2}"""
  }

  private fun permit2Review(primary: String, recognized: Boolean = true): String {
    val allowance = primary == "PermitSingle" || primary == "PermitBatch"
    val batch = primary.contains("Batch")
    val witness = primary.contains("Witness")
    val permissionType = if (allowance) "PermitDetails" else "TokenPermissions"
    val permissionFields = if (allowance) """[{"name":"token","type":"address"},{"name":"amount","type":"uint160"},{"name":"expiration","type":"uint48"},{"name":"nonce","type":"uint48"}]""" else """[{"name":"token","type":"address"},{"name":"amount","type":"uint256"}]"""
    val sourcePermission = if (allowance) """{"amount":"42","expiration":"$DEADLINE","nonce":"7","token":"$TOKEN"}""" else """{"amount":"42","token":"$TOKEN"}"""
    val sourcePermissions = if (batch) "[$sourcePermission,$sourcePermission]" else sourcePermission
    val projected = if (batch) "[$sourcePermission,$sourcePermission]" else "[$sourcePermission]"
    val primaryFields = buildList {
      add("""{"name":"${if (allowance) "details" else "permitted"}","type":"$permissionType${if (batch) "[]" else ""}"}""")
      add("""{"name":"spender","type":"address"}""")
      if (!allowance) add("""{"name":"nonce","type":"uint256"}""")
      add("""{"name":"${if (allowance) "sigDeadline" else "deadline"}","type":"uint256"}""")
      if (witness) add("""{"name":"witness","type":"ExampleWitness"}""")
    }.joinToString(prefix = "[", postfix = "]")
    val message = buildList {
      add("\"${if (allowance) "details" else "permitted"}\":$sourcePermissions")
      add("\"spender\":\"$SPENDER\"")
      if (!allowance) add("\"nonce\":\"9\"")
      add("\"${if (allowance) "sigDeadline" else "deadline"}\":\"$DEADLINE\"")
      if (witness) add("\"witness\":{\"salt\":\"$NONCE32\"}")
    }.joinToString(prefix = "{", postfix = "}")
    val kind = if (allowance) "permit2-allowance" else "permit2-transfer"
    val risks = if (allowance) "[\"token-spend-authority\"]" else "[\"token-transfer-authority\"]"
    val authority = buildList {
      add("\"batch\":$batch"); add("\"canonicalContract\":true"); add("\"deadline\":\"$DEADLINE\"")
      add("\"domainChainId\":\"1\""); add("\"grantsAuthority\":true"); add("\"kind\":\"$kind\"")
      add("\"maximumAmount\":false"); if (!allowance) add("\"nonce\":\"9\"")
      add("\"permissions\":$projected"); add("\"primaryType\":\"$primary\""); add("\"spender\":\"$SPENDER\"")
      add("\"structuralRisks\":$risks"); add("\"verifyingContract\":\"$PERMIT2\""); add("\"version\":1")
      add("\"witness\":$witness"); if (witness) add("\"witnessHash\":\"$WITNESS_HASH\"")
    }.joinToString(prefix = "{", postfix = "}")
    val projection = if (recognized) "{\"authority\":$authority,\"recognized\":true}" else "{\"recognized\":false}"
    val witnessType = if (witness) ",\"ExampleWitness\":[{\"name\":\"salt\",\"type\":\"bytes32\"}]" else ""
    return """{"domain":{"chainId":"1","name":"Permit2","verifyingContract":"$PERMIT2"},"message":$message,"permit":$projection,"primaryType":"$primary","types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],"$permissionType":$permissionFields,"$primary":$primaryFields$witnessType},"version":2}"""
  }

  private fun erc3009Review(primary: String, signer: String = OWNER): String {
    val cancel = primary == "CancelAuthorization"
    val message = if (cancel) """{"authorizer":"$signer","nonce":"$NONCE32"}""" else """{"from":"$signer","nonce":"$NONCE32","to":"$OTHER_OWNER","validAfter":"$DEADLINE","validBefore":"${BigInteger(DEADLINE).add(BigInteger.TEN)}","value":"42"}"""
    val fields = if (cancel) """[{"name":"authorizer","type":"address"},{"name":"nonce","type":"bytes32"}]""" else """[{"name":"from","type":"address"},{"name":"to","type":"address"},{"name":"value","type":"uint256"},{"name":"validAfter","type":"uint256"},{"name":"validBefore","type":"uint256"},{"name":"nonce","type":"bytes32"}]"""
    val kind = when (primary) { "TransferWithAuthorization" -> "erc3009-transfer"; "ReceiveWithAuthorization" -> "erc3009-receive"; else -> "erc3009-cancel" }
    val authority = if (cancel) """{"authorizer":"$signer","domainChainId":"1","grantsAuthority":false,"kind":"$kind","maximumAmount":false,"nonce":"$NONCE32","primaryType":"$primary","structuralRisks":[],"verifyingContract":"$CONTRACT","version":1}""" else """{"domainChainId":"1","from":"$signer","grantsAuthority":true,"kind":"$kind","maximumAmount":false,"nonce":"$NONCE32","primaryType":"$primary","structuralRisks":["token-transfer-authority"],"to":"$OTHER_OWNER","validAfter":"$DEADLINE","validBefore":"${BigInteger(DEADLINE).add(BigInteger.TEN)}","value":"42","verifyingContract":"$CONTRACT","version":1}"""
    return """{"domain":{"chainId":"1","name":"Token","verifyingContract":"$CONTRACT","version":"1"},"message":$message,"permit":{"authority":$authority,"recognized":true},"primaryType":"$primary","types":{"EIP712Domain":$DOMAIN_FIELDS,"$primary":$fields},"version":2}"""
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
    const val TOKEN = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const val PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3"
    const val NONCE32 = "0x1111111111111111111111111111111111111111111111111111111111111111"
    const val WITNESS_HASH = "0x2222222222222222222222222222222222222222222222222222222222222222"
    const val ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
    const val DEADLINE = "1800000060"
    const val MAX_UINT256 = "115792089237316195423570985008687907853269984665640564039457584007913129639935"
    const val UINT256_OVERFLOW = "115792089237316195423570985008687907853269984665640564039457584007913129639936"
    const val DOMAIN_FIELDS = """[{"name":"name","type":"string"},{"name":"version","type":"string"},{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}]"""
    const val PERMIT_FIELDS = """[{"name":"owner","type":"address"},{"name":"spender","type":"address"},{"name":"value","type":"uint256"},{"name":"nonce","type":"uint256"},{"name":"deadline","type":"uint256"}]"""
    const val TYPED_DATA = """{"types":{"EIP712Domain":[],"Mail":[{"name":"contents","type":"string"}]},"primaryType":"Mail","domain":{},"message":{"contents":"hello"}}"""
  }
}
