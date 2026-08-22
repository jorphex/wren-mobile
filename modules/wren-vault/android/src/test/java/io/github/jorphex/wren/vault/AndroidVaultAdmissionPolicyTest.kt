package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidVaultAdmissionPolicyTest {
  @Test fun `managed active seed admits multiple children and derives its vault kind from inventory`() {
    val first = seed(address = "0x${"11".repeat(20)}", index = 0)
    val second = seed(address = "0x${"22".repeat(20)}", index = 7)

    val admitted = AndroidVaultAdmissionPolicy.parse(snapshot(listOf(first, second)))

    assertEquals(mapOf(VAULT_ID to "seed"), admitted.operationalVaultKinds)
    assertEquals(setOf(first.signer(), second.signer()), admitted.operationalSigners)
    assertEquals(first.signer(), admitted.selectedSigner)
  }

  @Test fun `active empty seed is managed authority without an operational child`() {
    val admitted = AndroidVaultAdmissionPolicy.parse(snapshot(emptyList()))

    assertEquals(mapOf(VAULT_ID to "seed"), admitted.operationalVaultKinds)
    assertTrue(admitted.operationalSigners.isEmpty())
    assertEquals(null, admitted.selectedSigner)
  }

  @Test fun `deleting vault retains managed children but contributes no operational authority`() {
    val deleting = "02020202020202020202020202020202"
    val child = seed(vaultId = deleting, address = "0x${"22".repeat(20)}", index = 9)
    val admitted = AndroidVaultAdmissionPolicy.parse(
      snapshot(emptyList(), preserved = listOf(deleting), deleting = listOf(deleting), managedChildren = listOf(child)),
    )

    assertEquals(setOf(deleting), admitted.preservedVaultIds)
    assertEquals(setOf(deleting), admitted.deletingVaultIds)
    assertTrue(admitted.operationalVaultKinds.isEmpty())
    assertTrue(admitted.operationalSigners.isEmpty())
  }

  @Test fun `private key managed vault requires exactly one child and seed child paths are bounded`() {
    val privateChild = privateKey()
    AndroidVaultAdmissionPolicy.parse(snapshot(listOf(privateChild), accountType = "private-key"))
    invalid(snapshot(listOf(privateChild + ("derivationPath" to null)), accountType = "private-key"))
    invalid(snapshot(emptyList(), accountType = "private-key"))
    invalid(snapshot(listOf(privateChild, privateKey(address = "0x${"22".repeat(20)}")), accountType = "private-key"))
    invalid(snapshot(listOf(seed(index = 100))))
    invalid(snapshot(listOf(seed(path = "m/44'/60'/0'/0/00"))))
  }

  @Test fun `rejects legacy snapshots and every mismatch between public inventory views`() {
    val child = seed()
    invalid(snapshot(listOf(child)) - "managedVaults")
    invalid(snapshot(listOf(child)).withManaged(listOf(managed(VAULT_ID, "seed", false, emptyList()))))
    invalid(snapshot(listOf(child), operational = emptyList()))
    invalid(snapshot(listOf(child), deleting = listOf(VAULT_ID)))
    invalid(snapshot(listOf(child), preserved = emptyList()))
    invalid(snapshot(listOf(child), occupied = emptyList()))
    invalid(snapshot(listOf(child), occupied = listOf("0x${"22".repeat(20)}", child["address"] as String)))
    invalid(snapshot(listOf(child), occupied = listOf((child["address"] as String).uppercase())))
    invalid(snapshot(listOf(child)).withManaged(listOf(managed(VAULT_ID, "seed", false, listOf(child)) + ("extra" to true))))
    invalid(snapshot(listOf(child)).withManaged(listOf(
      managed(VAULT_ID, "seed", false, listOf(child + ("address" to "0x${"22".repeat(20)}"))),
    )))
  }

  @Test fun `selected signer is exact and canonical bridge collections cannot be altered`() {
    val first = seed(index = 0)
    val second = seed(address = "0x${"22".repeat(20)}", index = 7)
    AndroidVaultAdmissionPolicy.parse(snapshot(listOf(first, second), selected = second))
    invalid(snapshot(listOf(first), selected = seed(address = "0x${"22".repeat(20)}", index = 1)))
    invalid(snapshot(listOf(first), preserved = listOf(VAULT_ID, VAULT_ID)))
    invalid(snapshot(listOf(first)) + ("extra" to true))
    invalid(snapshot(listOf(first)).withAuthority("eip155:0", "0x${"12".repeat(32)}"))
  }

  private fun invalid(request: Map<String, Any?>) {
    assertThrows(IllegalArgumentException::class.java) { AndroidVaultAdmissionPolicy.parse(request) }
  }

  private fun snapshot(
    children: List<Map<String, Any?>>,
    preserved: List<String> = listOf(VAULT_ID),
    deleting: List<String> = emptyList(),
    selected: Map<String, Any?>? = children.firstOrNull(),
    accountType: String = "seed",
    managedChildren: List<Map<String, Any?>> = children,
    operational: List<Map<String, Any?>> = children.filter { it["vaultId"] !in deleting },
    occupied: List<String> = managedChildren.map { it["address"] as String }.distinct().sorted(),
  ): Map<String, Any?> = mapOf(
    "managedVaults" to preserved.map { vaultId ->
      val vaultChildren = managedChildren.filter { it["vaultId"] == vaultId }
      managed(
        vaultId,
        vaultChildren.firstOrNull()?.get("accountType") as? String ?: accountType,
        vaultId in deleting,
        vaultChildren,
      )
    },
    "operationalSigners" to operational,
    "selectedSigner" to selected,
    "preservedVaultIds" to preserved,
    "deletingVaultIds" to deleting,
    "occupiedAddresses" to occupied,
    "selectedChainAuthority" to mapOf(
      "chainId" to "eip155:1",
      "configFingerprint" to "0x${"12".repeat(32)}",
    ),
  )

  private fun managed(
    vaultId: String,
    accountType: String,
    deleting: Boolean,
    children: List<Map<String, Any?>>,
  ): Map<String, Any?> = mapOf(
    "vaultId" to vaultId,
    "accountType" to accountType,
    "deleting" to deleting,
    "admittedSigners" to children,
  )

  private fun seed(
    vaultId: String = VAULT_ID,
    address: String = "0x${"11".repeat(20)}",
    index: Int = 0,
    path: String = "m/44'/60'/0'/0/$index",
  ): Map<String, Any?> = mapOf(
    "vaultId" to vaultId,
    "accountType" to "seed",
    "address" to address,
    "derivationPath" to path,
  )

  private fun privateKey(
    address: String = "0x${"11".repeat(20)}",
  ): Map<String, Any?> = mapOf(
    "vaultId" to VAULT_ID,
    "accountType" to "private-key",
    "address" to address,
  )

  private fun Map<String, Any?>.signer() = AndroidAdmittedSigner(
    this["vaultId"] as String,
    this["accountType"] as String,
    this["address"] as String,
    this["derivationPath"] as String?,
  )

  private fun Map<String, Any?>.withManaged(managed: List<Map<String, Any?>>) = this + ("managedVaults" to managed)

  private fun Map<String, Any?>.withAuthority(chainId: String, fingerprint: String) =
    this + ("selectedChainAuthority" to mapOf("chainId" to chainId, "configFingerprint" to fingerprint))

  private companion object {
    const val VAULT_ID = "01010101010101010101010101010101"
  }
}
