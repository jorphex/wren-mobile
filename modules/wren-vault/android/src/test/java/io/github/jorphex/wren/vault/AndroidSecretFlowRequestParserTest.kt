package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AndroidSecretFlowRequestParserTest {
  @Test fun `create private key request is public and exact`() {
    assertEquals(
      AndroidSecretFlowRequest.CreatePrivateKey,
      AndroidSecretFlowRequestParser.parse(mapOf("kind" to "createPrivateKey")),
    )
    assertNull(
      AndroidSecretFlowRequestParser.parse(
        mapOf("kind" to "createPrivateKey", "privateKey" to "secret"),
      ),
    )
    assertNull(
      AndroidSecretFlowRequestParser.parse(
        mapOf("kind" to "createPrivateKey", "extra" to true),
      ),
    )
  }

  @Test fun `keystore import request is public and exact`() {
    assertEquals(
      AndroidSecretFlowRequest.ImportKeystore,
      AndroidSecretFlowRequestParser.parse(mapOf("kind" to "importKeystore")),
    )
    assertNull(
      AndroidSecretFlowRequestParser.parse(
        mapOf("kind" to "importKeystore", "uri" to "content://secret"),
      ),
    )
    assertNull(
      AndroidSecretFlowRequestParser.parse(
        mapOf("kind" to "importKeystore", "password" to "secret"),
      ),
    )
  }
}
