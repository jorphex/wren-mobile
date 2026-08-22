package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidPrivateKeyViewportGeometryTest {
  @Test fun `320dp private key action labels remain one line through large text`() {
    for (fontScale in listOf(1f, 1.35f, 2f)) {
      val geometry = privateKeyActionGeometry(
        viewportWidthDp = 320,
        fontScale = fontScale,
      )

      assertTrue(geometry.labelFits)
      assertTrue(geometry.labelWidthDp <= geometry.actionWidthDp)
    }
  }

  @Test fun `320dp large-text private keys use one stable horizontally scrollable line`() {
    for (fontScale in listOf(1.35f, 2f)) {
      val geometry = privateKeyViewportGeometry(
        viewportWidthDp = 320,
        density = 1f,
        fontScale = fontScale,
      )

      assertTrue(geometry.contentWidthDp > 320)
      assertTrue(geometry.horizontalScroll)
      assertEquals(1, geometry.visibleLines)
      assertTrue(geometry.heightPx >= 48)
    }
  }
}
