package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AndroidReviewedTokenPresentationCatalogTest {
  @Test
  fun `reviewed presentation label requires exact chain contract and decimals`() {
    val baseUsdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
    assertEquals(
      "USDC",
      AndroidReviewedTokenPresentationCatalog.symbol("eip155:8453", baseUsdc, 6),
    )
    assertNull(AndroidReviewedTokenPresentationCatalog.symbol("eip155:1", baseUsdc, 6))
    assertNull(AndroidReviewedTokenPresentationCatalog.symbol("eip155:8453", baseUsdc, 18))
  }
}
