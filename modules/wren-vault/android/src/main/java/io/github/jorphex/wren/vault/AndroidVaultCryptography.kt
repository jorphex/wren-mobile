package io.github.jorphex.wren.vault

import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import android.util.Log
import java.io.IOException
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal enum class VaultCryptoFailure {
  UNSUPPORTED_PLATFORM,
  DEVICE_NOT_SECURE,
  INVALID_VAULT_ID,
  INVALID_BUFFER,
  NATIVE_CORE_FAILURE,
  KEY_UNAVAILABLE,
  KEY_INVALIDATED,
  MALFORMED_KEY_ALIAS,
  AUTHENTICATION_REQUIRED,
  AUTHENTICATION_FAILED,
  CRYPTO_FAILURE,
}

internal sealed interface VaultKeyCreation {
  data class Created(val vaultId: String) : VaultKeyCreation

  data class Failed(val reason: VaultCryptoFailure) : VaultKeyCreation
}

internal enum class VaultKeyAuthenticationMode {
  LEGACY_CRYPTO,
  TIMED_PROMPT,
}

internal sealed interface VaultKeyAuthenticationLookup {
  data class Found(val mode: VaultKeyAuthenticationMode) : VaultKeyAuthenticationLookup

  data class Failed(val reason: VaultCryptoFailure) : VaultKeyAuthenticationLookup
}

internal sealed interface VaultKeyDeletion {
  data object Deleted : VaultKeyDeletion

  data object Missing : VaultKeyDeletion

  data class Failed(val reason: VaultCryptoFailure) : VaultKeyDeletion
}

/** A fail-closed inventory of only Wren's AndroidKeyStore aliases. */
internal sealed interface VaultKeyInventory {
  data class Found(val vaultIds: Set<String>) : VaultKeyInventory

  data class Failed(val reason: VaultCryptoFailure) : VaultKeyInventory
}

internal sealed interface VaultEncryptionPreparation {
  data class Ready(val operation: AndroidPreparedEncryption) : VaultEncryptionPreparation

  data class Failed(val reason: VaultCryptoFailure) : VaultEncryptionPreparation
}

internal sealed interface VaultDecryptionPreparation {
  data class Ready(val operation: AndroidPreparedDecryption) : VaultDecryptionPreparation

  data class Failed(val reason: VaultCryptoFailure) : VaultDecryptionPreparation
}

internal sealed interface VaultEncryptionResult {
  data class Encrypted(val envelope: ByteBuffer) : VaultEncryptionResult

  data class Failed(val reason: VaultCryptoFailure) : VaultEncryptionResult
}

internal sealed interface VaultDecryptionResult {
  data class Opened(val plaintext: AndroidVaultPlaintext) : VaultDecryptionResult

  data class Failed(val reason: VaultCryptoFailure) : VaultDecryptionResult
}

internal data class AndroidPreparedEncryption(
  val cipher: Cipher,
  internal val vaultId: ByteBuffer,
  internal val aad: ByteBuffer,
)

internal data class AndroidPreparedDecryption(
  val cipher: Cipher,
  internal val aad: ByteBuffer,
  internal val ciphertextAndTag: ByteBuffer,
)

/** A decrypted direct buffer that can be consumed once and is always cleared afterward. */
internal class AndroidVaultPlaintext internal constructor(private val bytes: ByteBuffer) :
  AutoCloseable {
  private var closed = false

  fun <T> consume(operation: (ByteBuffer) -> T): T {
    check(!closed) { "vault plaintext is already closed" }
    return try {
      operation(bytes.duplicate().fullView())
    } finally {
      close()
    }
  }

  override fun close() {
    if (closed) return
    closed = true
    wipeDirectBuffer(bytes)
  }
}

/** Android Keystore AES-GCM adapter. No method is exposed through the Expo module. */
internal object AndroidVaultCryptography {
  fun isSupported(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    return context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true
  }

  fun createKey(context: Context): VaultKeyCreation {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      return VaultKeyCreation.Failed(VaultCryptoFailure.UNSUPPORTED_PLATFORM)
    }
    if (context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure != true) {
      return VaultKeyCreation.Failed(VaultCryptoFailure.DEVICE_NOT_SECURE)
    }

