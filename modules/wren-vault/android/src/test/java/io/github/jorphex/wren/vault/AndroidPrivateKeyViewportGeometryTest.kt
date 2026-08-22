package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidPrivateKeyViewportGeometryTest {
  @Test fun `backup verification uses two columns only at normal text and sufficient width`() {
    assertEquals(2, backupVerificationColumns(screenWidthDp = 360, fontScale = 1f))
    assertEquals(1, backupVerificationColumns(screenWidthDp = 320, fontScale = 1f))
    assertEquals(1, backupVerificationColumns(screenWidthDp = 360, fontScale = 1.3f))
  }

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

  @Test fun `320dp large-text private keys reserve a stable multiline surface`() {
    for (fontScale in listOf(1.35f, 2f)) {
      val geometry = privateKeyDisplayGeometry(
        viewportWidthDp = 320,
        fontScale = fontScale,
      )

      assertTrue(geometry.minimumLines >= 3)
    }
  }

  @Test fun `narrower and larger text reserves more key lines instead of horizontal discovery`() {
    val normal = privateKeyDisplayGeometry(viewportWidthDp = 400, fontScale = 1f)
    val constrained = privateKeyDisplayGeometry(viewportWidthDp = 320, fontScale = 2f)

    assertTrue(constrained.minimumLines > normal.minimumLines)
  }
}
