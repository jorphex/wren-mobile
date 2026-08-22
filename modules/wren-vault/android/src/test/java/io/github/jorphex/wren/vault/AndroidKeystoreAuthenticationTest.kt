package io.github.jorphex.wren.vault

import androidx.biometric.BiometricPrompt
import javax.crypto.Cipher
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidKeystoreAuthenticationTest {
  @Test
  fun `legacy crypto authentication requires the exact cipher`() {
    val expected = Cipher.getInstance("AES/GCM/NoPadding")
    val unexpected = Cipher.getInstance("AES/GCM/NoPadding")

    assertTrue(
      AndroidKeystoreAuthentication.acceptsCrypto(
        expected,
        expected,
      ),
    )
    assertFalse(
      AndroidKeystoreAuthentication.acceptsCrypto(
        expected,
        unexpected,
      ),
    )
    assertFalse(
      AndroidKeystoreAuthentication.acceptsCrypto(
        expected,
        null,
      ),
    )
  }

  @Test
  fun `timed prompt accepts only known authentication types without crypto`() {
    assertTrue(
      AndroidKeystoreAuthentication.acceptsPrompt(
        null,
        BiometricPrompt.AUTHENTICATION_RESULT_TYPE_BIOMETRIC,
      ),
    )
    assertTrue(
      AndroidKeystoreAuthentication.acceptsPrompt(
        null,
        BiometricPrompt.AUTHENTICATION_RESULT_TYPE_DEVICE_CREDENTIAL,
      ),
    )
    assertFalse(
      AndroidKeystoreAuthentication.acceptsPrompt(
        null,
        BiometricPrompt.AUTHENTICATION_RESULT_TYPE_UNKNOWN,
      ),
    )
    assertFalse(
      AndroidKeystoreAuthentication.acceptsPrompt(
        BiometricPrompt.CryptoObject(Cipher.getInstance("AES/GCM/NoPadding")),
        BiometricPrompt.AUTHENTICATION_RESULT_TYPE_BIOMETRIC,
      ),
    )
  }
}