    return try {
      val keyStore = loadKeyStore()
      repeat(MAX_ID_ATTEMPTS) {
        val vaultIdBuffer = ByteBuffer.allocateDirect(VAULT_ID_LENGTH)
        if (WrenCoreNative.generateVaultId(vaultIdBuffer) != CORE_OK) {
          return VaultKeyCreation.Failed(VaultCryptoFailure.NATIVE_CORE_FAILURE)
        }
        val vaultId = vaultIdBuffer.toLowerHex()
        val alias = timedAliasFor(vaultId)
        if (!keyStore.containsAlias(alias) && !keyStore.containsAlias(legacyAliasFor(vaultId))) {
          val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_NAME)
          val parameters = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
          )
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .setUserAuthenticationRequired(true)
            .setUserAuthenticationParameters(
              TIMED_AUTHENTICATION_SECONDS,
              KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
            )
            .build()
          generator.init(parameters)
          generator.generateKey()
          return VaultKeyCreation.Created(vaultId)
        }
      }
      VaultKeyCreation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: GeneralSecurityException) {
      VaultKeyCreation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: IOException) {
      VaultKeyCreation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: ProviderException) {
      VaultKeyCreation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }
  }

  fun authenticationMode(vaultId: String): VaultKeyAuthenticationLookup {
    if (!isValidVaultId(vaultId)) {
      return VaultKeyAuthenticationLookup.Failed(VaultCryptoFailure.INVALID_VAULT_ID)
    }
    return try {
      val keyStore = loadKeyStore()
      val hasTimed = keyStore.containsAlias(timedAliasFor(vaultId))
      val hasLegacy = keyStore.containsAlias(legacyAliasFor(vaultId))
      when {
        hasTimed && !hasLegacy -> VaultKeyAuthenticationLookup.Found(
          VaultKeyAuthenticationMode.TIMED_PROMPT,
        )
        hasLegacy && !hasTimed -> VaultKeyAuthenticationLookup.Found(
          VaultKeyAuthenticationMode.LEGACY_CRYPTO,
        )
        else -> VaultKeyAuthenticationLookup.Failed(VaultCryptoFailure.KEY_UNAVAILABLE)
      }
    } catch (_: GeneralSecurityException) {
      VaultKeyAuthenticationLookup.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: IOException) {
      VaultKeyAuthenticationLookup.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: ProviderException) {
      VaultKeyAuthenticationLookup.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }
  }

  fun prepareEncryption(vaultId: String): VaultEncryptionPreparation {
    val vaultIdBuffer = vaultId.toDirectVaultId()
      ?: return VaultEncryptionPreparation.Failed(VaultCryptoFailure.INVALID_VAULT_ID)
    return try {
      val key = loadKey(vaultId)
        ?: return VaultEncryptionPreparation.Failed(VaultCryptoFailure.KEY_UNAVAILABLE)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.ENCRYPT_MODE, key)
      val nonceBytes = cipher.iv
      if (nonceBytes.size != NONCE_LENGTH) {
        return VaultEncryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
      }
      val nonce = ByteBuffer.allocateDirect(NONCE_LENGTH).apply {
        put(nonceBytes)
        flip()
      }
      val aad = ByteBuffer.allocateDirect(AAD_LENGTH)
      if (WrenCoreNative.buildEnvelopeHeader(vaultIdBuffer, nonce, aad) != CORE_OK) {
        return VaultEncryptionPreparation.Failed(VaultCryptoFailure.NATIVE_CORE_FAILURE)
      }
      cipher.updateAAD(aad.duplicate().fullView())
      VaultEncryptionPreparation.Ready(
        AndroidPreparedEncryption(cipher, vaultIdBuffer, aad),
      )
    } catch (_: UserNotAuthenticatedException) {
      VaultEncryptionPreparation.Failed(VaultCryptoFailure.AUTHENTICATION_REQUIRED)
    } catch (_: KeyPermanentlyInvalidatedException) {
      VaultEncryptionPreparation.Failed(VaultCryptoFailure.KEY_INVALIDATED)
    } catch (_: GeneralSecurityException) {
      VaultEncryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: IOException) {
      VaultEncryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: ProviderException) {
      VaultEncryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }
  }

  /** Deletes one Wren wrapping key; record ordering policy belongs to the coordinator. */
  fun deleteKey(vaultId: String): VaultKeyDeletion {
    if (vaultId.toDirectVaultId() == null) {
      return VaultKeyDeletion.Failed(VaultCryptoFailure.INVALID_VAULT_ID)
    }
    return try {
      val keyStore = loadKeyStore()
      val aliases = listOf(timedAliasFor(vaultId), legacyAliasFor(vaultId))
      val present = aliases.filter(keyStore::containsAlias)
      if (present.isEmpty()) {
        VaultKeyDeletion.Missing
      } else {
        present.forEach(keyStore::deleteEntry)
        VaultKeyDeletion.Deleted
      }
    } catch (_: GeneralSecurityException) {
      VaultKeyDeletion.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: IOException) {
      VaultKeyDeletion.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: ProviderException) {
      VaultKeyDeletion.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }
  }

  fun inventoryKeys(): VaultKeyInventory =
    try {
      val vaultIds = buildSet {
        val aliases = loadKeyStore().aliases()
        while (aliases.hasMoreElements()) {
          val alias = aliases.nextElement()
          val prefix = when {
            alias.startsWith(TIMED_KEY_ALIAS_PREFIX) -> TIMED_KEY_ALIAS_PREFIX
            alias.startsWith(LEGACY_KEY_ALIAS_PREFIX) -> LEGACY_KEY_ALIAS_PREFIX
            else -> continue
          }
          val vaultId = alias.removePrefix(prefix)
          if (!isValidVaultId(vaultId)) {
            return VaultKeyInventory.Failed(VaultCryptoFailure.MALFORMED_KEY_ALIAS)
          }
          add(vaultId)
        }
      }
      VaultKeyInventory.Found(vaultIds)
    } catch (_: Exception) {
      // Reconciliation must never infer an empty inventory from a KeyStore failure.
      VaultKeyInventory.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }

  fun finishEncryption(
    prepared: AndroidPreparedEncryption,
    plaintext: ByteBuffer,
  ): VaultEncryptionResult {
    if (!plaintext.isExactDirect(PLAINTEXT_LENGTH)) {
      wipeDirectBuffer(plaintext)
      return VaultEncryptionResult.Failed(VaultCryptoFailure.INVALID_BUFFER)
    }
    return try {
      val ciphertextAndTag = ByteBuffer.allocateDirect(CIPHERTEXT_AND_TAG_LENGTH)
      val written = prepared.cipher.doFinal(plaintext.duplicate().fullView(), ciphertextAndTag)
      if (written != CIPHERTEXT_AND_TAG_LENGTH) {
        return VaultEncryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
      }
      ciphertextAndTag.flip()
      val ciphertext = ciphertextAndTag.sliceRange(0, CIPHERTEXT_LENGTH)
      val tag = ciphertextAndTag.sliceRange(CIPHERTEXT_LENGTH, CIPHERTEXT_AND_TAG_LENGTH)
      val envelope = ByteBuffer.allocateDirect(ENVELOPE_LENGTH)
      if (WrenCoreNative.joinEnvelope(prepared.aad, ciphertext, tag, envelope) != CORE_OK) {
        VaultEncryptionResult.Failed(VaultCryptoFailure.NATIVE_CORE_FAILURE)
      } else {
        envelope.position(0)
        envelope.limit(ENVELOPE_LENGTH)
        VaultEncryptionResult.Encrypted(envelope)
      }
    } catch (_: UserNotAuthenticatedException) {
      VaultEncryptionResult.Failed(VaultCryptoFailure.AUTHENTICATION_REQUIRED)
    } catch (_: KeyPermanentlyInvalidatedException) {
      VaultEncryptionResult.Failed(VaultCryptoFailure.KEY_INVALIDATED)
    } catch (error: GeneralSecurityException) {
      qualificationDiagnostic("finish encryption", error)
      VaultEncryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (error: IllegalStateException) {
      qualificationDiagnostic("finish encryption", error)
      VaultEncryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (error: ProviderException) {
      qualificationDiagnostic("finish encryption", error)
      VaultEncryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } finally {
      wipeDirectBuffer(plaintext)
    }
  }

  private fun qualificationDiagnostic(stage: String, error: Throwable) {
    if (BuildConfig.WREN_QUALIFICATION_BUILD) {
      Log.w("WrenVaultCrypto", "$stage failed: ${error.javaClass.simpleName}")
    }
  }

  fun prepareDecryption(envelope: ByteBuffer): VaultDecryptionPreparation {
    if (!envelope.isExactDirect(ENVELOPE_LENGTH)) {
      return VaultDecryptionPreparation.Failed(VaultCryptoFailure.INVALID_BUFFER)
    }
    return try {
      val aad = ByteBuffer.allocateDirect(AAD_LENGTH)
      val ciphertext = ByteBuffer.allocateDirect(CIPHERTEXT_LENGTH)
      val tag = ByteBuffer.allocateDirect(TAG_LENGTH)
      if (WrenCoreNative.parseEnvelope(envelope, aad, ciphertext, tag) != CORE_OK) {
        return VaultDecryptionPreparation.Failed(VaultCryptoFailure.NATIVE_CORE_FAILURE)
      }
      val vaultId = aad.sliceRange(VAULT_ID_OFFSET, VAULT_ID_OFFSET + VAULT_ID_LENGTH).toLowerHex()
      val key = loadKey(vaultId)
        ?: return VaultDecryptionPreparation.Failed(VaultCryptoFailure.KEY_UNAVAILABLE)
      val nonce = aad.sliceRange(NONCE_OFFSET, NONCE_OFFSET + NONCE_LENGTH).toByteArrayPublic()
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, nonce))
      cipher.updateAAD(aad.duplicate().fullView())
      val ciphertextAndTag = ByteBuffer.allocateDirect(CIPHERTEXT_AND_TAG_LENGTH).apply {
        put(ciphertext.duplicate().fullView())
        put(tag.duplicate().fullView())
        flip()
      }
      VaultDecryptionPreparation.Ready(
        AndroidPreparedDecryption(cipher, aad, ciphertextAndTag),
      )
    } catch (error: UserNotAuthenticatedException) {
      qualificationDiagnostic("prepare decryption", error)
      VaultDecryptionPreparation.Failed(VaultCryptoFailure.AUTHENTICATION_REQUIRED)
    } catch (_: KeyPermanentlyInvalidatedException) {
      VaultDecryptionPreparation.Failed(VaultCryptoFailure.KEY_INVALIDATED)
    } catch (_: GeneralSecurityException) {
      VaultDecryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: IOException) {
      VaultDecryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: ProviderException) {
      VaultDecryptionPreparation.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }
  }

  fun finishDecryption(prepared: AndroidPreparedDecryption): VaultDecryptionResult {
    val plaintext = ByteBuffer.allocateDirect(PLAINTEXT_LENGTH)
    return try {
      val written = prepared.cipher.doFinal(
        prepared.ciphertextAndTag.duplicate().fullView(),
        plaintext,
      )
      if (written != PLAINTEXT_LENGTH) {
        wipeDirectBuffer(plaintext)
        VaultDecryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
      } else {
        plaintext.flip()
        VaultDecryptionResult.Opened(AndroidVaultPlaintext(plaintext))
      }
    } catch (_: AEADBadTagException) {
      wipeDirectBuffer(plaintext)
      VaultDecryptionResult.Failed(VaultCryptoFailure.AUTHENTICATION_FAILED)
    } catch (_: UserNotAuthenticatedException) {
      wipeDirectBuffer(plaintext)
      VaultDecryptionResult.Failed(VaultCryptoFailure.AUTHENTICATION_REQUIRED)
    } catch (_: KeyPermanentlyInvalidatedException) {
      wipeDirectBuffer(plaintext)
      VaultDecryptionResult.Failed(VaultCryptoFailure.KEY_INVALIDATED)
    } catch (_: GeneralSecurityException) {
      wipeDirectBuffer(plaintext)
      VaultDecryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: IllegalStateException) {
      wipeDirectBuffer(plaintext)
      VaultDecryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    } catch (_: ProviderException) {
      wipeDirectBuffer(plaintext)
      VaultDecryptionResult.Failed(VaultCryptoFailure.CRYPTO_FAILURE)
    }
  }

  private fun loadKey(vaultId: String): SecretKey? {
    val keyStore = loadKeyStore()
    val timed = keyStore.getKey(timedAliasFor(vaultId), null) as? SecretKey
    val legacy = keyStore.getKey(legacyAliasFor(vaultId), null) as? SecretKey
    return if (timed != null && legacy != null) null else timed ?: legacy
  }

  private fun loadKeyStore(): KeyStore = KeyStore.getInstance(KEYSTORE_NAME).apply { load(null) }

  private fun timedAliasFor(vaultId: String) = "$TIMED_KEY_ALIAS_PREFIX$vaultId"

  private fun legacyAliasFor(vaultId: String) = "$LEGACY_KEY_ALIAS_PREFIX$vaultId"

  fun isValidVaultId(vaultId: String): Boolean = VAULT_ID_PATTERN.matches(vaultId)

  private const val KEYSTORE_NAME = "AndroidKeyStore"
  private const val LEGACY_KEY_ALIAS_PREFIX = "wren.vault.v1."
  private const val TIMED_KEY_ALIAS_PREFIX = "wren.vault.v2."
  private const val TIMED_AUTHENTICATION_SECONDS = 15
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val CORE_OK = 0
  private const val MAX_ID_ATTEMPTS = 4
  private const val VAULT_ID_LENGTH = 16
  private const val PLAINTEXT_LENGTH = 64
  private const val AAD_LENGTH = 44
  private const val CIPHERTEXT_LENGTH = 64
  private const val TAG_LENGTH = 16
  private const val CIPHERTEXT_AND_TAG_LENGTH = CIPHERTEXT_LENGTH + TAG_LENGTH
  private const val ENVELOPE_LENGTH = 124
  private const val NONCE_LENGTH = 12
  private const val TAG_BITS = 128
  private const val VAULT_ID_OFFSET = 12
  private const val NONCE_OFFSET = 28
  private val VAULT_ID_PATTERN = Regex("[0-9a-f]{32}")
}

