package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Source-policy regressions for the native-only Web3 V3 keystore import boundary. */
class AndroidWeb3KeystoreImportPolicyTest {
  @Test fun `ordinary distribution stays closed while qualification exposes one exact capability`() {
    assertFalse(AndroidBuildCapabilities.DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED)
    assertEquals(
      AndroidBuildCapabilities.qualificationBuild,
      AndroidBuildCapabilities.web3KeystoreImportEnabled,
    )
    val module = source("WrenVaultModule.kt")
    assertTrue(module.contains("\"schemaVersion\" to 8"))
    assertTrue(module.contains("\"canImportKeystore\" to AndroidBuildCapabilities.web3KeystoreImportEnabled"))
  }

  @Test fun `independent gate and published inventory bind import before parsing`() {
    val module = source("WrenVaultModule.kt")
    val bridge = module.substring(module.indexOf("AsyncFunction(\"presentSecretFlowAsync\")"))
      .substringBefore("AsyncFunction(\"deleteAuthorizedVaultAsync\")")
    assertTrue(
      bridge.indexOf("!AndroidBuildCapabilities.web3KeystoreImportEnabled") <
        bridge.indexOf("AndroidSecretFlowRequestParser.parse(request)"),
    )
    assertTrue(bridge.contains("snapshot.selectedChainAuthority == null"))
    assertTrue(bridge.contains("vaultSnapshots.current() !== snapshot"))
    assertTrue(bridge.contains("address in snapshot.occupiedAddresses"))
    assertTrue(bridge.contains("secureOperationBusy()"))
  }

  @Test fun `file password and plaintext remain native bounded and wipeable`() {
    val flow = source("AndroidSecretFlow.kt")
    val operations = source("AndroidVaultSecretOperations.kt")
    val jni = source("WrenCoreNative.kt")

    assertContainsAll(
      flow,
      "Intent(Intent.ACTION_OPEN_DOCUMENT)",
      "Intent.CATEGORY_OPENABLE",
      "Intent.FLAG_GRANT_READ_URI_PERMISSION",
      "activity.contentResolver.openFileDescriptor(uri, \"r\")",
      "ParcelFileDescriptor.AutoCloseInputStream(descriptor).use",
      "ByteArray(MAX_WEB3_KEYSTORE_LENGTH + 1)",
      "staging.fill(0)",
      "MAX_WEB3_KEYSTORE_LENGTH = 65_536",
      "MAX_WEB3_KEYSTORE_PASSWORD_LENGTH = 1_024",
      "StandardCharsets.UTF_8.newEncoder()",
      "Thread({",
      "\"wren-keystore-import\").start()",
      "activity.runOnUiThread",
      "isSaveEnabled = false",
      "freezesText = false",
      "AndroidVaultSecretOperations.importWeb3Keystore(read.bytes, password)",
      "pendingImportedPlaintext = imported.plaintext",
      "clearPendingKeystore()",
      "V1 and scrypt keystores are not supported.",
      "WEB3_KEYSTORE_AUTHENTICATION_FAILED",
      "WEB3_KEYSTORE_UNSUPPORTED",
    )
    assertFalse(flow.contains("takePersistableUriPermission"))
    assertFalse(flow.contains("uri.path"))
    assertContainsAll(
      operations,
      "fun importWeb3Keystore(",
      "isMutableDirect(1, MAX_WEB3_KEYSTORE_LENGTH)",
      "isMutableDirect(1, MAX_WEB3_KEYSTORE_PASSWORD_LENGTH)",
      "WrenCoreNative.importWeb3KeystoreV3(keystoreJson, password, plaintext, address)",
      "wipeNativeSecret(keystoreJson)",
      "wipeNativeSecret(password)",
      "wipeNativeSecret(plaintext)",
      "wipeNativeSecret(address)",
    )
    assertTrue(jni.contains("external fun importWeb3KeystoreV3("))
  }

  private fun assertContainsAll(source: String, vararg fragments: String) {
    fragments.forEach { fragment -> assertTrue(fragment, source.contains(fragment)) }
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
