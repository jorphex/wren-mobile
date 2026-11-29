package io.github.jorphex.wren.vault

import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertEquals
import org.junit.Test
import java.math.BigInteger

class AndroidErc20TransferGateTest {
  @Test fun capturedAuthoritySurvivesTerminalRequestWipe() {
    val request = request()
    val authority = request.captureAuthority()
    val selectedSigner = request.admittedSigner()
    val selectedChain = request.selectedChainAuthority()

    request.clear()

    assertTrue(authority.matches(selectedSigner, selectedChain))
    assertFalse(authority.matches(selectedSigner, request.selectedChainAuthority()))
  }

  @Test fun `erc20 capability rejects before any parsing boundary`() {
    assertEquals(!AndroidBuildCapabilities.qualificationBuild, AndroidErc20TransferLaunchGate.rejectsBeforeParse())
    assertEquals(false, AndroidBuildCapabilities.DISTRIBUTION_ERC20_TRANSFER_SIGNING_ENABLED)
  }

  @Test fun `fixed analysis exposes token facts and rejects mutation`() {
    val signer = ByteArray(20) { 1 }; val token = ByteArray(20) { 2 }; val recipient = ByteArray(20) { 3 }
    val request = request(
      unsigned = ByteArray(1), signerBytes = signer, token = token, recipient = recipient,
    )
    val controller = AndroidErc20TransferReviewController(request) { true }
    val analysis = ByteArray(344); putWord(analysis, 0, BigInteger.ONE); putWord(analysis, 64, BigInteger.ONE)
    putWord(analysis, 96, BigInteger.valueOf(2)); putWord(analysis, 128, BigInteger.valueOf(6)); token.copyInto(analysis, 160)
    recipient.copyInto(analysis, 180); putWord(analysis, 200, BigInteger.valueOf(7)); analysis[264] = 1; analysis[296] = 1
    assertNotNull(controller.decodeAnalysisForTest(analysis)); analysis[180] = 9
    assertNull(controller.decodeAnalysisForTest(analysis))
  }

  @Test fun `bridge parser admits only exact review fields and ordered warnings`() {
    val now = 1_700_000_000_000L
    val request = bridgeRequest(now)
    val parsed = AndroidErc20TransferRequestParser.parse(request, now)
    assertNotNull(parsed)
    assertEquals(BigInteger.valueOf(42), parsed!!.amount)
    assertEquals(
      listOf(AndroidErc20TransferWarning.UNVERIFIED_RECIPIENT, AndroidErc20TransferWarning.CUSTOM_TOKEN),
      parsed.warnings.toList(),
    )
    assertNull(AndroidErc20TransferRequestParser.parse(request + ("extra" to true), now))
    assertNull(AndroidErc20TransferRequestParser.parse(request + ("reviewEvidence" to ((request["reviewEvidence"] as Map<*, *>) + ("warnings" to listOf("custom-token", "unverified-recipient")))), now))
    val transfer = request["transfer"] as Map<*, *>
    assertNull(AndroidErc20TransferRequestParser.parse(request + ("transfer" to (transfer + ("amount" to "43"))), now))
    val recipient = transfer["recipient"] as String
    val zeroCalldata = "0xa9059cbb${"0".repeat(24)}${recipient.substring(2).lowercase()}${"0".repeat(64)}"
    val transaction = request["transaction"] as Map<*, *>
    val zero = request + mapOf(
      "transfer" to (transfer + ("amount" to "0")),
      "transaction" to (transaction + ("data" to zeroCalldata)),
    )
    assertEquals(BigInteger.ZERO, requireNotNull(AndroidErc20TransferRequestParser.parse(zero, now)).amount)
  }

