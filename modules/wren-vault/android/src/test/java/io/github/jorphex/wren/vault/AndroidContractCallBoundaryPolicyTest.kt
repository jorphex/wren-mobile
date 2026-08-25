package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Source regressions for dormant controls that cannot be exercised by local Android JVM tests. */
class AndroidContractCallBoundaryPolicyTest {
  @Test
  fun `every signing boundary requires the exact selected signer`() {
    val module = source("WrenVaultModule.kt")
    assertTrue(
      module.windowed("!= selectedSigner".length).count { it == "!= selectedSigner" } >= 2,
    )
    assertTrue(module.contains("parsed.admittedSigner() != snapshot.selectedSigner"))
    assertTrue(module.contains("parsed.admittedSigner() == snapshot.selectedSigner"))
    assertFalse(module.contains("parsed.admittedSigner() in snapshot.admittedSigners"))
  }

  @Test
  fun `bridge stays independently gated before parsing and shares secure flow exclusion`() {
    val module = source("WrenVaultModule.kt")
    val bridge = module.substring(module.indexOf("AsyncFunction(\"presentContractCallSigningFlowAsync\")"))
      .substringBefore("private companion object")
    assertOrdered(
      bridge,
      "if (!AndroidBuildCapabilities.contractCallSigningEnabled)",
      "AndroidContractCallRequestParser.parse",
      "vaultSnapshots.current()",
      "AndroidContractCallAnalyzer.analyze",
      "AndroidContractCallSigningFlowController(",
    )
    assertTrue(source("AndroidBuildCapabilities.kt").contains("const val DISTRIBUTION_CONTRACT_CALL_SIGNING_ENABLED = false"))
    assertTrue(bridge.contains("secureOperationBusy()"))
    assertTrue(module.contains("\"canSignContractCall\" to AndroidBuildCapabilities.contractCallSigningEnabled"))
    assertTrue(module.contains("\"canStoreSecrets\" to AndroidBuildCapabilities.secretFlowsEnabled"))
  }

  @Test
  fun `review is epoch signer selected-config and pending-backup bound`() {
    val module = source("WrenVaultModule.kt")
    assertTrue(module.contains("parsed.signer.vaultId in snapshot.pendingBackupVaultIds"))
    assertTrue(module.contains("vaultSnapshots.current() === snapshot"))
    assertTrue(module.contains("parsed.admittedSigner() == snapshot.selectedSigner"))
    assertTrue(module.contains("parsed.selectedChainAuthority() == snapshot.selectedChainAuthority"))
    assertTrue(module.contains("configured-RPC observations remain advisory"))
    assertTrue(module.contains("exact TypeScript preflight fingerprint is recomputed"))
    assertTrue(module.contains("selected chain/config authority is rebound"))
    assertTrue(source("AndroidContractCall.kt").contains("AndroidContractCallFingerprint.matches"))
  }

  @Test
  fun `secure flow retains lifecycle capture one authority acknowledgement and isolated cleanup`() {
    val flow = source("AndroidContractCallSigningFlow.kt")
    val module = source("WrenVaultModule.kt")
    assertTrue(flow.contains("WindowManager.LayoutParams.FLAG_SECURE"))
    assertTrue(flow.contains("AndroidContractCallCaptureApi34.register"))
    assertTrue(flow.contains("captureDetected.set(true)"))
    assertTrue(flow.contains("override fun interruptForLifecycle() = settle(\"interrupted\")"))
    assertTrue(module.contains("signingFlow?.interruptForLifecycle()"))
    assertTrue(flow.contains("I reviewed the contract, value, data, and maximum fee."))
    assertTrue(flow.contains("acknowledgments.singleOrNull()?.isChecked == true"))
    assertTrue(flow.contains("AndroidWrenSigningUi.notice(context, \"Check\", review.warnings)"))
    assertTrue(flow.contains("runCatching { stopCapture?.invoke() }"))
    assertTrue(flow.contains("runCatching { biometric?.cancelAuthentication() }"))
    assertTrue(flow.contains("runCatching { fragment?.closeFromController() }"))
    assertTrue(flow.contains("runCatching(onSettled)"))
    assertTrue(flow.contains("rawTransaction.fill(0)"))
  }

