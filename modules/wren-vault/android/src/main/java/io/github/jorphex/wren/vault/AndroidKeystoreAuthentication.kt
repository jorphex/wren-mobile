package io.github.jorphex.wren.vault

import androidx.biometric.BiometricPrompt
import javax.crypto.Cipher

/**
 * Validates the prompt result before a bound Android Keystore operation may continue.
 *
 * Legacy auth-per-use keys require the exact CryptoObject cipher. New timed keys deliberately use
 * a prompt without a CryptoObject, then initialize and complete a fresh Keystore operation while
 * the short authorization window is active. The prompt callback never releases material itself.
 */
internal object AndroidKeystoreAuthentication {
  fun acceptsCrypto(expectedCipher: Cipher, result: BiometricPrompt.AuthenticationResult): Boolean =
    acceptsCrypto(expectedCipher, result.cryptoObject?.cipher)

  internal fun acceptsCrypto(expectedCipher: Cipher, returnedCipher: Cipher?): Boolean =
    returnedCipher === expectedCipher

  fun acceptsPrompt(result: BiometricPrompt.AuthenticationResult): Boolean =
    acceptsPrompt(result.cryptoObject, result.authenticationType)

  internal fun acceptsPrompt(
    cryptoObject: BiometricPrompt.CryptoObject?,
    authenticationType: Int,
  ): Boolean =
    cryptoObject == null && authenticationType in setOf(
      BiometricPrompt.AUTHENTICATION_RESULT_TYPE_BIOMETRIC,
      BiometricPrompt.AUTHENTICATION_RESULT_TYPE_DEVICE_CREDENTIAL,
    )
}