  @Test fun `Base bridge request requires exact L1 data fee evidence`() {
    val now = 1_700_000_000_000L
    val mainnet = bridgeRequest(now)
    val transaction = (mainnet["transaction"] as Map<*, *>) + ("chainId" to "8453")
    val baseChain = mapOf(
      "id" to "eip155:8453", "name" to "Base", "testnet" to false,
      "currency" to mapOf("symbol" to "ETH", "decimals" to 18),
    )
    val additional = mapOf(
      "kind" to "op-stack-l1-fee", "l1Fee" to "123",
      "oracle" to "0x420000000000000000000000000000000000000F",
      "unsignedTransaction" to transaction["unsignedSerialized"],
    )
    val evidence = (mainnet["reviewEvidence"] as Map<*, *>) +
      mapOf("maximumNativeFee" to "135", "additionalFee" to additional)
    val base = mainnet + mapOf(
      "chain" to baseChain,
      "transaction" to transaction,
      "reviewEvidence" to evidence,
    )
    val parsed = requireNotNull(AndroidErc20TransferRequestParser.parse(base, now))
    assertEquals(BigInteger.valueOf(123), parsed.additionalFee?.l1Fee)
    assertEquals(BigInteger.valueOf(135), parsed.maximumNativeFee)

    assertNull(AndroidErc20TransferRequestParser.parse(base - "reviewEvidence" + ("reviewEvidence" to (evidence - "additionalFee")), now))
    assertNull(AndroidErc20TransferRequestParser.parse(mainnet + ("reviewEvidence" to evidence), now))
  }

  @Test fun `review extracts a recipient from exact transfer calldata`() {
    val recipient = "1234567890abcdef1234567890abcdef12345678"
    val call = "0xa9059cbb${"0".repeat(24)}$recipient${"0".repeat(63)}1"
    assertEquals("0x$recipient", AndroidErc20TransferRequestParser.transferRecipient(call))
    val zero = "0".repeat(40)
    assertEquals("0x$zero", AndroidErc20TransferRequestParser.transferRecipient(call.replace(recipient, zero)))
    for (invalid in listOf(
      call + "00",
      call.replace("a9059cbb", "095ea7b3"),
      call.replaceRange(10, 11, "1"),
      call.replaceRange(137, 138, "g"),
    )) assertNull(AndroidErc20TransferRequestParser.transferRecipient(invalid))

    val now = 1_700_000_000_000L
    val request = bridgeRequest(now)
    val transaction = request["transaction"] as Map<*, *>
    val zeroCall = "0xa9059cbb${"0".repeat(64)}${"2a".padStart(64, '0')}"
    assertNull(AndroidErc20TransferRequestParser.parse(request + mapOf(
      "transaction" to (transaction + ("data" to zeroCall)),
      "transfer" to mapOf("recipient" to "0x$zero", "amount" to "42"),
    ), now))
  }

  @Test fun `review only estimates a self transfer balance for a catalog token`() {
    val now = 1_700_000_000_000L
    val parsed = requireNotNull(AndroidErc20TransferRequestParser.parse(bridgeRequest(now), now))
    val custom = facts(parsed)
    assertEquals(custom.tokenBalanceAfter, custom.estimatedTokenBalanceAfter(parsed.signer.addressBytes))
    assertNull(custom.estimatedTokenBalanceAfter(custom.recipient))
    val reviewed = custom.copy(provenance = AndroidErc20TokenProvenance.REVIEWED_CATALOG)
    assertEquals(reviewed.tokenBalanceAfter.add(reviewed.amount), reviewed.estimatedTokenBalanceAfter(reviewed.recipient))
  }

