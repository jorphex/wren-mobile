package io.github.jorphex.wren.vault

import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidWeb3KeystoreImportPolicyTest {
  @Test fun `distribution enables Web3 keystore import capability`() {
    assertTrue(AndroidBuildCapabilities.DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED)
    assertTrue(AndroidBuildCapabilities.web3KeystoreImportEnabled)
  }
}
