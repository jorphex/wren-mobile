package io.github.jorphex.wren.vault

import java.nio.ByteBuffer
import org.junit.Assert.assertEquals
import org.junit.Test

class AndroidByteBufferWiperTest {
  @Test
  fun `wipes capacity when an empty input has a zero logical limit`() {
    val buffer = ByteBuffer.allocateDirect(1).apply {
      put(0, 0x7f)
      position(0)
      limit(0)
    }

    AndroidByteBufferWiper.wipe(buffer)

    assertEquals(0, buffer.duplicate().apply { clear() }.get(0).toInt())
    assertEquals(0, buffer.limit())
  }
}
