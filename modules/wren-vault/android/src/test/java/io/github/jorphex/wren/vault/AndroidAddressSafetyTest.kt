package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidAddressSafetyTest {
  private val address = "0x1234${"b".repeat(32)}abcd"
  private val positions = listOf(0, 1, 2, 3, 36, 37, 38, 39)

  @Test fun acceptsOnlyAddressBoundAdvisoryHints() {
    val lookalike = mapOf("address" to address, "matchingPositions" to positions)
    val exact = "0x${"a".repeat(40)}"
    assertEquals(
      mapOf(address to positions, exact to emptyList<Int>()),
      AndroidAddressSafety.parse(listOf(lookalike, mapOf("address" to exact, "matchingPositions" to emptyList<Int>()))),
    )
    assertTrue(AndroidAddressSafety.parse(listOf(lookalike, lookalike)).isEmpty())
    assertTrue(AndroidAddressSafety.parse(listOf(lookalike + ("matchingPositions" to (positions.dropLast(1) + 40)))).isEmpty())
  }
}
