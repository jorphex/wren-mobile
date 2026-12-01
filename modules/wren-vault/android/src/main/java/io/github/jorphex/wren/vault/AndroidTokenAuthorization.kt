package io.github.jorphex.wren.vault

import java.math.BigInteger

/** Exact calldata presentation; the contract's actual behavior remains unverified. */
internal data class AndroidTokenAuthorization(
  val spender: String,
  val amount: BigInteger,
  val operator: Boolean,
) {
  val riskFlag: Int get() = when {
    operator && amount == BigInteger.ONE -> 0x40
    !operator && amount == MAXIMUM -> 0x20
    else -> 0
  }

  fun title(chainId: String, token: String): String = when {
    operator -> if (amount == BigInteger.ONE) "Allow operator access" else "Revoke operator access"
    AndroidReviewedTokenPresentationCatalog.amount(chainId, token, "0") == null -> "Review approval call"
    amount == BigInteger.ZERO -> "Revoke token allowance"
    amount == MAXIMUM -> "Allow unlimited token access"
    else -> "Set token allowance"
  }

  val acknowledgement: String? get() = when (riskFlag) {
    0x20 -> "I understand a maximum approval can grant unlimited token access."
    0x40 -> "I understand this requests operator access to all assets in this contract."
    else -> null
  }

  fun amountLabel(chainId: String, token: String): Pair<String, String> =
    if (operator) "Access" to if (amount == BigInteger.ONE) "All assets in this contract" else "None"
    else AndroidReviewedTokenPresentationCatalog.amount(chainId, token, amount.toString())
      ?.let { if (amount == MAXIMUM) "Allowance" to "Unlimited" else "Allowance (catalog units)" to it }
      ?: ("Approval argument (uint256)" to amount.toString())

  companion object {
    private val MAXIMUM = BigInteger.ONE.shiftLeft(256).subtract(BigInteger.ONE)

    fun parse(hex: String): AndroidTokenAuthorization? {
      if (!Regex("0x[0-9a-fA-F]{136}").matches(hex)) return null
      return parse(hex.drop(2).chunked(2).map { it.toInt(16).toByte() }.toByteArray())
    }

    fun parse(data: ByteArray): AndroidTokenAuthorization? {
      if (data.size != 68 || data.sliceArray(4 until 16).any { it.toInt() != 0 }) return null
      val selector = data.take(4).joinToString("") { "%02x".format(it.toInt() and 255) }
      val amount = BigInteger(1, data.copyOfRange(36, 68))
      if (selector != "095ea7b3" && (selector != "a22cb465" || amount > BigInteger.ONE)) return null
      val spender = "0x" + data.sliceArray(16 until 36).joinToString("") { "%02x".format(it.toInt() and 255) }
      return AndroidTokenAuthorization(spender, amount, selector == "a22cb465")
    }
  }
}

internal data class AndroidNftApprovalRevocation(
  val approvedAddress: String,
  val tokenId: BigInteger,
) {
  companion object {
    // The preflight fingerprint binds the RPC-observed address to the exact call.
    private val IDENTITY = Regex("token-approval-revoke:erc721:([0-9a-f]{40}):[0-9a-f]{64}")
    private val ZERO_ADDRESS = "0x" + "0".repeat(40)

    fun fromCall(identity: String, calldata: ByteArray, value: BigInteger): AndroidNftApprovalRevocation? {
      val match = IDENTITY.matchEntire(identity) ?: return null
      val approval = AndroidTokenAuthorization.parse(calldata) ?: return null
      val approvedAddress = "0x" + match.groupValues[1]
      if (value.signum() != 0 || approval.operator || approval.spender != ZERO_ADDRESS ||
        approvedAddress == ZERO_ADDRESS
      ) return null
      return AndroidNftApprovalRevocation(approvedAddress, approval.amount)
    }
  }
}
