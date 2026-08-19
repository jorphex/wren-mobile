import CryptoKit
import Foundation
import LocalAuthentication
import Security

enum IOSVaultAccessPolicy {
  case devicePasscode
  case userPresence
}

enum IOSVaultCryptoFailure: Error {
  case invalidVaultId
  case invalidBuffer
  case nativeCoreFailure
  case randomnessUnavailable
  case duplicateKey
  case keyUnavailable
  case authenticationRequired
  case authenticationFailed
  case keychainFailure
  case cryptoFailure
}

enum IOSVaultKeyCreation {
  case created(vaultId: String)
  case failed(IOSVaultCryptoFailure)
}

enum IOSVaultKeyDeletion {
  case deleted
  case missing
  case failed(IOSVaultCryptoFailure)
}

enum IOSVaultKeyInventory {
  case listed(Set<String>)
  case failed(IOSVaultCryptoFailure)
}

enum IOSVaultEncryptionResult {
  case encrypted(Data)
  case failed(IOSVaultCryptoFailure)
}

enum IOSVaultPlaintextResult<T> {
  case opened(T)
  case failed(IOSVaultCryptoFailure)
}

/// Keychain and CryptoKit adapter. No method is exposed through the Expo module.
final class IOSVaultCryptography {
  func createKey(policy: IOSVaultAccessPolicy) -> IOSVaultKeyCreation {
    for _ in 0..<Self.maxIdAttempts {
      guard let vaultIdBytes = generateVaultId(), let vaultId = Self.lowerHex(vaultIdBytes) else {
        return .failed(.nativeCoreFailure)
      }
      var keyBytes = Data(count: Self.keyLength)
      let randomStatus = keyBytes.withUnsafeMutableBytes { bytes in
        SecRandomCopyBytes(kSecRandomDefault, bytes.count, bytes.uint8BaseAddress!)
      }
      guard randomStatus == errSecSuccess else {
        keyBytes.resetBytes(in: 0..<keyBytes.count)
        return .failed(.randomnessUnavailable)
      }
      defer { keyBytes.resetBytes(in: 0..<keyBytes.count) }

      guard let accessControl = makeAccessControl(policy: policy) else {
        return .failed(.keychainFailure)
      }
      var query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: Self.keychainService,
        kSecAttrAccount as String: vaultId,
        kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
        kSecAttrAccessControl as String: accessControl,
        kSecValueData as String: keyBytes,
      ]
      let status = SecItemAdd(query as CFDictionary, nil)
      query.removeAll(keepingCapacity: false)
      if status == errSecSuccess {
        return .created(vaultId: vaultId)
      }
      if status != errSecDuplicateItem {
        return .failed(Self.mapKeychainStatus(status))
      }
    }
    return .failed(.duplicateKey)
  }

  func encrypt(
    vaultId: String,
    plaintext: UnsafeMutableRawBufferPointer,
    authenticationReason: String,
    authenticationContext: LAContext? = nil
  ) -> IOSVaultEncryptionResult {
    guard plaintext.count == Self.plaintextLength, plaintext.baseAddress != nil else {
      if let address = plaintext.baseAddress, plaintext.count > 0 {
        _ = wren_core_wipe_secret_buffer(
          address.assumingMemoryBound(to: UInt8.self),
          plaintext.count
        )
      }
      return .failed(.invalidBuffer)
    }
    defer {
      _ = wren_core_wipe_secret_buffer(
        plaintext.baseAddress!.assumingMemoryBound(to: UInt8.self),
        plaintext.count
      )
    }
    guard let vaultIdBytes = Self.decodeVaultId(vaultId) else {
      return .failed(.invalidVaultId)
    }

    switch loadKey(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      authenticationContext: authenticationContext
    ) {
    case .failure(let failure):
      return .failed(failure)
    case .success(var keyBytes):
      defer { keyBytes.resetBytes(in: 0..<keyBytes.count) }
      var nonceBytes = Data(count: Self.nonceLength)
      guard nonceBytes.withUnsafeMutableBytes({ bytes in
        SecRandomCopyBytes(kSecRandomDefault, bytes.count, bytes.uint8BaseAddress!)
      }) == errSecSuccess else {
        nonceBytes.resetBytes(in: 0..<nonceBytes.count)
        return .failed(.randomnessUnavailable)
      }
      defer { nonceBytes.resetBytes(in: 0..<nonceBytes.count) }

      guard let aad = buildHeader(vaultId: vaultIdBytes, nonce: nonceBytes) else {
        return .failed(.nativeCoreFailure)
      }
      do {
        let key = SymmetricKey(data: keyBytes)
        let nonce = try AES.GCM.Nonce(data: nonceBytes)
        let plaintextData = Data(
          bytesNoCopy: plaintext.baseAddress!,
          count: plaintext.count,
          deallocator: .none
        )
        let sealed = try AES.GCM.seal(
          plaintextData,
          using: key,
          nonce: nonce,
          authenticating: aad
        )
        guard sealed.ciphertext.count == Self.ciphertextLength,
          sealed.tag.count == Self.tagLength,
          let envelope = joinEnvelope(aad: aad, ciphertext: sealed.ciphertext, tag: sealed.tag)
        else {
          return .failed(.cryptoFailure)
        }
        return .encrypted(envelope)
      } catch {
        return .failed(.cryptoFailure)
      }
    }
  }

  func withDecryptedPlaintext<T>(
    envelope: Data,
    authenticationReason: String,
    authenticationContext: LAContext? = nil,
    operation: (UnsafeMutableRawBufferPointer) -> T
  ) -> IOSVaultPlaintextResult<T> {
    guard let parts = parseEnvelope(envelope),
      let vaultId = Self.lowerHex(parts.aad.subdata(in: Self.vaultIdRange))
    else {
      return .failed(.nativeCoreFailure)
    }

    switch loadKey(
      vaultId: vaultId,
      authenticationReason: authenticationReason,
      authenticationContext: authenticationContext
    ) {
    case .failure(let failure):
      return .failed(failure)
    case .success(var keyBytes):
      defer { keyBytes.resetBytes(in: 0..<keyBytes.count) }
      do {
        let nonce = try AES.GCM.Nonce(data: parts.aad.subdata(in: Self.nonceRange))
        let sealed = try AES.GCM.SealedBox(
          nonce: nonce,
          ciphertext: parts.ciphertext,
          tag: parts.tag
        )
        let key = SymmetricKey(data: keyBytes)
        var plaintext = try AES.GCM.open(sealed, using: key, authenticating: parts.aad)
        defer { plaintext.resetBytes(in: 0..<plaintext.count) }
        guard plaintext.count == Self.plaintextLength else {
          return .failed(.cryptoFailure)
        }
        let result = plaintext.withUnsafeMutableBytes(operation)
        return .opened(result)
      } catch {
        return .failed(.authenticationFailed)
      }
    }
  }

  private func generateVaultId() -> Data? {
    var vaultId = Data(count: Self.vaultIdLength)
    let status = vaultId.withUnsafeMutableBytes { bytes in
      wren_vault_generate_vault_id(bytes.uint8BaseAddress, bytes.count)
    }
    return status == Self.coreOK ? vaultId : nil
  }

  /** Deletes one Wren wrapping key; record ordering policy belongs to the coordinator. */
  func deleteKey(vaultId: String) -> IOSVaultKeyDeletion {
    guard Self.decodeVaultId(vaultId) != nil else {
      return .failed(.invalidVaultId)
    }
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.keychainService,
      kSecAttrAccount as String: vaultId,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
    ]
    let status = SecItemDelete(query as CFDictionary)
    switch status {
    case errSecSuccess:
      return .deleted
    case errSecItemNotFound:
      return .missing
    default:
      return .failed(Self.mapKeychainStatus(status))
    }
  }

  /// Attribute-only Keychain inventory. It deliberately requests neither key
  /// data nor an authentication context, so it cannot initiate authentication.
  func listKeyVaultIds() -> IOSVaultKeyInventory {
    var result: CFTypeRef?
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.keychainService,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
      kSecReturnAttributes as String: kCFBooleanTrue as Any,
      kSecMatchLimit as String: kSecMatchLimitAll,
    ]
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    switch status {
    case errSecItemNotFound:
      return .listed([])
    case errSecSuccess:
      break
    default:
      return .failed(Self.mapKeychainStatus(status))
    }
    guard let items = result as? [Any] else {
      return .failed(.keychainFailure)
    }

    var vaultIds = Set<String>()
    for item in items {
      guard let attributes = item as? [String: Any],
        let vaultId = attributes[kSecAttrAccount as String] as? String,
        Self.isValidVaultId(vaultId)
      else {
        return .failed(.keychainFailure)
      }
      vaultIds.insert(vaultId)
    }
    return .listed(vaultIds)
  }

  private func buildHeader(vaultId: Data, nonce: Data) -> Data? {
    var aad = Data(count: Self.aadLength)
    let status = vaultId.withUnsafeBytes { vaultIdBytes in
      nonce.withUnsafeBytes { nonceBytes in
        aad.withUnsafeMutableBytes { aadBytes in
          wren_vault_build_envelope_header(
            vaultIdBytes.uint8BaseAddress,
            vaultIdBytes.count,
            nonceBytes.uint8BaseAddress,
            nonceBytes.count,
            aadBytes.uint8BaseAddress,
            aadBytes.count
          )
        }
      }
    }
    return status == Self.coreOK ? aad : nil
  }

  private func joinEnvelope(aad: Data, ciphertext: Data, tag: Data) -> Data? {
    var envelope = Data(count: Self.envelopeLength)
    let status = aad.withUnsafeBytes { aadBytes in
      ciphertext.withUnsafeBytes { ciphertextBytes in
        tag.withUnsafeBytes { tagBytes in
          envelope.withUnsafeMutableBytes { envelopeBytes in
            wren_vault_join_envelope(
              aadBytes.uint8BaseAddress,
              aadBytes.count,
              ciphertextBytes.uint8BaseAddress,
              ciphertextBytes.count,
              tagBytes.uint8BaseAddress,
              tagBytes.count,
              envelopeBytes.uint8BaseAddress,
              envelopeBytes.count
            )
          }
        }
      }
    }
    return status == Self.coreOK ? envelope : nil
  }

  private func parseEnvelope(_ envelope: Data) -> (aad: Data, ciphertext: Data, tag: Data)? {
    guard envelope.count == Self.envelopeLength else { return nil }
    var aad = Data(count: Self.aadLength)
    var ciphertext = Data(count: Self.ciphertextLength)
    var tag = Data(count: Self.tagLength)
    let status = envelope.withUnsafeBytes { envelopeBytes in
      aad.withUnsafeMutableBytes { aadBytes in
        ciphertext.withUnsafeMutableBytes { ciphertextBytes in
          tag.withUnsafeMutableBytes { tagBytes in
            wren_vault_parse_envelope(
              envelopeBytes.uint8BaseAddress,
              envelopeBytes.count,
              aadBytes.uint8BaseAddress,
              aadBytes.count,
              ciphertextBytes.uint8BaseAddress,
              ciphertextBytes.count,
              tagBytes.uint8BaseAddress,
              tagBytes.count
            )
          }
        }
      }
    }
    return status == Self.coreOK ? (aad, ciphertext, tag) : nil
  }

  private func makeAccessControl(policy: IOSVaultAccessPolicy) -> SecAccessControl? {
    var error: Unmanaged<CFError>?
    let flags: SecAccessControlCreateFlags
    switch policy {
    case .devicePasscode:
      flags = []
    case .userPresence:
      flags = .userPresence
    }
    return SecAccessControlCreateWithFlags(
      nil,
      kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
      flags,
      &error
    )
  }

  private func loadKey(
    vaultId: String,
    authenticationReason: String,
    authenticationContext: LAContext?
  ) -> Result<Data, IOSVaultCryptoFailure> {
    var item: CFTypeRef?
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: Self.keychainService,
      kSecAttrAccount as String: vaultId,
      kSecAttrSynchronizable as String: kCFBooleanFalse as Any,
      kSecReturnData as String: kCFBooleanTrue as Any,
      kSecMatchLimit as String: kSecMatchLimitOne,
      kSecUseOperationPrompt as String: authenticationReason,
    ]
    if let authenticationContext {
      query[kSecUseAuthenticationContext as String] = authenticationContext
    }
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess else {
      return .failure(Self.mapKeychainStatus(status))
    }
    guard let key = item as? Data, key.count == Self.keyLength else {
      return .failure(.keyUnavailable)
    }
    item = nil
    return .success(key)
  }

  private static func mapKeychainStatus(_ status: OSStatus) -> IOSVaultCryptoFailure {
    switch status {
    case errSecItemNotFound:
      return .keyUnavailable
    case errSecInteractionNotAllowed:
      return .authenticationRequired
    case errSecAuthFailed, errSecUserCanceled:
      return .authenticationFailed
    default:
      return .keychainFailure
    }
  }

  private static func lowerHex(_ bytes: Data) -> String? {
    guard bytes.count == vaultIdLength else { return nil }
    return bytes.map { String(format: "%02x", $0) }.joined()
  }

  static func isValidVaultId(_ value: String) -> Bool {
    value.utf8.count == vaultIdLength * 2
      && value.utf8.allSatisfy({ byte in
        (48...57).contains(byte) || (97...102).contains(byte)
      })
  }

  private static func decodeVaultId(_ value: String) -> Data? {
    guard isValidVaultId(value) else { return nil }
    var bytes = Data(capacity: vaultIdLength)
    var index = value.startIndex
    for _ in 0..<vaultIdLength {
      let next = value.index(index, offsetBy: 2)
      guard let byte = UInt8(value[index..<next], radix: 16) else { return nil }
      bytes.append(byte)
      index = next
    }
    return bytes
  }

  private static let keychainService = "io.github.jorphex.wren.vault.v1"
  private static let coreOK: Int32 = 0
  private static let maxIdAttempts = 4
  private static let keyLength = 32
  private static let vaultIdLength = 16
  private static let nonceLength = 12
  private static let plaintextLength = 64
  private static let aadLength = 44
  private static let ciphertextLength = 64
  private static let tagLength = 16
  private static let envelopeLength = 124
  private static let vaultIdRange = 12..<28
  private static let nonceRange = 28..<40
}

private extension UnsafeRawBufferPointer {
  var uint8BaseAddress: UnsafePointer<UInt8>? {
    baseAddress?.assumingMemoryBound(to: UInt8.self)
  }
}

private extension UnsafeMutableRawBufferPointer {
  var uint8BaseAddress: UnsafeMutablePointer<UInt8>? {
    baseAddress?.assumingMemoryBound(to: UInt8.self)
  }
}
