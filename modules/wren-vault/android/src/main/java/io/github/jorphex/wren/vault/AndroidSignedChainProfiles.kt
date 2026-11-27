package io.github.jorphex.wren.vault

import android.content.Context
import android.content.SharedPreferences
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

internal object AndroidSignedChainProfileVerifier {
  const val MAX_ENVELOPE_SIZE = 1024
  private val allowedOperations = setOf("contract-call", "erc20-transfer", "native-transfer")
  private val compatibleFees = setOf("eip1559", "op-stack", "nitro")
  private val id = Regex("eip155:[1-9][0-9]{0,77}")
  private val block = Regex("0x(?:0|[1-9a-f][0-9a-f]{0,15})")
  private val hash = Regex("0x[0-9a-f]{64}")
  private val revision = Regex("[1-9][0-9]{0,9}")
  private val name = Regex("[A-Za-z0-9][A-Za-z0-9 ._()'-]{0,79}")
  private val currency = Regex("[A-Za-z][A-Za-z0-9]{0,15}")
  private val decoder = Base64.getDecoder()
  private val encoder = Base64.getEncoder()

  fun issuer(spki: String): ECPublicKey? = runCatching {
    if (spki.length !in 1..128) return null
    val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(decoder.decode(spki))) as? ECPublicKey
      ?: return null
    val expected = AlgorithmParameters.getInstance("EC").apply {
      init(ECGenParameterSpec("secp256r1"))
    }.getParameterSpec(ECParameterSpec::class.java)
    key.takeIf {
      it.params.curve == expected.curve && it.params.generator == expected.generator &&
        it.params.order == expected.order && it.params.cofactor == expected.cofactor
    }
  }.getOrNull()

  fun verify(envelope: String, key: ECPublicKey): AndroidChainSigningProfile? = runCatching {
    if (envelope.length !in 1..MAX_ENVELOPE_SIZE) return null
    val fields = envelope.split('.', limit = 3)
    if (fields.size != 2) return null
    val payload = decoder.decode(fields[0])
    val signature = decoder.decode(fields[1])
    if (signature.size !in 8..72 || payload.any { byte ->
        val value = byte.toInt()
        value != 10 && value !in 32..126
      } ||
      encoder.encodeToString(payload) != fields[0] || encoder.encodeToString(signature) != fields[1]
    ) return null
    if (!Signature.getInstance("SHA256withECDSA").run {
        initVerify(key)
        update(payload)
        verify(signature)
      }
    ) return null
    val lines = payload.toString(Charsets.US_ASCII).split('\n', limit = 11)
    if (lines.size != 10 || lines[0] != "wren-network-profile-v1") return null
    val chainId = lines[1]
    if (!id.matches(chainId) || BigInteger(chainId.substringAfter(':')).bitLength() > 256 ||
      AndroidChainSigningProfiles.isBundled(chainId)
    ) return null
    val version = lines[2].takeIf(revision::matches)?.toIntOrNull() ?: return null
    val operations = lines[9].split(',')
    if (operations != operations.toSortedSet().toList() || operations.any { it !in allowedOperations } ||
      !name.matches(lines[3]) || lines[3] != lines[3].trim() ||
      !currency.matches(lines[4]) || lines[5] !in setOf("0", "1") ||
      lines[6] !in compatibleFees || !block.matches(lines[7]) || !hash.matches(lines[8])
    ) return null
    // Changing the fee model would also change interpretation of existing signed profiles.
    val digest = MessageDigest.getInstance("SHA-256").digest(payload)
      .joinToString("", prefix = "0x") { "%02x".format(it) }
    AndroidChainSigningProfile(
      chainId, lines[3], lines[4], lines[5] == "1", lines[6], lines[7], lines[8],
      operations.toSet(), "0", digest, version,
    )
  }.getOrNull()
}

internal class AndroidSignedChainProfileStore(
  private val preferences: SharedPreferences,
  private val issuer: ECPublicKey?,
) {
  constructor(context: Context, issuer: ECPublicKey?) : this(
    context.getSharedPreferences("wren_chain_signing_profiles", Context.MODE_PRIVATE),
    issuer,
  )

  val canImport: Boolean get() = issuer != null

  fun inspect(envelope: String) = issuer?.let { AndroidSignedChainProfileVerifier.verify(envelope, it) }

  fun load(): List<AndroidChainSigningProfile> {
    val records = activeRecords(preferences.all)
    if (records.size > MAX_PROFILES) return emptyList()
    return records.mapNotNull { (id, envelope) ->
      (envelope as? String)?.let(::inspect)?.takeIf { it.id == id }
    }
  }

  fun install(envelope: String): AndroidChainSigningProfile? {
    val candidate = inspect(envelope) ?: return null
    val records = preferences.all
    val active = activeRecords(records)
    if (active.size > MAX_PROFILES) return null
    if (records.containsKey(candidate.id)) {
      val stored = records[candidate.id] as? String ?: return null
      val previous = inspect(stored.removePrefix(RETIRED_PREFIX))?.takeIf { it.id == candidate.id } ?: return null
      val same = candidate.signingProfileHash == previous.signingProfileHash
      if (!same && !candidate.canReplace(previous)) return null
    }
    if (candidate.id !in active && active.size >= MAX_PROFILES) return null
    if (!preferences.edit().putString(candidate.id, envelope).commit()) return null
    return candidate
  }

  fun retire(id: String): Boolean = retireRecords(preferences.all.filterKeys { it == id })

  fun retireMissing(registered: Set<String>): Boolean =
    retireRecords(activeRecords(preferences.all).filterKeys { it !in registered })

  private fun retireRecords(records: Map<String, *>): Boolean {
    if (records.isEmpty()) return true
    val editor = preferences.edit()
    // Preserve the signed high-water mark and network identity without claiming a slot.
    for ((id, stored) in records) {
      if (stored !is String) return false
      editor.putString(id, RETIRED_PREFIX + stored.removePrefix(RETIRED_PREFIX))
    }
    return editor.commit()
  }

  private fun activeRecords(records: Map<String, *>) =
    records.filterValues { (it as? String)?.startsWith(RETIRED_PREFIX) != true }

  companion object {
    const val MAX_PROFILES = 16
    private const val RETIRED_PREFIX = "retired:"
  }
}

internal fun AndroidChainSigningProfile.canReplace(previous: AndroidChainSigningProfile): Boolean =
  previous.id == id && revision > previous.revision && testnet == previous.testnet &&
    name == previous.name && symbol == previous.symbol && feeModel == previous.feeModel &&
    referenceBlock == previous.referenceBlock && referenceHash == previous.referenceHash
