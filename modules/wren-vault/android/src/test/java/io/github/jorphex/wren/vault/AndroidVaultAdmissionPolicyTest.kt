package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidVaultAdmissionPolicyTest {
  @Test fun `admits multiple distinct seed children and aggregates one vault kind`() {
    val first = record(address = "0x${"11".repeat(20)}", path = "m/44'/60'/0'/0/0")
    val second = record(address = "0x${"22".repeat(20)}", path = "m/44'/60'/0'/0/7")

    val admitted = AndroidVaultAdmissionPolicy.parse(snapshot(listOf(first, second)))

    assertEquals(mapOf(VAULT_ID to "seed"), admitted.operationalVaultKinds)
    assertEquals(setOf(VAULT_ID), admitted.preservedVaultIds)
    assertTrue(admitted.deletingVaultIds.isEmpty())
    assertEquals(2, admitted.operationalSigners.size)
    assertEquals(first.toAdmittedSigner(), admitted.selectedSigner)
    assertEquals(
      AndroidSelectedChainAuthority("eip155:1", "0x${"12".repeat(32)}"),
      admitted.selectedChainAuthority,
    )
    assertTrue(AndroidAdmittedSigner(VAULT_ID, "seed", first["address"] as String, first["derivationPath"] as String) in admitted.operationalSigners)
    assertTrue(AndroidAdmittedSigner(VAULT_ID, "seed", second["address"] as String, second["derivationPath"] as String) in admitted.operationalSigners)
    assertTrue(AndroidAdmittedSigner(VAULT_ID, "seed", first["address"] as String, second["derivationPath"] as String) !in admitted.operationalSigners)
  }

  @Test fun `rejects duplicate and conflicting signer provenance`() {
    val first = record(address = "0x${"11".repeat(20)}", path = "m/44'/60'/0'/0/0")
    invalid(snapshot(listOf(first, first)))
    invalid(snapshot(listOf(first, record(address = first["address"] as String, path = "m/44'/60'/0'/0/1"))))
    invalid(snapshot(listOf(first, record(address = "0x${"22".repeat(20)}", path = first["derivationPath"] as String))))
    invalid(snapshot(listOf(first, privateKey())))
    invalid(snapshot(listOf(privateKey(), privateKey(address = "0x${"22".repeat(20)}"))))
  }

  @Test fun `rejects malformed exact records and kind-path mismatches`() {
    invalid(snapshot(listOf(record() + ("extra" to true))))
    invalid(snapshot(listOf(record(address = "0x${"AA".repeat(20)}"))))
    invalid(snapshot(listOf(record(path = "m/00"))))
    invalid(snapshot(listOf(privateKey(path = "m/44'/60'/0'/0/0"))))
    invalid(snapshot(listOf(privateKey(path = null) - "address")))
  }

  @Test fun `deleting vault is preserved but has no operational signer authority`() {
    val deleting = "02020202020202020202020202020202"
    val parsed = AndroidVaultAdmissionPolicy.parse(
      snapshot(emptyList(), preserved = listOf(deleting), deleting = listOf(deleting)),
    )

    assertEquals(setOf(deleting), parsed.preservedVaultIds)
    assertEquals(setOf(deleting), parsed.deletingVaultIds)
    assertTrue(parsed.operationalSigners.isEmpty())
    assertEquals(null, parsed.selectedSigner)
  }

  @Test fun `selected signer is exact and may be null for watch-only authority`() {
    val first = record(address = "0x${"11".repeat(20)}", path = "m/44'/60'/0'/0/0")
    val second = record(address = "0x${"22".repeat(20)}", path = "m/44'/60'/0'/0/7")
    val records = listOf(first, second)

    assertEquals(
      second.toAdmittedSigner(),
      AndroidVaultAdmissionPolicy.parse(snapshot(records, selected = second)).selectedSigner,
    )
    assertEquals(
      null,
      AndroidVaultAdmissionPolicy.parse(snapshot(records, selected = null)).selectedSigner,
    )
    invalid(snapshot(records, selected = record(address = "0x${"33".repeat(20)}")))
    invalid(snapshot(records, selected = second + ("extra" to true)))
  }

  @Test fun `rejects noncanonical bridge arrays and inconsistent operational authority`() {
    val second = "02020202020202020202020202020202"
    invalid(snapshot(listOf(record()), preserved = listOf(second, VAULT_ID)))
    invalid(snapshot(listOf(record()), preserved = listOf(VAULT_ID, VAULT_ID)))
    invalid(snapshot(listOf(record()), preserved = listOf(VAULT_ID), deleting = listOf(second)))
    invalid(snapshot(listOf(record()), preserved = listOf(VAULT_ID), deleting = listOf(VAULT_ID)))
    invalid(snapshot(emptyList(), preserved = listOf(VAULT_ID)))
    invalid(snapshot(listOf(record()), preserved = listOf(second)))
    invalid(snapshot(listOf(record())) + ("extra" to true))
    invalid(snapshot(listOf(record())).withAuthority("eip155:0", "0x${"12".repeat(32)}"))
    invalid(snapshot(listOf(record())).withAuthority("eip155:01", "0x${"12".repeat(32)}"))
    invalid(snapshot(listOf(record())).withAuthority("eip155:1", "0x${"AB".repeat(32)}"))
  }

  private fun Map<String, Any?>.withAuthority(chainId: String, fingerprint: String) =
    this + ("selectedChainAuthority" to mapOf(
      "chainId" to chainId,
      "configFingerprint" to fingerprint,
    ))

  private fun invalid(request: Map<String, Any?>) {
    assertThrows(IllegalArgumentException::class.java) {
      AndroidVaultAdmissionPolicy.parse(request)
    }
  }

  private fun snapshot(
    records: List<Map<String, Any?>>,
    preserved: List<String> = listOf(VAULT_ID),
    deleting: List<String> = emptyList(),
    selected: Map<String, Any?>? = records.firstOrNull(),
  ): Map<String, Any?> = mapOf(
    "operationalSigners" to records,
    "selectedSigner" to selected,
    "preservedVaultIds" to preserved,
    "deletingVaultIds" to deleting,
    "selectedChainAuthority" to mapOf(
      "chainId" to "eip155:1",
      "configFingerprint" to "0x${"12".repeat(32)}",
    ),
  )

  private fun record(
    address: String = "0x${"11".repeat(20)}",
    path: Any? = "m/44'/60'/0'/0/0",
  ): Map<String, Any?> = mapOf(
    "vaultId" to VAULT_ID,
    "accountType" to "seed",
    "address" to address,
    "derivationPath" to path,
  )

  private fun privateKey(
    address: String = "0x${"11".repeat(20)}",
    path: Any? = null,
  ): Map<String, Any?> = mapOf(
    "vaultId" to VAULT_ID,
    "accountType" to "private-key",
    "address" to address,
    "derivationPath" to path,
  )

  private fun Map<String, Any?>.toAdmittedSigner() = AndroidAdmittedSigner(
    vaultId = this["vaultId"] as String,
    accountType = this["accountType"] as String,
    address = this["address"] as String,
    derivationPath = this["derivationPath"] as String?,
  )

  private companion object {
    const val VAULT_ID = "01010101010101010101010101010101"
  }
}