  @Test fun `production shaped Base USDC private key request reaches native review`() {
    val now = 1_700_000_000_000L
    val signer = "0x28C6c06298d514Db089934071355E5743bf21d60"
    val vault = "2".repeat(32)
    val token = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
    val data = "0xa9059cbb${"0".repeat(24)}${signer.substring(2).lowercase()}${"1".padStart(64, '0')}"
    val unsigned = "0x02f869822105193283608f6f82ee6194833589fcd6edb6e08f4c7c32d4f71b54bda0291380b844" +
      data.substring(2) + "c0"
    val request = mapOf<String, Any?>(
      "kind" to "erc20Transfer", "phase" to "erc20-transfer-signing-request",
      "profile" to "erc20-transfer-type2-v1", "confirmable" to false,
      "operationId" to "txop:${"ab".repeat(16)}",
      "signer" to mapOf(
        "id" to "local:$vault:${signer.lowercase()}", "type" to "private-key",
        "address" to signer, "vaultId" to vault,
      ),
      "chain" to mapOf(
        "id" to "eip155:8453", "name" to "Base", "testnet" to false,
        "currency" to mapOf("symbol" to "ETH", "decimals" to 18),
      ),
      "token" to mapOf(
        "contractAddress" to token, "decimals" to 6,
        "provenanceFingerprint" to "0x93e1a4c7197a011380426cc133f896902578bfd893ff74a11b87466ad1fdbb95",
      ),
      "transfer" to mapOf("recipient" to signer, "amount" to "1"),
      "transaction" to mapOf(
        "chainId" to "8453", "nonce" to "25", "to" to token, "value" to "0",
        "data" to data, "gasLimit" to "61025", "maxFeePerGas" to "6328175",
        "maxPriorityFeePerGas" to "50", "unsignedSerialized" to unsigned,
      ),
      "reviewEvidence" to mapOf(
        "maximumNativeFee" to "386710172559", "tokenBalanceAfter" to "104382273",
        "nativeBalanceAfter" to "9976264057309038", "provenance" to "reviewed-catalog",
        "warnings" to listOf("unverified-recipient"),
        "additionalFee" to mapOf(
          "kind" to "op-stack-l1-fee", "l1Fee" to "533293184",
          "oracle" to "0x420000000000000000000000000000000000000F",
          "unsignedTransaction" to unsigned,
        ),
      ),
      "configFingerprint" to "0xf051faa4226d76bbdd46d504712aed02d2a5b9516f1b8e3fa96a314a5ad2ac32",
      "preflightReviewFingerprint" to "0xa81a349c17a9ad11d969c1d9fab95bbad6cd9ad3441b26ca73aeb0bd3ce9f598",
      "evidenceExpiresAtMs" to now + 60_000,
      "createdAtMs" to now,
    )

    val parsed = requireNotNull(AndroidErc20TransferRequestParser.parse(request, now))
    assertEquals("private-key", parsed.signer.accountType)
    assertNull(parsed.signer.derivationPath)
    assertEquals(BigInteger.ONE, parsed.amount)
    assertEquals(BigInteger.valueOf(533_293_184), parsed.additionalFee?.l1Fee)
    assertEquals(BigInteger.valueOf(386_710_172_559), parsed.maximumNativeFee)
  }

  private fun putWord(out: ByteArray, offset: Int, value: BigInteger) {
    val raw = value.toByteArray(); raw.copyInto(out, offset + 32 - raw.size)
  }

  private fun bridgeRequest(now: Long): Map<String, Any?> {
    val vault = "1".repeat(32)
    val signer = "0x000000000000000000000000000000000000dEaD"
    val token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
    val recipient = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val calldata = "0xa9059cbb${"0".repeat(24)}${recipient.substring(2).lowercase()}${BigInteger.valueOf(42).toString(16).padStart(64, '0')}"
    return mapOf(
      "kind" to "erc20Transfer", "phase" to "erc20-transfer-signing-request",
      "profile" to "erc20-transfer-type2-v1", "confirmable" to false,
      "operationId" to "txop:${"a".repeat(32)}",
      "signer" to mapOf("id" to "local:$vault:${signer.lowercase()}", "type" to "seed", "address" to signer, "vaultId" to vault, "derivationPath" to "m/44'/60'/0'/0/0"),
      "chain" to mapOf("id" to "eip155:1", "name" to "Mainnet", "testnet" to false, "currency" to mapOf("symbol" to "ETH", "decimals" to 18)),
      "token" to mapOf("contractAddress" to token, "decimals" to 6, "provenanceFingerprint" to "0x${"b".repeat(64)}"),
      "transfer" to mapOf("recipient" to recipient, "amount" to "42"),
      "transaction" to mapOf("chainId" to "1", "nonce" to "7", "to" to token, "value" to "0", "data" to calldata, "gasLimit" to "6", "maxFeePerGas" to "2", "maxPriorityFeePerGas" to "1", "unsignedSerialized" to "0x02aa"),
      "reviewEvidence" to mapOf("maximumNativeFee" to "12", "tokenBalanceAfter" to "100", "nativeBalanceAfter" to "200", "provenance" to "custom", "warnings" to listOf("unverified-recipient", "custom-token")),
      "configFingerprint" to "0x${"c".repeat(64)}", "preflightReviewFingerprint" to "0x${"d".repeat(64)}",
      "evidenceExpiresAtMs" to now + 60_000, "createdAtMs" to now,
    )
  }

