package io.github.jorphex.wren.vault

import java.math.BigInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidEip1559FeeEditPolicyTest {
  @Test fun `exact v1 proof binds the retired source and fresh successor`() {
    val parsed = AndroidEip1559FeeEditParser.parse(proof(), expectation(), NOW + 1)
    assertNotNull(parsed)
    assertEquals("txop:${"a".repeat(32)}", parsed!!.sourceOperationId)
    assertEquals(BigInteger.valueOf(125), parsed.maxBaseFeePerGas)
    assertEquals(BigInteger.valueOf(100), parsed.original.maxFeePerGas)
    assertEquals(BigInteger.valueOf(150), parsed.edited.maxFeePerGas)
    parsed.clear()
    assertTrue(parsed.original.unsignedBytes.all { it == 0.toByte() })
    assertTrue(parsed.edited.unsignedBytes.all { it == 0.toByte() })
  }

  @Test fun `proof is rejected when any authority or lifecycle fence changes`() {
    val source = source()
    val edited = edited()
    val fees = fees()
    val cases = listOf(
      proof("extra" to true),
      proof("confirmable" to true),
      proof("signable" to true),
      proof("broadcastable" to true),
      proof("source" to (source + ("state" to "signed"))),
      proof("source" to (source + ("operationId" to expectation().operationId))),
      proof("source" to (source + ("configFingerprint" to "0x${"9".repeat(64)}"))),
      proof("source" to (source + ("preflightFingerprint" to "0x${"9".repeat(64)}"))),
      proof("source" to (source + ("updatedAt" to (NOW - 2)))),
      proof("edited" to (edited + ("nonce" to "8"))),
      proof("edited" to (edited + ("accessList" to listOf("not-empty")))),
      proof("edited" to (edited + ("unsignedSerialized" to ORIGINAL_UNSIGNED))),
      proof("fees" to (fees + ("policy" to "automatic"))),
      proof("fees" to (fees + ("maxBaseFeePerGas" to "124"))),
      proof("expiresAtMs" to NOW),
      proof("expiresAtMs" to (NOW + 60_001)),
      proof("sourceFingerprint" to "0x${"0".repeat(64)}"),
      proof("fingerprint" to "0x${"0".repeat(64)}"),
    )
    cases.forEachIndexed { index, candidate ->
      assertNull("case $index", AndroidEip1559FeeEditParser.parse(candidate, expectation(), NOW + 1))
    }
  }

  @Test fun `proof must match every fee-aware successor transaction member`() {
    val base = expectation()
    val cases = listOf(
      base.copy(profile = "single-contract-call-type2-v1"),
      base.copy(operationId = "txop:${"a".repeat(32)}"),
      base.copy(chainId = "eip155:11155111"),
      base.copy(configFingerprint = "0x${"9".repeat(64)}"),
      base.copy(signerId = "local:${"9".repeat(32)}:0x000000000000000000000000000000000000dead"),
      base.copy(nonce = BigInteger.valueOf(8)),
      base.copy(value = BigInteger.valueOf(6)),
      base.copy(gasLimit = BigInteger.valueOf(45_001)),
      base.copy(maxFeePerGas = BigInteger.valueOf(151)),
      base.copy(maxPriorityFeePerGas = BigInteger.valueOf(24)),
      base.copy(unsignedSerialized = ORIGINAL_UNSIGNED),
      base.copy(evidenceExpiresAtMs = NOW + 60_001),
    )
    cases.forEachIndexed { index, expected ->
      assertNull("case $index", AndroidEip1559FeeEditParser.parse(proof(), expected, NOW + 1))
    }
  }

  private fun expectation() = AndroidEip1559FeeEditExpectation(
    profile = "native-transfer-type2-v1",
    operationId = "txop:${"e".repeat(32)}",
    chainId = "eip155:1",
    configFingerprint = "0x${"b".repeat(64)}",
    signerId = "local:${"d".repeat(32)}:0x000000000000000000000000000000000000dead",
    signerAddress = "0x000000000000000000000000000000000000dEaD",
    nonce = BigInteger.valueOf(7),
    to = TARGET,
    value = BigInteger.valueOf(5),
    data = "0x",
    gasLimit = BigInteger.valueOf(45_000),
    maxFeePerGas = BigInteger.valueOf(150),
    maxPriorityFeePerGas = BigInteger.valueOf(25),
    unsignedSerialized = EDITED_UNSIGNED,
    evidenceExpiresAtMs = NOW + 50_000,
  )

  private fun proof(vararg overrides: Pair<String, Any?>): Map<String, Any?> = mapOf(
    "kind" to "eip1559-fee-edit-preparation",
    "phase" to "user-fees-prepared",
    "schemaVersion" to 1,
    "profile" to "eip1559-user-fee-edit-preparation-v1",
    "confirmable" to false,
    "signable" to false,
    "broadcastable" to false,
    "source" to source(),
    "sourceFingerprint" to "0xa7f3b40d76e44e31890f42374b64e3c7cad8f64e4e1bad8378cec1acb60a6816",
    "original" to original(),
    "edited" to edited(),
    "fees" to fees(),
    "observedAtMs" to NOW,
    "expiresAtMs" to NOW + 60_000,
    "fingerprint" to "0xf0b8eb4b637a7b8ae6e2ce9daca529679d6701a80356154ef89bf3de5084f8ce",
  ) + overrides

  private fun source(): Map<String, Any?> = mapOf(
    "operationId" to "txop:${"a".repeat(32)}",
    "profile" to "native-transfer-type2-v1",
    "chainId" to "eip155:1",
    "configFingerprint" to "0x${"b".repeat(64)}",
    "preflightFingerprint" to "0x${"c".repeat(64)}",
    "signerId" to "local:${"d".repeat(32)}:0x000000000000000000000000000000000000dead",
    "signerAddress" to "0x000000000000000000000000000000000000dEaD",
    "unsignedTransaction" to ORIGINAL_UNSIGNED,
    "state" to "reviewing",
    "createdAt" to NOW - 1,
    "updatedAt" to NOW,
  )

  private fun original(): Map<String, Any?> = transaction(
    maxFee = "100",
    priority = "10",
    unsigned = ORIGINAL_UNSIGNED,
    fingerprint = "0x17e2a7c55ca7100e2ded67d5eb6682127932a4499337f1b0c4dde660d7e43014",
  )

  private fun edited(): Map<String, Any?> = transaction(
    maxFee = "150",
    priority = "25",
    unsigned = EDITED_UNSIGNED,
    fingerprint = "0xdb7abdcb0cc358aee99537ca1ba6ee7fa6ab8250ef9fe0550c56563cad9e3793",
  )

  private fun transaction(
    maxFee: String,
    priority: String,
    unsigned: String,
    fingerprint: String,
  ): Map<String, Any?> = mapOf(
    "type" to "eip1559",
    "chainId" to "eip155:1",
    "nonce" to "7",
    "to" to TARGET,
    "value" to "5",
    "data" to "0x",
    "gasLimit" to "45000",
    "maxFeePerGas" to maxFee,
    "maxPriorityFeePerGas" to priority,
    "accessList" to emptyList<Any>(),
    "unsignedSerialized" to unsigned,
    "fingerprint" to fingerprint,
  )

  private fun fees(): Map<String, Any?> = mapOf(
    "policy" to "user-override",
    "maxBaseFeePerGas" to "125",
    "maxPriorityFeePerGas" to "25",
    "maxFeePerGas" to "150",
  )

  private companion object {
    const val NOW = 1_700_000_000_000L
    const val TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"
    const val ORIGINAL_UNSIGNED = "0x02df01070a6482afc894d8da6bf26964af9d7eed9e03e53415d37aa960450580c0"
    const val EDITED_UNSIGNED = "0x02e0010719819682afc894d8da6bf26964af9d7eed9e03e53415d37aa960450580c0"
  }
}
