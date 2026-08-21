package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidEip7702RevocationBoundaryTest {
  @Test
  fun `revocation signer and delegate addresses require canonical EIP-55 spelling`() {
    val address = "0x52908400098527886E0F7030069857D2E4169EE7"
    assertTrue(AndroidSiweReviewPolicy.isCanonicalEip55Address(address))
    assertFalse(AndroidSiweReviewPolicy.isCanonicalEip55Address(address.lowercase()))
    assertTrue(AndroidSiweReviewPolicy.isCanonicalEip55Address("0x${"0".repeat(40)}"))
    val parser = source("AndroidEip7702Revocation.kt")
    assertTrue(parser.contains("isCanonicalEip55Address(value) && value.substring(2).any { it != '0' }"))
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
    error("Could not find $name")
  }
}
