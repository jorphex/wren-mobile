package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Test

class AndroidWrenSigningPresentationPolicyTest {
  @Test
  fun `label hierarchy maps presentation sizes to semantic roles`() {
    assertEquals(
      AndroidWrenSigningTextRole.TITLE,
      AndroidWrenSigningPresentationPolicy.labelRole(size = 28, heading = true),
    )
    assertEquals(
      AndroidWrenSigningTextRole.SECTION,
      AndroidWrenSigningPresentationPolicy.labelRole(size = 18, heading = true),
    )
    assertEquals(
      AndroidWrenSigningTextRole.FACT_LABEL,
      AndroidWrenSigningPresentationPolicy.labelRole(size = 13, heading = true),
    )
    assertEquals(
      AndroidWrenSigningTextRole.BODY,
      AndroidWrenSigningPresentationPolicy.labelRole(size = 28, heading = false),
    )
  }

  @Test
  fun `strong facts outrank technical and body values`() {
    assertEquals(
      AndroidWrenSigningTextRole.PRIMARY_FACT,
      AndroidWrenSigningPresentationPolicy.valueRole(monospace = true, strong = true),
    )
    assertEquals(
      AndroidWrenSigningTextRole.TECHNICAL,
      AndroidWrenSigningPresentationPolicy.valueRole(monospace = true, strong = false),
    )
    assertEquals(
      AndroidWrenSigningTextRole.BODY,
      AndroidWrenSigningPresentationPolicy.valueRole(monospace = false, strong = false),
    )
  }

  @Test
  fun `state motion stays deliberately subtle`() {
    assertEquals(120L, AndroidWrenSigningPresentationPolicy.STATE_MOTION_MILLIS)
    assertEquals(90L, AndroidWrenSigningPresentationPolicy.TACTILE_MOTION_MILLIS)
  }
}
