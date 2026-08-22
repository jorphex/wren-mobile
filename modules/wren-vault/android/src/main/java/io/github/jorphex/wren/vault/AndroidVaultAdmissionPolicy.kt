package io.github.jorphex.wren.vault

import java.util.Collections

internal data class AndroidAdmittedSigner(
  val vaultId: String,
  val accountType: String,
  val address: String,
  val derivationPath: String?,
)

/** Complete public child inventory for one managed vault, including deleting children. */
internal data class AndroidManagedVaultInventory(
  val vaultId: String,
  val accountType: String,
  val deleting: Boolean,
  val admittedSigners: Set<AndroidAdmittedSigner>,
)

internal data class AndroidVaultAdmissionInventory(
  /** Kinds derive from active managed vaults, so an active empty seed remains authoritative. */
  val operationalVaultKinds: Map<String, String>,
  /** Exact child tuples permitted to use native secret operations. */
  val operationalSigners: Set<AndroidAdmittedSigner>,
  /** Exact selected local signer. Null deliberately denies all signing authority. */
  val selectedSigner: AndroidAdmittedSigner?,
  /** Every vault the public registry still owns, including deletion retries. */
  val preservedVaultIds: Set<String>,
  /** A preserved vault that may only run the authenticated deletion operation. */
  val deletingVaultIds: Set<String>,
  /** Every live SQLite account address, including watch-only accounts. */
  val occupiedAddresses: Set<String>,
  val selectedChainAuthority: AndroidSelectedChainAuthority,
)

internal data class AndroidSelectedChainAuthority(
  val chainId: String,
  val configFingerprint: String,
)

/**
 * Validates the complete public SQLite-managed inventory before it becomes native authority.
 * Managed entries retain all children through deletion; operational signers are exactly the
 * flattened non-deleting children. This lets reconciliation preserve empty active seed vaults
 * without granting authority to arbitrary envelope artifacts.
 */
internal object AndroidVaultAdmissionPolicy {
  fun parse(value: Map<String, Any?>): AndroidVaultAdmissionInventory {
    if (value.keys != OUTER_KEYS) invalid()
    val managedVaults = managedVaults(value["managedVaults"])
    val operationalSigners = signerSet(records(value["operationalSigners"]))
    val selectedSigner = selectedSigner(value["selectedSigner"])
    val preservedVaultIds = canonicalVaultIds(value["preservedVaultIds"])
    val deletingVaultIds = canonicalVaultIds(value["deletingVaultIds"])
    val occupiedAddresses = canonicalAddresses(value["occupiedAddresses"])
    val selectedChainAuthority = selectedChainAuthority(value["selectedChainAuthority"])

    val managedIds = managedVaults.keys.toCollection(LinkedHashSet())
    if (managedIds != preservedVaultIds) invalid()
    val managedDeletingIds = managedVaults.values.filter { it.deleting }.mapTo(linkedSetOf()) { it.vaultId }
    if (managedDeletingIds != deletingVaultIds) invalid()

    val expectedOperational = linkedSetOf<AndroidAdmittedSigner>()
    val activeKinds = linkedMapOf<String, String>()
    for (managed in managedVaults.values) {
      if (!managed.deleting) {
        activeKinds[managed.vaultId] = managed.accountType
        expectedOperational += managed.admittedSigners
      }
    }
    if (operationalSigners != expectedOperational) invalid()
    if (selectedSigner != null && selectedSigner !in operationalSigners) invalid()
    if (managedVaults.values.any { managed ->
        managed.admittedSigners.any { it.address !in occupiedAddresses }
      }
    ) invalid()

    return AndroidVaultAdmissionInventory(
      operationalVaultKinds = Collections.unmodifiableMap(activeKinds),
      operationalSigners = Collections.unmodifiableSet(LinkedHashSet(operationalSigners)),
      selectedSigner = selectedSigner,
      preservedVaultIds = Collections.unmodifiableSet(LinkedHashSet(preservedVaultIds)),
      deletingVaultIds = Collections.unmodifiableSet(LinkedHashSet(deletingVaultIds)),
      occupiedAddresses = Collections.unmodifiableSet(LinkedHashSet(occupiedAddresses)),
      selectedChainAuthority = selectedChainAuthority,
    )
  }

  private fun managedVaults(value: Any?): LinkedHashMap<String, AndroidManagedVaultInventory> {
    val raw = records(value)
    val result = linkedMapOf<String, AndroidManagedVaultInventory>()
    var previousId: String? = null
    for (record in raw) {
      if (record.keys != MANAGED_VAULT_KEYS) invalid()
      val vaultId = (record["vaultId"] as? String)?.takeIf(VAULT_ID::matches) ?: invalid()
      if (previousId != null && vaultId <= previousId) invalid()
      previousId = vaultId
      val accountType = accountType(record["accountType"])
      val deleting = record["deleting"] as? Boolean ?: invalid()
      val signers = signerSet(records(record["admittedSigners"]))
      if (signers.any { it.vaultId != vaultId || it.accountType != accountType }) invalid()
      if (accountType == "private-key" && signers.size != 1) invalid()
      if (accountType == "seed" && signers.any { !isSupportedSeedChildPath(it.derivationPath) }) invalid()
      if (result.put(vaultId, AndroidManagedVaultInventory(vaultId, accountType, deleting, signers)) != null) {
        invalid()
      }
    }
    return result
  }

