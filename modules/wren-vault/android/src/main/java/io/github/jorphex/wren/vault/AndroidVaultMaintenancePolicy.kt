package io.github.jorphex.wren.vault

/**
 * Pure maintenance policy invoked while [AndroidVaultCoordinator] owns its serialized state.
 * Ports keep ordering and failure behavior JVM-testable without weakening coordinator lifecycle
 * ownership or touching AndroidKeyStore/AtomicFile from tests.
 */
internal object AndroidVaultMaintenancePolicy {
  internal data class ArtifactEntry(val name: String, val isRegularFile: Boolean)

  fun isVaultLikeArtifactName(name: String): Boolean = name.contains(".vault", ignoreCase = true)

  /**
   * Classifies the dedicated vault directory without ignoring ambiguous Wren-owned names.
   * An uncertain inventory must fail before reconciliation can delete any key.
   */
  fun inventoryArtifacts(
    entries: Iterable<ArtifactEntry>,
    artifactPattern: Regex,
  ): VaultEnvelopeInventory {
    val vaultIds = linkedSetOf<String>()
    for (entry in entries) {
      val match = artifactPattern.matchEntire(entry.name)
      if (match == null) {
        if (isVaultLikeArtifactName(entry.name)) {
          return VaultEnvelopeInventory.Failed(VaultStorageFailure.INVALID_VAULT_ID)
        }
        continue
      }
      if (!entry.isRegularFile) {
        return VaultEnvelopeInventory.Failed(VaultStorageFailure.INVALID_ENVELOPE)
      }
      vaultIds += match.groupValues[1]
    }
    return VaultEnvelopeInventory.Found(vaultIds)
  }

  fun deleteVault(
    vaultId: String,
    deleteEnvelope: (String) -> VaultEnvelopeDeletion,
    deleteKey: (String) -> VaultKeyDeletion,
  ): AndroidVaultDeleteResult {
    val recordExisted = when (val deletion = deleteEnvelope(vaultId)) {
      is VaultEnvelopeDeletion.Failed -> return AndroidVaultDeleteResult.Failed(
        AndroidVaultCoordinatorFailure.Storage(deletion.reason),
      )
      VaultEnvelopeDeletion.Deleted -> true
      VaultEnvelopeDeletion.Missing -> false
    }
    return when (val keyDeletion = deleteKey(vaultId)) {
      is VaultKeyDeletion.Failed -> AndroidVaultDeleteResult.Failed(
        AndroidVaultCoordinatorFailure.Crypto(keyDeletion.reason),
      )
      VaultKeyDeletion.Deleted -> AndroidVaultDeleteResult.Deleted
      VaultKeyDeletion.Missing -> if (recordExisted) {
        AndroidVaultDeleteResult.Deleted
      } else {
        AndroidVaultDeleteResult.Missing
      }
    }
  }

  fun reconcile(
    admittedVaultIds: Set<String>,
    isValidVaultId: (String) -> Boolean,
    inventoryArtifacts: () -> VaultEnvelopeInventory,
    inventoryKeys: () -> VaultKeyInventory,
    readEnvelope: (String) -> VaultEnvelopeRead,
    deleteKey: (String) -> VaultKeyDeletion,
  ): AndroidVaultReconciliationResult {
    val admitted = admittedVaultIds.toSet()
    for (vaultId in admitted) {
      if (!isValidVaultId(vaultId)) {
        return AndroidVaultReconciliationResult.Failed(
          AndroidVaultReconciliationFailure.InvalidAdmittedVaultId(vaultId),
        )
      }
    }
    val artifacts = when (val inventory = inventoryArtifacts()) {
      is VaultEnvelopeInventory.Failed -> return AndroidVaultReconciliationResult.Failed(
        AndroidVaultReconciliationFailure.Storage(inventory.reason),
      )
      is VaultEnvelopeInventory.Found -> inventory.vaultIds
    }
    val keys = when (val inventory = inventoryKeys()) {
      is VaultKeyInventory.Failed -> return AndroidVaultReconciliationResult.Failed(
        AndroidVaultReconciliationFailure.Crypto(inventory.reason),
      )
      is VaultKeyInventory.Found -> inventory.vaultIds
    }
    val keyOnly = keys - artifacts
    val artifactBackedUnadmitted = (keys intersect artifacts) - admitted
    val recoverable = linkedSetOf<String>()
    for (vaultId in artifactBackedUnadmitted.sorted()) {
      when (val read = readEnvelope(vaultId)) {
        is VaultEnvelopeRead.Found -> recoverable += vaultId
        VaultEnvelopeRead.Missing -> Unit
        is VaultEnvelopeRead.Failed -> return AndroidVaultReconciliationResult.Failed(
          AndroidVaultReconciliationFailure.Storage(read.reason),
        )
      }
    }
    val deleted = linkedSetOf<String>()
    for (vaultId in (keyOnly - admitted).sorted()) {
      when (val deletion = deleteKey(vaultId)) {
        is VaultKeyDeletion.Failed -> return AndroidVaultReconciliationResult.Failed(
          AndroidVaultReconciliationFailure.KeyDeletion(vaultId, deletion.reason),
        )
        VaultKeyDeletion.Deleted,
        VaultKeyDeletion.Missing -> deleted += vaultId
      }
    }
    return AndroidVaultReconciliationResult.Reconciled(
      AndroidVaultReconciliationReport(
        admittedVaultIds = admitted,
        envelopeArtifactVaultIds = artifacts,
        keyVaultIds = keys,
        deletedKeyOnlyVaultIds = deleted,
        preservedArtifactBackedUnadmittedVaultIds = artifactBackedUnadmitted,
        recoverableCompleteUnadmittedVaultIds = recoverable,
        preservedEnvelopeOnlyVaultIds = artifacts - keys,
        preservedAdmittedKeyOnlyVaultIds = keyOnly intersect admitted,
      ),
    )
  }
}
