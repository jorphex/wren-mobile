package io.github.jorphex.wren.vault

import java.util.Collections

internal data class AndroidAdmittedSigner(
  val vaultId: String,
  val accountType: String,
  val address: String,
  val derivationPath: String?,
)

internal data class AndroidVaultAdmissionInventory(
  /** Exact signer tuples still permitted to use native secret operations. */
  val operationalVaultKinds: Map<String, String>,
  val operationalSigners: Set<AndroidAdmittedSigner>,
  /** Exact selected local signer. Null deliberately denies all signing authority. */
  val selectedSigner: AndroidAdmittedSigner?,
  /** Every vault the public registry still owns, including deletion retries. */
  val preservedVaultIds: Set<String>,
  /** A preserved vault that may only run the authenticated deletion operation. */
  val deletingVaultIds: Set<String>,
  val selectedChainAuthority: AndroidSelectedChainAuthority,
)

internal data class AndroidSelectedChainAuthority(
  val chainId: String,
  val configFingerprint: String,
)

/**
 * Validates the complete public vault snapshot supplied by the app database.
 *
 * Storage maintenance needs the full set of owned records, while secret operations must see only
 * exact active signer tuples. Keeping those views separate prevents a pending deletion from being
 * rediscovered as an interrupted wallet or from remaining usable while its native deletion retries.
 */
internal object AndroidVaultAdmissionPolicy {
  fun parse(value: Map<String, Any?>): AndroidVaultAdmissionInventory {
    if (value.keys != OUTER_KEYS) invalid()
    val records = records(value["operationalSigners"])
    val selectedSigner = selectedSigner(value["selectedSigner"])
    val preservedVaultIds = canonicalVaultIds(value["preservedVaultIds"])
    val deletingVaultIds = canonicalVaultIds(value["deletingVaultIds"])
    val selectedChainAuthority = selectedChainAuthority(value["selectedChainAuthority"])
    if (!preservedVaultIds.containsAll(deletingVaultIds)) invalid()

    val vaultKinds = linkedMapOf<String, String>()
    val signers = linkedSetOf<AndroidAdmittedSigner>()
    val signerByVaultAndAddress = mutableMapOf<Pair<String, String>, AndroidAdmittedSigner>()
    val signerByVaultAndPath = mutableMapOf<Pair<String, String>, AndroidAdmittedSigner>()
    val admittedPrivateKeyVaults = mutableSetOf<String>()

    for (record in records) {
      if (record.keys != RECORD_KEYS) invalid()
      val vaultId = (record["vaultId"] as? String)?.takeIf(VAULT_ID::matches) ?: invalid()
      val accountType = (record["accountType"] as? String)
        ?.takeIf { it == "seed" || it == "private-key" }
        ?: invalid()
      val address = (record["address"] as? String)?.takeIf(ADDRESS::matches) ?: invalid()
      val derivationPath = record["derivationPath"]
      if (
        (accountType == "seed" &&
          (derivationPath !is String || !isCanonicalDerivationPath(derivationPath))) ||
        (accountType == "private-key" && derivationPath != null)
      ) invalid()

      val existingKind = vaultKinds.putIfAbsent(vaultId, accountType)
      if (existingKind != null && existingKind != accountType) invalid()

      val signer = AndroidAdmittedSigner(
        vaultId,
        accountType,
        address,
        derivationPath as String?,
      )
      if (!signers.add(signer)) invalid()

      val addressIdentity = vaultId to address
      val existingAddress = signerByVaultAndAddress.putIfAbsent(addressIdentity, signer)
      if (existingAddress != null && existingAddress != signer) invalid()

      if (accountType == "private-key") {
        if (!admittedPrivateKeyVaults.add(vaultId)) invalid()
      } else {
        val pathIdentity = vaultId to signer.derivationPath!!
        val existingPath = signerByVaultAndPath.putIfAbsent(pathIdentity, signer)
        if (existingPath != null && existingPath != signer) invalid()
      }
    }

    val operationalVaultIds = vaultKinds.keys
    if (!preservedVaultIds.containsAll(operationalVaultIds)) invalid()
    if (deletingVaultIds.any { it in operationalVaultIds }) invalid()
    // This deliberately narrow milestone does not retain an empty active seed vault yet. An
    // empty vault can be added only with a separately-reviewed derive/re-add lifecycle.
    if (preservedVaultIds - deletingVaultIds != operationalVaultIds) invalid()
    if (selectedSigner != null && selectedSigner !in signers) invalid()

    return AndroidVaultAdmissionInventory(
      operationalVaultKinds = Collections.unmodifiableMap(LinkedHashMap(vaultKinds)),
      operationalSigners = Collections.unmodifiableSet(LinkedHashSet(signers)),
      selectedSigner = selectedSigner,
      preservedVaultIds = Collections.unmodifiableSet(LinkedHashSet(preservedVaultIds)),
      deletingVaultIds = Collections.unmodifiableSet(LinkedHashSet(deletingVaultIds)),
      selectedChainAuthority = selectedChainAuthority,
    )
  }

