package io.github.jorphex.wren.vault

import java.math.BigInteger

internal data class AndroidChainSigningProfile(
  val id: String,
  val name: String,
  val symbol: String,
  val testnet: Boolean,
  val feeModel: String,
  val referenceBlock: String?,
  val referenceHash: String?,
  val operations: Set<String>,
  val minimumPriorityFeeWei: String,
  val signingProfileHash: String? = null,
  val revision: Int = 0,
) {
  fun toWire(): Map<String, Any?> = mapOf(
    "id" to id, "name" to name, "symbol" to symbol, "testnet" to testnet, "feeModel" to feeModel,
    "referenceBlock" to referenceBlock, "referenceHash" to referenceHash,
    "operations" to operations.toList(), "signingProfileHash" to signingProfileHash, "revision" to revision,
  )
}

internal object AndroidChainSigningProfiles {
  private val bundled = androidBundledChainSigningProfiles.associateBy { it.id }
  @Volatile private var imported: Map<String, AndroidChainSigningProfile> = emptyMap()

  fun isBundled(id: String): Boolean = bundled.containsKey(id)
  fun imported(): List<AndroidChainSigningProfile> = imported.values.toList()
  fun replaceImported(profiles: List<AndroidChainSigningProfile>) {
    imported = profiles.associateBy { it.id }
  }
  fun find(id: String, operation: String? = null): AndroidChainSigningProfile? {
    val profile = bundled[id] ?: imported[id] ?: return null
    return profile.takeIf { operation == null || operation in it.operations }
  }

  fun usesOpStackFees(id: String): Boolean = find(id)?.feeModel == "op-stack"

  fun validatesFees(id: String, priority: BigInteger, nextBase: BigInteger? = null): Boolean {
    val profile = find(id) ?: return false
    return priority >= profile.minimumPriorityFeeWei.toBigInteger() &&
      (profile.feeModel != "bsc" || nextBase == null || nextBase == BigInteger.ZERO)
  }

  fun chainMetadata(value: Any?, operation: String): AndroidNativeTransferChain? {
    if (value !is Map<*, *>) return null
    val id = value["id"] as? String ?: return null
    val profile = find(id, operation) ?: return null
    val keys = setOf("id", "name", "testnet", "currency")
    if (value.keys != (if (profile.signingProfileHash == null) keys else keys + "signingProfileHash") ||
      value["signingProfileHash"] != profile.signingProfileHash
    ) return null
    val currency = value["currency"] as? Map<*, *> ?: return null
    if (currency.keys != setOf("symbol", "decimals") || value["name"] != profile.name ||
      value["testnet"] != profile.testnet || currency["symbol"] != profile.symbol ||
      (currency["decimals"] as? Number)?.toDouble() != 18.0
    ) return null
    return AndroidNativeTransferChain(id, profile.name, profile.testnet, profile.symbol, 18, profile.signingProfileHash)
  }

  fun isCurrent(chain: AndroidNativeTransferChain, operation: String): Boolean {
    val profile = find(chain.id, operation) ?: return false
    return profile.signingProfileHash == chain.signingProfileHash
  }
}
