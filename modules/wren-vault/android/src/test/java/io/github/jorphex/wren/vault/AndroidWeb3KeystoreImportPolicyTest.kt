package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AndroidWeb3KeystoreImportPolicyTest {
  @Test fun `ordinary distribution stays closed while qualification exposes one exact capability`() {
    assertFalse(AndroidBuildCapabilities.DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED)
    assertEquals(
      AndroidBuildCapabilities.qualificationBuild,
      AndroidBuildCapabilities.web3KeystoreImportEnabled,
    )
  }
}
