package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AndroidEip712V4SigningFlowPolicyTest {
  @Test fun `permit deadline scheduler expires immediately after the inclusive deadline`() {
    assertEquals(
      1_000L,
      AndroidEip712PermitDeadlineSchedule.delayMillis(BigInteger.TEN, BigInteger.TEN),
    )
    assertEquals(
      0L,
      AndroidEip712PermitDeadlineSchedule.delayMillis(BigInteger.TEN, BigInteger.valueOf(11L)),
    )
  }

  @Test fun `permit deadline scheduler declines unrepresentable delays`() {
    assertNull(
      AndroidEip712PermitDeadlineSchedule.delayMillis(
        BigInteger.valueOf(Long.MAX_VALUE),
        BigInteger.ZERO,
      ),
    )
  }
}
