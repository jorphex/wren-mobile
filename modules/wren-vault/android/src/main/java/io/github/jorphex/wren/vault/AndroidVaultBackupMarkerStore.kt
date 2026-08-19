package io.github.jorphex.wren.vault

import android.content.Context
import android.util.AtomicFile
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets

/**
 * Owns only the durable, non-secret acknowledgement that a seed backup was verified. Markers live
 * under noBackupFilesDir and are never exposed to JavaScript for mutation. Missing, malformed, or
 * unreadable files are deliberately treated as unverified; uncertain evidence is never deleted.
 */
internal class AndroidVaultBackupMarkerStore(context: Context) {
  private val directory = File(context.noBackupFilesDir, DIRECTORY_NAME)
  private val monitor = Any()

  fun isVerified(vaultId: String): Boolean = synchronized(monitor) {
    val file = resolve(vaultId) ?: return@synchronized false
    try {
      val expected = content(vaultId)
      AtomicFile(file).openRead().use { input ->
        val actual = ByteArray(expected.size)
        var offset = 0
        while (offset < actual.size) {
          val read = input.read(actual, offset, actual.size - offset)
          if (read <= 0) return@use false
          offset += read
        }
        input.read() == -1 && actual.contentEquals(expected)
      }
    } catch (_: FileNotFoundException) {
      false
    } catch (_: Exception) {
      false
    }
  }

  fun markVerified(vaultId: String): Boolean = synchronized(monitor) {
    val file = resolve(vaultId) ?: return@synchronized false
    if ((!directory.exists() && !directory.mkdirs()) || !directory.isDirectory) {
      return@synchronized false
    }
    val atomic = AtomicFile(file)
    var output: FileOutputStream? = null
    try {
      val stream = atomic.startWrite()
      output = stream
      stream.write(content(vaultId))
      stream.fd.sync()
      atomic.finishWrite(stream)
      output = null
      true
    } catch (_: Exception) {
      output?.let(atomic::failWrite)
      false
    }
  }

  /**
   * A verified-backup marker is never authority to recover a vault, so failure to remove an
   * orphan marker cannot roll back a successful vault deletion. AtomicFile removes its owned
   * base/backup/new artifacts together.
   */
  fun delete(vaultId: String): Boolean = synchronized(monitor) {
    val file = resolve(vaultId) ?: return@synchronized false
    try {
      AtomicFile(file).delete()
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun resolve(vaultId: String): File? =
    if (AndroidVaultCryptography.isValidVaultId(vaultId)) File(directory, "$vaultId$SUFFIX") else null

  private fun content(vaultId: String): ByteArray =
    "$VERSION\n$vaultId\n".toByteArray(StandardCharsets.US_ASCII)

  private companion object {
    const val DIRECTORY_NAME = "wren-vault-backups"
    const val SUFFIX = ".verified"
    const val VERSION = "wren-seed-backup-v1"
  }
}
