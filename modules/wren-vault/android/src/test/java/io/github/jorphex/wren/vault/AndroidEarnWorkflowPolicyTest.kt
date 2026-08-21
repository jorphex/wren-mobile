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
    assertFalse(AndroidEarnWorkflowLaunchGate.DISTRIBUTION_EARN_WORKFLOW_ENABLED)
    assertEquals(
      !AndroidBuildCapabilities.qualificationBuild,
      AndroidEarnWorkflowLaunchGate.rejectsBeforeParse(),
    )
    assertEquals(
      AndroidBuildCapabilities.earnWorkflowEnabled,
      AndroidEarnWorkflowLaunchGate.enabled,
    )
    val bridge = source("WrenVaultModule.kt").substringAfter("AsyncFunction(\"earnWorkflow\")")
    assertOrdered(bridge, "AndroidEarnWorkflowLaunchGate.rejectsBeforeParse()", "AndroidEarnWorkflowRequestParser.parse", "AndroidContractCallAnalyzer.analyze")
    assertTrue(bridge.contains("secureOperationBusy()"))
    assertOrdered(bridge, "AndroidEarnWorkflowRequestParser.parse", "evidenceExpiresAtMs <= nowMs", "AndroidContractCallAnalyzer.analyze")
    assertTrue(bridge.contains("\"contractCall\" to mapOf(\"outcome\" to \"expired\""))
    assertTrue(source("AndroidEarnWorkflow.kt").contains("contract.signer.id == accountId"))
  }

  @Test fun `Earn exact cancellation is operation scoped and never locks the vault`() {
    val module = source("WrenVaultModule.kt")
    val flow = source("AndroidEarnWorkflowSigningFlow.kt")
    val cancellation = flow.substringAfter("fun cancelForApplication(operationId: String)")
      .substringBefore("private fun approve()")
    assertTrue(module.contains("AsyncFunction(\"cancelEarnWorkflowSigningFlowAsync\")"))
    assertTrue(cancellation.contains("operationId != request.contractCall.operationId"))
    assertTrue(cancellation.contains("settle(\"interrupted\", lockVaultOnInterrupt = false)"))
    assertFalse(cancellation.contains("coordinator::lock"))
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

  @Test fun `every approval review keeps allowance consequences and contract outcome disclaimer`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.valueOf(42)
    val policy = AndroidEarnWorkflowPolicyRequest(
      "ethereum-yvusds-1", "direct", "deposit", "single", amount,
    )
    listOf(
      AndroidEarnWorkflowStepProfile.APPROVAL_RESET to BigInteger.ZERO,
      AndroidEarnWorkflowStepProfile.APPROVAL_EXACT to amount,
    ).forEach { (profile, approvalAmount) ->
      val call = call(
        owner,
        "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
        approval("0x182863131F9a4630fF9E27830d945B1413e347E8", approvalAmount),
      )
      val request = AndroidEarnWorkflowRequest(
        "earnwf:${"a".repeat(32)}", 0, profile, policy,
        AndroidEarnWorkflowAuthority(call.signer.id, owner, "eip155:1", call.configFingerprint),
        call.anchorNumber, call.anchorHash, call,
      )
      val warnings = requireNotNull(AndroidEarnWorkflowReviewPolicy.review(request, false)).warnings
      assertTrue(warnings.any { it.contains("smart-contract interaction") })
      assertTrue(warnings.any {
        if (profile == AndroidEarnWorkflowStepProfile.APPROVAL_RESET) it.contains("allowance to zero")
        else it.contains("exact amount shown")
      })
    }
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

  @Test fun `all eight vaults and share redeem stages have exact action vectors`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.valueOf(11)
    data class Vector(val policy: AndroidEarnWorkflowPolicyRequest, val chain: String, val target: String, val data: String, val symbol: String)
    val vectors = listOf(
      Vector(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "unlocked", "withdraw", "redeem", amount), "eip155:1", "0x696d02Db93291651ED510704c9b286841d506987", "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", "yvUSD"),
      Vector(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "locked", "withdraw", "locked-unlock-redeem", amount), "eip155:1", "0xAaaFEa48472f77563961Cdb53291DEDfB46F9040", "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", "Locked yvUSD"),
      Vector(AndroidEarnWorkflowPolicyRequest("ethereum-yvusds-1", "direct", "withdraw", "redeem", amount), "eip155:1", "0x182863131F9a4630fF9E27830d945B1413e347E8", "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", "yvUSDS-1"),
      Vector(AndroidEarnWorkflowPolicyRequest("ethereum-yvweth-1", "direct", "withdraw", "redeem", amount), "eip155:1", "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0", "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", "yvWETH-1"),
      Vector(AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "staked", "withdraw", "single", amount), "eip155:1", "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58", "0x77960e39${word(amount)}${addressWord(owner)}${word(BigInteger.ZERO)}", "ysyBOLD"),
      Vector(AndroidEarnWorkflowPolicyRequest("base-yvusdc-h", "direct", "withdraw", "redeem", amount), "eip155:8453", "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9", "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", "yvUSDC-H"),
      Vector(AndroidEarnWorkflowPolicyRequest("katana-yvvbusdc", "direct", "deposit", "single", amount), "eip155:747474", "0x80c34BD3A3569E126e7055831036aa7b212cB159", "0x6e553f65${word(amount)}${addressWord(owner)}", "vbUSDC"),
      Vector(AndroidEarnWorkflowPolicyRequest("katana-yvvbeth", "direct", "withdraw", "redeem", amount), "eip155:747474", "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37", "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", "yvvbETH"),
      Vector(AndroidEarnWorkflowPolicyRequest("katana-yvvbusdt", "direct", "withdraw", "single", amount), "eip155:747474", "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B", "0xb460af94${word(amount)}${addressWord(owner)}${addressWord(owner)}", "vbUSDT"),
    )
    vectors.forEach { vector ->
      val review = requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(
        vector.policy,
        AndroidEarnWorkflowStepProfile.ACTION,
        owner,
        call(owner, vector.target, vector.data, vector.chain),
      ))
      assertEquals(vector.symbol, review.symbol)
      assertNull(AndroidEarnWorkflowReviewPolicy.derive(
        vector.policy,
        AndroidEarnWorkflowStepProfile.ACTION,
        owner,
        call(owner, vector.target, vector.data, if (vector.chain == "eip155:1") "eip155:8453" else "eip155:1"),
      ))
    }
  }

  @Test fun `every direct vault pins reset exact approval withdraw and redeem profiles`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.valueOf(13)
    data class Vault(
      val id: String,
      val chain: String,
      val target: String,
      val asset: String,
      val assetSymbol: String,
      val shareSymbol: String,
    )
    val vaults = listOf(
      Vault("ethereum-yvusds-1", "eip155:1", "0x182863131F9a4630fF9E27830d945B1413e347E8", "0xdC035D45d973E3EC169d2276DDab16f1e407384F", "USDS", "yvUSDS-1"),
      Vault("ethereum-yvweth-1", "eip155:1", "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0", "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "WETH", "yvWETH-1"),
      Vault("base-yvusdc-h", "eip155:8453", "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "USDC", "yvUSDC-H"),
      Vault("katana-yvvbusdc", "eip155:747474", "0x80c34BD3A3569E126e7055831036aa7b212cB159", "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36", "vbUSDC", "yvvbUSDC"),
      Vault("katana-yvvbeth", "eip155:747474", "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37", "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62", "vbETH", "yvvbETH"),
      Vault("katana-yvvbusdt", "eip155:747474", "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B", "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2", "vbUSDT", "yvvbUSDT"),
    )
    vaults.forEach { vault ->
      val deposit = AndroidEarnWorkflowPolicyRequest(vault.id, "direct", "deposit", "single", amount)
      listOf(
        AndroidEarnWorkflowStepProfile.APPROVAL_RESET to BigInteger.ZERO,
        AndroidEarnWorkflowStepProfile.APPROVAL_EXACT to amount,
      ).forEach { (profile, approvalAmount) ->
        val review = requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(
          deposit,
          profile,
          owner,
          call(owner, vault.asset, approval(vault.target, approvalAmount), vault.chain),
        ))
        assertEquals(vault.assetSymbol, review.symbol)
      }
      assertNotNull(AndroidEarnWorkflowReviewPolicy.derive(
        deposit,
        AndroidEarnWorkflowStepProfile.ACTION,
        owner,
        call(owner, vault.target, "0x6e553f65${word(amount)}${addressWord(owner)}", vault.chain),
      ))
      val withdraw = AndroidEarnWorkflowPolicyRequest(vault.id, "direct", "withdraw", "single", amount)
      assertEquals(vault.assetSymbol, requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(
        withdraw,
        AndroidEarnWorkflowStepProfile.ACTION,
        owner,
        call(owner, vault.target, "0xb460af94${word(amount)}${addressWord(owner)}${addressWord(owner)}", vault.chain),
      )).symbol)
      val redeem = AndroidEarnWorkflowPolicyRequest(vault.id, "direct", "withdraw", "redeem", amount)
      assertEquals(vault.shareSymbol, requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(
        redeem,
        AndroidEarnWorkflowStepProfile.ACTION,
        owner,
        call(owner, vault.target, "0xba087652${word(amount)}${addressWord(owner)}${addressWord(owner)}", vault.chain),
      )).symbol)
      assertNull(AndroidEarnWorkflowReviewPolicy.derive(
        redeem,
        AndroidEarnWorkflowStepProfile.APPROVAL_EXACT,
        owner,
        call(owner, vault.asset, approval(vault.target, amount), vault.chain),
      ))
    }
  }

  @Test fun `every curated periphery and companion approval profile pins token and spender`() {
    val owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    val amount = BigInteger.valueOf(17)
    data class Route(
      val request: AndroidEarnWorkflowPolicyRequest,
      val token: String,
      val spender: String,
      val symbol: String,
    )
    val routes = listOf(
      Route(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "unlocked", "deposit", "single", amount), "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "0x696d02Db93291651ED510704c9b286841d506987", "USDC"),
      Route(AndroidEarnWorkflowPolicyRequest("ethereum-yvusd", "locked", "deposit", "single", amount), "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA", "USDC"),
      Route(AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "direct", "stake", "single", amount), "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8", "0x23346B04a7f55b8760E5860AA5A77383D63491cD", "yBOLD"),
      Route(AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "staked", "deposit", "single", amount), "0x6440f144b7e50D6a8439336510312d2F54beB01D", "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58", "BOLD"),
      Route(AndroidEarnWorkflowPolicyRequest("ethereum-ybold", "staked", "withdraw", "single", amount), "0x23346B04a7f55b8760E5860AA5A77383D63491cD", "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58", "ysyBOLD"),
    )
    routes.forEach { route ->
      listOf(
        AndroidEarnWorkflowStepProfile.APPROVAL_RESET to BigInteger.ZERO,
        AndroidEarnWorkflowStepProfile.APPROVAL_EXACT to amount,
      ).forEach { (profile, approvalAmount) ->
        val review = requireNotNull(AndroidEarnWorkflowReviewPolicy.derive(
          route.request,
          profile,
          owner,
          call(owner, route.token, approval(route.spender, approvalAmount)),
        ))
        assertEquals(route.symbol, review.symbol)
        assertNull(AndroidEarnWorkflowReviewPolicy.derive(
          route.request,
          profile,
          owner,
          call(owner, route.token, approval(owner, approvalAmount)),
        ))
      }
    }
    val nonApproval = AndroidEarnWorkflowPolicyRequest(
      "ethereum-yvusd", "locked", "withdraw", "locked-unlock", amount,
    )
    assertNull(AndroidEarnWorkflowReviewPolicy.derive(
      nonApproval,
      AndroidEarnWorkflowStepProfile.APPROVAL_EXACT,
      owner,
      call(owner, "0x696d02Db93291651ED510704c9b286841d506987", approval(owner, amount)),
    ))
  }

  private fun call(
    owner: String,
    target: String,
    data: String,
    chainId: String = "eip155:1",
  ): AndroidContractCallRequest {
    val signer = AndroidNativeTransferSigner("local:${"1".repeat(32)}:${owner.lowercase()}", "1".repeat(32), "seed", owner, ByteArray(20) { 1 }, "m/44'/60'/0'/0/0")
    val chain = when (chainId) {
      "eip155:8453" -> AndroidNativeTransferChain(chainId, "Base", false, "ETH", 18)
      "eip155:747474" -> AndroidNativeTransferChain(chainId, "Katana", false, "ETH", 18)
      else -> AndroidNativeTransferChain("eip155:1", "Mainnet", false, "ETH", 18)
    }
    return AndroidContractCallRequest(
      "txop:${"a".repeat(32)}", "earn", "0x${"1".repeat(64)}", 2_000, signer,
      chain,
      BigInteger.ONE, BigInteger.ZERO, target, ByteArray(20) { 2 }, BigInteger.ZERO,
      BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO, data, ByteArray(0), ByteArray(1),
      BigInteger.ONE, "0x${"2".repeat(64)}", BigInteger.ONE, BigInteger.TEN,
      BigInteger.TEN, BigInteger.ONE, BigInteger.ZERO, ByteArray(0), "0x01", byteArrayOf(1),
      BigInteger.TWO, "0x${"3".repeat(64)}", "0x${"2".repeat(64)}", BigInteger.ONE,
      AndroidContractCallAdditionalFee.None, null, "0x${"4".repeat(64)}",
      "0x${"5".repeat(64)}", 1, 1, 2_000, 1_000,
    )
  }
  private fun approval(spender: String, amount: BigInteger) = "0x095ea7b3${addressWord(spender)}${word(amount)}"
  private fun addressWord(value: String) = value.substring(2).lowercase().padStart(64, '0')
  private fun word(value: BigInteger) = value.toString(16).padStart(64, '0')
  private fun assertOrdered(value: String, vararg items: String) { var before = -1; items.forEach { item -> val index = value.indexOf(item); assertTrue("missing or unordered $item", index > before); before = index } }
  private fun source(name: String): String { var current: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath(); while (current != null) { val file = current.resolve("modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/$name"); if (Files.isRegularFile(file)) return String(Files.readAllBytes(file), Charsets.UTF_8); current = current.parent }; error("source not found") }
}
