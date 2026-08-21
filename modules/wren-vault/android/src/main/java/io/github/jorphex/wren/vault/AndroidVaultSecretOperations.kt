package io.github.jorphex.wren.vault

import java.nio.ByteBuffer

internal data class AndroidNativeCoreFailure(val status: Int)

internal sealed interface AndroidVaultPlaintextResult {
  data class Ready(val plaintext: AndroidVaultPlaintext) : AndroidVaultPlaintextResult

  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidVaultPlaintextResult
}

internal sealed interface AndroidVaultPublicBytesResult {
  data class Ready(val bytes: ByteBuffer) : AndroidVaultPublicBytesResult

  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidVaultPublicBytesResult
}

internal sealed interface AndroidVaultRecoveryResult {
  data class Ready(val secret: AndroidNativeSecret) : AndroidVaultRecoveryResult

  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidVaultRecoveryResult
}

internal sealed interface AndroidWeb3KeystoreImportResult {
  data class Ready(val plaintext: AndroidVaultPlaintext, val address: ByteBuffer) :
    AndroidWeb3KeystoreImportResult
  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidWeb3KeystoreImportResult
}

/** A one-shot native recovery buffer that wipes its full capacity after consumption. */
internal class AndroidNativeSecret internal constructor(
  private val bytes: ByteBuffer,
  val length: Int,
) : AutoCloseable {
  private var closed = false

  fun <T> consume(operation: (ByteBuffer) -> T): T {
    check(!closed) { "native secret is already closed" }
    return try {
      operation(bytes.duplicate().apply {
        position(0)
        limit(length)
      })
    } finally {
      close()
    }
  }

  override fun close() {
    if (closed) return
    closed = true
    wipeNativeSecret(bytes)
  }
}

/** Exact-capacity, direct-buffer access to Rust secret operations for native-owned views only. */
internal object AndroidVaultSecretOperations {
  fun importWeb3Keystore(
    keystoreJson: ByteBuffer,
    password: ByteBuffer,
  ): AndroidWeb3KeystoreImportResult {
    val plaintext = ByteBuffer.allocateDirect(PLAINTEXT_LENGTH)
    val address = ByteBuffer.allocateDirect(EVM_ADDRESS_LENGTH)
    val status = try {
      if (
        !keystoreJson.isMutableDirect(1, MAX_WEB3_KEYSTORE_LENGTH) ||
        !password.isMutableDirect(1, MAX_WEB3_KEYSTORE_PASSWORD_LENGTH)
      ) {
        CORE_INVALID_ARGUMENT
      } else {
        WrenCoreNative.importWeb3KeystoreV3(keystoreJson, password, plaintext, address)
      }
    } finally {
      // Rust wipes both inputs on every valid direct-buffer call. These calls cover local
      // validation/JNI failures as well and never retain a second copy.
      wipeNativeSecret(keystoreJson)
      wipeNativeSecret(password)
    }
    if (status != CORE_OK) {
      wipeNativeSecret(plaintext)
      wipeNativeSecret(address)
      return AndroidWeb3KeystoreImportResult.Failed(AndroidNativeCoreFailure(status))
    }
    plaintext.position(0); plaintext.limit(PLAINTEXT_LENGTH)
    address.position(0); address.limit(EVM_ADDRESS_LENGTH)
    return AndroidWeb3KeystoreImportResult.Ready(AndroidVaultPlaintext(plaintext), address)
  }

  fun generatePrivateKey(): AndroidGeneratedPrivateKeyResult {
    val privateKey = ByteBuffer.allocateDirect(PRIVATE_KEY_LENGTH)
    val status = WrenCoreNative.generatePrivateKey(privateKey)
    return if (status == CORE_OK) {
      privateKey.position(0)
      privateKey.limit(PRIVATE_KEY_LENGTH)
      AndroidGeneratedPrivateKeyResult.Ready(AndroidGeneratedPrivateKey(privateKey))
    } else {
      wipeNativeSecret(privateKey)
      AndroidGeneratedPrivateKeyResult.Failed(AndroidNativeCoreFailure(status))
    }
  }

