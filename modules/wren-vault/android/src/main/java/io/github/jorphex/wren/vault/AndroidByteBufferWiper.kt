package io.github.jorphex.wren.vault

import java.nio.ByteBuffer

/** Wipes the full backing capacity without depending on the caller's logical limit. */
internal object AndroidByteBufferWiper {
  fun wipe(buffer: ByteBuffer) {
    if (buffer.isReadOnly) return
    buffer.duplicate().apply {
      clear()
      while (hasRemaining()) put(0)
    }
  }
}
