package io.github.jorphex.wren.vault

import android.content.Context
import android.system.Os
import android.system.OsConstants
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.nio.ByteBuffer

internal enum class VaultStorageFailure {
  INVALID_VAULT_ID,
  INVALID_ENVELOPE,
  INVENTORY_FAILURE,
  IO_FAILURE,
}

internal sealed interface VaultEnvelopeRead {
  data class Found(val envelope: ByteBuffer) : VaultEnvelopeRead

  data object Missing : VaultEnvelopeRead

  data class Failed(val reason: VaultStorageFailure) : VaultEnvelopeRead
}

internal sealed interface VaultEnvelopeWrite {
  data object Stored : VaultEnvelopeWrite

  data class Failed(val reason: VaultStorageFailure) : VaultEnvelopeWrite
}

internal sealed interface VaultEnvelopeDeletion {
  data object Deleted : VaultEnvelopeDeletion

  data object Missing : VaultEnvelopeDeletion

  data class Failed(val reason: VaultStorageFailure) : VaultEnvelopeDeletion
}

/** The IDs with any AtomicFile artifact; contents are deliberately not opened during inventory. */
internal sealed interface VaultEnvelopeInventory {
  data class Found(val vaultIds: Set<String>) : VaultEnvelopeInventory

  data class Failed(val reason: VaultStorageFailure) : VaultEnvelopeInventory
}

/** Atomic, backup-excluded persistence for encrypted envelopes only. */
internal class AndroidVaultEnvelopeStore(context: Context) {
  private val directory = File(context.noBackupFilesDir, DIRECTORY_NAME)
  private val monitor = Any()

  fun read(vaultId: String): VaultEnvelopeRead =
    synchronized(monitor) {
      val file = resolve(vaultId) ?: return@synchronized VaultEnvelopeRead.Failed(
        VaultStorageFailure.INVALID_VAULT_ID,
      )
      val atomicFile = AtomicFile(file)
      try {
        atomicFile.openRead().use { stream ->
          val channel = stream.channel
          if (channel.size() != ENVELOPE_LENGTH.toLong()) {
            return@synchronized VaultEnvelopeRead.Failed(VaultStorageFailure.INVALID_ENVELOPE)
          }
          val envelope = ByteBuffer.allocateDirect(ENVELOPE_LENGTH)
          while (envelope.hasRemaining()) {
            if (channel.read(envelope) < 0) {
              return@synchronized VaultEnvelopeRead.Failed(VaultStorageFailure.INVALID_ENVELOPE)
            }
          }
          envelope.flip()
          if (!envelope.matchesVaultId(vaultId)) {
            return@synchronized VaultEnvelopeRead.Failed(VaultStorageFailure.INVALID_ENVELOPE)
          }
          VaultEnvelopeRead.Found(envelope)
        }
      } catch (_: FileNotFoundException) {
        VaultEnvelopeRead.Missing
      } catch (_: Exception) {
        VaultEnvelopeRead.Failed(VaultStorageFailure.IO_FAILURE)
      }
    }

  fun write(vaultId: String, envelope: ByteBuffer): VaultEnvelopeWrite =
    synchronized(monitor) {
      val file = resolve(vaultId) ?: return@synchronized VaultEnvelopeWrite.Failed(
        VaultStorageFailure.INVALID_VAULT_ID,
      )
      if (!envelope.isDirect || envelope.capacity() != ENVELOPE_LENGTH) {
        return@synchronized VaultEnvelopeWrite.Failed(VaultStorageFailure.INVALID_ENVELOPE)
      }
      if (!envelope.matchesVaultId(vaultId)) {
        return@synchronized VaultEnvelopeWrite.Failed(VaultStorageFailure.INVALID_ENVELOPE)
      }
      if ((!directory.exists() && !directory.mkdirs()) || !directory.isDirectory) {
        return@synchronized VaultEnvelopeWrite.Failed(VaultStorageFailure.IO_FAILURE)
      }

      val atomicFile = AtomicFile(file)
      var stream: FileOutputStream? = null
      try {
        val output = atomicFile.startWrite()
        stream = output
        val source = envelope.duplicate().apply {
          position(0)
          limit(ENVELOPE_LENGTH)
        }
        while (source.hasRemaining()) {
          output.channel.write(source)
        }
        atomicFile.finishWrite(output)
        stream = null
        VaultEnvelopeWrite.Stored
      } catch (_: Exception) {
        stream?.let(atomicFile::failWrite)
        VaultEnvelopeWrite.Failed(VaultStorageFailure.IO_FAILURE)
      }
    }