  @Test fun `auth cancellation identity loss expiry and lifecycle interrupt cannot sign`() {
    var current = true; val request = request(); val controller = AndroidErc20TransferReviewController(request) { current }
    controller.injectReviewedFactsForTest(facts(request)); controller.acknowledge(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    assertNull(controller.beginAuthorization(1)); assertNull(controller.authenticationCancelled(1)); current = false
    assertEquals(AndroidErc20TransferTerminal.Interrupted, controller.afterAuthorization(1, true))
    val cancelled = AndroidErc20TransferReviewController(request()) { true }
    cancelled.injectReviewedFactsForTest(facts(request())); cancelled.acknowledge(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    assertEquals(AndroidErc20TransferTerminal.Rejected, cancelled.afterAuthorization(1, false))
    val expired = AndroidErc20TransferReviewController(request(expiresAtMs = 1)) { true }
    expired.injectReviewedFactsForTest(facts(request(expiresAtMs = 1))); expired.acknowledge(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    assertEquals(AndroidErc20TransferTerminal.Expired, expired.beginAuthorization(1))
    val interrupted = AndroidErc20TransferReviewController(request()) { true }
    assertEquals(AndroidErc20TransferTerminal.Interrupted, interrupted.interruptForLifecycle())
  }

  @Test fun `terminal finalization clears an unused signature buffer`() {
    val controller = AndroidErc20TransferReviewController(request(expiresAtMs = 1)) { true }
    val signature = ByteArray(65) { 9 }
    assertEquals(AndroidErc20TransferTerminal.Expired, controller.finalize(1, signature))
    assertTrue(signature.all { it == 0.toByte() })
  }

  private fun request(
    expiresAtMs: Long = 2_000,
    unsigned: ByteArray = ByteArray(1),
    signerBytes: ByteArray = ByteArray(20) { 1 },
    token: ByteArray = ByteArray(20) { 2 },
    recipient: ByteArray = ByteArray(20) { 3 },
  ): AndroidErc20TransferReviewRequest {
    val signer = AndroidNativeTransferSigner(
      "local:${"1".repeat(32)}:0x${"01".repeat(20)}",
      "1".repeat(32),
      "seed",
      "0x${"01".repeat(20)}",
      signerBytes,
      "m/44'/60'/0'/0/0",
    )
    return AndroidErc20TransferReviewRequest(
      operationId = "txop:${"a".repeat(32)}",
      signer = signer,
      chain = AndroidNativeTransferChain("eip155:1", "Mainnet", false, "ETH", 18),
      unsignedTransaction = unsigned,
      admission = AndroidErc20TransferAdmission(signerBytes.copyOf(), BigInteger.ONE, ByteArray(32) { 4 }, token, ByteArray(32) { 5 }, 6, ByteArray(32) { 6 }),
      recipient = recipient,
      amount = BigInteger.valueOf(7),
      transactionNonce = BigInteger.ZERO,
      transactionGasLimit = BigInteger.valueOf(6),
      transactionMaxFeePerGas = BigInteger.valueOf(2),
      transactionMaxPriorityFeePerGas = BigInteger.ONE,
      transactionData = "0xa9059cbb",
      preflightReviewFingerprint = ByteArray(32) { 6 },
      maximumNativeFee = BigInteger.valueOf(12),
      tokenBalanceAfter = BigInteger.ONE,
      nativeBalanceAfter = BigInteger.ONE,
      expiresAtMs = expiresAtMs,
      provenance = AndroidErc20TokenProvenance.CUSTOM,
      warnings = setOf(AndroidErc20TransferWarning.CUSTOM_TOKEN),
      feeEdit = null,
    )
  }
  private fun facts(request: AndroidErc20TransferReviewRequest) = AndroidErc20TransferReviewFacts(
    nonce = request.transactionNonce,
    gasLimit = request.transactionGasLimit,
    maxFeePerGas = request.transactionMaxFeePerGas,
    maxPriorityFeePerGas = request.transactionMaxPriorityFeePerGas,
    tokenContract = request.admission.tokenContract,
    recipient = request.recipient,
    amount = request.amount,
    tokenDecimals = request.admission.tokenDecimals,
    maximumNativeFee = request.maximumNativeFee,
    tokenBalanceAfter = request.tokenBalanceAfter,
    nativeBalanceAfter = request.nativeBalanceAfter,
    expiresAtMs = request.expiresAtMs,
    provenance = request.provenance,
    warnings = request.warnings,
    digest = ByteArray(32) { 2 },
    reviewCommitment = ByteArray(32) { 1 },
  )
}