  private fun selectedSigner(value: Any?): AndroidAdmittedSigner? {
    if (value == null) return null
    val record = value as? Map<*, *> ?: invalid()
    if (record.keys != RECORD_KEYS || record.keys.any { it !is String }) invalid()
    val vaultId = (record["vaultId"] as? String)?.takeIf(VAULT_ID::matches) ?: invalid()
    val accountType = (record["accountType"] as? String)
      ?.takeIf { it == "seed" || it == "private-key" }
      ?: invalid()
    val address = (record["address"] as? String)?.takeIf(ADDRESS::matches) ?: invalid()
    val derivationPath = record["derivationPath"]
    if (
      (accountType == "seed" &&
        (derivationPath !is String || !isCanonicalDerivationPath(derivationPath))) ||
      (accountType == "private-key" && derivationPath != null)
    ) invalid()
    return AndroidAdmittedSigner(vaultId, accountType, address, derivationPath as String?)
  }

  private fun selectedChainAuthority(value: Any?): AndroidSelectedChainAuthority {
    val record = value as? Map<*, *> ?: invalid()
    if (record.keys != CHAIN_AUTHORITY_KEYS || record.keys.any { it !is String }) invalid()
    val chainId = (record["chainId"] as? String)?.takeIf {
      it.length in 8..85 && CHAIN_ID.matches(it)
    } ?: invalid()
    val fingerprint = (record["configFingerprint"] as? String)?.takeIf {
      it.length == 66 && HASH.matches(it)
    } ?: invalid()
    return AndroidSelectedChainAuthority(chainId, fingerprint)
  }

  private fun records(value: Any?): List<Map<String, Any?>> {
    val raw = value as? List<*> ?: invalid()
    return raw.map { item ->
      val record = item as? Map<*, *> ?: invalid()
      if (record.keys.any { it !is String }) invalid()
      @Suppress("UNCHECKED_CAST")
      (record as Map<String, Any?>)
    }
  }

  /** IDs cross the bridge in their sole canonical form: valid, unique, and lexical-order sorted. */
  private fun canonicalVaultIds(value: Any?): LinkedHashSet<String> {
    val raw = value as? List<*> ?: invalid()
    val ids = raw.map { (it as? String)?.takeIf(VAULT_ID::matches) ?: invalid() }
    if (ids != ids.sorted() || ids.size != ids.toSet().size) invalid()
    return LinkedHashSet(ids)
  }

  private fun isCanonicalDerivationPath(path: String): Boolean {
    if (path.length !in 3..MAX_DERIVATION_PATH_LENGTH || !path.startsWith("m/")) return false
    val segments = path.substring(2).split('/')
    if (segments.isEmpty()) return false
    return segments.all { segment ->
      val match = DERIVATION_SEGMENT.matchEntire(segment) ?: return@all false
      val index = match.groupValues[1].toLongOrNull() ?: return@all false
      index <= MAX_DERIVATION_INDEX
    }
  }

  private fun invalid(): Nothing =
    throw IllegalArgumentException("Native vault admission inventory is invalid")

  private val OUTER_KEYS = setOf(
    "operationalSigners", "selectedSigner", "preservedVaultIds", "deletingVaultIds",
    "selectedChainAuthority",
  )
  private val CHAIN_AUTHORITY_KEYS = setOf("chainId", "configFingerprint")
  private val RECORD_KEYS = setOf("vaultId", "accountType", "address", "derivationPath")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val CHAIN_ID = Regex("eip155:[1-9][0-9]*")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DERIVATION_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private const val MAX_DERIVATION_PATH_LENGTH = 128
  private const val MAX_DERIVATION_INDEX = 0x7fff_ffffL
}
