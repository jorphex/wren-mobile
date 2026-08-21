import Foundation
import Security

/// Native-held consent only: no plaintext, key, authentication context, or
/// signed/unsigned transaction survives between independently authenticated calls.
struct IOSApprovedWalletCall: Equatable, Sendable {
  let to: String
  let value: String
  let data: String
}

/// An immutable view of the currently approved call. Returning a snapshot
/// avoids sharing the registry's mutable sequencing state across queues.
struct IOSWalletCallSessionSnapshot: Sendable {
  let id: String
  let identity: String
  let intentFingerprint: String
  let requesterLabel: String
  let requesterUrl: String?
  let signerId: String
  let signerAddress: String
  let chainId: String
  let expiresAtMs: Int64
  let calls: [IOSApprovedWalletCall]
  let nextIndex: Int
}

private final class IOSWalletCallApprovalSession {
  let id: String
  let identity: String
  let intentFingerprint: String
  let requesterLabel: String
  let requesterUrl: String?
  let signerId: String
  let signerAddress: String
  let chainId: String
  let expiresAtMs: Int64
  let calls: [IOSApprovedWalletCall]
  var nextIndex = 0

  init(
    id: String,
    identity: String,
    intentFingerprint: String,
    requesterLabel: String,
    requesterUrl: String?,
    signerId: String,
    signerAddress: String,
    chainId: String,
    expiresAtMs: Int64,
    calls: [IOSApprovedWalletCall]
  ) {
    self.id = id
    self.identity = identity
    self.intentFingerprint = intentFingerprint
    self.requesterLabel = requesterLabel
    self.requesterUrl = requesterUrl
    self.signerId = signerId
    self.signerAddress = signerAddress
    self.chainId = chainId
    self.expiresAtMs = expiresAtMs
    self.calls = calls
  }

  var snapshot: IOSWalletCallSessionSnapshot {
    IOSWalletCallSessionSnapshot(
      id: id,
      identity: identity,
      intentFingerprint: intentFingerprint,
      requesterLabel: requesterLabel,
      requesterUrl: requesterUrl,
      signerId: signerId,
      signerAddress: signerAddress,
      chainId: chainId,
      expiresAtMs: expiresAtMs,
      calls: calls,
      nextIndex: nextIndex
    )
  }
}

/// One process-local, single-bundle approval registry. Every read binds the
/// opaque session, exact next index, approved signer/network/call, and expiry
/// while holding the same lock that owns sequencing.
final class IOSWalletCallSessionRegistry: @unchecked Sendable {
  private let lock = NSLock()
  private var current: IOSWalletCallApprovalSession?

  func create(
    identity: String,
    intentFingerprint: String,
    requesterLabel: String,
    requesterUrl: String?,
    signerId: String,
    signerAddress: String,
    chainId: String,
    expiresAtMs: Int64,
    calls: [IOSApprovedWalletCall],
    nowMs: Int64
  ) -> IOSWalletCallSessionSnapshot? {
    withLock {
      guard current == nil, nowMs >= 0, nowMs < expiresAtMs,
        (1...4).contains(calls.count), let id = makeSessionId()
      else { return nil }
      let session = IOSWalletCallApprovalSession(
        id: id,
        identity: identity,
        intentFingerprint: intentFingerprint,
        requesterLabel: requesterLabel,
        requesterUrl: requesterUrl,
        signerId: signerId,
        signerAddress: signerAddress,
        chainId: chainId,
        expiresAtMs: expiresAtMs,
        calls: calls
      )
      current = session
      return session.snapshot
    }
  }

  func matching(
    sessionId: String,
    callIndex: Int,
    signerId: String,
    signerAddress: String,
    chainId: String,
    to: String,
    value: String,
    data: String,
    intentFingerprint: String?,
    nowMs: Int64
  ) -> IOSWalletCallSessionSnapshot? {
    withLock {
      guard let session = liveSession(sessionId: sessionId, nowMs: nowMs),
        callIndex == session.nextIndex,
        session.calls.indices.contains(callIndex),
        session.signerId == signerId,
        session.signerAddress == signerAddress,
        session.chainId == chainId,
        intentFingerprint.map { session.intentFingerprint == $0 } ?? true,
        session.calls[callIndex] == IOSApprovedWalletCall(to: to, value: value, data: data)
      else { return nil }
      return session.snapshot
    }
  }

  /// Advances exactly once and only after the caller has produced signed bytes.
  func advanceSigned(sessionId: String, callIndex: Int, nowMs: Int64) -> Bool {
    withLock {
      guard let session = liveSession(sessionId: sessionId, nowMs: nowMs),
        session.nextIndex == callIndex
      else { return false }
      session.nextIndex += 1
      if session.nextIndex == session.calls.count { current = nil }
      return true
    }
  }

  func cancel(_ sessionId: String? = nil) {
    withLock {
      if sessionId == nil || current?.id == sessionId { current = nil }
    }
  }

  private func liveSession(sessionId: String, nowMs: Int64) -> IOSWalletCallApprovalSession? {
    guard let session = current, nowMs >= 0, nowMs < session.expiresAtMs else {
      current = nil
      return nil
    }
    return session.id == sessionId ? session : nil
  }

  private func makeSessionId() -> String? {
    var bytes = [UInt8](repeating: 0, count: 16)
    let status = bytes.withUnsafeMutableBytes { buffer in
      SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
    }
    guard status == errSecSuccess else { return nil }
    return "wcs:" + bytes.map { String(format: "%02x", $0) }.joined()
  }

  private func withLock<T>(_ body: () -> T) -> T {
    lock.lock()
    defer { lock.unlock() }
    return body()
  }
}

extension IOSUInt256 {
  init?(walletCallHexQuantity text: String) {
    guard text.range(of: "^0x(?:0|[1-9a-f][0-9a-f]*)$", options: .regularExpression) != nil,
      text.count <= 66
    else { return nil }
    var value = Self.zero
    for byte in text.dropFirst(2).utf8 {
      let nibble: UInt64
      switch byte {
      case 48...57: nibble = UInt64(byte - 48)
      case 97...102: nibble = UInt64(byte - 87)
      default: return nil
      }
      guard let shifted = value.multiplied(by: 16),
        let next = shifted.adding(IOSUInt256(limbs: [nibble, 0, 0, 0]))
      else { return nil }
      value = next
    }
    self = value
  }

  /// Canonical lower-case EVM quantity used only to compare a fresh preflight
  /// with the high-level call approved by the user.
  var walletCallHexQuantity: String {
    if self == .zero { return "0x0" }
    var value = limbs
    var digits = [UInt8]()
    let alphabet = Array("0123456789abcdef".utf8)
    while value.contains(where: { $0 != 0 }) {
      var remainder: UInt64 = 0
      for index in stride(from: 3, through: 0, by: -1) {
        let result = UInt64(16).dividingFullWidth((high: remainder, low: value[index]))
        value[index] = result.quotient
        remainder = result.remainder
      }
      digits.append(alphabet[Int(remainder)])
    }
    return "0x" + String(bytes: digits.reversed(), encoding: .utf8)!
  }
}
