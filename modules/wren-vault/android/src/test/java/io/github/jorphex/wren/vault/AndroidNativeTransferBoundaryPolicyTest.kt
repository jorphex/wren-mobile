package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Source and policy regressions for the dormant native-transfer admission boundary. */
class AndroidNativeTransferBoundaryPolicyTest {
  @Test
  fun `unchanged signer does not authorize a changed selected chain or rpc configuration`() {
    val signer = AndroidAdmittedSigner(
      "abcdef0123456789abcdef0123456789",
      "seed",
      "0x0123456789abcDEF0123456789abCDef01234567".lowercase(),
      "m/44'/60'/0'/0/0",
    )
    val reviewed = signer to AndroidSelectedChainAuthority("eip155:1", hash('1'))
    val chainChanged = signer to AndroidSelectedChainAuthority("eip155:11155111", hash('1'))
    val fingerprintChanged = signer to AndroidSelectedChainAuthority("eip155:1", hash('2'))

    assertEquals(reviewed.first, chainChanged.first)
    assertEquals(reviewed.first, fingerprintChanged.first)
    assertFalse(reviewed == chainChanged)
    assertFalse(reviewed == fingerprintChanged)
  }

  @Test
  fun `bridge checks exact selected chain authority before and after authentication`() {
    val module = source("WrenVaultModule.kt")
    val bridge = module.substring(module.indexOf("AsyncFunction(\"presentNativeTransferSigningFlowAsync\")"))
      .substringBefore("AsyncFunction(\"presentContractCallSigningFlowAsync\")")
    val authority = "AndroidSelectedChainAuthority(\n                parsed.chain.id,\n                parsed.configFingerprint,\n              )"
    val finalAuthority = "AndroidSelectedChainAuthority(\n                          parsed.chain.id,\n                          parsed.configFingerprint,\n                        )"

    assertTrue(bridge.contains("if (!NATIVE_TRANSFER_SIGNING_ENABLED)"))
    assertTrue(bridge.contains("parsed.admittedSigner() != snapshot.selectedSigner"))
    assertTrue(bridge.contains("$authority != snapshot.selectedChainAuthority"))
    assertTrue(bridge.contains("parsed.admittedSigner() == snapshot.selectedSigner"))
    assertTrue(bridge.contains("$finalAuthority == snapshot.selectedChainAuthority"))
    assertTrue(module.contains("const val NATIVE_TRANSFER_SIGNING_ENABLED = false"))
  }

  @Test
  fun `personal sign and EIP-712 have independent false gates before parsing`() {
    val module = source("WrenVaultModule.kt")
    val bridge = module.substring(module.indexOf("AsyncFunction(\"presentSigningFlowAsync\")"))
      .substringBefore("AsyncFunction(\"presentNativeTransferSigningFlowAsync\")")

    assertTrue(bridge.contains("\"personalSign\" -> PERSONAL_SIGNING_ENABLED"))
    assertTrue(bridge.contains("\"eip712V4\" -> EIP712_V4_SIGNING_ENABLED"))
    assertTrue(bridge.indexOf("PERSONAL_SIGNING_ENABLED") < bridge.indexOf("AndroidPersonalSignRequestParser.parse"))
    assertTrue(bridge.indexOf("EIP712_V4_SIGNING_ENABLED") < bridge.indexOf("AndroidEip712V4RequestParser.parse"))
    assertFalse(module.contains("SIGNING_FLOWS_ENABLED"))
    assertTrue(module.contains("const val PERSONAL_SIGNING_ENABLED = false"))
    assertTrue(module.contains("const val EIP712_V4_SIGNING_ENABLED = false"))
  }

  private fun hash(character: Char) = "0x${character.toString().repeat(64)}"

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
