package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AndroidSecretFlowRequestParserTest {
  @Test fun `seed creation and raw imports accept only public request metadata`() {
    assertEquals(
      AndroidSecretFlowRequest.CreateSeed(12),
      AndroidSecretFlowRequestParser.parse(mapOf("kind" to "createSeed", "wordCount" to 12)),
    )
    assertEquals(
      AndroidSecretFlowRequest.ImportMnemonic,
      AndroidSecretFlowRequestParser.parse(mapOf("kind" to "importMnemonic")),
    )
    assertEquals(
      AndroidSecretFlowRequest.ImportPrivateKey,
      AndroidSecretFlowRequestParser.parse(mapOf("kind" to "importPrivateKey")),
    )

    assertNull(
      AndroidSecretFlowRequestParser.parse(
        mapOf("kind" to "createSeed", "wordCount" to 12, "mnemonic" to "secret"),
      ),
    )
    assertNull(
      AndroidSecretFlowRequestParser.parse(
        mapOf("kind" to "importPrivateKey", "privateKey" to "secret"),
      ),
    )
  }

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