  fun inventory(): VaultEnvelopeInventory =
    synchronized(monitor) {
      try {
        if (!directory.exists()) return@synchronized VaultEnvelopeInventory.Found(emptySet())
        if (!directory.isDirectory) {
          return@synchronized VaultEnvelopeInventory.Failed(VaultStorageFailure.INVENTORY_FAILURE)
        }
        val files = directory.listFiles()
          ?: return@synchronized VaultEnvelopeInventory.Failed(VaultStorageFailure.INVENTORY_FAILURE)
        val entries = files.map { file ->
          val isVaultLike = AndroidVaultMaintenancePolicy.isVaultLikeArtifactName(file.name)
          AndroidVaultMaintenancePolicy.ArtifactEntry(
            name = file.name,
            // Unrelated entries are ignored without following or inspecting them.
            isRegularFile = !isVaultLike || OsConstants.S_ISREG(Os.lstat(file.path).st_mode),
          )
        }
        AndroidVaultMaintenancePolicy.inventoryArtifacts(entries, VAULT_ARTIFACT_PATTERN)
      } catch (_: Exception) {
        VaultEnvelopeInventory.Failed(VaultStorageFailure.INVENTORY_FAILURE)
      }
    }

  /** Removes one encrypted record; admission and ordering policy belongs to the coordinator. */
  fun delete(vaultId: String): VaultEnvelopeDeletion =
    synchronized(monitor) {
      val file = resolve(vaultId) ?: return@synchronized VaultEnvelopeDeletion.Failed(
        VaultStorageFailure.INVALID_VAULT_ID,
      )
      val backup = File(file.path + ".bak")
      val pending = File(file.path + ".new")
      if (!file.exists() && !backup.exists() && !pending.exists()) {
        return@synchronized VaultEnvelopeDeletion.Missing
      }
      try {
        AtomicFile(file).delete()
        if (file.exists() || backup.exists() || pending.exists()) {
          VaultEnvelopeDeletion.Failed(VaultStorageFailure.IO_FAILURE)
        } else {
          VaultEnvelopeDeletion.Deleted
        }
      } catch (_: Exception) {
        VaultEnvelopeDeletion.Failed(VaultStorageFailure.IO_FAILURE)
      }
    }

  private fun resolve(vaultId: String): File? {
    if (!VAULT_ID_PATTERN.matches(vaultId)) return null
    return File(directory, "$vaultId$FILE_SUFFIX")
  }

  internal companion object {
    const val ENVELOPE_LENGTH = 124
    const val DIRECTORY_NAME = "wren-vaults"
    const val FILE_SUFFIX = ".vault"
    val VAULT_ID_PATTERN = Regex("[0-9a-f]{32}")
    val VAULT_ARTIFACT_PATTERN = Regex("([0-9a-f]{32})\\.vault(?:\\.bak|\\.new)?")
  }
}

private fun ByteBuffer.matchesVaultId(expectedVaultId: String): Boolean {
  val aad = ByteBuffer.allocateDirect(44)
  val ciphertext = ByteBuffer.allocateDirect(64)
  val tag = ByteBuffer.allocateDirect(16)
  if (WrenCoreNative.parseEnvelope(this, aad, ciphertext, tag) != 0) return false

  val alphabet = "0123456789abcdef"
  val embeddedVaultId = buildString(32) {
    val source = aad.duplicate().apply {
      position(12)
      limit(28)
    }
    while (source.hasRemaining()) {
      val value = source.get().toInt() and 0xff
      append(alphabet[value ushr 4])
      append(alphabet[value and 0x0f])
    }
  }
  return embeddedVaultId == expectedVaultId
}
