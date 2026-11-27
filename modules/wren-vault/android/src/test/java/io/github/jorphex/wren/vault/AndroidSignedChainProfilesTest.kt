package io.github.jorphex.wren.vault

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidSignedChainProfilesTest {
  private val key = generateKey()
  private val issuer = requireNotNull(AndroidSignedChainProfileVerifier.issuer(encode(key.public.encoded)))

  @Test
  fun `signature binds network identity and the limited operation set`() {
    val envelope = signed()
    val profile = requireNotNull(AndroidSignedChainProfileVerifier.verify(envelope, issuer))
    assertEquals("eip155:90000001", profile.id)
    assertEquals(setOf("contract-call", "native-transfer"), profile.operations)
    val other = generateKey()
    val otherIssuer = requireNotNull(AndroidSignedChainProfileVerifier.issuer(encode(other.public.encoded)))
    assertNull(AndroidSignedChainProfileVerifier.verify(envelope, otherIssuer))
    assertNull(AndroidSignedChainProfileVerifier.verify(signed(chainId = "eip155:8453"), issuer))
    assertNull(AndroidSignedChainProfileVerifier.verify(signed(operations = "fixed-earn"), issuer))
    assertNull(AndroidSignedChainProfileVerifier.verify(signed(operations = "native-transfer,native-transfer"), issuer))
    assertNull(AndroidSignedChainProfileVerifier.verify(signed(chainId = "eip155:${"9".repeat(78)}"), issuer))
    val changed = encode(payload(chainId = "eip155:90000002")) + "." + envelope.substringAfter('.')
    assertNull(AndroidSignedChainProfileVerifier.verify(changed, issuer))
  }

  @Test
  fun `profile update rejects prior and cross-network review identity`() {
    val original = requireNotNull(AndroidSignedChainProfileVerifier.verify(signed(), issuer))
    val next = requireNotNull(AndroidSignedChainProfileVerifier.verify(signed(revision = 2), issuer))
    val other = requireNotNull(AndroidSignedChainProfileVerifier.verify(
      signed(revision = 2, reference = "0x${"b".repeat(64)}"), issuer,
    ))
    assertTrue(next.canReplace(original))
    assertFalse(original.canReplace(next))
    assertFalse(other.canReplace(original))
    val metadata = mapOf(
      "id" to original.id, "name" to original.name, "testnet" to true,
      "currency" to mapOf("symbol" to original.symbol, "decimals" to 18),
      "signingProfileHash" to original.signingProfileHash,
    )
    try {
      AndroidChainSigningProfiles.replaceImported(listOf(original))
      val chain = requireNotNull(AndroidChainSigningProfiles.chainMetadata(metadata, "contract-call"))
      assertTrue(AndroidChainSigningProfiles.isCurrent(chain, "contract-call"))
      assertNull(AndroidChainSigningProfiles.chainMetadata(metadata, "erc20-transfer"))
      assertNull(AndroidChainSigningProfiles.chainMetadata(metadata - "signingProfileHash", "contract-call"))
      AndroidChainSigningProfiles.replaceImported(listOf(next))
      assertFalse(AndroidChainSigningProfiles.isCurrent(chain, "contract-call"))
      assertNull(AndroidChainSigningProfiles.chainMetadata(metadata, "contract-call"))
      assertNotNull(AndroidChainSigningProfiles.chainMetadata(
        metadata + ("signingProfileHash" to next.signingProfileHash), "contract-call",
      ))
    } finally {
      AndroidChainSigningProfiles.replaceImported(emptyList())
    }
  }

  @Test
  fun `retirement releases an active slot and retains the signed revision`() {
    val records = mutableMapOf<String, String>()
    val store = AndroidSignedChainProfileStore(profilePreferences(records), issuer)
    val current = signed(revision = 2)
    assertNotNull(store.install(current))
    repeat(AndroidSignedChainProfileStore.MAX_PROFILES - 1) { index ->
      assertNotNull(store.install(signed(chainId = "eip155:${90000100 + index}")))
    }
    val next = signed(chainId = "eip155:90000200")
    assertNull(store.install(next))

    assertTrue(store.retire("eip155:90000001"))
    val restored = AndroidSignedChainProfileStore(profilePreferences(records), issuer)
    assertFalse(restored.load().any { it.id == "eip155:90000001" })
    assertNull(restored.install(signed(revision = 1)))
    assertNull(restored.install(signed(revision = 2, operations = "native-transfer")))
    assertNotNull(restored.install(next))
    assertEquals(AndroidSignedChainProfileStore.MAX_PROFILES, restored.load().size)
    assertTrue(restored.retire("eip155:90000200"))
    assertNotNull(restored.install(current))
  }

  @Test
  fun `startup retires unregistered profiles even without the issuer`() {
    val registeredId = "eip155:90000002"
    val records = mutableMapOf<String, String>()
    val preferences = profilePreferences(records)
    val orphan = signed(revision = 2)
    val enrolled = AndroidSignedChainProfileStore(preferences, issuer)
    assertNotNull(enrolled.install(orphan))
    assertNotNull(enrolled.install(signed(chainId = registeredId)))

    val withoutIssuer = AndroidSignedChainProfileStore(preferences, null)
    assertFalse(withoutIssuer.canImport)
    assertNull(withoutIssuer.inspect(orphan))
    assertTrue(withoutIssuer.retireMissing(setOf(registeredId)))

    val restarted = AndroidSignedChainProfileStore(preferences, issuer)
    assertEquals(listOf(registeredId), restarted.load().map { it.id })
    assertNull(restarted.install(signed(revision = 1)))
    assertNotNull(restarted.install(orphan))
    assertEquals(2, restarted.load().size)
  }

  private fun profilePreferences(records: MutableMap<String, String>): SharedPreferences =
    Proxy.newProxyInstance(
      SharedPreferences::class.java.classLoader,
      arrayOf(SharedPreferences::class.java),
    ) { _, method, _ ->
      when (method.name) {
        "getAll" -> records.toMap()
        "edit" -> {
          val pending = mutableMapOf<String, String>()
          Proxy.newProxyInstance(
            SharedPreferences.Editor::class.java.classLoader,
            arrayOf(SharedPreferences.Editor::class.java),
          ) { editor, edit, values ->
            when (edit.name) {
              "putString" -> editor.also { pending[values[0] as String] = values[1] as String }
              "commit" -> true.also { records.putAll(pending) }
              else -> error("Unexpected preferences edit: ${edit.name}")
            }
          }
        }
        else -> error("Unexpected preferences operation: ${method.name}")
      }
    } as SharedPreferences

  private fun generateKey(): KeyPair = KeyPairGenerator.getInstance("EC").apply {
    initialize(ECGenParameterSpec("secp256r1"))
  }.generateKeyPair()

  private fun payload(
    chainId: String = "eip155:90000001",
    revision: Int = 1,
    reference: String = "0x${"a".repeat(64)}",
    operations: String = "contract-call,native-transfer",
  ): ByteArray = listOf(
    "wren-network-profile-v1", chainId, revision.toString(), "Test Network", "TETH",
    "1", "eip1559", "0x0", reference, operations,
  ).joinToString("\n").toByteArray(Charsets.US_ASCII)

  private fun signed(
    chainId: String = "eip155:90000001",
    revision: Int = 1,
    reference: String = "0x${"a".repeat(64)}",
    operations: String = "contract-call,native-transfer",
  ): String {
    val payload = payload(chainId, revision, reference, operations)
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(key.private)
      update(payload)
      sign()
    }
    return encode(payload) + "." + encode(signature)
  }

  private fun encode(value: ByteArray) = Base64.getEncoder().encodeToString(value)
}