  private fun selectedSigner(value: Any?): AndroidAdmittedSigner? {
    if (value == null) return null
    return signer(record(value))
  }

  private fun signerSet(records: List<Map<String, Any?>>): LinkedHashSet<AndroidAdmittedSigner> {
    val result = linkedSetOf<AndroidAdmittedSigner>()
    val byVaultAndAddress = mutableSetOf<Pair<String, String>>()
    val byVaultAndPath = mutableSetOf<Pair<String, String>>()
    for (record in records) {
      val signer = signer(record)
      if (!result.add(signer) || !byVaultAndAddress.add(signer.vaultId to signer.address)) invalid()
      signer.derivationPath?.let { path ->
        if (!byVaultAndPath.add(signer.vaultId to path)) invalid()
      }
    }
    return result
  }

  private fun signer(record: Map<String, Any?>): AndroidAdmittedSigner {
    val vaultId = (record["vaultId"] as? String)?.takeIf(VAULT_ID::matches) ?: invalid()
    val accountType = accountType(record["accountType"])
    val expectedKeys = if (accountType == "seed") SEED_SIGNER_KEYS else PRIVATE_KEY_SIGNER_KEYS
    if (record.keys != expectedKeys) invalid()
    val address = (record["address"] as? String)?.takeIf(ADDRESS::matches) ?: invalid()
    val derivationPath = record["derivationPath"]
    if (
      (accountType == "seed" &&
        (derivationPath !is String || !isCanonicalDerivationPath(derivationPath))) ||
      (accountType == "private-key" && "derivationPath" in record)
    ) invalid()
    return AndroidAdmittedSigner(vaultId, accountType, address, derivationPath as String?)
  }

  private fun accountType(value: Any?): String = (value as? String)
    ?.takeIf { it == "seed" || it == "private-key" }
    ?: invalid()

  private fun selectedChainAuthority(value: Any?): AndroidSelectedChainAuthority {
    val record = record(value)
    if (record.keys != CHAIN_AUTHORITY_KEYS) invalid()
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
    return raw.map(::record)
  }

  private fun record(value: Any?): Map<String, Any?> {
    val record = value as? Map<*, *> ?: invalid()
    if (record.keys.any { it !is String }) invalid()
    @Suppress("UNCHECKED_CAST")
    return record as Map<String, Any?>
  }

  /** IDs cross the bridge in their sole canonical form: valid, unique, and lexical-order sorted. */
  private fun canonicalVaultIds(value: Any?): LinkedHashSet<String> {
    val raw = value as? List<*> ?: invalid()
    val ids = raw.map { (it as? String)?.takeIf(VAULT_ID::matches) ?: invalid() }
    if (ids != ids.sorted() || ids.size != ids.toSet().size) invalid()
    return LinkedHashSet(ids)
  }

  private fun canonicalAddresses(value: Any?): LinkedHashSet<String> {
    val raw = value as? List<*> ?: invalid()
    if (raw.size > MAX_OCCUPIED_ADDRESSES) invalid()
    val addresses = raw.map { (it as? String)?.takeIf(ADDRESS::matches) ?: invalid() }
    if (addresses != addresses.sorted() || addresses.size != addresses.toSet().size) invalid()
    return LinkedHashSet(addresses)
  }

  private fun isSupportedSeedChildPath(path: String?): Boolean {
    val suffix = path?.removePrefix(CANONICAL_SEED_PATH_PREFIX) ?: return false
    if (path == suffix || suffix.isEmpty() || suffix.length > 2 || suffix.any { it !in '0'..'9' }) return false
    val index = suffix.toIntOrNull() ?: return false
    return index in 0..99 && index.toString() == suffix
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
    "managedVaults", "operationalSigners", "selectedSigner", "preservedVaultIds",
    "deletingVaultIds", "occupiedAddresses", "selectedChainAuthority",
  )
  private val MANAGED_VAULT_KEYS = setOf("vaultId", "accountType", "deleting", "admittedSigners")
  private val CHAIN_AUTHORITY_KEYS = setOf("chainId", "configFingerprint")
  private val SEED_SIGNER_KEYS = setOf("vaultId", "accountType", "address", "derivationPath")
  private val PRIVATE_KEY_SIGNER_KEYS = setOf("vaultId", "accountType", "address")
  private val VAULT_ID = Regex("[0-9a-f]{32}")
  private val ADDRESS = Regex("0x[0-9a-f]{40}")
  private val CHAIN_ID = Regex("eip155:[1-9][0-9]*")
  private val HASH = Regex("0x[0-9a-f]{64}")
  private val DERIVATION_SEGMENT = Regex("(0|[1-9][0-9]*)(')?")
  private const val CANONICAL_SEED_PATH_PREFIX = "m/44'/60'/0'/0/"
  private const val MAX_DERIVATION_PATH_LENGTH = 128
  private const val MAX_DERIVATION_INDEX = 0x7fff_ffffL
  private const val MAX_OCCUPIED_ADDRESSES = 4_096
}
