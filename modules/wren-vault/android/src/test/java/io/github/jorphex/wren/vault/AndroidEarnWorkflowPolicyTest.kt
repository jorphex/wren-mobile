package io.github.jorphex.wren.vault

import java.math.BigInteger
import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidEarnWorkflowPolicyTest {
  @Test fun `Earn distribution capability is a separate literal false gate`() {
    assertTrue(AndroidEarnWorkflowLaunchGate.rejectsBeforeParse())
    assertFalse(AndroidEarnWorkflowLaunchGate.DISTRIBUTION_EARN_WORKFLOW_ENABLED)
    val bridge = source("WrenVaultModule.kt").substringAfter("AsyncFunction(\"earnWorkflow\")")
    assertOrdered(bridge, "AndroidEarnWorkflowLaunchGate.rejectsBeforeParse()", "AndroidEarnWorkflowRequestParser.parse", "AndroidContractCallAnalyzer.analyze")
    assertTrue(bridge.contains("walletCallReview != null"))
    assertOrdered(bridge, "AndroidEarnWorkflowRequestParser.parse", "evidenceExpiresAtMs <= nowMs", "AndroidContractCallAnalyzer.analyze")
    assertTrue(bridge.contains("\"contractCall\" to mapOf(\"outcome\" to \"expired\""))
    assertTrue(source("AndroidEarnWorkflow.kt").contains("contract.signer.id == accountId"))
  }

  @Test fun `static catalog admits an exact approval and rejects any target or amount mutation`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.valueOf(42)
    val policy = AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "unlocked", "deposit", "single", amount)
    val request = call(owner, "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", approval("0x696d02Db93291651ED510704c9b286841d506987", amount))
    val review = AndroidEarnWorkflowReviewPolicy.derive(policy, AndroidEarnWorkflowStepProfile.APPROVAL_EXACT, owner, request)
    assertNotNull(review)
    assertEquals("USDC", review?.symbol)
    assertEquals("0.000042 USDC · 42 raw base units", review?.amount)
    assertNull(AndroidEarnWorkflowReviewPolicy.derive(policy, AndroidEarnWorkflowStepProfile.APPROVAL_EXACT, owner, request.copy(calldataHex = approval("0x696d02Db93291651ED510704c9b286841d506987", BigInteger.valueOf(43)))))
    assertNull(AndroidEarnWorkflowReviewPolicy.derive(policy, AndroidEarnWorkflowStepProfile.APPROVAL_EXACT, owner, request.copy(destinationAddress = "0x696d02Db93291651ED510704c9b286841d506987")))
  }

  @Test fun `yBOLD withdrawal pins max loss to zero and reset says no token amount moves`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.valueOf(7)
    val withdrawal = AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "staked", "withdraw", "single", amount)
    val call = call(owner, "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58", "0x77960e39${word(amount)}${addressWord(owner)}${word(BigInteger.ZERO)}")
    assertNotNull(AndroidEarnWorkflowReviewPolicy.derive(withdrawal, AndroidEarnWorkflowStepProfile.ACTION, owner, call))
    assertNull(AndroidEarnWorkflowReviewPolicy.derive(withdrawal, AndroidEarnWorkflowStepProfile.ACTION, owner, call.copy(calldataHex = "0x77960e39${word(amount)}${addressWord(owner)}${word(BigInteger.ONE)}")))
    val reset = AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "staked", "withdraw", "single", amount)
    val resetCall = call(owner, "0x23346B04a7f55b8760E5860AA5A77383D63491cD", approval("0xE7099092533A3FB693Bb123cD96B8e53b4d83C58", BigInteger.ZERO))
    assertTrue(requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(reset, AndroidEarnWorkflowStepProfile.APPROVAL_RESET, owner, resetCall)).amount.contains("No token amount moves"))
  }

  @Test fun `direct yBOLD stake approval is labeled as the fixed vault target`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"; val amount = BigInteger.ONE
    val policy = AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "direct", "stake", "single", amount)
    val review = requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(
      policy, AndroidEarnWorkflowStepProfile.APPROVAL_EXACT, owner,
      call(owner, "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8", approval("0x23346B04a7f55b8760E5860AA5A77383D63491cD", amount)),
    ))
    assertEquals("vault", review.targetRole)
  }

  @Test fun `ERC4626 deposit uses its exact selector receiver and underlying unit`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.TEN.pow(18)
    val policy = AndroidEarnWorkflowPolicyRequest("ethereum-yvweth-1", "direct", "deposit", "single", amount)
    val call = call(owner, "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0", "0x6e553f65${word(amount)}${addressWord(owner)}")
    val review = requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(policy, AndroidEarnWorkflowStepProfile.ACTION, owner, call))
    assertEquals("1 WETH · 1000000000000000000 raw base units", review.amount)
    assertNull(AndroidEarnWorkflowReviewPolicy.derive(policy, AndroidEarnWorkflowStepProfile.ACTION, owner, call.copy(calldataHex = "0xb6b55f25${word(amount)}${addressWord(owner)}")))
  }

  @Test fun `every admitted action profile has one exact static ABI vector`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"; val amount = BigInteger.valueOf(9)
    val vectors = listOf(
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "unlocked", "withdraw", "single", amount), "0x696d02Db93291651ED510704c9b286841d506987", "0xb460af94${word(amount)}${addressWord(owner)}${addressWord(owner)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "locked", "deposit", "single", amount), "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA", "0xdabeaecf${word(amount)}${addressWord(owner)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "locked", "start-cooldown", "single", amount), "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", "0x672e1fd8${word(amount)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "locked", "cancel-cooldown", "single", BigInteger.ZERO), "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", "0x7674e44e"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "locked", "withdraw", "locked-unlock", amount), "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", "0xb460af94${word(amount)}${addressWord(owner)}${addressWord(owner)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusds-1", "direct", "deposit", "single", amount), "0x182863131F9a4630fF9E27830d945B1413e347E8", "0x6e553f65${word(amount)}${addressWord(owner)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-yvusds-1", "direct", "withdraw", "single", amount), "0x182863131F9a4630fF9E27830d945B1413e347E8", "0xb460af94${word(amount)}${addressWord(owner)}${addressWord(owner)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "direct", "stake", "single", amount), "0x23346B04a7f55b8760E5860AA5A77383D63491cD", "0x6e553f65${word(amount)}${addressWord(owner)}"),
      Triple(AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "staked", "deposit", "single", amount), "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58", "0xdabeaecf${word(amount)}${addressWord(owner)}"),
    )
    vectors.forEach { (policy, target, data) -> assertNotNull("${policy.vaultId}:${policy.action}", AndroidEarnWorkflowReviewPolicy.derive(policy, AndroidEarnWorkflowStepProfile.ACTION, owner, call(owner, target, data))) }
  }

  private fun call(owner: String, target: String, data: String): AndroidContractCallRequest {
    val signer = AndroidNativeTransferSigner("local:${"1".repeat(32)}:${owner.lowercase()}", "1".repeat(32), "seed", owner, ByteArray(20) { 1 }, "m/44'/60'/0'/0/0")
    return AndroidContractCallRequest("txop:${"a".repeat(32)}", "earn", "0x${"1".repeat(64)}", 2_000, signer, AndroidNativeTransferChain("eip155:1", "Mainnet", false, "ETH", 18), BigInteger.ONE, BigInteger.ZERO, target, ByteArray(20) { 2 }, BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO, data, ByteArray(0), ByteArray(1), BigInteger.ONE, "0x${"2".repeat(64)}", BigInteger.ONE, BigInteger.TEN, BigInteger.TEN, BigInteger.ONE, BigInteger.ZERO, ByteArray(0), "0x01", byteArrayOf(1), BigInteger.TWO, "0x${"3".repeat(64)}", "0x${"2".repeat(64)}", BigInteger.ONE, "0x${"4".repeat(64)}", "0x${"5".repeat(64)}", 1, 1, 2_000, 1_000)
  }
  private fun approval(spender: String, amount: BigInteger) = "0x095ea7b3${addressWord(spender)}${word(amount)}"
  private fun addressWord(value: String) = value.substring(2).lowercase().padStart(64, '0')
  private fun word(value: BigInteger) = value.toString(16).padStart(64, '0')
  private fun assertOrdered(value: String, vararg items: String) { var before = -1; items.forEach { item -> val index = value.indexOf(item); assertTrue("missing or unordered $item", index > before); before = index } }
  private fun source(name: String): String { var current: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath(); while (current != null) { val file = current.resolve("modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/$name"); if (Files.isRegularFile(file)) return String(Files.readAllBytes(file), Charsets.UTF_8); current = current.parent }; error("source not found") }
}
