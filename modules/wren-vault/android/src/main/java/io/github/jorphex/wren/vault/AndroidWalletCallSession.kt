package io.github.jorphex.wren.vault

import java.security.SecureRandom

/**
 * Native-held approval state only. It contains no vault plaintext, key, auth
 * token, unsigned transaction, or signed bytes. Each later call must provide
 * its own fresh exact preflight and complete a separate device-owner open.
 */
internal data class AndroidApprovedWalletCall(
  val to: String,
  val value: String,
  val data: String,
)

internal data class AndroidWalletCallApprovalSession(
  val id: String,
  val identity: String,
  val intentFingerprint: String,
  val requesterLabel: String,
  val requesterUrl: String?,
  val signerId: String,
  val signerAddress: String,
  val chainId: String,
  val expiresAtMs: Long,
  val calls: List<AndroidApprovedWalletCall>,
  var nextIndex: Int = 0,
) {
  fun clear() {
    // Strings are bridge/public transaction data and cannot be deterministically
    // wiped on the JVM. Dropping the only native references remains important.
    nextIndex = calls.size
  }
}

/** One active ordered consent session, deliberately process-local and one-use. */
internal class AndroidWalletCallSessionRegistry {
  private val monitor = Any()
  private var current: AndroidWalletCallApprovalSession? = null

  fun create(
    identity: String,
    intentFingerprint: String,
    requesterLabel: String,
    requesterUrl: String?,
    signerId: String,
    signerAddress: String,
    chainId: String,
    expiresAtMs: Long,
    calls: List<AndroidApprovedWalletCall>,
    nowMs: Long,
  ): AndroidWalletCallApprovalSession? = synchronized(monitor) {
    if (current != null || nowMs >= expiresAtMs || calls.size !in 1..4) return@synchronized null
    AndroidWalletCallApprovalSession(
      id = sessionId(), identity = identity, intentFingerprint = intentFingerprint, requesterLabel = requesterLabel, requesterUrl = requesterUrl, signerId = signerId,
      signerAddress = signerAddress, chainId = chainId, expiresAtMs = expiresAtMs,
      calls = calls.toList(),
    ).also { current = it }
  }

  fun current(sessionId: String, callIndex: Int, nowMs: Long): AndroidWalletCallApprovalSession? = synchronized(monitor) {
    val session = current ?: return@synchronized null
    if (session.id != sessionId || nowMs >= session.expiresAtMs || callIndex != session.nextIndex) {
      if (nowMs >= session.expiresAtMs) clearLocked()
      return@synchronized null
    }
    session
  }

  /** Advances only after the exact fresh request was signed and persisted by its caller. */
  fun advanceSigned(sessionId: String, callIndex: Int): Boolean = synchronized(monitor) {
    val session = current ?: return@synchronized false
    if (session.id != sessionId || session.nextIndex != callIndex) return@synchronized false
    session.nextIndex += 1
    if (session.nextIndex == session.calls.size) clearLocked()
    true
  }

  /** Binds a fresh preflight to exactly the one approved call at `nextIndex`. */
  fun matches(
    session: AndroidWalletCallApprovalSession,
    signerId: String,
    signerAddress: String,
    chainId: String,
    to: String,
    value: String,
    data: String,
  ): Boolean {
    val call = session.calls.getOrNull(session.nextIndex) ?: return false
    return session.signerId == signerId && session.signerAddress == signerAddress &&
      session.chainId == chainId && call.to == to && call.value == value && call.data == data
  }

  fun cancel(sessionId: String? = null) = synchronized(monitor) {
    if (sessionId == null || current?.id == sessionId) clearLocked()
  }

  private fun clearLocked() {
    current?.clear()
    current = null
  }

  private fun sessionId(): String {
    val bytes = ByteArray(16)
    SecureRandom().nextBytes(bytes)
    return buildString(36) {
      append("wcs:")
      bytes.forEach { append("%02x".format(it.toInt() and 0xff)) }
    }
  }
}
