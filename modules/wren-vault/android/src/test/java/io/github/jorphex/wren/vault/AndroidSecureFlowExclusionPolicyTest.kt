package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Source regressions for the module-owned, main-queue secure presenter boundary. */
class AndroidSecureFlowExclusionPolicyTest {
  @Test
  fun `one predicate owns every secure presenter kind`() {
    val module = source("WrenVaultModule.kt")
    val predicate = module.substringAfter("private fun secureOperationBusy(): Boolean")
      .substringBefore("private fun activeDeleteAuthorization")

    assertContainsAll(
      predicate,
      "secretFlow != null",
      "seedChildDerivation != null",
      "signingFlow != null",
      "walletCallReview != null",
      "walletCallSigningFlow != null",
      "activeDeleteAuthorization() != null",
    )
  }

  @Test
  fun `WalletCall first blocks secret fee signing Sweep and Earn presenters`() {
    val module = source("WrenVaultModule.kt")
    listOf(
      "presentSecretFlowAsync",
      "deleteAuthorizedVaultAsync",
      "deriveSeedAccountAsync",
      "presentSigningFlowAsync",
      "presentEip712V3SigningFlowAsync",
      "presentNativeTransferSigningFlowAsync",
      "presentEip1559ReplacementSigningFlowAsync",
      "presentSweepCallSigningFlowAsync",
      "presentEip7702RevocationSigningFlowAsync",
      "presentContractCallSigningFlowAsync",
      "earnWorkflow",
      "presentErc20TransferSigningFlowAsync",
    ).forEach { name ->
      assertTrue("$name must share secure occupancy", function(module, name).contains("secureOperationBusy()"))
    }
  }

  @Test
  fun `secret and fee signing first block WalletCall review and sign next before parsing`() {
    val module = source("WrenVaultModule.kt")
    val review = function(module, "presentWalletCallBundleReviewAsync")
    val signNext = function(module, "signNextWalletCallAsync")

    assertOrdered(
      review,
      "!AndroidBuildCapabilities.walletCallSigningEnabled",
      "secureOperationBusy()",
      "AndroidWalletCallBundleReviewParser.parse",
    )
    assertOrdered(
      signNext,
      "!AndroidBuildCapabilities.walletCallSigningEnabled",
      "secureOperationBusy()",
      "val sessionId = request[\"sessionId\"]",
    )
  }

  @Test
  fun `WalletCall sign next stays occupied until exact terminal settlement`() {
    val module = source("WrenVaultModule.kt")
    val signNext = source("AndroidWalletCallSignNext.kt")

    assertTrue(module.contains("private var walletCallSigningFlow: AndroidWalletCallSignNextLifecycle?"))
    assertEquals(2, module.split("walletCallSigningFlow === flow").size - 1)
    assertEquals(2, module.split("walletCallSigningFlow = flow").size - 1)
    assertTrue(signNext.contains("interface AndroidWalletCallSignNextLifecycle : AndroidSigningFlowLifecycle"))
    assertEquals(2, signNext.split(": AndroidWalletCallSignNextLifecycle").size - 1)
    assertEquals(2, signNext.split("private val settled = AtomicBoolean(false)").size - 1)
    assertEquals(2, signNext.split("runCatching(onSettled)").size - 1)
    assertEquals(
      2,
      signNext.split("openAuthorization?.let { runCatching { coordinator.cancel(it) } }").size - 1,
    )
  }

  @Test
  fun `lifecycle and exact session cancellation settle only the active WalletCall operation`() {
    val module = source("WrenVaultModule.kt")
    val signNext = source("AndroidWalletCallSignNext.kt")

    listOf(
      module.substringAfter("OnActivityEntersBackground {").substringBefore("OnActivityEntersForeground"),
      module.substringAfter("OnDestroy {").substringBefore("AsyncFunction(\"getStatusAsync\")"),
      function(module, "lockAsync"),
      function(module, "reconcileAsync"),
    ).forEach { lifecycle -> assertTrue(lifecycle.contains("interruptWalletCallSigningFlow()")) }

    val cancel = function(module, "cancelWalletCallSessionAsync")
    assertOrdered(cancel, "walletCallSigningFlow?.cancelForSession(sessionId)", "walletCallSessions.cancel(sessionId)")
    assertEquals(2, signNext.split("if (this.sessionId != sessionId) return false").size - 1)
    assertEquals(2, signNext.split("override fun interruptForLifecycle()").size - 1)
    assertTrue(signNext.contains("biometric?.cancelAuthentication()"))
    assertFalse(signNext.contains("coordinator.lock"))
    assertFalse(signNext.contains("coordinator::lock"))
  }

  private fun function(module: String, name: String): String {
    val start = module.indexOf("AsyncFunction(\"$name\"")
    require(start >= 0) { "missing module function: $name" }
    val next = module.indexOf("AsyncFunction(\"", start + 1)
    return module.substring(start, if (next < 0) module.length else next)
  }

  private fun assertContainsAll(actual: String, vararg fragments: String) {
    fragments.forEach { fragment -> assertTrue(fragment, actual.contains(fragment)) }
  }

  private fun assertOrdered(actual: String, vararg fragments: String) {
    var previous = -1
    fragments.forEach { fragment ->
      val index = actual.indexOf(fragment)
      assertTrue("missing or out of order: $fragment", index > previous)
      previous = index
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
