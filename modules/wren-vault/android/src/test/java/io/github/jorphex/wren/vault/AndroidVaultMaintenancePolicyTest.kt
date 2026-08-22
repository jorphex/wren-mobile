package io.github.jorphex.wren.vault

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidVaultMaintenancePolicyTest {
  @Test fun `create admission requires a current published reconciliation and preserves recovery priority`() {
    assertEquals(
      AndroidSecretFlowCreateAdmission.RECONCILIATION_REQUIRED,
      AndroidSecretFlowCreateAdmissionPolicy.evaluate(false, false, emptySet()),
    )
    assertEquals(
      AndroidSecretFlowCreateAdmission.RECONCILIATION_REQUIRED,
      AndroidSecretFlowCreateAdmissionPolicy.evaluate(false, true, setOf(id(1))),
    )
    assertEquals(
      AndroidSecretFlowCreateAdmission.MAINTENANCE_REQUIRED,
      AndroidSecretFlowCreateAdmissionPolicy.evaluate(true, true, emptySet()),
    )
    assertEquals(
      AndroidSecretFlowCreateAdmission.RECOVERY_REQUIRED,
      AndroidSecretFlowCreateAdmissionPolicy.evaluate(true, false, setOf(id(1))),
    )
    assertEquals(
      AndroidSecretFlowCreateAdmission.ALLOW,
      AndroidSecretFlowCreateAdmissionPolicy.evaluate(true, false, emptySet()),
    )
  }

  @Test fun `maintenance state blocks until successful reconciliation and relatches on key deletion failure`() {
    val maintenance = AndroidVaultMaintenanceState()
    val failed = AndroidVaultReconciliationResult.Failed(
      AndroidVaultReconciliationFailure.KeyDeletion(
        id(1),
        VaultCryptoFailure.CRYPTO_FAILURE,
      ),
    )
    maintenance.recordReconciliation(failed)
    assertTrue(maintenance.isRequired())

    maintenance.recordReconciliation(
      AndroidVaultReconciliationResult.Reconciled(
        AndroidVaultReconciliationReport(
          admittedVaultIds = emptySet(),
          envelopeArtifactVaultIds = setOf(id(1)),
          keyVaultIds = setOf(id(1)),
          deletedKeyOnlyVaultIds = emptySet(),
          preservedArtifactBackedUnadmittedVaultIds = setOf(id(1)),
          recoverableCompleteUnadmittedVaultIds = setOf(id(1)),
          preservedEnvelopeOnlyVaultIds = emptySet(),
          preservedAdmittedKeyOnlyVaultIds = emptySet(),
        ),
      ),
    )
    assertTrue(!maintenance.isRequired())

    maintenance.recordDeletion(
      AndroidVaultDeleteResult.Failed(
        AndroidVaultCoordinatorFailure.Crypto(VaultCryptoFailure.CRYPTO_FAILURE),
      ),
    )
    assertTrue(maintenance.isRequired())
  }

  @Test fun `artifact inventory retains vault backup and new atomic artifacts`() {
    val inventory = inventory(
      listOf(
        artifact("${id(1)}.vault"),
        artifact("${id(2)}.vault.bak"),
        artifact("${id(3)}.vault.new"),
        artifact("not-a-wren-artifact", isRegularFile = false),
      ),
    ) as VaultEnvelopeInventory.Found
    assertEquals(
      setOf(id(1), id(2), id(3)),
      inventory.vaultIds,
    )
  }

  @Test fun `malformed vault-like artifact fails reconciliation before key inventory or deletion`() {
    val malformedNames = listOf(
      "${id(1)}.vault.tmp",
      "INVALID.vault",
      "${id(10).uppercase()}.vault.new",
      "${id(2)}.VAULT",
    )
    for (name in malformedNames) {
      var keyCalls = 0
      val inventory = inventory(listOf(artifact(name)))
      assertTrue(inventory is VaultEnvelopeInventory.Failed)
      val result = AndroidVaultMaintenancePolicy.reconcile(
        emptySet(), ::valid, { inventory },
        { keyCalls += 1; VaultKeyInventory.Found(setOf(id(1))) },
        { VaultEnvelopeRead.Missing },
        { keyCalls += 1; VaultKeyDeletion.Deleted },
      )
      assertTrue(result is AndroidVaultReconciliationResult.Failed)
      assertEquals(0, keyCalls)
    }
  }

  @Test fun `non-regular owned artifact fails reconciliation before key inventory or deletion`() {
    var keyCalls = 0
    val inventory = inventory(
      listOf(artifact("${id(1)}.vault.bak", isRegularFile = false)),
    )
    assertTrue(inventory is VaultEnvelopeInventory.Failed)
    val result = AndroidVaultMaintenancePolicy.reconcile(
      emptySet(), ::valid, { inventory },
      { keyCalls += 1; VaultKeyInventory.Found(setOf(id(1))) },
      { VaultEnvelopeRead.Missing },
      { keyCalls += 1; VaultKeyDeletion.Deleted },
    )
    assertTrue(result is AndroidVaultReconciliationResult.Failed)
    assertEquals(0, keyCalls)
  }

  @Test fun `envelope delete failure never calls key deletion`() {
    var keyCalls = 0
    val result = AndroidVaultMaintenancePolicy.deleteVault(
      id(1),
      { VaultEnvelopeDeletion.Failed(VaultStorageFailure.IO_FAILURE) },
      { keyCalls += 1; VaultKeyDeletion.Deleted },
    )
    assertTrue(result is AndroidVaultDeleteResult.Failed)
    assertEquals(0, keyCalls)
  }

  @Test fun `delete maps envelope and key missing states`() {
    assertEquals(
      AndroidVaultDeleteResult.Missing,
      AndroidVaultMaintenancePolicy.deleteVault(id(1), { VaultEnvelopeDeletion.Missing }, { VaultKeyDeletion.Missing }),
    )
    assertEquals(
      AndroidVaultDeleteResult.Deleted,
      AndroidVaultMaintenancePolicy.deleteVault(id(1), { VaultEnvelopeDeletion.Deleted }, { VaultKeyDeletion.Missing }),
    )
  }

  @Test fun `key failure propagates after envelope deletion`() {
    val result = AndroidVaultMaintenancePolicy.deleteVault(
      id(1),
      { VaultEnvelopeDeletion.Deleted },
      { VaultKeyDeletion.Failed(VaultCryptoFailure.CRYPTO_FAILURE) },
    )
    assertTrue(result is AndroidVaultDeleteResult.Failed)
  }

  @Test fun `invalid admitted id performs no inventories or deletes`() {
    var calls = 0
    val result = AndroidVaultMaintenancePolicy.reconcile(
      setOf("not-an-id"), { it.length == 32 },
      { calls += 1; VaultEnvelopeInventory.Found(emptySet()) },
      { calls += 1; VaultKeyInventory.Found(emptySet()) },
      { VaultEnvelopeRead.Missing },
      { calls += 1; VaultKeyDeletion.Deleted },
    )
    assertTrue(result is AndroidVaultReconciliationResult.Failed)
    assertEquals(0, calls)
  }

  @Test fun `inventory failures perform no deletes`() {
    var deletes = 0
    val envelopeFailure = AndroidVaultMaintenancePolicy.reconcile(
      emptySet(), ::valid, { VaultEnvelopeInventory.Failed(VaultStorageFailure.IO_FAILURE) },
      { VaultKeyInventory.Found(setOf(id(1))) }, { VaultEnvelopeRead.Missing },
      { deletes += 1; VaultKeyDeletion.Deleted },
    )
    assertTrue(envelopeFailure is AndroidVaultReconciliationResult.Failed)
    val keyFailure = AndroidVaultMaintenancePolicy.reconcile(
      emptySet(), ::valid, { VaultEnvelopeInventory.Found(emptySet()) },
      { VaultKeyInventory.Failed(VaultCryptoFailure.CRYPTO_FAILURE) }, { VaultEnvelopeRead.Missing },
      { deletes += 1; VaultKeyDeletion.Deleted },
    )
    assertTrue(keyFailure is AndroidVaultReconciliationResult.Failed)
    assertEquals(0, deletes)
  }

  @Test fun `reconciliation deletes only unadmitted key-only ids in sorted order and preserves artifacts`() {
    val calls = mutableListOf<String>()
    val result = AndroidVaultMaintenancePolicy.reconcile(
      setOf(id(4)), ::valid,
      // AndroidVaultEnvelopeStore folds .vault, .vault.bak, and .vault.new into
      // this artifact set. A .new-only artifact must preserve its matching key.
      { VaultEnvelopeInventory.Found(setOf(id(1), id(3), id(5))) },
      { VaultKeyInventory.Found(setOf(id(1), id(2), id(3), id(4), id(6))) },
      { vaultId ->
        if (vaultId == id(3)) VaultEnvelopeRead.Missing // .new-only is not openable/recoverable.
        else VaultEnvelopeRead.Found(ByteBuffer.allocateDirect(124))
      },
      { vaultId -> calls += vaultId; VaultKeyDeletion.Deleted },
    ) as AndroidVaultReconciliationResult.Reconciled
    assertEquals(listOf(id(2), id(6)), calls)
    assertEquals(setOf(id(1), id(3)), result.report.preservedArtifactBackedUnadmittedVaultIds)
    assertEquals(setOf(id(1)), result.report.recoverableCompleteUnadmittedVaultIds)
    assertEquals(setOf(id(5)), result.report.preservedEnvelopeOnlyVaultIds)
    assertEquals(setOf(id(4)), result.report.preservedAdmittedKeyOnlyVaultIds)
  }

  @Test fun `reconciliation stops at first key deletion failure`() {
    val calls = mutableListOf<String>()
    val result = AndroidVaultMaintenancePolicy.reconcile(
      emptySet(), ::valid, { VaultEnvelopeInventory.Found(emptySet()) },
      { VaultKeyInventory.Found(setOf(id(2), id(1), id(3))) }, { VaultEnvelopeRead.Missing },
      { vaultId ->
        calls += vaultId
        if (vaultId == id(2)) VaultKeyDeletion.Failed(VaultCryptoFailure.CRYPTO_FAILURE) else VaultKeyDeletion.Deleted
      },
    )
    assertTrue(result is AndroidVaultReconciliationResult.Failed)
    assertEquals(listOf(id(1), id(2)), calls)
  }

  private fun id(value: Int): String = value.toString(16).padStart(32, '0')
  private fun valid(value: String): Boolean = value.matches(Regex("[0-9a-f]{32}"))
  private fun inventory(
    entries: Iterable<AndroidVaultMaintenancePolicy.ArtifactEntry>,
  ): VaultEnvelopeInventory = AndroidVaultMaintenancePolicy.inventoryArtifacts(
    entries,
    AndroidVaultEnvelopeStore.VAULT_ARTIFACT_PATTERN,
  )
  private fun artifact(
    name: String,
    isRegularFile: Boolean = true,
  ): AndroidVaultMaintenancePolicy.ArtifactEntry =
    AndroidVaultMaintenancePolicy.ArtifactEntry(name, isRegularFile)
}
