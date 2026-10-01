package io.github.jorphex.wren.vault

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidSeedChildDerivationPolicyTest {
  @Test fun `strict parser maps zero through ninety nine to canonical paths`() {
    val zero = AndroidSeedChildDerivationRequestParser.parse(request(0))!!
    val last = AndroidSeedChildDerivationRequestParser.parse(request(99))!!

    assertEquals(0, zero.index)
    assertEquals("m/44'/60'/0'/0/0", zero.derivationPath)
    assertEquals(99, last.index)
    assertEquals("m/44'/60'/0'/0/99", last.derivationPath)
    assertNull(AndroidSeedChildDerivationRequestParser.parse(request(100)))
    assertNull(AndroidSeedChildDerivationRequestParser.parse(request(-1)))
    assertNull(AndroidSeedChildDerivationRequestParser.parse(request(1.5)))
    assertNull(AndroidSeedChildDerivationRequestParser.parse(request(1) + ("extra" to true)))
  }

  @Test fun `admission requires a non deleting seed vault and a new child path`() {
    val parsed = AndroidSeedChildDerivationRequestParser.parse(request(7))!!
    val admitted = AndroidSeedChildDerivationAdmission(
      mapOf(VAULT_ID to "seed"),
      emptySet(),
      emptySet(),
    )

    assertTrue(AndroidSeedChildDerivationPolicy.isAdmitted(admitted, parsed))
    assertFalse(AndroidSeedChildDerivationPolicy.isAdmitted(
      admitted.copy(vaultKinds = mapOf(VAULT_ID to "private-key")), parsed,
    ))
    assertFalse(AndroidSeedChildDerivationPolicy.isAdmitted(
      admitted.copy(deletingVaultIds = setOf(VAULT_ID)), parsed,
    ))
    assertFalse(AndroidSeedChildDerivationPolicy.isAdmitted(
      admitted.copy(admittedPaths = setOf(VAULT_ID to parsed.derivationPath)), parsed,
    ))
    assertFalse(AndroidSeedChildDerivationPolicy.isAdmitted(
      admitted.copy(vaultKinds = emptyMap()), parsed,
    ))
  }

  @Test fun `result address is canonical EIP 55 public data`() {
    val bytes = ByteBuffer.allocateDirect(20).apply {
      put(byteArrayOf(
        0x52.toByte(), 0x90.toByte(), 0x84.toByte(), 0x00.toByte(), 0x09.toByte(),
        0x85.toByte(), 0x27.toByte(), 0x88.toByte(), 0x6e.toByte(), 0x0f.toByte(),
        0x70.toByte(), 0x30.toByte(), 0x06.toByte(), 0x98.toByte(), 0x57.toByte(),
        0xd2.toByte(), 0xe4.toByte(), 0x16.toByte(), 0x9e.toByte(), 0xe7.toByte(),
      ))
      flip()
    }
    assertEquals(
      "0x52908400098527886E0F7030069857D2E4169EE7",
      AndroidSeedChildDerivationPublicAddress.checksummed(bytes),
    )
  }

  private fun request(index: Number): Map<String, Any?> = mapOf("vaultId" to VAULT_ID, "index" to index)

  private companion object {
    const val VAULT_ID = "01010101010101010101010101010101"
  }
}