  fun generateMnemonic(wordCount: Int): AndroidVaultPlaintextResult {
    val plaintext = ByteBuffer.allocateDirect(PLAINTEXT_LENGTH)
    val status = if (wordCount == 12 || wordCount == 24) {
      WrenCoreNative.generateMnemonic(wordCount, plaintext)
    } else {
      CORE_INVALID_ARGUMENT
    }
    return plaintextResult(status, plaintext)
  }

  fun encodeMnemonic(phrase: ByteBuffer): AndroidVaultPlaintextResult {
    val plaintext = ByteBuffer.allocateDirect(PLAINTEXT_LENGTH)
    val status = try {
      if (!phrase.isMutableDirect(1, MAX_MNEMONIC_LENGTH)) {
        CORE_INVALID_ARGUMENT
      } else {
        WrenCoreNative.encodeMnemonic(phrase, plaintext)
      }
    } finally {
      wipeNativeSecret(phrase)
    }
    return plaintextResult(status, plaintext)
  }

  fun encodePrivateKey(privateKey: ByteBuffer): AndroidVaultPlaintextResult {
    val plaintext = ByteBuffer.allocateDirect(PLAINTEXT_LENGTH)
    val status = try {
      if (!privateKey.isMutableDirect(PRIVATE_KEY_LENGTH, PRIVATE_KEY_LENGTH)) {
        CORE_INVALID_ARGUMENT
      } else {
        WrenCoreNative.encodePrivateKey(privateKey, plaintext)
      }
    } finally {
      wipeNativeSecret(privateKey)
    }
    return plaintextResult(status, plaintext)
  }

  fun deriveEvmAddress(
    plaintext: ByteBuffer,
    path: ByteBuffer,
  ): AndroidVaultPublicBytesResult {
    val address = ByteBuffer.allocateDirect(EVM_ADDRESS_LENGTH)
    val pathLength = path.capacity()
    val status = if (path.isPublicDirect(0, MAX_PATH_LENGTH)) {
      WrenCoreNative.deriveEvmAddress(plaintext, path.nativeEmptySentinel(), pathLength, address)
    } else {
      CORE_INVALID_ARGUMENT
    }
    return publicResult(status, address)
  }

  fun signEvmDigest(
    plaintext: ByteBuffer,
    path: ByteBuffer,
    digest: ByteBuffer,
  ): AndroidVaultPublicBytesResult {
    val signature = ByteBuffer.allocateDirect(EVM_SIGNATURE_LENGTH)
    val pathLength = path.capacity()
    val status = if (
      path.isPublicDirect(0, MAX_PATH_LENGTH) &&
      digest.isPublicDirect(EVM_DIGEST_LENGTH, EVM_DIGEST_LENGTH)
    ) {
      WrenCoreNative.signEvmDigest(
        plaintext,
        path.nativeEmptySentinel(),
        pathLength,
        digest,
        signature,
      )
    } else {
      CORE_INVALID_ARGUMENT
    }
    return publicResult(status, signature)
  }

  fun personalSignDigest(
    message: ByteBuffer,
    messageLength: Int,
  ): AndroidVaultPublicBytesResult {
    val digest = ByteBuffer.allocateDirect(EVM_DIGEST_LENGTH)
    val status = if (
      message.isDirect &&
      messageLength in 0..MAX_PERSONAL_SIGN_MESSAGE_LENGTH &&
      messageLength <= message.capacity()
    ) {
      WrenCoreNative.personalSignDigest(message, messageLength, digest)
    } else {
      CORE_INVALID_ARGUMENT
    }
    return publicResult(status, digest)
  }

  fun recoverEvmAddress(
    digest: ByteBuffer,
    signature: ByteBuffer,
  ): AndroidVaultPublicBytesResult {
    val address = ByteBuffer.allocateDirect(EVM_ADDRESS_LENGTH)
    val status = if (
      digest.isPublicDirect(EVM_DIGEST_LENGTH, EVM_DIGEST_LENGTH) &&
      signature.isPublicDirect(EVM_SIGNATURE_LENGTH, EVM_SIGNATURE_LENGTH)
    ) {
      WrenCoreNative.recoverEvmAddress(digest, signature, address)
    } else {
      CORE_INVALID_ARGUMENT
    }
    return publicResult(status, address)
  }