private fun ByteBuffer.isExactDirect(expectedCapacity: Int): Boolean =
  isDirect && !isReadOnly && capacity() == expectedCapacity

private fun ByteBuffer.fullView(): ByteBuffer = apply {
  position(0)
  limit(capacity())
}

private fun ByteBuffer.sliceRange(start: Int, end: Int): ByteBuffer =
  duplicate().apply {
    position(start)
    limit(end)
  }.slice()

private fun ByteBuffer.toLowerHex(): String {
  val alphabet = "0123456789abcdef"
  val source = duplicate().fullView()
  return buildString(source.remaining() * 2) {
    while (source.hasRemaining()) {
      val value = source.get().toInt() and 0xff
      append(alphabet[value ushr 4])
      append(alphabet[value and 0x0f])
    }
  }
}

private fun String.toDirectVaultId(): ByteBuffer? {
  if (length != 32 || any { it !in '0'..'9' && it !in 'a'..'f' }) return null
  return ByteBuffer.allocateDirect(16).apply {
    for (index in 0 until 16) {
      val high = this@toDirectVaultId[index * 2].digitToInt(16)
      val low = this@toDirectVaultId[index * 2 + 1].digitToInt(16)
      put(((high shl 4) or low).toByte())
    }
    flip()
  }
}

private fun ByteBuffer.toByteArrayPublic(): ByteArray {
  val source = duplicate().fullView()
  val output = ByteArray(source.remaining())
  source.get(output)
  return output
}

private fun wipeDirectBuffer(buffer: ByteBuffer) {
  if (buffer.isDirect && buffer.capacity() in 1..4096) {
    if (WrenCoreNative.wipeSecret(buffer) == 0) return
  }
  if (buffer.isReadOnly) return
  for (index in 0 until buffer.capacity()) {
    buffer.put(index, 0.toByte())
  }
}
