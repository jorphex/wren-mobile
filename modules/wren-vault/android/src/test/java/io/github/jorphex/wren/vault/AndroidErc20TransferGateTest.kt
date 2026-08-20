package io.github.jorphex.wren.vault

import org.junit.Assert.assertTrue
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertEquals
import org.junit.Test
import java.math.BigInteger

class AndroidErc20TransferGateTest {
  @Test fun `erc20 capability rejects before any parsing boundary`() {
    assertTrue(AndroidErc20TransferLaunchGate.rejectsBeforeParse())
  }

  @Test fun `fixed analysis exposes token facts and rejects mutation`() {
    val signer = ByteArray(20) { 1 }; val token = ByteArray(20) { 2 }; val recipient = ByteArray(20) { 3 }
    val request = AndroidErc20TransferReviewRequest(
      ByteArray(1), AndroidErc20TransferAdmission(signer, BigInteger.ONE, ByteArray(32) { 4 }, token, ByteArray(32) { 5 }, 6, ByteArray(32) { 6 }),
      recipient, BigInteger.valueOf(7), ByteArray(32) { 6 }, BigInteger.valueOf(12), BigInteger.ONE, BigInteger.ONE, 2_000, AndroidErc20TokenProvenance.CUSTOM, setOf(AndroidErc20TransferWarning.CUSTOM_TOKEN),
    )
    val controller = AndroidErc20TransferReviewController(request) { true }
    val analysis = ByteArray(344); putWord(analysis, 0, BigInteger.ONE); putWord(analysis, 64, BigInteger.ONE)
    putWord(analysis, 96, BigInteger.valueOf(2)); putWord(analysis, 128, BigInteger.valueOf(6)); token.copyInto(analysis, 160)
    recipient.copyInto(analysis, 180); putWord(analysis, 200, BigInteger.valueOf(7)); analysis[264] = 1; analysis[296] = 1
    assertNotNull(controller.decodeAnalysisForTest(analysis)); analysis[180] = 9
    assertNull(controller.decodeAnalysisForTest(analysis))
  }

  private fun putWord(out: ByteArray, offset: Int, value: BigInteger) {
    val raw = value.toByteArray(); raw.copyInto(out, offset + 32 - raw.size)
  }

  @Test fun `auth cancellation identity loss expiry and lifecycle interrupt cannot sign`() {
    var current = true; val request = request(); val controller = AndroidErc20TransferReviewController(request) { current }
    controller.injectReviewedFactsForTest(facts(request)); controller.acknowledge(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    assertNull(controller.beginAuthorization(1)); assertNull(controller.authenticationCancelled(1)); current = false
    assertEquals(AndroidErc20TransferTerminal.Interrupted, controller.afterAuthorization(1, true))
    val cancelled = AndroidErc20TransferReviewController(request()) { true }
    cancelled.injectReviewedFactsForTest(facts(request())); cancelled.acknowledge(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    assertEquals(AndroidErc20TransferTerminal.Rejected, cancelled.afterAuthorization(1, false))
    val expired = AndroidErc20TransferReviewController(request(expiresAtMs = 1)) { true }
    expired.injectReviewedFactsForTest(facts(request(expiresAtMs = 1))); expired.acknowledge(AndroidErc20TransferWarning.CUSTOM_TOKEN)
    assertEquals(AndroidErc20TransferTerminal.Expired, expired.beginAuthorization(1))
    val interrupted = AndroidErc20TransferReviewController(request()) { true }
    assertEquals(AndroidErc20TransferTerminal.Interrupted, interrupted.interruptForLifecycle())
  }

  @Test fun `terminal finalization clears an unused signature buffer`() {
    val controller = AndroidErc20TransferReviewController(request(expiresAtMs = 1)) { true }
    val signature = ByteArray(65) { 9 }
    assertEquals(AndroidErc20TransferTerminal.Expired, controller.finalize(1, signature))
    assertTrue(signature.all { it == 0.toByte() })
  }

  private fun request(expiresAtMs: Long = 2_000): AndroidErc20TransferReviewRequest {
    val signer = ByteArray(20) { 1 }; val token = ByteArray(20) { 2 }; val recipient = ByteArray(20) { 3 }
    return AndroidErc20TransferReviewRequest(ByteArray(1), AndroidErc20TransferAdmission(signer, BigInteger.ONE, ByteArray(32) { 4 }, token, ByteArray(32) { 5 }, 6, ByteArray(32) { 6 }), recipient, BigInteger.valueOf(7), ByteArray(32) { 6 }, BigInteger.valueOf(12), BigInteger.ONE, BigInteger.ONE, expiresAtMs, AndroidErc20TokenProvenance.CUSTOM, setOf(AndroidErc20TransferWarning.CUSTOM_TOKEN))
  }
  private fun facts(request: AndroidErc20TransferReviewRequest) = AndroidErc20TransferReviewFacts(request.admission.tokenContract, request.recipient, request.amount, request.admission.tokenDecimals, request.maximumNativeFee, request.tokenBalanceAfter, request.nativeBalanceAfter, request.expiresAtMs, request.provenance, request.warnings, ByteArray(32) { 1 })
}