  fun exportMnemonic(plaintext: ByteBuffer): AndroidVaultRecoveryResult {
    val phrase = ByteBuffer.allocateDirect(MAX_MNEMONIC_LENGTH)
    val packed = WrenCoreNative.exportMnemonic(plaintext, phrase)
    val status = (packed ushr 32).toInt()
    val written = (packed and 0xffff_ffffL).toInt()
    return if (status == CORE_OK && written in 1..MAX_MNEMONIC_LENGTH) {
      phrase.position(0)
      phrase.limit(MAX_MNEMONIC_LENGTH)
      AndroidVaultRecoveryResult.Ready(AndroidNativeSecret(phrase, written))
    } else {
      wipeNativeSecret(phrase)
      AndroidVaultRecoveryResult.Failed(
        AndroidNativeCoreFailure(if (status == CORE_OK) CORE_INVALID_ARGUMENT else status),
      )
    }
  }

  fun exportPrivateKey(plaintext: ByteBuffer): AndroidVaultRecoveryResult {
    val privateKey = ByteBuffer.allocateDirect(PRIVATE_KEY_LENGTH)
    val status = WrenCoreNative.exportPrivateKey(plaintext, privateKey)
    return if (status == CORE_OK) {
      privateKey.position(0)
      privateKey.limit(PRIVATE_KEY_LENGTH)
      AndroidVaultRecoveryResult.Ready(AndroidNativeSecret(privateKey, PRIVATE_KEY_LENGTH))
    } else {
      wipeNativeSecret(privateKey)
      AndroidVaultRecoveryResult.Failed(AndroidNativeCoreFailure(status))
    }
  }

  private fun plaintextResult(status: Int, plaintext: ByteBuffer): AndroidVaultPlaintextResult {
    if (status != CORE_OK) {
      wipeNativeSecret(plaintext)
      return AndroidVaultPlaintextResult.Failed(AndroidNativeCoreFailure(status))
    }
    plaintext.position(0)
    plaintext.limit(PLAINTEXT_LENGTH)
    return AndroidVaultPlaintextResult.Ready(AndroidVaultPlaintext(plaintext))
  }

  private fun publicResult(status: Int, output: ByteBuffer): AndroidVaultPublicBytesResult {
    if (status != CORE_OK) {
      output.clear()
      while (output.hasRemaining()) output.put(0.toByte())
      output.clear()
      return AndroidVaultPublicBytesResult.Failed(AndroidNativeCoreFailure(status))
    }
    output.position(0)
    output.limit(output.capacity())
    return AndroidVaultPublicBytesResult.Ready(output)
  }

  private const val CORE_OK = 0
  private const val CORE_INVALID_ARGUMENT = 1
  private const val PLAINTEXT_LENGTH = 64
  private const val PRIVATE_KEY_LENGTH = 32
  private const val EVM_ADDRESS_LENGTH = 20
  private const val EVM_DIGEST_LENGTH = 32
  private const val EVM_SIGNATURE_LENGTH = 65
  private const val MAX_PATH_LENGTH = 128
  private const val MAX_MNEMONIC_LENGTH = 256
  private const val MAX_PERSONAL_SIGN_MESSAGE_LENGTH = 8 * 1024
  private const val MAX_WEB3_KEYSTORE_LENGTH = 65_536
  private const val MAX_WEB3_KEYSTORE_PASSWORD_LENGTH = 1_024
}

private fun ByteBuffer.isMutableDirect(minimum: Int, maximum: Int): Boolean =
  isDirect && !isReadOnly && capacity() in minimum..maximum

private fun ByteBuffer.isPublicDirect(minimum: Int, maximum: Int): Boolean =
  isDirect && capacity() in minimum..maximum

/** JNI does not guarantee an address for a zero-capacity direct buffer. */
private fun ByteBuffer.nativeEmptySentinel(): ByteBuffer =
  if (capacity() == 0) ByteBuffer.allocateDirect(1) else this

internal fun wipeNativeSecret(buffer: ByteBuffer) {
  if (buffer.isDirect && buffer.capacity() in 1..4096) {
    if (WrenCoreNative.wipeSecret(buffer) == 0) return
  }
  if (buffer.isReadOnly) return
  for (index in 0 until buffer.capacity()) {
    buffer.put(index, 0.toByte())
  }
}