  @Test
  fun `review keeps exact transaction and advisory rpc proof behind technical disclosure`() {
    val flow = source("AndroidContractCallSigningFlow.kt")
    val policy = source("AndroidContractCall.kt")
    assertTrue(flow.contains("Show technical details"))
    assertTrue(flow.contains("Transaction gas limit"))
    assertTrue(flow.contains("App/configured-RPC advisory evidence"))
    assertTrue(flow.contains("Advisory anchored balance"))
    assertTrue(flow.contains("Advisory pending balance"))
    assertTrue(flow.contains("Advisory gas estimate"))
    assertTrue(flow.contains("Advisory next base fee per gas"))
    assertTrue(flow.contains("Advisory simulation block"))
    assertTrue(flow.contains("Advisory target code hash"))
    assertTrue(flow.contains("Advisory full target bytecode"))
    assertTrue(flow.contains("recomputed by Wren from advisory inputs"))
    assertTrue(flow.contains("advisory, matched current selection at review"))
    assertFalse(policy.contains("RPC_EVIDENCE_WARNING"))
    assertFalse(policy.contains("configured-RPC observations remain advisory"))
    assertTrue(flow.contains("execution is not guaranteed"))
  }

  @Test
  fun `contract call review keeps signer and accessible authentication expiry boundaries`() {
    val flow = source("AndroidContractCallSigningFlow.kt")
    val present = flow.substring(flow.indexOf("fun present()"))
      .substringBefore("fun createView")
    assertOrdered(present, "if (expired())", "if (!isSignerAdmitted())", "AndroidContractCallSigningFlowRegistry.register")
    assertTrue(flow.contains("BiometricPrompt.ERROR_USER_CANCELED"))
    assertTrue(flow.contains("BiometricPrompt.ERROR_NEGATIVE_BUTTON"))
    assertTrue(flow.contains("BiometricPrompt.ERROR_CANCELED"))
    assertTrue(flow.contains("Authentication cancelled. This contract-call review is unchanged."))
    assertTrue(flow.contains("updateApproval()"))
    assertTrue(flow.contains("This contract-call review expires in 30 seconds."))
    assertTrue(flow.contains("This contract-call review expired. It will close shortly."))
    assertTrue(flow.contains("EXPIRY_CLOSE_DELAY_MILLIS"))
    assertTrue(flow.contains("AndroidWrenSigningUi.button"))
    assertTrue(source("AndroidWrenSigningUi.kt").contains("StateListDrawable"))
    assertTrue(flow.contains("E_CONTRACT_CALL_AUTHENTICATION"))
    assertTrue(flow.contains("VaultCryptoFailure.AUTHENTICATION_REQUIRED"))
    assertTrue(flow.contains("VaultCryptoFailure.AUTHENTICATION_FAILED"))
    assertTrue(flow.contains("VaultCryptoFailure.KEY_INVALIDATED"))
  }

  @Test
  fun `authenticated execution reruns analysis and commitment finalization before signer recovery`() {
    val coordinator = source("AndroidVaultCoordinator.kt")
    val execution = coordinator.substring(coordinator.indexOf("private fun executeContractCallSign("))
      .substringBefore("private fun discardContractCallExecution")
    assertOrdered(
      execution,
      "deriveFromPlaintextCopy",
      "AndroidContractCallAnalyzer.analyze(request)",
      "AndroidContractCallAnalyzer.same(reviewedAnalysis, rerun!!)",
      "signEvmDigest",
      "AndroidContractCallFinalizer.finalize(request, rerun!!.reviewCommitment, signature!!)",
      "completed.recoveredSigner.contentEquals(request.signer.addressBytes)",
    )
    assertTrue(execution.windowed("finalValidation()".length).count { it == "finalValidation()" } >= 2)
    assertTrue(execution.contains("request.evidenceExpiresAtMs <= System.currentTimeMillis()"))
    assertTrue(execution.contains("operation.cancelled.get()"))
    assertTrue(execution.contains("signature?.let(::wipeRejectedPlaintext)"))
    assertTrue(execution.contains("rerun?.let(AndroidContractCallAnalyzer::clear)"))
    assertTrue(execution.contains("finalized?.let(AndroidContractCallFinalizer::clear)"))
  }

  @Test
  fun `contract call Android slice has no rpc walletconnect broadcast or capability wiring`() {
    val sources = listOf(
      source("AndroidContractCall.kt"),
      source("AndroidContractCallSigningFlow.kt"),
      source("AndroidVaultCoordinator.kt").substring(
        source("AndroidVaultCoordinator.kt").indexOf("fun finishContractCallSign("),
      ),
      source("WrenVaultModule.kt").substring(
        source("WrenVaultModule.kt").indexOf("AsyncFunction(\"presentContractCallSigningFlowAsync\")"),
      ),
    ).joinToString("\n")
    listOf("WalletConnect", "createRpc(", "eth_sendRawTransaction", "broadcastTransaction", "sendRawTransaction")
      .forEach { forbidden -> assertFalse(forbidden, sources.contains(forbidden)) }
  }

  private fun assertOrdered(source: String, vararg fragments: String) {
    var previous = -1
    fragments.forEach { fragment ->
      val next = source.indexOf(fragment)
      assertTrue("missing or out-of-order: $fragment", next > previous)
      previous = next
    }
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
